import type {
  AdapterSettingsApplyResult,
  AdapterSettingsContribution,
  AdapterSettingsGroupDef,
} from '@supermanure/settings-server/types';
import { getSecret, setSecret } from './storage.js';

export const MODEL_CONFIG_KEY = 'model.v1';
export const DEFAULT_MAX_TOKENS = 1024;
export const MIN_MAX_TOKENS = 64;
export const MAX_MAX_TOKENS = 32768;
export const NOT_CONFIGURED_MESSAGE =
  '尚未配置叙事模型：请在设置页填写接口地址、API Key 与模型名';

export const ENDPOINT_FIELD = 'adapter.endpoint';
export const API_KEY_FIELD = 'adapter.apiKey';
export const MODEL_FIELD = 'adapter.model';
export const MAX_TOKENS_FIELD = 'adapter.maxTokens';

export interface ModelConfig {
  endpoint: string;
  apiKey: string;
  model: string;
  maxTokens: number;
}

export const ADAPTER_SCHEMA: readonly AdapterSettingsGroupDef[] = [
  {
    id: 'adapter.android.narration',
    title: '叙事模型（Android）',
    description: '用于时间线「生成叙事」按钮的 OpenAI 兼容 chat/completions 接口。API Key 仅以掩码显示。',
    fields: [
      {
        id: ENDPOINT_FIELD,
        label: '接口地址（完整 chat/completions URL）',
        type: 'string',
        maxLength: 200,
        wide: true,
        description: '例如 https://api.example.com/v1/chat/completions，必须是 http 或 https。',
      },
      {
        id: API_KEY_FIELD,
        label: 'API Key',
        type: 'string',
        wide: true,
        description: '留空可清空密钥；保存后仅回传掩码，不会覆盖已保存的密钥。',
      },
      {
        id: MODEL_FIELD,
        label: '模型名',
        type: 'string',
        description: '例如 Qwen/Qwen2.5-7B-Instruct。',
      },
      {
        id: MAX_TOKENS_FIELD,
        label: '最大生成 token',
        type: 'number',
        min: MIN_MAX_TOKENS,
        max: MAX_MAX_TOKENS,
        step: 1,
        integer: true,
        description: `范围 ${MIN_MAX_TOKENS}–${MAX_MAX_TOKENS}，默认 ${DEFAULT_MAX_TOKENS}；输出被截断时自动加倍重试。`,
      },
    ],
  },
];

export function defaultModelConfig(): ModelConfig {
  return { endpoint: '', apiKey: '', model: '', maxTokens: DEFAULT_MAX_TOKENS };
}

/** `****` + last 4 chars; keys of 4 chars or fewer are fully masked. */
export function maskApiKey(key: string): string {
  return key.length <= 4 ? '****' : `****${key.slice(-4)}`;
}

/** QuickJS-safe URL check (no URL global available in the headless engine). */
export function isValidEndpoint(value: unknown): value is string {
  if (typeof value !== 'string' || value.trim() === '') return false;
  return /^https?:\/\/[^/\s?#@]+(?:[/?#][^\s]*)?$/i.test(value.trim());
}

export function validMaxTokens(value: unknown): value is number {
  return typeof value === 'number'
    && Number.isInteger(value)
    && value >= MIN_MAX_TOKENS
    && value <= MAX_MAX_TOKENS;
}

export function loadModelConfig(): ModelConfig {
  const raw = getSecret(MODEL_CONFIG_KEY);
  if (!raw) return defaultModelConfig();
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return defaultModelConfig();
    }
    const data = parsed as Record<string, unknown>;
    return {
      endpoint: typeof data.endpoint === 'string' ? data.endpoint : '',
      apiKey: typeof data.apiKey === 'string' ? data.apiKey : '',
      model: typeof data.model === 'string' ? data.model : '',
      maxTokens: validMaxTokens(data.maxTokens) ? data.maxTokens : DEFAULT_MAX_TOKENS,
    };
  } catch {
    return defaultModelConfig();
  }
}

export function saveModelConfig(config: ModelConfig): void {
  setSecret(MODEL_CONFIG_KEY, JSON.stringify(config));
}

export function isModelConfigured(config: ModelConfig = loadModelConfig()): boolean {
  return config.endpoint.trim() !== ''
    && config.apiKey.trim() !== ''
    && config.model.trim() !== ''
    && isValidEndpoint(config.endpoint);
}

export function assertModelConfigured(config: ModelConfig = loadModelConfig()): ModelConfig {
  if (!isModelConfigured(config)) throw new Error(NOT_CONFIGURED_MESSAGE);
  return config;
}

export function adapterInfo(): Record<string, unknown> {
  const config = loadModelConfig();
  return {
    runtime: 'Android',
    endpoint: config.endpoint,
    model: config.model,
    apiKeyConfigured: config.apiKey.trim() !== '',
  };
}

function publicValues(config: ModelConfig): Record<string, unknown> {
  return {
    [ENDPOINT_FIELD]: config.endpoint,
    [API_KEY_FIELD]: config.apiKey === '' ? '' : maskApiKey(config.apiKey),
    [MODEL_FIELD]: config.model,
    [MAX_TOKENS_FIELD]: config.maxTokens,
  };
}

export interface SyncAdapterSettingsBackend {
  read(): AdapterSettingsContribution;
  apply(patch: Record<string, unknown>): AdapterSettingsApplyResult;
}

export const adapterSettings: SyncAdapterSettingsBackend = {
  read(): AdapterSettingsContribution {
    return {
      schema: ADAPTER_SCHEMA,
      values: publicValues(loadModelConfig()),
    };
  },

  apply(patch: Record<string, unknown>): AdapterSettingsApplyResult {
    const current = loadModelConfig();
    const next: ModelConfig = { ...current };
    const errors: AdapterSettingsApplyResult['errors'] = [];
    const applied: string[] = [];

    for (const [key, value] of Object.entries(patch)) {
      if (key === ENDPOINT_FIELD) {
        if (typeof value !== 'string' || value.trim() === '') {
          errors.push({ field: key, message: '必须是非空字符串' });
        } else if (!isValidEndpoint(value)) {
          errors.push({ field: key, message: '接口地址不是合法 URL，且必须使用 http 或 https' });
        } else {
          next.endpoint = value;
          applied.push(key);
        }
        continue;
      }
      if (key === MODEL_FIELD) {
        if (typeof value !== 'string' || value.trim() === '') {
          errors.push({ field: key, message: '必须是非空字符串' });
        } else {
          next.model = value;
          applied.push(key);
        }
        continue;
      }
      if (key === MAX_TOKENS_FIELD) {
        if (!validMaxTokens(value)) {
          errors.push({ field: key, message: `必须是 ${MIN_MAX_TOKENS}–${MAX_MAX_TOKENS} 的整数` });
        } else {
          next.maxTokens = value;
          applied.push(key);
        }
        continue;
      }
      if (key === API_KEY_FIELD) {
        if (typeof value !== 'string') {
          errors.push({ field: key, message: '必须是字符串' });
        } else if (value === '' || value !== maskApiKey(current.apiKey)) {
          // Empty string clears the key; the current mask is a no-op; any other value overrides.
          next.apiKey = value;
          applied.push(key);
        }
        continue;
      }
      errors.push({ field: key, message: '未知设置项' });
    }

    if (errors.length > 0) {
      return { ok: false, applied: [], errors, values: publicValues(current) };
    }
    if (applied.length > 0) {
      try {
        saveModelConfig(next);
      } catch (error) {
        return {
          ok: false,
          applied: [],
          errors: [{
            field: '*',
            message: `保存叙事模型配置失败：${error instanceof Error ? error.message : String(error)}`,
          }],
          values: publicValues(current),
        };
      }
    }
    return { ok: true, applied, errors: [], values: publicValues(next) };
  },
};
