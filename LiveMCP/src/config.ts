import fs from 'node:fs';
import path from 'node:path';

/**
 * Narration model configuration, loaded from a JSON file and re-read before
 * every narration request so edits take effect without restarting the server.
 *
 * The API key is never logged and is stripped by `publicConfig()` before the
 * configuration is exposed through any tool, resource, or settings API.
 */
export interface NarrationConfig {
  apiKey: string;
  model: string;
  endpoint: string;
  maxTokens: number;
}

export const DEFAULT_CONFIG_FILE = 'config.json';
export const DEFAULT_MAX_TOKENS = 1024;
export const MIN_MAX_TOKENS = 64;
export const MAX_MAX_TOKENS = 32768;

export function defaultConfigPath(): string {
  const env = process.env.SUPERMANURE_CONFIG;
  if (typeof env === 'string' && env.trim() !== '') return env;
  return path.resolve(process.cwd(), DEFAULT_CONFIG_FILE);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function validMaxTokens(value: unknown): value is number {
  return typeof value === 'number'
    && Number.isInteger(value)
    && value >= MIN_MAX_TOKENS
    && value <= MAX_MAX_TOKENS;
}

export interface ConfigLoadResult {
  ok: boolean;
  config: NarrationConfig | null;
  error: string | null;
}

/**
 * Read and validate the JSON config from disk. Callers should invoke this at
 * the start of each narration so model/key/endpoint edits are picked up live.
 */
export function loadConfig(file: string): ConfigLoadResult {
  let raw: unknown;
  try {
    const text = fs.readFileSync(file, 'utf8');
    raw = JSON.parse(text) as unknown;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, config: null, error: `配置文件读取或解析失败：${message}` };
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, config: null, error: '配置文件必须是 JSON 对象' };
  }
  const data = raw as Record<string, unknown>;
  if (!isNonEmptyString(data.apiKey)) {
    return { ok: false, config: null, error: '配置项 apiKey 必须是非空字符串' };
  }
  if (!isNonEmptyString(data.model)) {
    return { ok: false, config: null, error: '配置项 model 必须是非空字符串' };
  }
  if (!isNonEmptyString(data.endpoint)) {
    return { ok: false, config: null, error: '配置项 endpoint 必须是非空字符串' };
  }
  let endpointUrl: URL;
  try {
    endpointUrl = new URL(data.endpoint);
  } catch {
    return { ok: false, config: null, error: '配置项 endpoint 不是合法 URL' };
  }
  if (endpointUrl.protocol !== 'http:' && endpointUrl.protocol !== 'https:') {
    return { ok: false, config: null, error: '配置项 endpoint 必须使用 http 或 https' };
  }
  const maxTokens = data.maxTokens === undefined ? DEFAULT_MAX_TOKENS : data.maxTokens;
  if (!validMaxTokens(maxTokens)) {
    return {
      ok: false,
      config: null,
      error: `配置项 maxTokens 必须是 ${MIN_MAX_TOKENS}–${MAX_MAX_TOKENS} 的整数`,
    };
  }
  return {
    ok: true,
    config: {
      apiKey: data.apiKey,
      model: data.model,
      endpoint: data.endpoint,
      maxTokens,
    },
    error: null,
  };
}

/** Config view safe to expose: the API key is replaced with a masked suffix. */
export function publicConfig(config: NarrationConfig): Record<string, unknown> {
  const key = config.apiKey;
  const masked = key.length <= 4 ? '****' : `****${key.slice(-4)}`;
  return {
    model: config.model,
    endpoint: config.endpoint,
    maxTokens: config.maxTokens,
    apiKeyMasked: masked,
  };
}

/**
 * Write only the non-secret, user-editable fields back to the JSON config,
 * preserving the existing apiKey. Used by the adapter settings backend.
 */
export function updateConfigFields(
  file: string,
  patch: { model?: string; endpoint?: string; maxTokens?: number },
): ConfigLoadResult {
  const current = loadConfig(file);
  if (!current.ok || !current.config) return current;
  const next: NarrationConfig = { ...current.config };
  if (patch.model !== undefined) {
    if (!isNonEmptyString(patch.model)) {
      return { ok: false, config: null, error: 'model 必须是非空字符串' };
    }
    next.model = patch.model;
  }
  if (patch.endpoint !== undefined) {
    if (!isNonEmptyString(patch.endpoint)) {
      return { ok: false, config: null, error: 'endpoint 必须是非空字符串' };
    }
    let url: URL;
    try {
      url = new URL(patch.endpoint);
    } catch {
      return { ok: false, config: null, error: 'endpoint 不是合法 URL' };
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return { ok: false, config: null, error: 'endpoint 必须使用 http 或 https' };
    }
    next.endpoint = patch.endpoint;
  }
  if (patch.maxTokens !== undefined) {
    if (!validMaxTokens(patch.maxTokens)) {
      return {
        ok: false,
        config: null,
        error: `maxTokens 必须是 ${MIN_MAX_TOKENS}–${MAX_MAX_TOKENS} 的整数`,
      };
    }
    next.maxTokens = patch.maxTokens;
  }
  try {
    const temporary = `${file}.tmp`;
    fs.writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(temporary, file);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, config: null, error: `写入配置失败：${message}` };
  }
  return { ok: true, config: next, error: null };
}
