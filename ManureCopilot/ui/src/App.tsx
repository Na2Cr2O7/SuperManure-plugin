import { useState } from 'react';
import {
  AssistantRuntimeProvider,
  SimpleImageAttachmentAdapter,
  useLocalRuntime,
} from '@assistant-ui/react';
import { copilotAdapter } from './lib/chat-adapter';
import { CopilotThread } from './components/CopilotThread';
import { ModelSelector } from './components/ModelSelector';
import './styles.css';

const attachmentAdapter = new SimpleImageAttachmentAdapter();

export default function App() {
  const runtime = useLocalRuntime(copilotAdapter, {
    adapters: { attachments: attachmentAdapter },
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function openSettings(): Promise<void> {
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/copilot/bootstrap', { cache: 'no-store' });
      if (!response.ok) throw new Error(`bootstrap 失败（HTTP ${response.status}）`);
      const data = (await response.json()) as { settingsLinkUrl?: string };
      if (typeof data.settingsLinkUrl !== 'string' || data.settingsLinkUrl === '') {
        throw new Error('服务端未返回设置页链接');
      }
      // The link carries a settings token; never log or persist it.
      window.location.href = data.settingsLinkUrl;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
      setBusy(false);
    }
  }

  return (
    <div className="app">
      <header className="app-header">
        <div>
          <h1>ManureCopilot</h1>
          <p>本地 AI Agent · 仅操作模拟世界</p>
        </div>
        <div className="app-actions">
          <ModelSelector />
          <button type="button" className="header-button" onClick={() => void openSettings()} disabled={busy}>
            {busy ? '正在打开…' : '打开设置页'}
          </button>
        </div>
      </header>
      {error !== '' && <div className="app-error">{error}</div>}
      <AssistantRuntimeProvider runtime={runtime}>
        <CopilotThread />
      </AssistantRuntimeProvider>
    </div>
  );
}
