import type { CopilotConfig, ModelEntry, ModelSelection, ProviderConfig } from './config.js';

export interface ModelInfo {
  id: string;
  label?: string;
  vision?: boolean;
}

export interface ProviderModels {
  id: string;
  name: string;
  models: ModelInfo[];
}

export interface ResolvedModel {
  providerId: string;
  providerName: string;
  model: string;
  endpoint: string;
  apiKey: string;
  maxTokens: number;
  vision?: boolean;
}

/** Return every configured provider with its configured models (no secrets). */
export function listModels(config: CopilotConfig): ProviderModels[] {
  return config.providers.map((provider) => ({
    id: provider.id,
    name: provider.name,
    models: provider.models.map((model) => ({
      id: model.id,
      ...(model.label !== undefined ? { label: model.label } : {}),
      ...(model.vision !== undefined ? { vision: model.vision } : {}),
    })),
  }));
}

export function getSelected(config: CopilotConfig): ModelSelection {
  return { provider: config.active.provider, model: config.active.model };
}

function targetFrom(provider: ProviderConfig, model: ModelEntry, maxTokens: number): ResolvedModel {
  return {
    providerId: provider.id,
    providerName: provider.name,
    model: model.id,
    endpoint: provider.endpoint,
    apiKey: provider.apiKey,
    maxTokens,
    ...(model.vision !== undefined ? { vision: model.vision } : {}),
  };
}

/**
 * Resolve a model reference to its provider credentials:
 * - undefined/empty → config.active
 * - "providerId/modelId" → explicit provider
 * - "modelId" → the unique provider that declares it (ambiguous names error)
 */
export function resolveModel(config: CopilotConfig, ref?: string): ResolvedModel {
  const trimmed = typeof ref === 'string' ? ref.trim() : '';
  if (trimmed === '') {
    const provider = config.providers.find((item) => item.id === config.active.provider);
    if (!provider) throw new Error(`提供商不存在：${config.active.provider}`);
    const model = provider.models.find((item) => item.id === config.active.model);
    if (!model) throw new Error(`不可用模型：${config.active.provider}/${config.active.model}`);
    return targetFrom(provider, model, config.maxTokens);
  }

  const slash = trimmed.indexOf('/');
  if (slash > 0 && slash < trimmed.length - 1) {
    const providerId = trimmed.slice(0, slash);
    const modelId = trimmed.slice(slash + 1);
    const provider = config.providers.find((item) => item.id === providerId);
    if (!provider) throw new Error(`提供商不存在：${providerId}`);
    const model = provider.models.find((item) => item.id === modelId);
    if (!model) throw new Error(`不可用模型：${trimmed}`);
    return targetFrom(provider, model, config.maxTokens);
  }

  const matches: Array<{ provider: ProviderConfig; model: ModelEntry }> = [];
  for (const provider of config.providers) {
    for (const model of provider.models) {
      if (model.id === trimmed) matches.push({ provider, model });
    }
  }
  if (matches.length === 0) throw new Error(`不可用模型：${trimmed}`);
  if (matches.length > 1) {
    const names = matches.map(({ provider, model }) => `${provider.id}/${model.id}`).join('、');
    throw new Error(`模型名不唯一，请使用 提供商/模型 形式：${names}`);
  }
  const match = matches[0]!;
  return targetFrom(match.provider, match.model, config.maxTokens);
}
