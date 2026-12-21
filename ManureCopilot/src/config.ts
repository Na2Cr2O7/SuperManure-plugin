import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Copilot configuration, loaded from config.json and re-read before every
 * chat/narration request so edits take effect without a restart.
 *
 * Multiple providers are supported; each provider declares its own endpoint,
 * API key and model list. `active` selects which provider/model the Copilot
 * WebUI and narration use by default.
 *
 * Secrets (provider apiKey / serverToken) are never logged and are stripped by
 * publicConfig() before the configuration reaches any WebUI or HTTP route.
 */
export interface ModelEntry {
  id: string;
  label?: string;
  vision?: boolean;
}

export interface ProviderConfig {
  id: string;
  name: string;
  endpoint: string;
  apiKey: string;
  models: ModelEntry[];
}

export interface ModelSelection {
  provider: string;
  model: string;
}

export interface CopilotConfig {
  providers: ProviderConfig[];
  active: ModelSelection;
  maxTokens: number;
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

export interface ConfigPatch {
  provider?: string;
  model?: string;
  maxTokens?: number;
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

function parseModels(raw: unknown, providerLabel: string): { models?: ModelEntry[]; error?: string } {
  if (!Array.isArray(raw) || raw.length === 0) {
    return { error: `配置项 ${providerLabel}.models 必须是非空数组` };
  }
  const models: ModelEntry[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < raw.length; index += 1) {
    const item = raw[index];
    let idValue: unknown;
    let labelValue: unknown;
    let visionValue: unknown;
    if (typeof item === 'string') {
      idValue = item;
    } else if (item !== null && typeof item === 'object' && !Array.isArray(item)) {
      const record = item as Record<string, unknown>;
      idValue = record.id;
      labelValue = record.label;
      visionValue = record.vision;
    } else {
      return { error: `配置项 ${providerLabel}.models[${index}] 必须是模型 id 字符串或 { id, label?, vision? } 对象` };
    }
    if (!isNonEmptyString(idValue)) {
      return { error: `配置项 ${providerLabel}.models[${index}].id 必须是非空字符串` };
    }
    if (labelValue !== undefined && typeof labelValue !== 'string') {
      return { error: `配置项 ${providerLabel}.models[${index}].label 必须是字符串` };
    }
    if (visionValue !== undefined && typeof visionValue !== 'boolean') {
      return { error: `配置项 ${providerLabel}.models[${index}].vision 必须是布尔值` };
    }
    const id = idValue.trim();
    if (seen.has(id)) {
      return { error: `配置项 ${providerLabel}.models 中模型 id 重复：${id}` };
    }
    seen.add(id);
    const entry: ModelEntry = { id };
    if (typeof labelValue === 'string' && labelValue.trim() !== '') entry.label = labelValue.trim();
    if (typeof visionValue === 'boolean') entry.vision = visionValue;
    models.push(entry);
  }
  return { models };
}

function parseProvider(raw: unknown, index: number): { provider?: ProviderConfig; error?: string } {
  const label = `providers[${index}]`;
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: `配置项 ${label} 必须是对象` };
  }
  const data = raw as Record<string, unknown>;
  if (!isNonEmptyString(data.id)) {
    return { error: `配置项 ${label}.id 必须是非空字符串` };
  }
  const id = data.id.trim();
  if (/[\s/]/.test(id)) {
    return { error: `配置项 ${label}.id 不能包含空白或斜杠` };
  }
  if (!validHttpUrl(data.endpoint)) {
    return { error: `配置项 ${label}.endpoint 必须是合法的 http(s) chat completions URL` };
  }
  if (!isNonEmptyString(data.apiKey)) {
    return { error: `配置项 ${label}.apiKey 必须是非空字符串` };
  }
  if (data.name !== undefined && typeof data.name !== 'string') {
    return { error: `配置项 ${label}.name 必须是字符串` };
  }
  const parsedModels = parseModels(data.models, label);
  if (parsedModels.error !== undefined || parsedModels.models === undefined) {
    return { error: parsedModels.error ?? `配置项 ${label}.models 无效` };
  }
  const name = typeof data.name === 'string' && data.name.trim() !== '' ? data.name.trim() : id;
  return {
    provider: {
      id,
      name,
      endpoint: (data.endpoint as string).trim(),
      apiKey: (data.apiKey as string).trim(),
      models: parsedModels.models,
    },
  };
}

function validate(data: Record<string, unknown>): ConfigLoadResult {
  if (!Array.isArray(data.providers) || data.providers.length === 0) {
    return { ok: false, config: null, error: '配置项 providers 必须是非空数组' };
  }
  const providers: ProviderConfig[] = [];
  const providerIds = new Set<string>();
  for (let index = 0; index < data.providers.length; index += 1) {
    const parsed = parseProvider(data.providers[index], index);
    if (parsed.error !== undefined || parsed.provider === undefined) {
      return { ok: false, config: null, error: parsed.error ?? `配置项 providers[${index}] 无效` };
    }
    if (providerIds.has(parsed.provider.id)) {
      return { ok: false, config: null, error: `配置项 providers 中 id 重复：${parsed.provider.id}` };
    }
    providerIds.add(parsed.provider.id);
    providers.push(parsed.provider);
  }

  const rawActive = data.active;
  if (rawActive === null || typeof rawActive !== 'object' || Array.isArray(rawActive)) {
    return { ok: false, config: null, error: '配置项 active 必须是 { provider, model } 对象' };
  }
  const activeRecord = rawActive as Record<string, unknown>;
  if (!isNonEmptyString(activeRecord.provider)) {
    return { ok: false, config: null, error: '配置项 active.provider 必须是非空字符串' };
  }
  if (!isNonEmptyString(activeRecord.model)) {
    return { ok: false, config: null, error: '配置项 active.model 必须是非空字符串' };
  }
  const activeProviderId = activeRecord.provider.trim();
  const activeModelId = activeRecord.model.trim();
  const activeProvider = providers.find((provider) => provider.id === activeProviderId);
  if (!activeProvider) {
    return { ok: false, config: null, error: `配置项 active.provider 不存在：${activeProviderId}` };
  }
  if (!activeProvider.models.some((model) => model.id === activeModelId)) {
    return {
      ok: false,
      config: null,
      error: `配置项 active.model 不在提供商 ${activeProviderId} 的 models 中：${activeModelId}`,
    };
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
      providers,
      active: { provider: activeProviderId, model: activeModelId },
      maxTokens,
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

/** Read and validate config.json. Callers re-invoke before each request. */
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

function maskKey(key: string): string {
  return key.length <= 4 ? '****' : `****${key.slice(-4)}`;
}

/** Safe view: no secrets, only a masked key suffix for display purposes. */
export function publicConfig(config: CopilotConfig): Record<string, unknown> {
  return {
    active: { ...config.active },
    providers: config.providers.map((provider) => ({
      id: provider.id,
      name: provider.name,
      endpoint: provider.endpoint,
      models: provider.models.map((model) => ({ ...model })),
      apiKeyMasked: maskKey(provider.apiKey),
    })),
    maxTokens: config.maxTokens,
    host: config.host,
    port: config.port,
    settingsPort: config.settingsPort,
    externalMode: config.externalMode,
    maxBodyBytes: config.maxBodyBytes,
  };
}

function configToRecord(config: CopilotConfig): Record<string, unknown> {
  return {
    providers: config.providers,
    active: config.active,
    maxTokens: config.maxTokens,
    host: config.host,
    port: config.port,
    settingsPort: config.settingsPort,
    serverToken: config.serverToken,
    externalMode: config.externalMode,
    maxBodyBytes: config.maxBodyBytes,
  };
}

/**
 * Write selected provider/model and/or maxTokens back to config.json while
 * preserving every provider's apiKey and serverToken. Uses tmp + rename and
 * restrictive permissions.
 */
export function updateConfigFields(file: string, patch: ConfigPatch): ConfigLoadResult {
  const current = loadConfig(file);
  if (!current.ok || !current.config) return current;
  const currentConfig = current.config;
  const candidate = configToRecord(currentConfig);

  if (patch.provider !== undefined || patch.model !== undefined) {
    const providerId = (patch.provider ?? currentConfig.active.provider).trim();
    if (providerId === '') {
      return { ok: false, config: null, error: 'provider 必须是非空字符串' };
    }
    const provider = currentConfig.providers.find((item) => item.id === providerId);
    if (!provider) {
      return { ok: false, config: null, error: `提供商不存在：${providerId}` };
    }
    let modelId: string;
    if (patch.model !== undefined) {
      modelId = patch.model.trim();
      if (modelId === '') {
        return { ok: false, config: null, error: 'model 必须是非空字符串' };
      }
    } else if (provider.id === currentConfig.active.provider) {
      modelId = currentConfig.active.model;
    } else if (provider.models.some((model) => model.id === currentConfig.active.model)) {
      modelId = currentConfig.active.model;
    } else {
      modelId = provider.models[0]!.id;
    }
    if (!provider.models.some((model) => model.id === modelId)) {
      return {
        ok: false,
        config: null,
        error: `模型 ${modelId} 不在提供商 ${provider.id} 的 models 中`,
      };
    }
    candidate.active = { provider: provider.id, model: modelId };
  }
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
  const providerId = 'default';
  const modelId = seed.model ?? '';
  const config = validate({
    providers: [{
      id: providerId,
      name: '默认提供商',
      endpoint: seed.endpoint ?? '',
      apiKey: seed.apiKey ?? '',
      models: modelId === '' ? [] : [{ id: modelId }],
    }],
    active: { provider: providerId, model: modelId },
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
