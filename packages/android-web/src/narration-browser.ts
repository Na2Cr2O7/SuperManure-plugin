import { assertModelConfigured, MAX_MAX_TOKENS, type ModelConfig } from './adapter-settings.js';
import type { NarrationJob, Runtime } from './runtime.js';
import { hostLog } from './storage.js';

const MAX_TRUNCATION_RETRIES = 3;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function requestChatCompletion(
  config: ModelConfig,
  job: NarrationJob,
  nativeFetch: typeof fetch,
): Promise<string> {
  let maxTokens = Math.max(64, Math.min(MAX_MAX_TOKENS, job.maxTokens));
  for (let attempt = 0; attempt <= MAX_TRUNCATION_RETRIES; attempt += 1) {
    const response = await nativeFetch(config.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model: config.model,
        messages: [
          { role: 'system', content: job.systemPrompt },
          { role: 'user', content: job.userPrompt },
        ],
        max_tokens: maxTokens,
        stream: false,
      }),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new Error(`叙事接口返回 ${response.status}${detail ? `：${detail.slice(0, 300)}` : ''}`);
    }
    const payload = await response.json() as {
      choices?: Array<{ finish_reason?: string; message?: { content?: string } }>;
      error?: { message?: string };
    };
    const choice = payload.choices?.[0];
    const text = choice?.message?.content;
    if (payload.error?.message) throw new Error(payload.error.message);
    if (typeof text !== 'string' || text.trim() === '') {
      throw new Error('叙事接口未返回文本');
    }
    if (choice?.finish_reason === 'length' && attempt < MAX_TRUNCATION_RETRIES) {
      maxTokens = Math.min(MAX_MAX_TOKENS, maxTokens * 2);
      continue;
    }
    if (choice?.finish_reason === 'length') throw new Error('输出被截断');
    return text;
  }
  throw new Error('输出被截断');
}

/** Stage 1 browser narration pump. Stage 2 replaces this with Kotlin NarrationClient. */
export function createBrowserNarrationHandler(
  runtime: Runtime,
  nativeFetch: typeof fetch,
): () => void {
  let busy = false;
  return () => {
    if (busy) return;
    busy = true;
    void (async () => {
      try {
        while (true) {
          const job = runtime.takeNarrationJob();
          if (!job) break;
          try {
            const config = assertModelConfigured();
            const text = await requestChatCompletion(config, job, nativeFetch);
            runtime.completeNarration(job.eventId, text);
          } catch (error) {
            const message = errorMessage(error);
            runtime.failNarration(job.eventId, message);
            hostLog('warn', `[supermanure] 叙事失败：${message}`);
          }
        }
      } finally {
        busy = false;
      }
    })();
  };
}
