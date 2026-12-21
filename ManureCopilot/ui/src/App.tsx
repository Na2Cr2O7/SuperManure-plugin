import { useState } from 'react';

interface Bootstrap {
  status: { elapsed: number; paused: boolean };
  settingsLinkUrl: string;
}

export default function App() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [elapsed, setElapsed] = useState<number | null>(null);

  async function openSettings(): Promise<void> {
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/copilot/bootstrap', { cache: 'no-store' });
      if (!response.ok) throw new Error(`bootstrap 失败（HTTP ${response.status}）`);
      const data = (await response.json()) as Bootstrap;
      if (typeof data.settingsLinkUrl !== 'string' || data.settingsLinkUrl === '') {
        throw new Error('服务端未返回设置页链接');
      }
      setElapsed(data.status?.elapsed ?? null);
      // The link carries a one-time token; never log or persist it.
      window.location.href = data.settingsLinkUrl;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
      setBusy(false);
    }
  }

  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', margin: '3rem auto', maxWidth: '40rem' }}>
      <h1>ManureCopilot</h1>
      <p>本地 AI Agent 宿主 · Stage 1（骨架 + 设置页跳转）</p>
      {elapsed !== null && <p>世界已推进 {elapsed} tick</p>}
      <button type="button" onClick={() => void openSettings()} disabled={busy}>
        {busy ? '正在打开…' : '打开设置页'}
      </button>
      {error !== '' && <p style={{ color: '#c00' }}>{error}</p>}
    </main>
  );
}
