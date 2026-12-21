import { loadConfig, type CopilotConfig } from './config.js';
import { resolveModel } from './models.js';
import type { ToolDefinition } from './tools.js';

export type ContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

export interface ToolCall {
  id: string;
  type?: 'function';
  name: string;
  arguments: string;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | ContentPart[];
  tool_calls?: ToolCall[];
  tool_call_id?: string;
}

export type ChatStreamEvent =
  | { type: 'text-delta'; text: string }
  | { type: 'tool-call'; id: string; name: string; argumentsDelta: string }
  | { type: 'tool-call-done'; id: string }
  | { type: 'tool-result'; id: string; name: string; text: string; ok: boolean }
  | { type: 'finish'; reason: string }
  | { type: 'error'; message: string };

export interface ChatRequest {
  configFile: string;
  messages: ChatMessage[];
  tools?: ToolDefinition[];
  signal?: AbortSignal;
  model?: string;
  maxTokens?: number;
  config?: CopilotConfig;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface PendingCall {
  id: string;
  name: string;
  arguments: string;
  announced: boolean;
}

/**
 * Generic OpenAI-compatible streaming chat client with tool-call accumulation
 * by index. Config is re-read per call unless explicitly supplied.
 */
export async function* streamChat(req: ChatRequest): AsyncGenerator<ChatStreamEvent> {
  const config = req.config ?? (() => {
    const loaded = loadConfig(req.configFile);
    if (!loaded.ok || !loaded.config) throw new Error(loaded.error ?? '配置无效');
    return loaded.config;
  })();
  const target = resolveModel(config, req.model);

  let response: Response;
  try {
    response = await fetch(target.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${target.apiKey}`,
      },
      body: JSON.stringify({
        model: target.model,
        messages: req.messages,
        ...(req.tools && req.tools.length > 0 ? { tools: req.tools } : {}),
        max_tokens: req.maxTokens ?? target.maxTokens,
        stream: true,
      }),
      signal: req.signal,
    });
  } catch (error) {
    if (req.signal?.aborted) throw new Error('模型调用被取消');
    throw new Error(`模型调用失败：${messageOf(error)}`);
  }
  if (!response.ok) {
    let detail = '';
    try {
      detail = (await response.text()).slice(0, 500);
    } catch {
      detail = '';
    }
    throw new Error(`模型调用失败（HTTP ${response.status}）：${detail}`);
  }
  if (!response.body) throw new Error('模型返回空响应体');

  const pending = new Map<number, PendingCall>();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finishReason = 'stop';
  const consumeLine = (line: string): ChatStreamEvent[] => {
    const trimmed = line.trim();
    if (trimmed === '' || !trimmed.startsWith('data:')) return [];
    const payload = trimmed.slice(5).trim();
    if (payload === '' || payload === '[DONE]') return [];
    let chunk: Record<string, unknown>;
    try {
      chunk = JSON.parse(payload) as Record<string, unknown>;
    } catch {
      return [];
    }
    const error = chunk.error as { message?: unknown } | undefined;
    if (error && typeof error.message === 'string') throw new Error(error.message);

    const events: ChatStreamEvent[] = [];
    const choices = Array.isArray(chunk.choices) ? chunk.choices : [];
    const first = choices[0] as Record<string, unknown> | undefined;
    if (first) {
      const delta = (first.delta ?? first.message) as Record<string, unknown> | undefined;
      if (delta && typeof delta === 'object') {
        if (typeof delta.content === 'string' && delta.content !== '') {
          events.push({ type: 'text-delta', text: delta.content });
        }
        const toolCalls = Array.isArray(delta.tool_calls) ? delta.tool_calls : [];
        for (const raw of toolCalls) {
          if (raw === null || typeof raw !== 'object') continue;
          const item = raw as Record<string, unknown>;
          const index = typeof item.index === 'number' ? item.index : pending.size;
          const func = (item.function ?? {}) as Record<string, unknown>;
          let call = pending.get(index);
          if (!call) {
            const id = typeof item.id === 'string' && item.id !== ''
              ? item.id
              : `call_${index}_${Math.random().toString(36).slice(2, 10)}`;
            call = { id, name: '', arguments: '', announced: false };
            pending.set(index, call);
          }
          if (typeof item.id === 'string' && item.id !== '') call.id = item.id;
          if (typeof func.name === 'string' && func.name !== '') {
            // Some providers repeat the full name on every chunk; others split it.
            if (call.name === '') call.name = func.name;
            else if (func.name.startsWith(call.name)) call.name = func.name;
            else call.name += func.name;
          }
          const argsDelta = typeof func.arguments === 'string' ? func.arguments : '';
          if (argsDelta !== '') call.arguments += argsDelta;
          if (!call.announced && (call.name !== '' || argsDelta !== '')) {
            call.announced = true;
            events.push({ type: 'tool-call', id: call.id, name: call.name, argumentsDelta: argsDelta });
          } else if (argsDelta !== '') {
            events.push({ type: 'tool-call', id: call.id, name: call.name, argumentsDelta: argsDelta });
          }
        }
      }
      if (typeof first.finish_reason === 'string') finishReason = first.finish_reason;
    }
    return events;
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        for (const event of consumeLine(line)) yield event;
        newline = buffer.indexOf('\n');
      }
    }
    buffer += decoder.decode();
    if (buffer.trim() !== '') {
      for (const event of consumeLine(buffer)) yield event;
    }
  } catch (error) {
    if (req.signal?.aborted) throw new Error('模型调用被取消');
    throw new Error(`读取模型响应失败：${messageOf(error)}`);
  } finally {
    reader.releaseLock();
  }

  if (finishReason === 'tool_calls' || pending.size > 0) {
    for (const call of pending.values()) {
      yield { type: 'tool-call-done', id: call.id };
    }
  }
  yield { type: 'finish', reason: finishReason };
}
