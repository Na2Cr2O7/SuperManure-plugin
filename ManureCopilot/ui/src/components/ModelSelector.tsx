import { useEffect, useState } from 'react';

interface ModelInfo {
  id: string;
}

interface ModelsResponse {
  models: ModelInfo[];
  selected: string;
  error?: string;
}

export function ModelSelector() {
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [selected, setSelected] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/models', { cache: 'no-store' })
      .then((response) => response.json() as Promise<ModelsResponse>)
      .then((data) => {
        if (cancelled) return;
        setModels(data.models ?? []);
        setSelected(data.selected ?? '');
        if (data.error) setError(data.error);
      })
      .catch((caught: unknown) => {
        if (!cancelled) setError(caught instanceof Error ? caught.message : String(caught));
      });
    return () => { cancelled = true; };
  }, []);

  async function change(next: string): Promise<void> {
    setSaving(true);
    setError('');
    try {
      const response = await fetch('/api/config', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: next }),
      });
      const data = (await response.json()) as { ok?: boolean; error?: string };
      if (!response.ok || !data.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
      setSelected(next);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setSaving(false);
    }
  }

  return (
    <label className="model-selector">
      模型
      <select
        value={selected}
        disabled={saving}
        onChange={(event) => void change(event.target.value)}
      >
        {(models.length === 0 ? [{ id: selected }] : models).map((model) => (
          <option key={model.id} value={model.id}>{model.id || '无可用模型'}</option>
        ))}
        {models.length > 0 && selected !== '' && !models.some((m) => m.id === selected) && (
          <option value={selected}>{selected}（当前）</option>
        )}
      </select>
      {error !== '' && <span className="model-error" title={error}>模型列表异常</span>}
    </label>
  );
}
