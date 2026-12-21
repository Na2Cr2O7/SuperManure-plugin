import { buildRoleStateReport } from '@supermanure/core';
import { loadConfig } from './config.js';
import { streamChat, type ChatMessage, type ChatStreamEvent, type ToolCall } from './chat-client.js';
import { executeTool, SUPERMANURE_TOOL, type ToolDefinition } from './tools.js';
import type { CopilotRuntime } from './runtime.js';

export const MAX_AGENT_ROUNDS = 8;

export const ROLE_STATE_GUIDANCE = [
  '【ManureCopilot】此会话关联一个持续运行的超级肥料模拟世界。每轮请求的系统提示都会附带当前角色状态快照。',
  '需要查询最新状态或让角色进食、如厕时，调用 supermanure 工具（例如 status、eat、flush）；工具执行会直接改变模拟世界。',
  '角色状态快照不是用户发言，也不代表角色本人说了什么。',
].join('\n');

export function buildSystemPrompt(runtime: CopilotRuntime): string {
  return [
    ROLE_STATE_GUIDANCE,
    '',
    buildRoleStateReport(runtime.world, runtime.bodyId),
  ].join('\n');
}

export interface AgentRunOptions {
  configFile: string;
  messages: ChatMessage[];
  runtime?: CopilotRuntime;
  tools?: ToolDefinition[];
  /** false disables tool execution (external readonly mode). */
  allowTools?: boolean;
  signal?: AbortSignal;
  model?: string;
  maxTokens?: number;
}

/**
 * Agent loop: server-owned system prompt (role state), streaming chat, and
 * in-process domain tool execution for up to MAX_AGENT_ROUNDS rounds.
 */
export async function* runAgent(opts: AgentRunOptions): AsyncGenerator<ChatStreamEvent> {
  const loaded = loadConfig(opts.configFile);
  if (!loaded.ok || !loaded.config) throw new Error(loaded.error ?? '配置无效');
  const config = loaded.config;
  const tools = opts.allowTools === false
    ? []
    : (opts.tools ?? [SUPERMANURE_TOOL]);
  const system = opts.runtime ? buildSystemPrompt(opts.runtime) : ROLE_STATE_GUIDANCE;
  const messages: ChatMessage[] = [
    { role: 'system', content: system },
    ...opts.messages.filter((message) => message.role !== 'system'),
  ];

  for (let round = 0; round < MAX_AGENT_ROUNDS; round += 1) {
    const calls = new Map<string, ToolCall>();
    let text = '';
    for await (const event of streamChat({
      configFile: opts.configFile,
      config,
      messages,
      tools,
      signal: opts.signal,
      model: opts.model,
      maxTokens: opts.maxTokens,
    })) {
      if (event.type === 'tool-call') {
        const existing = calls.get(event.id);
        if (existing) {
          existing.name = event.name;
          existing.arguments += event.argumentsDelta;
        } else {
          calls.set(event.id, { id: event.id, name: event.name, arguments: event.argumentsDelta });
        }
        yield event;
      } else {
        if (event.type === 'text-delta') text += event.text;
        yield event;
      }
    }
    const list = [...calls.values()];
    if (list.length === 0 || !opts.runtime || opts.allowTools === false) return;

    messages.push({ role: 'assistant', content: text, tool_calls: list });
    for (const call of list) {
      const outcome = executeTool(opts.runtime, call.name, call.arguments);
      messages.push({ role: 'tool', tool_call_id: call.id, content: outcome.text });
      yield {
        type: 'tool-result',
        id: call.id,
        name: call.name,
        text: outcome.text,
        ok: outcome.ok,
      };
    }
  }
  yield { type: 'finish', reason: 'max_rounds' };
}
