import type { ChatMessage, ChatStreamEvent, ContentPart } from './chat-client.js';

export interface OpenAICompatRequest {
  model?: string;
  messages: Array<{
    role: string;
    content: string | ContentPart[];
    tool_calls?: Array<{ id: string; type?: 'function'; name: string; arguments: string }>;
    tool_call_id?: string;
  }>;
  stream?: boolean;
  max_tokens?: number;
  temperature?: number;
}

export function normalizeToChatMessages(req: OpenAICompatRequest): ChatMessage[] {
  const roles = new Set(['system', 'user', 'assistant', 'tool']);
  const out: ChatMessage[] = [];
  for (const message of req.messages ?? []) {
    const role = typeof message?.role === 'string' ? message.role : '';
    if (!roles.has(role)) continue;
    if (role === 'system') continue;
    out.push({
      role: role as ChatMessage['role'],
      content: message.content,
      ...(typeof message.tool_call_id === 'string' ? { tool_call_id: message.tool_call_id } : {}),
      ...(Array.isArray(message.tool_calls)
        ? {
          tool_calls: message.tool_calls.map((call) => ({
            id: String(call.id ?? ''),
            type: 'function' as const,
            name: String(call.name ?? ''),
            arguments: typeof call.arguments === 'string' ? call.arguments : '',
          })),
        }
        : {}),
    });
  }
  return out;
}

function finishReasonOf(reason: string): string | null {
  if (reason === 'stop' || reason === 'length' || reason === 'tool_calls' || reason === 'content_filter') {
    return reason;
  }
  if (reason === 'max_rounds') return 'stop';
  return null;
}

export function toCompletionChunk(event: ChatStreamEvent, id: string, model: string): string {
  const created = Math.floor(Date.now() / 1000);
  let delta: Record<string, unknown> = {};
  let finishReason: string | null = null;
  if (event.type === 'text-delta') delta = { content: event.text };
  else if (event.type === 'tool-call') {
    delta = {
      tool_calls: [{
        index: 0,
        id: event.id,
        type: 'function',
        function: { name: event.name, arguments: event.argumentsDelta },
      }],
    };
  } else if (event.type === 'finish') {
    finishReason = finishReasonOf(event.reason);
  }
  return JSON.stringify({
    id,
    object: 'chat.completion.chunk',
    created,
    model,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  });
}

export function toCompletionResponse(text: string, id: string, model: string): object {
  return {
    id,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  };
}
