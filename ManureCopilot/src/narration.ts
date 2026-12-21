import type { NarrationRequest } from '@supermanure/core';
import { loadConfig } from './config.js';
import { resolveModel, type ResolvedModel } from './models.js';

const MAX_TRUNCATION_RETRIES = 3;

export interface NarrationAttempt {
  text: string;
  failure: string | null;
  finishKind: string | null;
  reasoningChars: number;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Call an OpenAI-compatible chat completions endpoint with streaming enabled
 * and fold the SSE chunks into a single attempt result. The shape mirrors DSH's
 * NarrationAttempt so downstream retry/complete logic stays unchanged.
 */
async function runChatCompletion(
  target: ResolvedModel,
  request: NarrationRequest,
  maxTokens: number,
  signal: AbortSignal,
): Promise<NarrationAttempt> {
  let response: globalThis.Response;
  try {
    response = await fetch(target.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${target.apiKey}`,
      },
      body: JSON.stringify({
        model: target.model,
        messages: [
          { role: 'system', content: request.system },
          { role: 'user', content: request.prompt },
        ],
        max_tokens: maxTokens,
        temperature: 0.8,
        stream: true,
      }),
      signal,
    });
  } catch (error) {
    if (signal.aborted) return { text: '', failure: '模型调用被取消', finishKind: 'aborted', reasoningChars: 0 };
    return { text: '', failure: `模型调用失败：${messageOf(error)}`, finishKind: 'error', reasoningChars: 0 };
  }
  if (!response.ok) {
    let detail = '';
    try {
      detail = (await response.text()).slice(0, 500);
    } catch {
      detail = '';
    }
    return {
      text: '',
      failure: `模型调用失败（HTTP ${response.status}）：${detail}`,
      finishKind: 'error',
      reasoningChars: 0,
    };
  }
  if (!response.body) {
    return { text: '', failure: '模型返回空响应体', finishKind: 'error', reasoningChars: 0 };
  }

  let text = '';
  let reasoningChars = 0;
  let finishKind: string | null = null;
  let failure: string | null = null;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const consumeLine = (line: string): void => {
    const trimmed = line.trim();
    if (trimmed === '' || !trimmed.startsWith('data:')) return;
    const payload = trimmed.slice(5).trim();
    if (payload === '' || payload === '[DONE]') return;
    let chunk: Record<string, unknown>;
    try {
      chunk = JSON.parse(payload) as Record<string, unknown>;
    } catch {
      return;
    }
    const choices = Array.isArray(chunk.choices) ? chunk.choices : [];
    const first = choices[0] as Record<string, unknown> | undefined;
    if (!first) return;
    const delta = (first.delta ?? first.message) as Record<string, unknown> | undefined;
    if (delta && typeof delta === 'object') {
      if (typeof delta.content === 'string') text += delta.content;
      const reasoning = delta.reasoning_content ?? delta.reasoning;
      if (typeof reasoning === 'string') reasoningChars += reasoning.length;
    }
    if (first.finish_reason !== null && first.finish_reason !== undefined) {
      finishKind = String(first.finish_reason);
    }
    const error = chunk.error as Record<string, unknown> | undefined;
    if (error && typeof error.message === 'string') {
      failure = error.message;
      finishKind = 'error';
    }
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        consumeLine(buffer.slice(0, newline));
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf('\n');
      }
    }
    buffer += decoder.decode();
    if (buffer.trim() !== '') consumeLine(buffer);
  } catch (error) {
    if (signal.aborted) {
      return { text, failure: '模型调用被取消', finishKind: 'aborted', reasoningChars };
    }
    return { text, failure: `读取模型响应失败：${messageOf(error)}`, finishKind: 'error', reasoningChars };
  } finally {
    reader.releaseLock();
  }
  return { text, failure, finishKind, reasoningChars };
}

export interface NarrationOutcome {
  ok: boolean;
  text: string;
  error: string | null;
}

/**
 * Generate narration for one request. Config is re-read here on every call so
 * model/key/endpoint edits take effect without a restart (hot reload).
 */
export async function generateNarration(
  configFile: string,
  request: NarrationRequest,
  signal: AbortSignal,
): Promise<NarrationOutcome> {
  const loaded = loadConfig(configFile);
  if (!loaded.ok || !loaded.config) {
    return { ok: false, text: '', error: loaded.error };
  }
  const config = loaded.config;
  let target: ResolvedModel;
  try {
    target = resolveModel(config);
  } catch (error) {
    return { ok: false, text: '', error: messageOf(error) };
  }
  let maxTokens = config.maxTokens;
  for (let attempt = 0; ; attempt += 1) {
    const result = await runChatCompletion(target, request, maxTokens, signal);
    if (result.failure) return { ok: false, text: '', error: result.failure };
    if (result.finishKind === 'length' || result.finishKind === 'max_tokens') {
      const next = Math.min(MAX_MAX_TOKENS_CEILING, maxTokens * 2);
      if (attempt >= MAX_TRUNCATION_RETRIES || next <= maxTokens) {
        return {
          ok: false,
          text: '',
          error: `叙事文本达到最大输出上限（${maxTokens} tokens），仍被截断。请在配置中提高 maxTokens 后重试。`,
        };
      }
      maxTokens = next;
      continue;
    }
    const answer = result.text.trim();
    if (!answer) {
      const detail = result.finishKind ? `（finish=${result.finishKind}${result.reasoningChars > 0 ? `，含推理片段 ${result.reasoningChars} 字符` : ''}）` : '';
      return { ok: false, text: '', error: `模型返回空文本${detail}` };
    }
    return { ok: true, text: answer, error: null };
  }
}

const MAX_MAX_TOKENS_CEILING = 32768;
