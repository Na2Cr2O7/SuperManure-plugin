import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Copilot configuration, loaded from config.json and re-read before every
 * narration request so edits take effect without a restart.
 *
 * Secrets (apiKey / serverToken) are never logged and are stripped by
 * publicConfig() before the configuration reaches any WebUI or HTTP route.
 */
export interface CopilotConfig {
  endpoint: string;
  apiKey: string;
  model: string;
  maxTokens: number;
  modelsEndpoint: string;
  host: string;
  port: number;
  settingsPort: number;
  serverToken: string;
  externalMode: 'agent' | 'readonly' | 'off';
  maxBodyBytes: number;
}

export interface ConfigLoadResult {
  ok: boolean;
  config: CopilotConfig | null;
  error: string | null;
}

export const DEFAULT_MAX_TOKENS = 1024;
export const MIN_MAX_TOKENS = 64;
export const MAX_MAX_TOKENS = 32768;
export const DEFAULT_MAX_BODY_BYTES = 20 * 1024 * 1024;
export const DEFAULT_CONFIG_FILE = 'config.json';
const VALID_EXTERNAL_MODES = new Set(['agent', 'readonly', 'off']);

export function defaultConfigPath(): string {
  const env = process.env.SUPERMANURE_COPILOT_CONFIG;
  if (typeof env === 'string' && env.trim() !== '') return env;
  // Resolve against the package root (dist/index.js -> ..), not process.cwd(),
  // so `node ManureCopilot/dist/index.js` works from any directory.
  const here = path.dirname(fileURLToPath(import.meta.url));
  const packageRoot = path.resolve(here, '..');
  const candidate = path.join(packageRoot, DEFAULT_CONFIG_FILE);
  if (fs.existsSync(candidate) || fs.existsSync(path.join(packageRoot, 'config.example.json'))) {
    return candidate;
  }
  return path.resolve(process.cwd(), DEFAULT_CONFIG_FILE);
}

/** Create config.json from config.example.json on first run (never overwrites). */
export function ensureConfigTemplate(file: string): boolean {
  if (fs.existsSync(file)) return false;
  const example = path.join(path.dirname(file), 'config.example.json');
  const template: Record<string, unknown> = fs.existsSync(example)
    ? JSON.parse(fs.readFileSync(example, 'utf8')) as Record<string, unknown>
    : {};
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(template, null, 2)}\n`, {
    encoding: 'utf8',
    flag: 'wx',
    mode: 0o600,
  });
  return true;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function optionalString(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback;
}

function validMaxTokens(value: unknown): value is number {
  return typeof value === 'number'
    && Number.isInteger(value)
    && value >= MIN_MAX_TOKENS
    && value <= MAX_MAX_TOKENS;
}

function validPort(value: unknown, fallback: number): number {
  if (value === undefined) return fallback;
  return typeof value === 'number'
    && Number.isInteger(value)
    && value >= 0
    && value <= 65535
    ? value
    : fallback;
}

function validHttpUrl(value: unknown): boolean {
  if (!isNonEmptyString(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function validate(data: Record<string, unknown>): ConfigLoadResult {
  if (!isNonEmptyString(data.apiKey)) {
    return { ok: false, config: null, error: '配置项 apiKey 必须是非空字符串' };
  }
  if (!isNonEmptyString(data.model)) {
    return { ok: false, config: null, error: '配置项 model 必须是非空字符串' };
  }
  if (!validHttpUrl(data.endpoint)) {
    return { ok: false, config: null, error: '配置项 endpoint 必须是合法的 http(s) chat completions URL' };
  }
  if (data.modelsEndpoint !== undefined && data.modelsEndpoint !== ''
    && !validHttpUrl(data.modelsEndpoint)) {
    return { ok: false, config: null, error: '配置项 modelsEndpoint 必须是合法的 http(s) URL 或空字符串' };
  }
  const maxTokens = data.maxTokens === undefined ? DEFAULT_MAX_TOKENS : data.maxTokens;
  if (!validMaxTokens(maxTokens)) {
    return {
      ok: false,
      config: null,
      error: `配置项 maxTokens 必须是 ${MIN_MAX_TOKENS}–${MAX_MAX_TOKENS} 的整数`,
    };
  }
  const externalMode = data.externalMode === undefined ? 'agent' : data.externalMode;
  if (typeof externalMode !== 'string' || !VALID_EXTERNAL_MODES.has(externalMode)) {
    return {
      ok: false,
      config: null,
      error: '配置项 externalMode 必须是 agent / readonly / off',
    };
  }
  const maxBodyBytes = data.maxBodyBytes === undefined ? DEFAULT_MAX_BODY_BYTES : data.maxBodyBytes;
  if (typeof maxBodyBytes !== 'number' || !Number.isInteger(maxBodyBytes) || maxBodyBytes <= 0) {
    return { ok: false, config: null, error: '配置项 maxBodyBytes 必须是正整数' };
  }
  return {
    ok: true,
    config: {
      endpoint: data.endpoint as string,
      apiKey: data.apiKey,
      model: data.model,
      maxTokens,
      modelsEndpoint: optionalString(data.modelsEndpoint, ''),
      host: optionalString(data.host, '127.0.0.1'),
      port: validPort(data.port, 38500),
      settingsPort: validPort(data.settingsPort, 38471),
      serverToken: optionalString(data.serverToken, ''),
      externalMode: externalMode as CopilotConfig['externalMode'],
      maxBodyBytes,
    },
    error: null,
  };
}

/** Read and validate config.json. Callers re-invoke before each narration. */
export function loadConfig(file: string): ConfigLoadResult {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, config: null, error: `配置文件读取或解析失败：${message}` };
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, config: null, error: '配置文件必须是 JSON 对象' };
  }
  return validate(raw as Record<string, unknown>);
}

/** Safe view: no secrets, only a masked key suffix for display purposes. */
export function publicConfig(config: CopilotConfig): Record<string, unknown> {
  const key = config.apiKey;
  const masked = key.length <= 4 ? '****' : `****${key.slice(-4)}`;
  return {
    model: config.model,
    endpoint: config.endpoint,
    modelsEndpoint: config.modelsEndpoint,
    maxTokens: config.maxTokens,
    host: config.host,
    port: config.port,
    settingsPort: config.settingsPort,
    externalMode: config.externalMode,
    maxBodyBytes: config.maxBodyBytes,
    apiKeyMasked: masked,
  };
}

/**
 * Write only non-secret, UI-editable fields back to config.json, preserving
 * apiKey and serverToken. Uses tmp + rename and restrictive permissions.
 */
export function updateConfigFields(
  file: string,
  patch: { model?: string; endpoint?: string; maxTokens?: number },
): ConfigLoadResult {
  const current = loadConfig(file);
  if (!current.ok || !current.config) return current;
  const candidate: Record<string, unknown> = { ...current.config };
  if (patch.model !== undefined) candidate.model = patch.model;
  if (patch.endpoint !== undefined) candidate.endpoint = patch.endpoint;
  if (patch.maxTokens !== undefined) candidate.maxTokens = patch.maxTokens;
  const next = validate(candidate);
  if (!next.ok || !next.config) return next;
  try {
    const temporary = `${file}.tmp`;
    fs.writeFileSync(temporary, `${JSON.stringify(next.config, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    fs.renameSync(temporary, file);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, config: null, error: `写入配置失败：${message}` };
  }
  return next;
}

/** Create a config file from CLI seed values only when none exists yet. */
export function seedConfig(
  file: string,
  seed: { endpoint?: string; apiKey?: string; model?: string; maxTokens?: number },
): void {
  if (fs.existsSync(file)) return;
  const config = validate({
    endpoint: seed.endpoint ?? '',
    apiKey: seed.apiKey ?? '',
    model: seed.model ?? '',
    maxTokens: seed.maxTokens ?? DEFAULT_MAX_TOKENS,
  });
  if (!config.ok || !config.config) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(config.config, null, 2)}\n`, {
    encoding: 'utf8',
    flag: 'wx',
    mode: 0o600,
  });
}
