import type { ChatModelAdapter, ChatModelRunResult, ThreadMessage } from '@assistant-ui/react';

export type WireContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

export interface WireMessage {
  role: 'user' | 'assistant' | 'tool';
  content: string | WireContentPart[];
  tool_calls?: Array<{ id: string; type?: 'function'; name: string; arguments: string }>;
  tool_call_id?: string;
}

/**
 * Map assistant-ui ThreadMessage[] to the /api/chat wire format.
 *
 * assistant-ui keeps user uploads in `message.attachments` (each holding image
 * parts) while `message.content` only holds the typed text. Both must be merged
 * into the OpenAI-style content array or images silently never reach the model.
 */
export function toChatMessages(messages: readonly ThreadMessage[]): WireMessage[] {
  const out: WireMessage[] = [];
  for (const message of messages) {
    if (message.role === 'system') continue;
    if (message.role === 'user') {
      const parts: WireContentPart[] = [];
      const seenImages = new Set<string>();
      const pushText = (text: string) => {
        if (text !== '') parts.push({ type: 'text', text });
      };
      const pushImage = (image: string) => {
        if (image !== '' && !seenImages.has(image)) {
          seenImages.add(image);
          parts.push({ type: 'image_url', image_url: { url: image } });
        }
      };
      for (const part of message.content) {
        if (part.type === 'text') pushText(part.text);
        else if (part.type === 'image') pushImage(part.image);
      }
      for (const attachment of message.attachments ?? []) {
        for (const part of attachment.content ?? []) {
          if (part.type === 'text') pushText(part.text);
          else if (part.type === 'image') pushImage(part.image);
        }
      }
      if (parts.length === 1 && parts[0]!.type === 'text') {
        out.push({ role: 'user', content: parts[0]!.text });
      } else if (parts.length > 0) {
        out.push({ role: 'user', content: parts });
      }
      continue;
    }
    if (message.role === 'assistant') {
      const text = message.content
        .filter((part) => part.type === 'text')
        .map((part) => (part as { text: string }).text)
        .join('');
      const calls = message.content
        .filter((part) => part.type === 'tool-call')
        .map((part) => {
          const tool = part as { toolCallId: string; toolName: string; argsText?: string; args?: unknown };
          return {
            id: tool.toolCallId,
            type: 'function' as const,
            name: tool.toolName,
            arguments: tool.argsText ?? JSON.stringify(tool.args ?? {}),
          };
        });
      if (text !== '' || calls.length > 0) {
        out.push({ role: 'assistant', content: text, ...(calls.length > 0 ? { tool_calls: calls } : {}) });
      }
    }
  }
  return out;
}

interface WireEvent {
  type: string;
  text?: string;
  id?: string;
  name?: string;
  argumentsDelta?: string;
  ok?: boolean;
  message?: string;
}

interface CallState {
  toolName: string;
  argsText: string;
  result?: string;
  isError?: boolean;
}

export const copilotAdapter: ChatModelAdapter = {
  async *run({ messages, abortSignal }) {
    const response = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: toChatMessages(messages) }),
      signal: abortSignal,
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new Error(`聊天请求失败（HTTP ${response.status}）：${detail.slice(0, 300)}`);
    }
    if (!response.body) throw new Error('聊天响应体为空');

    let text = '';
    const calls = new Map<string, CallState>();
    const buildResult = (): ChatModelRunResult => ({
      content: [
        ...(text !== '' ? [{ type: 'text' as const, text }] : []),
        ...[...calls.entries()].map(([toolCallId, call]) => ({
          type: 'tool-call' as const,
          toolCallId,
          toolName: call.toolName,
          args: safeParse(call.argsText),
          argsText: call.argsText,
          ...(call.result !== undefined ? { result: call.result, isError: call.isError } : {}),
        })),
      ],
    });

    const consume = (line: string): boolean => {
      const trimmed = line.trim();
      if (trimmed === '' || !trimmed.startsWith('data:')) return false;
      const payload = trimmed.slice(5).trim();
      if (payload === '[DONE]') return true;
      if (payload === '') return false;
      let event: WireEvent;
      try {
        event = JSON.parse(payload) as WireEvent;
      } catch {
        return false;
      }
      if (event.type === 'text-delta' && typeof event.text === 'string') text += event.text;
      else if (event.type === 'tool-call' && event.id !== undefined) {
        const existing = calls.get(event.id) ?? { toolName: '', argsText: '' };
        existing.toolName = event.name ?? existing.toolName;
        existing.argsText += event.argumentsDelta ?? '';
        calls.set(event.id, existing);
      } else if (event.type === 'tool-result' && event.id !== undefined) {
        const existing = calls.get(event.id) ?? { toolName: event.name ?? '', argsText: '{}' };
        existing.result = event.text ?? '';
        existing.isError = event.ok === false;
        calls.set(event.id, existing);
      } else if (event.type === 'error') {
        throw new Error(event.message ?? '聊天流返回错误');
      }
      return false;
    };

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let done = false;
    try {
      while (!done) {
        const { done: readDone, value } = await reader.read();
        if (readDone) break;
        buffer += decoder.decode(value, { stream: true });
        let newline = buffer.indexOf('\n');
        while (newline >= 0) {
          if (consume(buffer.slice(0, newline))) done = true;
          buffer = buffer.slice(newline + 1);
          newline = buffer.indexOf('\n');
        }
        if (done) break;
      }
      buffer += decoder.decode();
      if (!done && buffer.trim() !== '') consume(buffer);
    } finally {
      reader.releaseLock();
    }
    yield buildResult();
  },
};

function safeParse(text: string): unknown {
  try {
    return JSON.parse(text === '' ? '{}' : text) as unknown;
  } catch {
    return { raw: text };
  }
}
