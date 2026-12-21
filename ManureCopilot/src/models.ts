import type { CopilotConfig } from './config.js';

export interface ModelInfo {
  id: string;
}

export const MODELS_CACHE_MS = 60_000;

interface CacheEntry {
  key: string;
  at: number;
  models: ModelInfo[];
}

let cache: CacheEntry | null = null;

export function clearModelsCache(): void {
  cache = null;
}

/** Derive /models from the chat completions endpoint unless overridden. */
export function deriveModelsEndpoint(config: CopilotConfig): string {
  if (config.modelsEndpoint.trim() !== '') return config.modelsEndpoint.trim();
  return `${config.endpoint.replace(/\/chat\/completions\/?$/, '').replace(/\/+$/, '')}/models`;
}

export async function listModels(config: CopilotConfig): Promise<ModelInfo[]> {
  const endpoint = deriveModelsEndpoint(config);
  const key = `${config.endpoint}|${endpoint}`;
  if (cache && cache.key === key && Date.now() - cache.at < MODELS_CACHE_MS) {
    return cache.models;
  }
  const response = await fetch(endpoint, {
    method: 'GET',
    headers: { Authorization: `Bearer ${config.apiKey}` },
  });
  if (!response.ok) {
    throw new Error(`模型列表请求失败（HTTP ${response.status}）`);
  }
  const payload = await response.json() as unknown;
  const raw = Array.isArray(payload)
    ? payload
    : payload !== null && typeof payload === 'object' && Array.isArray((payload as { data?: unknown }).data)
      ? (payload as { data: unknown[] }).data
      : [];
  const models: ModelInfo[] = [];
  for (const item of raw) {
    const id = typeof item === 'string'
      ? item
      : item !== null && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string'
        ? (item as { id: string }).id
        : '';
    if (id !== '' && !models.some((model) => model.id === id)) models.push({ id });
  }
  cache = { key, at: Date.now(), models };
  return models;
}

export function getSelectedModel(config: CopilotConfig): string {
  return config.model;
}
