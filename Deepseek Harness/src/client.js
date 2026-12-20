window.__ModuleLoader__.load({
  id: '@local/supermanure',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const NS = 'supermanure';

    const en = {
      nav: 'Super Fertilizer Plugin',
      title: 'Super Fertilizer Plugin settings',
      body: '超级肥料插件 (Super Fertilizer Plugin; SuperManure) is configured on an independent local web page. It runs only while DSH is running and uses one body shared by this profile. The page lets you choose the narration model, edit the narration system prompt, generate narration on demand from timeline events, and use the Creative tab for editing body and digestive contents.',
      open: 'Open Super Fertilizer Plugin settings',
      fallbackLink: 'If the link does not open, run /supermanure-settings in any session to get a direct link. The link contains a local access token — keep it private.',
      fallbackCommand: 'Run /supermanure-settings in any session to get the settings link; this DSH surface does not expose an HTTP link. The returned link contains a local access token — keep it private.',
      copy: 'Copy command',
      copied: 'Copied',
      close: 'Close',
      commandResultTitle: 'Super Fertilizer Plugin command result',
      commandFailed: 'Command failed',
      commandDone: 'Done',
    };
    const zh = {
      nav: '超级肥料插件',
      title: '超级肥料插件设置',
      body: '超级肥料插件（SuperManure）的消化道模拟参数位于独立的本地设置页面。模拟只在 DSH 运行时推进，并且整个档案共享同一个身体。设置页可以选择叙事模型、编辑叙事 system 提示词，在时间线中按需生成叙事，并在“创造”标签页直接编辑身体与消化道内容。',
      open: '打开超级肥料插件设置',
      fallbackLink: '如果链接无法打开，请在任意会话中运行 /supermanure-settings 获取直接链接。链接包含本机访问令牌，请勿分享给不可信的人。',
      fallbackCommand: '请在任意会话中运行 /supermanure-settings 获取设置页面链接；当前 DSH 界面无法直接打开 HTTP 链接。链接包含本机访问令牌，请勿分享给不可信的人。',
      copy: '复制命令',
      copied: '已复制',
      close: '关闭',
      commandResultTitle: '超级肥料插件命令结果',
      commandFailed: '命令失败',
      commandDone: '完成',
    };
    const dicts = { en, zh, ja: en, es: en, fr: en, de: en, ru: en, pt: en };

    // A blank DSH session hides its chat view (and therefore command cards)
    // until the first model turn exists. Host commands still execute; this
    // store lets the client show their result in that case.
    const feedback = { value: null, listeners: new Set() };
    function publishFeedback(value) {
      feedback.value = value;
      for (const listener of feedback.listeners) listener();
    }

    function renderTextWithLinks(text) {
      const parts = [];
      const urlPattern = /https?:\/\/[^\s]+/g;
      let lastIndex = 0;
      let match;
      let key = 0;
      while ((match = urlPattern.exec(text)) !== null) {
        if (match.index > lastIndex) parts.push(text.slice(lastIndex, match.index));
        parts.push(h('a', {
          key: `url-${key += 1}`,
          href: match[0],
          target: '_blank',
          rel: 'noreferrer',
          style: { color: 'var(--dsh-m3-primary)', wordBreak: 'break-all' },
        }, match[0]));
        lastIndex = match.index + match[0].length;
      }
      if (lastIndex < text.length) parts.push(text.slice(lastIndex));
      return parts;
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, dicts), 'supermanure locale');

        ctx.effect(() => ctx.on('command/executed', (sessionId, name, result) => {
          if (typeof name !== 'string' || !name.startsWith('supermanure')) return;
          let snapshot;
          try {
            const sessions = ctx.get('sessions');
            snapshot = sessions?.binding?.(sessionId)?.session?.getSnapshot?.();
          } catch {
            snapshot = undefined;
          }
          const chatHidden = snapshot === undefined
            || (snapshot.blank === true
              && snapshot.promptAttempted !== true
              && snapshot.running !== true);
          if (!chatHidden) return;
          publishFeedback({
            id: `${Date.now()}:${Math.random()}`,
            name,
            kind: result?.kind === 'error' ? 'error' : 'success',
            text: typeof result?.text === 'string'
              ? result.text
              : (result?.text == null ? '' : String(result.text)),
          });
        }), 'supermanure command feedback');

        function SuperManureSection() {
          const [, force] = React.useState(0);
          const [copied, setCopied] = React.useState(false);
          React.useEffect(
            () => ctx.locale.subscribe(() => force((value) => value + 1)),
            [],
          );
          const t = ctx.locale.bind(NS);
          const http = typeof window !== 'undefined'
            && (window.location.protocol === 'http:' || window.location.protocol === 'https:');
          const href = http
            ? new URL('/plugins/supermanure/settings', window.location.href).href
            : null;
          const canCopy = typeof navigator !== 'undefined'
            && navigator.clipboard
            && typeof navigator.clipboard.writeText === 'function';
          const copyCommand = () => {
            if (!canCopy) return;
            navigator.clipboard.writeText('/supermanure-settings').then(
              () => setCopied(true),
              () => setCopied(false),
            );
          };
          const children = [
            h('h3', {
              key: 'title',
              style: { margin: 0, fontSize: 18, fontWeight: 650 },
            }, t('title')),
            h('p', {
              key: 'body',
              style: { margin: 0, color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.6 },
            }, t('body')),
          ];
          if (href) {
            children.push(h('a', {
              key: 'link',
              href,
              target: '_blank',
              rel: 'noreferrer',
              style: {
                alignSelf: 'flex-start',
                display: 'inline-flex',
                alignItems: 'center',
                padding: '8px 14px',
                borderRadius: 8,
                background: 'var(--dsw-alias-button-primary-fill)',
                color: 'var(--dsw-alias-label-on-color)',
                textDecoration: 'none',
                fontWeight: 560,
              },
            }, t('open')));
            children.push(h('p', {
              key: 'fallback',
              style: {
                margin: 0,
                color: 'var(--dsw-alias-label-tertiary)',
                fontSize: 12,
                lineHeight: 1.5,
              },
            }, t('fallbackLink')));
          } else {
            const commandRow = h('div', {
              key: 'command',
              style: { display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
            },
              h('code', {
                style: {
                  padding: '6px 10px',
                  borderRadius: 6,
                  background: 'var(--dsw-alias-bg-layer-2)',
                  color: 'var(--dsw-alias-label-primary)',
                },
              }, '/supermanure-settings'),
              canCopy
                ? h('button', {
                  type: 'button',
                  onClick: copyCommand,
                  style: {
                    border: '1px solid var(--dsw-alias-border-l1)',
                    borderRadius: 8,
                    background: 'var(--dsw-alias-button-tool-bar-fill)',
                    color: 'var(--dsw-alias-label-primary)',
                    padding: '6px 10px',
                    cursor: 'pointer',
                  },
                }, copied ? t('copied') : t('copy'))
                : null,
            );
            children.push(commandRow);
            children.push(h('p', {
              key: 'fallback',
              style: {
                margin: 0,
                color: 'var(--dsw-alias-label-tertiary)',
                fontSize: 12,
                lineHeight: 1.5,
              },
            }, t('fallbackCommand')));
          }
          return h('div', {
            style: {
              display: 'flex',
              flexDirection: 'column',
              gap: 14,
              padding: '4px 0',
              maxWidth: 680,
              color: 'var(--dsw-alias-label-primary)',
            },
          }, children);
        }

        function CommandFeedback() {
          const [current, setCurrent] = React.useState(feedback.value);
          const [, force] = React.useState(0);
          React.useEffect(() => {
            const update = () => setCurrent(feedback.value);
            feedback.listeners.add(update);
            update();
            return () => feedback.listeners.delete(update);
          }, []);
          React.useEffect(
            () => ctx.locale.subscribe(() => force((value) => value + 1)),
            [],
          );
          React.useEffect(() => {
            if (!current) return undefined;
            const timer = setTimeout(() => {
              if (feedback.value && feedback.value.id === current.id) publishFeedback(null);
            }, 20000);
            return () => clearTimeout(timer);
          }, [current?.id]);
          if (!current) return null;
          const t = ctx.locale.bind(NS);
          const isError = current.kind === 'error';
          const text = current.text || (isError ? t('commandFailed') : t('commandDone'));
          return h('div', {
            role: 'status',
            'aria-live': 'polite',
            style: {
              position: 'fixed',
              right: 24,
              bottom: 24,
              zIndex: 1000,
              width: 'min(560px, calc(100vw - 48px))',
              maxHeight: 'min(60vh, 520px)',
              overflow: 'auto',
              pointerEvents: 'auto',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              padding: '12px 14px',
              borderRadius: 12,
              border: `1px solid ${isError ? 'var(--dsh-m3-error)' : 'var(--dsh-m3-outline-variant)'}`,
              background: 'var(--dsh-m3-surface-container-high)',
              color: 'var(--dsh-m3-on-surface)',
              fontSize: 13,
              lineHeight: 1.55,
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              userSelect: 'text',
            },
          },
            h('div', {
              style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
            },
              h('strong', { style: { fontSize: 13 } }, t('commandResultTitle')),
              h('button', {
                type: 'button',
                onClick: () => publishFeedback(null),
                'aria-label': t('close'),
                style: {
                  border: '1px solid var(--dsh-m3-outline)',
                  borderRadius: 6,
                  background: 'transparent',
                  color: 'inherit',
                  padding: '3px 8px',
                  cursor: 'pointer',
                },
              }, t('close')),
            ),
            h('div', {
              style: {
                fontFamily: 'var(--dsh-m3-font-mono, ui-monospace, monospace)',
                fontSize: 12,
                color: 'var(--dsh-m3-on-surface-variant)',
              },
            }, `/${current.name}`),
            h('div', null, ...renderTextWithLinks(text)),
          );
        }

        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'supermanure',
          order: 30,
          label: () => ctx.locale.bind(NS)('nav'),
          locale: NS,
        }, SuperManureSection));

        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'supermanure-command-feedback',
          order: 100,
        }, CommandFeedback));
      },
    };
  },
});
