import { useEffect, useState } from 'react';

interface ModelInfo {
  id: string;
  label?: string;
  vision?: boolean;
}

interface ProviderModels {
  id: string;
  name: string;
  models: ModelInfo[];
}

interface ModelSelection {
  provider: string;
  model: string;
}

interface ModelsResponse {
  providers: ProviderModels[];
  selected: ModelSelection | null;
  error?: string;
}

function selectionKey(selection: ModelSelection): string {
  return selection.provider !== '' && selection.model !== ''
    ? `${selection.provider}/${selection.model}`
    : '';
}

export function ModelSelector() {
  const [providers, setProviders] = useState<ProviderModels[]>([]);
  const [selected, setSelected] = useState<ModelSelection>({ provider: '', model: '' });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/models', { cache: 'no-store' })
      .then((response) => response.json() as Promise<ModelsResponse>)
      .then((data) => {
        if (cancelled) return;
        setProviders(Array.isArray(data.providers) ? data.providers : []);
        if (data.selected && typeof data.selected.provider === 'string' && typeof data.selected.model === 'string') {
          setSelected(data.selected);
        }
        if (data.error) setError(data.error);
      })
      .catch((caught: unknown) => {
        if (!cancelled) setError(caught instanceof Error ? caught.message : String(caught));
      });
    return () => { cancelled = true; };
  }, []);

  async function change(nextKey: string): Promise<void> {
    const slash = nextKey.indexOf('/');
    if (slash <= 0 || slash >= nextKey.length - 1) return;
    const provider = nextKey.slice(0, slash);
    const model = nextKey.slice(slash + 1);
    setSaving(true);
    setError('');
    try {
      const response = await fetch('/api/config', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider, model }),
      });
      const data = (await response.json()) as { ok?: boolean; error?: string; active?: ModelSelection };
      if (!response.ok || !data.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
      setSelected(data.active ?? { provider, model });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setSaving(false);
    }
  }

  const selectedKey = selectionKey(selected);
  const known = providers.some(
    (provider) => provider.id === selected.provider
      && provider.models.some((model) => model.id === selected.model),
  );

  return (
    <label className="model-selector">
      模型
      <select
        value={selectedKey}
        disabled={saving}
        onChange={(event) => void change(event.target.value)}
      >
        {providers.length === 0 && <option value="">无可用模型</option>}
        {providers.map((provider) => (
          <optgroup key={provider.id} label={provider.name}>
            {provider.models.map((model) => (
              <option key={`${provider.id}/${model.id}`} value={`${provider.id}/${model.id}`}>
                {model.label ? `${model.label} (${model.id})` : model.id}
                {model.vision ? ' · 视觉' : ''}
              </option>
            ))}
          </optgroup>
        ))}
        {selectedKey !== '' && !known && (
          <option value={selectedKey}>{selected.model}（当前）</option>
        )}
      </select>
      {error !== '' && <span className="model-error" title={error}>模型列表异常</span>}
    </label>
  );
}
