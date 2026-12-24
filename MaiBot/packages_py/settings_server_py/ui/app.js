(function () {
  'use strict';

  const TAB_IDS = ['status', 'settings', 'timeline', 'presets', 'creative'];
  const DEFAULT_TIMELINE_LIMIT = 50;
  const CREATIVE_FIELDS = [
    { key: 'saturation', label: '饱和度' },
    { key: 'bladderCapacity', label: '膀胱容量' },
    { key: 'antiBowelSyndrome', label: '抗肠易激' },
    { key: 'intestineDefense', label: '肠防御' },
    { key: 'toiletHealth', label: '厕所健康' },
    { key: 'carbohydrate', label: '碳水化合物' },
    { key: 'protein', label: '蛋白质' },
    { key: 'fat', label: '脂肪' },
    { key: 'vitaminD', label: '维生素D' },
    { key: 'hydrogenoxide', label: '水' },
    { key: 'fiber', label: '膳食纤维' },
  ];
  const CREATIVE_NUTRIENT_KEYS = new Set([
    'carbohydrate', 'protein', 'fat', 'vitaminD', 'hydrogenoxide', 'fiber',
  ]);
  const CUSTOM_FOOD_DEFAULTS = {
    carbohydrate: 20,
    protein: 5,
    fat: 3,
    vitaminD: 0,
    water: 100,
    fiber: 1,
    defaultSlice: 20,
    takeInterval: 12,
    digestElapse: 30,
    gasPoss: 25,
    gasVol: 200,
    urineRatio: 0.25,
  };

  const state = {
    schema: [],
    values: {},
    status: null,
    presets: [],
    info: null,
    fieldLabels: new Map(),
    showAdvanced: false,
    dirty: false,
    loaded: false,
    actionBusy: false,
    saving: false,
    lastUpdatedAt: null,
    activeTab: 'status',
    timelineKinds: [],
    timelineKindLabels: {},
    creative: {
      baseline: null,
    },
    timeline: {
      events: [],
      meta: null,
      requestId: 0,
      loading: false,
      loaded: false,
      kind: '',
      limit: DEFAULT_TIMELINE_LIMIT,
      includeLLM: true,
      auto: true,
      stickToBottom: true,
    },
  };

  const $ = (id) => document.getElementById(id);

  function el(tag, props, ...children) {
    const node = document.createElement(tag);
    if (props) {
      for (const [key, value] of Object.entries(props)) {
        if (value === null || value === undefined || value === false) continue;
        if (key === 'className') node.className = value;
        else if (key === 'text') node.textContent = String(value);
        else if (key === 'data') {
          for (const [dataKey, dataValue] of Object.entries(value)) {
            node.dataset[dataKey] = String(dataValue);
          }
        } else if (key.startsWith('on') && typeof value === 'function') {
          node.addEventListener(key.slice(2).toLowerCase(), value);
        } else if (
          key === 'checked'
          || key === 'disabled'
          || key === 'value'
          || key === 'selected'
          || key === 'hidden'
        ) {
          node[key] = value;
        } else {
          node.setAttribute(key, String(value));
        }
      }
    }
    for (const child of children.flat()) {
      if (child === null || child === undefined || child === false) continue;
      node.append(child.nodeType ? child : document.createTextNode(String(child)));
    }
    return node;
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  async function api(path, options) {
    const response = await fetch(path, options);
    const contentType = response.headers.get('content-type') || '';
    const body = contentType.includes('application/json') ? await response.json() : await response.text();
    if (!response.ok) {
      const error = new Error(
        body && typeof body === 'object'
          ? (body.error || (body.errors && body.errors.map((item) => `${item.field}: ${item.message}`).join('；')) || body.message)
          : String(body),
      );
      error.status = response.status;
      error.body = body;
      throw error;
    }
    return body;
  }

  let toastTimer = null;

  function toast(message, kind) {
    const node = $('toast');
    node.textContent = message || '';
    node.className = `toast${kind ? ` ${kind}` : ''}`;
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    if (message && kind !== 'error') {
      toastTimer = setTimeout(() => {
        $('toast').textContent = '';
        $('toast').className = 'toast';
        toastTimer = null;
      }, 12000);
    }
  }

  const AUTH_WARNING = '访问令牌已失效或已更换，请重新运行 /supermanure-settings 获取新的设置页面链接。';

  // 页内确认框：内嵌宿主（如 MaiBot 自定义页 iframe sandbox 不含 allow-modals）
  // 中 window.confirm 会被静默拦截并返回 false，改用页面自绘对话框保证可用。
  function confirmDialog({
    title = '确认操作',
    message = '',
    confirmText = '确定',
    cancelText = '取消',
    danger = false,
  } = {}) {
    return new Promise((resolve) => {
      const previousFocus = document.activeElement;
      let settled = false;
      let overlay = null;
      const close = (result) => {
        if (settled) return;
        settled = true;
        document.removeEventListener('keydown', onKeyDown, true);
        if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
        if (previousFocus && typeof previousFocus.focus === 'function') {
          try {
            previousFocus.focus();
          } catch (_) {
            // 忽略已脱离文档的旧焦点
          }
        }
        resolve(result);
      };
      const cancelButton = el('button', {
        type: 'button',
        text: cancelText,
        onClick: () => close(false),
      });
      const acceptButton = el('button', {
        type: 'button',
        className: `confirm-accept${danger ? ' is-danger' : ''}`,
        text: confirmText,
        onClick: () => close(true),
      });
      const onKeyDown = (event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          close(false);
        } else if (event.key === 'Tab') {
          event.preventDefault();
          const next = document.activeElement === cancelButton ? acceptButton : cancelButton;
          next.focus();
        }
      };
      const dialog = el('div', {
        className: `window confirm-dialog${danger ? ' is-danger' : ''}`,
        role: 'alertdialog',
        'aria-modal': 'true',
        'aria-labelledby': 'confirm-dialog-title',
        'aria-describedby': message ? 'confirm-dialog-message' : null,
      },
        el('div', { className: 'title-bar' },
          el('div', { id: 'confirm-dialog-title', className: 'title-bar-text', text: title }),
        ),
        el('div', { className: 'window-body has-space' },
          message
            ? el('p', { id: 'confirm-dialog-message', className: 'confirm-message', text: message })
            : null,
          el('div', { className: 'confirm-actions' }, cancelButton, acceptButton),
        ),
      );
      overlay = el('div', {
        className: 'confirm-overlay',
        onMouseDown: (event) => {
          if (event.target === overlay) close(false);
        },
      }, dialog);
      document.addEventListener('keydown', onKeyDown, true);
      document.body.append(overlay);
      cancelButton.focus();
    });
  }

  function showConnectionWarning(message) {
    $('connection-warning-text').textContent = message;
    $('connection-warning').classList.remove('is-hidden');
  }

  function copyTextFallback(text) {
    try {
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.top = '-1000px';
      area.style.opacity = '0';
      document.body.append(area);
      area.select();
      const copied = document.execCommand('copy');
      area.remove();
      return copied;
    } catch (_) {
      return false;
    }
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (_) {
      // 沙箱 iframe 可能拒绝 Clipboard API，回退到 execCommand
    }
    return copyTextFallback(text);
  }

  // 仅在 MaiBot 等提供 window.maibot 桥接的内嵌宿主中显示：
  // iframe 沙箱无法 window.open，改由插件在宿主默认浏览器中打开独立设置页；
  // 宿主无法自动打开时退回到链接复制引导。
  async function openExternalSettingsPage() {
    const button = $('open-external-settings');
    const bridge = window.maibot;
    if (!button || !bridge || typeof bridge.action !== 'function') return;
    button.disabled = true;
    try {
      const raw = await bridge.action('open_settings_page', {});
      const result = raw && typeof raw === 'object' && 'result' in raw ? raw.result : raw;
      if (!result || result.ok === false) {
        toast((result && result.error) || '无法打开独立设置页。', 'error');
        return;
      }
      if (result.opened) {
        toast(result.message || '已在默认浏览器打开独立设置页。', 'ok');
        return;
      }
      const url = result.url || '';
      if (!url) {
        toast(result.message || '无法打开默认浏览器。', 'error');
        return;
      }
      const shouldCopy = await confirmDialog({
        title: '在浏览器中打开独立设置页',
        message: `${result.message || '无法自动打开默认浏览器。'}\n\n${url}\n\n`
          + '点击“复制链接”后粘贴到浏览器地址栏打开（链接包含访问令牌，请勿分享）。',
        confirmText: '复制链接',
        cancelText: '关闭',
      });
      if (!shouldCopy) return;
      const copied = await copyText(url);
      toast(copied ? '已复制独立设置页链接。' : '复制失败，请手动选中链接复制。', copied ? 'ok' : 'error');
    } catch (error) {
      toast(`打开独立设置页失败：${error && error.message ? error.message : String(error)}`, 'error');
    } finally {
      button.disabled = false;
    }
  }

  function setupExternalSettingsButton() {
    const button = $('open-external-settings');
    if (!button) return;
    const bridge = window.maibot;
    if (!bridge || typeof bridge.action !== 'function') return;
    button.hidden = false;
    button.addEventListener('click', () => { void openExternalSettingsPage(); });
  }

  function hideConnectionWarning() {
    $('connection-warning').classList.add('is-hidden');
  }

  function setFooterStatus(text) {
    const node = $('status-footer-field');
    if (node) node.textContent = text;
  }

  function applyActionState() {
    const disabled = !state.loaded || state.actionBusy || state.saving;
    document.querySelectorAll('.js-action').forEach((button) => {
      button.disabled = disabled;
    });
    const pause = $('pause-toggle');
    if (pause) pause.disabled = disabled || !state.status;
    const masterAutoEat = $('auto-eat-enabled');
    if (masterAutoEat) masterAutoEat.disabled = disabled;
  }

  function setFormDisabled(disabled) {
    document.querySelectorAll('#settings-form input, #settings-form select, #settings-form textarea')
      .forEach((node) => { node.disabled = disabled; });
  }

  function clearFieldError(wrapper) {
    if (!wrapper) return;
    wrapper.classList.remove('invalid');
    const errorNode = wrapper.querySelector('.field-error');
    if (errorNode) errorNode.remove();
    wrapper.querySelectorAll('input, select, textarea').forEach((control) => {
      control.removeAttribute('aria-invalid');
      control.removeAttribute('aria-describedby');
    });
  }

  function clearAllFieldErrors() {
    document.querySelectorAll('#settings-form .form-field')
      .forEach((wrapper) => clearFieldError(wrapper));
  }

  function formatNumber(value, digits) {
    const number = Number(value);
    if (!Number.isFinite(number)) return '—';
    return number.toFixed(digits === undefined ? 0 : digits);
  }

  function formatDayTime(day, dayTick) {
    const total = Math.max(0, Math.floor(Number(dayTick) || 0));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = total % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return `第 ${Number(day || 0) + 1} 天 ${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
  }

  function formatEventTime(event) {
    if (typeof event.timestamp === 'string' && event.timestamp) return event.timestamp;
    const total = Math.max(0, Math.floor(Number(event.tick) || 0));
    const day = Math.floor(total / 86400) + 1;
    const rest = total % 86400;
    const pad = (n) => String(n).padStart(2, '0');
    return `第${day}天 ${pad(Math.floor(rest / 3600))}:${pad(Math.floor((rest % 3600) / 60))}:${pad(rest % 60)}`;
  }

  function formatElapsed(ticks) {
    const total = Math.max(0, Math.floor(Number(ticks) || 0));
    const days = Math.floor(total / 86400);
    const rest = total % 86400;
    const hours = Math.floor(rest / 3600);
    const minutes = Math.floor((rest % 3600) / 60);
    const seconds = rest % 60;
    if (days > 0) {
      return `${days}天${hours > 0 ? `${hours}小时` : ''}${minutes > 0 ? `${minutes}分钟` : ''}${seconds > 0 ? `${seconds}秒` : ''}`;
    }
    if (hours > 0) return `${hours}小时${minutes > 0 ? `${minutes}分钟` : ''}${seconds > 0 ? `${seconds}秒` : ''}`;
    if (minutes > 0) return `${minutes}分钟${seconds > 0 ? `${seconds}秒` : ''}`;
    return `${seconds}秒`;
  }

  function fieldSlug(fieldId) {
    return String(fieldId).replace(/[^a-zA-Z0-9_-]/g, '-');
  }

  function progressBarElement(baseClass, percent, extraClass, label) {
    const clamped = Math.max(0, Math.min(100, Number(percent) || 0));
    return el('div', {
      role: 'progressbar',
      className: `${baseClass}${extraClass ? ` ${extraClass}` : ''}`,
      'aria-valuemin': '0',
      'aria-valuemax': '100',
      'aria-valuenow': String(Math.round(clamped)),
      ...(label ? { 'aria-label': label } : {}),
    }, el('div', { style: `width:${clamped.toFixed(1)}%` }));
  }

  function statCard(label, value, detail, options) {
    const opts = options || {};
    const children = [
      el('div', { className: 'stat-label', text: label }),
      el('div', { className: 'stat-value', text: value }),
    ];
    if (detail) children.push(el('div', { className: 'stat-detail', text: detail }));
    if (typeof opts.progress === 'number') {
      const clamped = Math.max(0, Math.min(100, opts.progress));
      children.push(progressBarElement('stat-progress', clamped, opts.warn ? 'error' : ''));
    }
    return el('div', { className: `stat${opts.className ? ` ${opts.className}` : ''}` }, children);
  }

  function renderAdapterInfo() {
    const node = $('adapter-info');
    clear(node);
    const info = state.info || {};
    const adapter = info.adapter || {};
    const parts = [];
    if (adapter.runtime) parts.push(String(adapter.runtime));
    if (adapter.version) parts.push(`v${adapter.version}`);
    if (parts.length > 0) node.textContent = parts.join(' · ');
    if (info.title) document.title = `${info.title} — 设置`;
    const subtitle = $('subtitle');
    if (info.description) subtitle.textContent = info.description;
  }

  function renderStatus() {
    const status = state.status;
    const grid = $('status-grid');
    clear(grid);
    if (!status || !status.body) {
      grid.append(el('div', { className: 'hint', text: state.loaded ? '暂无状态数据。' : '正在加载…' }));
      renderDigestDetails(null);
      renderCreativeLists(null);
      return;
    }
    const body = status.body;
    const world = status.world || {};
    const toilet = body.toilet;
    const solidPercent = body.defecationReflact > 0
      ? (body.solidMass / body.defecationReflact) * 100
      : 0;
    const bladderPercent = body.urinaryBladderReflact > 0
      ? (body.urination / body.urinaryBladderReflact) * 100
      : 0;
    const toiletPercent = toilet ? toilet.health : 0;
    const sinceLastDefecation = body.sinceLastDefecationTicks === null
      || body.sinceLastDefecationTicks === undefined
      ? '尚无记录'
      : formatElapsed(body.sinceLastDefecationTicks);
    const lastDefecationSub = body.lastDefecationTick === null
      || body.lastDefecationTick === undefined
      ? '尚无排便记录'
      : `上次发生于 ${formatEventTime({ tick: body.lastDefecationTick })}`;
    const cards = [
      statCard('身体', body.name, formatDayTime(body.day, body.dayTick)),
      statCard('世界时钟', `${formatNumber(world.elapsed)} tick`, `TPS ${formatNumber(world.tps)} · 叙事按需生成`),
      statCard('饱和度', formatNumber(body.saturation, 1), `${body.inToilet ? '在厕所' : '不在厕所'}${typeof body.autoEatTarget === 'number' ? ` · 自动进餐目标 ≥${formatNumber(body.autoEatTarget, 0)}` : ''}`, {
        progress: Math.min(100, body.saturation),
      }),
      statCard('大肠固体', `${formatNumber(body.solidMass, 1)} g`, `便意阈值 ${formatNumber(body.defecationReflact)} g · ${body.solidTokenCount} token`, {
        progress: solidPercent,
        warn: solidPercent >= 100,
      }),
      statCard('距上次排便', sinceLastDefecation, lastDefecationSub),
      statCard('膀胱', `${formatNumber(body.urination, 1)} mL`, `尿意阈值 ${formatNumber(body.urinaryBladderReflact)} mL`, {
        progress: bladderPercent,
        warn: bladderPercent >= 100,
      }),
      statCard('抗肠易激', formatNumber(body.antiBowelSyndrome, 1), `肠防御 ${formatNumber(body.intestineDefense, 2)}`),
      statCard('厕所', toilet ? (toilet.locked ? '已堵塞' : '可用') : '无', toilet
        ? `健康 ${formatNumber(toilet.health, 1)}/100 · 臭味 ${formatNumber(toilet.stink, 1)}`
        : '已被移除', {
        progress: toiletPercent,
        warn: toilet ? toilet.locked : false,
      }),
      statCard('时间线', `${body.timelineCount} 条`, body.currentEating ? `正在吃：${body.currentEating}` : `餐桌 ${body.diningCount} 份 · 胃 ${body.stomachCount} 口`),
    ];
    if (status.paused) {
      cards.unshift(statCard('运行状态', '已暂停', '仅在本次运行有效；点击“继续”恢复推进', { className: 'stat-paused' }));
    }
    for (const card of cards) grid.append(card);

    const pauseButton = $('pause-toggle');
    pauseButton.textContent = status.paused ? '继续' : '暂停';

    const lastMessage = $('last-message');
    const text = body.lastGenerationError
      ? `最近叙事失败：${body.lastGenerationError}`
      : (body.lastMessage ? `最近叙事：${body.lastMessage}` : '');
    if (text) {
      lastMessage.textContent = text;
      lastMessage.classList.remove('is-hidden');
    } else {
      lastMessage.classList.add('is-hidden');
      lastMessage.textContent = '';
    }
    if (state.loaded && state.lastUpdatedAt) {
      $('status-updated').textContent = `上次更新 ${state.lastUpdatedAt.toLocaleTimeString()}`;
    }
    renderDigestDetails(status);
    renderCreativeLists(status);
    syncLiveStatusValues(status);
  }

  function syncLiveStatusValues(status) {
    if (state.activeTab !== 'settings' || state.dirty || state.saving || state.actionBusy) return;
    const liveLocked = status?.body?.toilet?.locked;
    if (typeof liveLocked !== 'boolean') return;
    const control = document.querySelector('#settings-form [data-field="toilet.locked"]');
    if (control instanceof HTMLInputElement && control.type === 'checkbox' && control.checked !== liveLocked) {
      control.checked = liveLocked;
      state.values['toilet.locked'] = liveLocked;
    }
  }

  function renderDigestDetails(status) {
    const container = $('digest-details');
    if (!container) return;
    const previousScroll = {};
    container.querySelectorAll('[data-digest-scroll]').forEach((node) => {
      previousScroll[node.dataset.digestScroll] = {
        top: node.scrollTop,
        left: node.scrollLeft,
      };
    });
    clear(container);
    if (!status || !status.body) {
      container.append(el('p', { className: 'hint', text: '暂无餐桌与胃的详细信息。' }));
      return;
    }
    const body = status.body;
    const tps = Number(status.world?.tps) > 0 ? Number(status.world.tps) : 20;
    const dining = Array.isArray(body.diningTable) ? body.diningTable : [];
    const stomach = Array.isArray(body.stomach) ? body.stomach : [];
    const kindLabel = (kind) => (
      kind === 'glycerin' || kind === 'lactulose' || kind === 'montmorillonite' ? '药品' : '食物'
    );
    const durationText = (ticks) => {
      const count = Math.max(0, Number(ticks) || 0);
      return `${formatNumber(count)} tick（约 ${formatNumber(count / tps, 1)} 秒）`;
    };

    const diningBox = el('fieldset', { className: 'digest-box' });
    diningBox.append(el('legend', { text: `餐桌（${dining.length} 份）` }));
    if (dining.length === 0) {
      diningBox.append(el('p', { className: 'hint', text: '餐桌是空的。' }));
    } else {
      const table = el('table', { className: 'data-table' });
      table.append(el('thead', null, el('tr', null,
        el('th', { scope: 'col', text: '#' }),
        el('th', { scope: 'col', text: '名称' }),
        el('th', { scope: 'col', text: '用餐进度' }),
        el('th', { scope: 'col', text: '状态' }),
      )));
      const tbody = el('tbody');
      dining.forEach((item, index) => {
        const total = Math.max(1, Number(item.defaultSlice) || 0);
        const remaining = Math.max(0, Number(item.slice) || 0);
        const eaten = Math.max(0, total - remaining);
        const eatenPercent = (eaten / total) * 100;
        const active = Boolean(item.active);
        let stateText = '排队中';
        if (active) {
          const nextBite = Number(item.nextBiteIn) || 0;
          stateText = nextBite <= 0 ? '正在吃 · 即将吃下一口' : `正在吃 · 下一口还需 ${durationText(nextBite)}`;
        }
        const stateLines = [el('div', { text: stateText })];
        if (active) {
          stateLines.push(el('div', {
            className: 'hint',
            text: `每口间隔 ${formatNumber(item.takeInterval)} tick · 每口消化 ${formatNumber(item.digestElapse)} tick`,
          }));
        }
        tbody.append(el('tr', null,
          el('td', { text: String(index + 1) }),
          el('td', null,
            el('div', { text: item.displayName || '—' }),
            el('div', { className: 'hint', text: kindLabel(item.kind) }),
          ),
          el('td', null,
            el('div', { text: `已吃 ${formatNumber(eaten)} / ${formatNumber(total)} 口 · 剩余 ${formatNumber(remaining)} 口` }),
            progressBarElement('digest-progress', eatenPercent, '', '已吃进度'),
          ),
          el('td', null, stateLines),
        ));
      });
      table.append(tbody);
      diningBox.append(el('div', {
        className: 'table-scroll has-scrollbar digest-table-scroll',
        data: { digestScroll: 'dining' },
      }, table));
    }

    const stomachBox = el('fieldset', { className: 'digest-box' });
    stomachBox.append(el('legend', { text: `胃（${stomach.length} 口待消化）` }));
    if (stomach.length === 0) {
      stomachBox.append(el('p', { className: 'hint', text: '胃是空的。' }));
    } else {
      const table = el('table', { className: 'data-table' });
      table.append(el('thead', null, el('tr', null,
        el('th', { scope: 'col', text: '#' }),
        el('th', { scope: 'col', text: '名称' }),
        el('th', { scope: 'col', text: '口次' }),
        el('th', { scope: 'col', text: '消化进度' }),
        el('th', { scope: 'col', text: '状态' }),
      )));
      const tbody = el('tbody');
      stomach.forEach((item, index) => {
        const active = Boolean(item.active);
        const progress = Math.max(0, Math.min(100, Number(item.digestProgress) || 0));
        let stateText = '等待消化';
        if (active) {
          const remainingTicks = item.digestRemainingTicks;
          stateText = remainingTicks === null || remainingTicks === undefined
            ? '消化中'
            : `消化中 · 还需 ${durationText(remainingTicks)}`;
        } else {
          stateText = `等待消化 · 约 ${durationText(item.digestElapse)}`;
        }
        tbody.append(el('tr', { className: active ? 'digest-active-row' : '' },
          el('td', { text: String(index + 1) }),
          el('td', null,
            el('div', { text: item.displayName || '—' }),
            el('div', { className: 'hint', text: kindLabel(item.kind) }),
          ),
          el('td', { text: `第 ${formatNumber(item.bite)} / ${formatNumber(item.defaultSlice)} 口` }),
          el('td', null,
            el('div', { text: `${formatNumber(progress, 1)}%` }),
            progressBarElement('digest-progress', progress, active ? '' : 'paused', '消化进度'),
          ),
          el('td', { text: stateText }),
        ));
      });
      table.append(tbody);
      stomachBox.append(el('div', {
        className: 'table-scroll has-scrollbar digest-table-scroll',
        data: { digestScroll: 'stomach' },
      }, table));
    }

    container.append(el('div', { className: 'digest-grid' }, diningBox, stomachBox));
    container.querySelectorAll('[data-digest-scroll]').forEach((node) => {
      const previous = previousScroll[node.dataset.digestScroll];
      if (!previous) return;
      node.scrollTop = previous.top;
      node.scrollLeft = previous.left;
    });
  }

  function creativeValueFromStatus(status, key) {
    const body = status?.body;
    if (!body) return null;
    if (key === 'saturation') return typeof body.saturation === 'number' ? body.saturation : null;
    if (key === 'bladderCapacity') {
      return typeof body.urinaryBladderReflact === 'number' ? body.urinaryBladderReflact : null;
    }
    if (key === 'antiBowelSyndrome') {
      return typeof body.antiBowelSyndrome === 'number' ? body.antiBowelSyndrome : null;
    }
    if (key === 'intestineDefense') {
      return typeof body.intestineDefense === 'number' ? body.intestineDefense : null;
    }
    if (key === 'toiletHealth') {
      return body.toilet && typeof body.toilet.health === 'number' ? body.toilet.health : null;
    }
    if (CREATIVE_NUTRIENT_KEYS.has(key)) {
      const value = body.nutrition?.[key];
      return typeof value === 'number' ? value : null;
    }
    return null;
  }

  function formatInputNumber(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) return '';
    return String(Number(number.toFixed(4)));
  }

  function syncCreativeInputsFromStatus(status) {
    if (!status || !status.body) return;
    const baseline = {};
    for (const field of CREATIVE_FIELDS) {
      const value = creativeValueFromStatus(status, field.key);
      const control = document.querySelector(`[data-creative-field="${field.key}"]`);
      if (control) control.value = value === null ? '' : formatInputNumber(value);
      if (value !== null) baseline[field.key] = value;
    }
    state.creative.baseline = baseline;
  }

  function readCreativeInputValues() {
    const values = {};
    document.querySelectorAll('[data-creative-field]').forEach((node) => {
      const raw = node.value.trim();
      values[node.dataset.creativeField] = raw === '' ? null : Number(raw);
    });
    return values;
  }

  function creativeNumbersEqual(a, b) {
    return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) < 1e-9;
  }

  function creativeInputsDifferFromBaseline() {
    const baseline = state.creative.baseline;
    if (!baseline) return false;
    const current = readCreativeInputValues();
    return CREATIVE_FIELDS.some((field) => {
      const value = current[field.key];
      if (value === null || value === undefined) return false;
      if (!Number.isFinite(value)) return true;
      const previous = baseline[field.key];
      return typeof previous === 'number' && !creativeNumbersEqual(value, previous);
    });
  }

  function readCreativeNumber(id, label) {
    const node = $(id);
    const raw = node ? node.value.trim() : '';
    const value = raw === '' ? Number.NaN : Number(raw);
    if (!Number.isFinite(value)) {
      toast(`${label}必须是数字。`, 'error');
      if (node) node.focus();
      return null;
    }
    return value;
  }

  function readCreativeCount(id, label) {
    const node = $(id);
    const value = node ? Number(node.value) : Number.NaN;
    if (!Number.isInteger(value) || value < 1 || value > 1000) {
      toast(`${label}必须是 1–1000 的整数。`, 'error');
      if (node) node.focus();
      return null;
    }
    return value;
  }

  async function applyCreativeStats() {
    if (state.actionBusy || state.saving || !state.loaded) return;
    const current = readCreativeInputValues();
    const baseline = state.creative.baseline || {};
    const patch = {};
    for (const field of CREATIVE_FIELDS) {
      const value = current[field.key];
      if (!Number.isFinite(value)) {
        toast(`${field.label}必须是数字。`, 'error');
        const control = document.querySelector(`[data-creative-field="${field.key}"]`);
        if (control) control.focus();
        return;
      }
      const previous = baseline[field.key];
      if (typeof previous === 'number' && creativeNumbersEqual(value, previous)) continue;
      patch[field.key] = value;
    }
    if (Object.keys(patch).length === 0) {
      toast('没有修改。', '');
      return;
    }
    const result = await doAction(
      'creative',
      { type: 'set', values: patch },
      `已应用 ${Object.keys(patch).length} 项身体数值。`,
    );
    if (result) syncCreativeInputsFromStatus(state.status);
  }

  function populateCreativePresets() {
    for (const id of ['creative-dining-preset', 'creative-stomach-preset']) {
      const select = $(id);
      if (!select) continue;
      const previous = select.value;
      clear(select);
      for (const preset of state.presets) {
        select.append(el('option', {
          value: preset.name,
          text: preset.displayName || preset.name,
        }));
      }
      if (state.presets.some((preset) => preset.name === previous)) select.value = previous;
    }
  }

  async function addCreativePreset(target) {
    const isDining = target === 'diningTable';
    const preset = $(isDining ? 'creative-dining-preset' : 'creative-stomach-preset')?.value;
    if (!preset) {
      toast('请先选择预设。', 'error');
      return;
    }
    const count = readCreativeCount(
      isDining ? 'creative-dining-count' : 'creative-stomach-count',
      isDining ? '份数' : '口数',
    );
    if (count === null) return;
    await doAction(
      'creative',
      { type: 'add', target, preset, count },
      `已向${isDining ? '餐桌' : '胃'}加入 ${count} ${isDining ? '份' : '口'}「${preset}」。`,
    );
  }

  async function addCreativeStoolToken() {
    const mass = readCreativeNumber('creative-stool-mass', '质量');
    if (mass === null) return;
    const bristol = readCreativeNumber('creative-stool-bristol', '布里斯托等级');
    if (bristol === null) return;
    const fluidP = readCreativeNumber('creative-stool-fluid', '含水率');
    if (fluidP === null) return;
    const skatole = readCreativeNumber('creative-stool-skatole', '粪臭素');
    if (skatole === null) return;
    await doAction(
      'creative',
      { type: 'addToken', kind: 'solid', mass, bristol, fluidP, skatole },
      '已向大肠添加固体 token。',
    );
  }

  async function addCreativeGasToken() {
    const volume = readCreativeNumber('creative-gas-volume', '体积');
    if (volume === null) return;
    const skatole = readCreativeNumber('creative-gas-skatole', '粪臭素');
    if (skatole === null) return;
    await doAction(
      'creative',
      { type: 'addToken', kind: 'gas', volume, skatole },
      '已向大肠添加气体 token。',
    );
  }

  function removeCreativeItem(target, index, key, label) {
    void doAction(
      'creative',
      { type: 'remove', target, index, expected: key },
      `已删除${label}。`,
    );
  }

  async function clearCreativeTarget(target, label) {
    const confirmed = await confirmDialog({
      title: '确认清空',
      message: `确定要清空${label}吗？`,
      confirmText: '清空',
      danger: true,
    });
    if (!confirmed) return;
    void doAction('creative', { type: 'clear', target }, `已清空${label}。`);
  }

  function renderCreativeTable(container, listName, headers, rows, emptyMessage) {
    clear(container);
    if (rows.length === 0) {
      container.append(el('p', { className: 'hint', text: emptyMessage }));
      return;
    }
    const table = el('table', { className: 'data-table' });
    table.append(el('thead', null, el('tr', null,
      ...headers.map((header) => el('th', { scope: 'col', text: header })),
    )));
    table.append(el('tbody', null, rows));
    container.append(el('div', {
      className: 'table-scroll has-scrollbar creative-list-scroll',
      data: { creativeList: listName },
    }, table));
  }

  function renderCreativeLists(status) {
    const root = $('tab-creative');
    if (!root) return;
    const previousScroll = {};
    root.querySelectorAll('[data-creative-list]').forEach((node) => {
      previousScroll[node.dataset.creativeList] = {
        top: node.scrollTop,
        left: node.scrollLeft,
      };
    });

    const diningContainer = $('creative-dining-list');
    const stomachContainer = $('creative-stomach-list');
    const largeContainer = $('creative-large-list');
    const body = status?.body;
    const dining = Array.isArray(body?.diningTable) ? body.diningTable : [];
    const stomach = Array.isArray(body?.stomach) ? body.stomach : [];
    const large = Array.isArray(body?.largeIntestine) ? body.largeIntestine : [];

    const diningRows = dining.map((item, index) => {
      const total = Math.max(1, Number(item.defaultSlice) || 0);
      const remaining = Math.max(0, Number(item.slice) || 0);
      const eaten = Math.max(0, total - remaining);
      return el('tr', null,
        el('td', { text: String(index + 1) }),
        el('td', null,
          el('div', { text: item.displayName || '—' }),
          el('div', { className: 'hint', text: item.active ? '正在吃' : '排队中' }),
        ),
        el('td', { text: `已吃 ${formatNumber(eaten)} / ${formatNumber(total)} 口 · 剩余 ${formatNumber(remaining)} 口` }),
        el('td', null, el('button', {
          type: 'button',
          className: 'js-action',
          text: '删除',
          onClick: () => removeCreativeItem(
            'diningTable',
            index,
            item.key,
            `餐桌的「${item.displayName || '该项'}」`,
          ),
        })),
      );
    });
    renderCreativeTable(
      diningContainer,
      'dining',
      ['#', '名称', '用餐进度', '操作'],
      diningRows,
      '餐桌是空的。',
    );

    const stomachRows = stomach.map((item, index) => {
      const progress = Math.max(0, Math.min(100, Number(item.digestProgress) || 0));
      return el('tr', null,
        el('td', { text: String(index + 1) }),
        el('td', null,
          el('div', { text: item.displayName || '—' }),
          el('div', { className: 'hint', text: item.active ? '消化中' : '等待消化' }),
        ),
        el('td', { text: `第 ${formatNumber(item.bite)} / ${formatNumber(item.defaultSlice)} 口` }),
        el('td', { text: `${formatNumber(progress, 1)}%` }),
        el('td', null, el('button', {
          type: 'button',
          className: 'js-action',
          text: '删除',
          onClick: () => removeCreativeItem(
            'stomach',
            index,
            item.key,
            `胃内的「${item.displayName || '该项'}」`,
          ),
        })),
      );
    });
    renderCreativeTable(
      stomachContainer,
      'stomach',
      ['#', '名称', '口次', '消化进度', '操作'],
      stomachRows,
      '胃是空的。',
    );

    const largeRows = large.map((token, index) => {
      const isGas = Boolean(token.isGas);
      const amount = isGas
        ? `${formatNumber(token.vol)} mL`
        : `${formatNumber(token.mess)} g`;
      const details = isGas
        ? `粪臭素 ${formatNumber(token.skatole)}`
        : `布里斯托 ${formatNumber(token.bristolStoolScale / 100, 2)} 级 · 含水 ${formatNumber(token.fluidP)}% · 粪臭素 ${formatNumber(token.skatole)}`;
      return el('tr', null,
        el('td', { text: String(index + 1) }),
        el('td', { text: isGas ? '气体' : '固体' }),
        el('td', { text: amount }),
        el('td', { text: details }),
        el('td', null, el('button', {
          type: 'button',
          className: 'js-action',
          text: '删除',
          onClick: () => removeCreativeItem(
            'largeIntestine',
            index,
            token.key,
            `大肠的${isGas ? '气体' : '固体'} token`,
          ),
        })),
      );
    });
    renderCreativeTable(
      largeContainer,
      'large',
      ['#', '类型', '数量', '详情', '操作'],
      largeRows,
      '大肠是空的。',
    );

    root.querySelectorAll('[data-creative-list]').forEach((node) => {
      const previous = previousScroll[node.dataset.creativeList];
      if (!previous) return;
      node.scrollTop = previous.top;
      node.scrollLeft = previous.left;
    });
    applyActionState();
  }

  function fieldInput(field, value, controlId) {
    if (field.type === 'boolean') {
      return el('input', {
        type: 'checkbox',
        id: controlId,
        checked: Boolean(value),
        data: { field: field.id, kind: 'boolean' },
      });
    }
    if (field.type === 'enum') {
      const select = el('select', {
        id: controlId,
        data: { field: field.id, kind: 'enum' },
      });
      for (const option of field.options || []) {
        select.append(el('option', {
          value: option.value,
          selected: option.value === value,
          text: option.label,
        }));
      }
      return select;
    }
    if (field.type === 'string') {
      const isLong = (field.maxLength || 0) >= 200;
      return el(isLong ? 'textarea' : 'input', {
        type: isLong ? undefined : 'text',
        id: controlId,
        maxlength: field.maxLength,
        value: value === null || value === undefined ? '' : String(value),
        data: { field: field.id, kind: 'string' },
      });
    }
    return el('input', {
      type: 'number',
      id: controlId,
      min: field.min,
      max: field.max,
      step: field.step === undefined ? 'any' : field.step,
      value: value === null || value === undefined ? '' : String(value),
      data: { field: field.id, kind: 'number' },
    });
  }

  function renderForm() {
    const container = $('settings-form');
    clear(container);
    for (const group of state.schema) {
      const fields = [];
      for (const field of group.fields || []) {
        const controlId = `field-${fieldSlug(field.id)}`;
        const control = fieldInput(field, state.values[field.id], controlId);
        const labelText = el('label', {
          for: controlId,
          className: field.type === 'boolean' ? undefined : 'field-label',
        },
          el('span', { text: field.label }),
          field.unit ? el('span', { className: 'field-unit', text: ` (${field.unit})` }) : null,
        );
        const wrapper = el('div', {
          className: [
            'form-field',
            field.type === 'boolean' ? 'form-field-inline' : '',
            field.wide ? 'field-wide' : '',
            field.advanced ? 'advanced' : '',
            field.advanced && !state.showAdvanced ? 'is-hidden' : '',
          ].filter(Boolean).join(' '),
          data: { fieldWrapper: field.id },
        });
        if (field.type === 'boolean') {
          wrapper.append(control, labelText);
        } else {
          wrapper.append(labelText);
        }
        if (field.description) {
          wrapper.append(el('p', { className: 'field-desc', text: field.description }));
        }
        if (field.type !== 'boolean') wrapper.append(control);
        fields.push(wrapper);
      }
      container.append(el('fieldset', { className: 'settings-group' },
        el('legend', { text: group.title }),
        group.description ? el('p', { className: 'group-desc', text: group.description }) : null,
        el('div', { className: 'field-grid' }, fields),
      ));
    }
    container.querySelectorAll('input, select, textarea').forEach((node) => {
      const onChanged = () => {
        clearFieldError(node.closest('.form-field'));
        updateDirty();
      };
      node.addEventListener('input', onChanged);
      node.addEventListener('change', onChanged);
    });
    updateDirty();
  }

  function readFormValues() {
    const values = {};
    document.querySelectorAll('#settings-form [data-field]').forEach((node) => {
      const fieldId = node.dataset.field;
      const kind = node.dataset.kind;
      let value;
      if (kind === 'boolean') value = node.checked;
      else if (kind === 'number') value = node.value === '' ? null : Number(node.value);
      else value = node.value;
      values[fieldId] = value;
    });
    return values;
  }

  function valuesEqual(a, b) {
    if (a === b) return true;
    if (a === null || a === undefined || b === null || b === undefined) return false;
    if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 1e-9;
    return String(a) === String(b);
  }

  function updateDirty() {
    const current = readFormValues();
    let dirty = false;
    for (const [key, value] of Object.entries(current)) {
      if (!valuesEqual(value, state.values[key])) {
        dirty = true;
        break;
      }
    }
    state.dirty = dirty;
    const disabled = state.saving || state.actionBusy || !state.loaded || !dirty;
    $('save-settings').disabled = disabled;
    $('reset-form').disabled = disabled;
  }

  function findFieldWrapper(fieldId) {
    return Array.from(document.querySelectorAll('#settings-form [data-field-wrapper]'))
      .find((node) => node.dataset.fieldWrapper === fieldId) || null;
  }

  function renderPresets() {
    const container = $('presets');
    clear(container);
    if (!state.presets || state.presets.length === 0) {
      container.append(el('p', { className: 'hint', text: '暂无预设。' }));
      return;
    }
    const table = el('table', { className: 'data-table' });
    table.append(el('colgroup', null,
      el('col', { style: 'width:16%' }),
      el('col', { style: 'width:8%' }),
      el('col', { style: 'width:50%' }),
      el('col', { style: 'width:9%' }),
      el('col', { style: 'width:17%' }),
    ));
    table.append(el('thead', null,
      el('tr', null,
        el('th', { scope: 'col', text: '名称' }),
        el('th', { scope: 'col', text: '类型' }),
        el('th', { scope: 'col', text: '详情' }),
        el('th', { scope: 'col', text: '允许自动选择' }),
        el('th', { scope: 'col', text: '操作' }),
      ),
    ));
    const tbody = el('tbody');
    for (const [index, preset] of state.presets.entries()) {
      const kindLabel = preset.kind === 'glycerin' || preset.kind === 'lactulose' || preset.kind === 'montmorillonite'
        ? '药品' : (preset.source === 'custom' ? '自定义食物' : '食物');
      const details = [];
      details.push(el('div', { text: preset.nutritionText }));
      if (preset.effect) {
        details.push(el('div', { className: 'hint', text: `效果：${preset.effect}` }));
      } else {
        details.push(el('div', {
          className: 'hint',
          text: `固体 ${formatNumber(preset.solidMass, 1)}g · 预计布里斯托 ${formatNumber(preset.bristolStoolScale / 100, 2)} 级 · 产气 ${formatNumber(preset.gasPoss, 0)}% / ${formatNumber(preset.gasVolume, 0)}mL · 尿 ${formatNumber(preset.urine, 0)}mL`,
        }));
      }
      details.push(el('div', {
        className: 'hint',
        text: `${preset.slice} 口 · 每口间隔 ${preset.takeInterval} tick · 消化 ${preset.digestElapse} tick`,
      }));
      const rowActions = [
        el('button', {
          type: 'button',
          className: 'js-action',
          text: '加入餐桌 1 份',
          onClick: () => doAction('eat', { preset: preset.name, count: 1 }, `已向餐桌加入「${preset.displayName}」。`),
        }),
      ];
      if (preset.source === 'custom') {
        rowActions.push(el('button', {
          type: 'button',
          className: 'js-action',
          text: '删除',
          onClick: () => removeCustomFood(preset),
        }));
      }
      const autoSelectId = `preset-auto-select-${index}`;
      tbody.append(el('tr', null,
        el('td', null, el('strong', { text: preset.displayName }), preset.source === 'custom' ? el('div', { className: 'hint', text: '自定义' }) : null),
        el('td', { text: kindLabel }),
        el('td', null, details),
        el('td', { className: 'preset-auto' }, el('span', { className: 'check-control' },
          el('input', {
            id: autoSelectId,
            type: 'checkbox',
            checked: Boolean(preset.autoSelect),
            'aria-label': `允许自动选择 ${preset.displayName}`,
            onChange: (event) => togglePresetAutoSelect(preset, event.target),
          }),
          el('label', {
            for: autoSelectId,
            'aria-label': `允许自动选择 ${preset.displayName}`,
            title: `允许自动选择 ${preset.displayName}`,
          }),
        )),
        el('td', null, el('div', { className: 'preset-actions' }, rowActions)),
      ));
    }
    table.append(tbody);
    container.append(el('div', { className: 'table-scroll has-scrollbar' }, table));
    applyActionState();
  }

  function resetCustomFoodForm() {
    $('custom-food-name').value = '';
    const numeric = [
      ['custom-food-carbohydrate', 'carbohydrate'],
      ['custom-food-protein', 'protein'],
      ['custom-food-fat', 'fat'],
      ['custom-food-vitaminD', 'vitaminD'],
      ['custom-food-water', 'water'],
      ['custom-food-fiber', 'fiber'],
      ['custom-food-default-slice', 'defaultSlice'],
      ['custom-food-take-interval', 'takeInterval'],
      ['custom-food-digest-elapse', 'digestElapse'],
      ['custom-food-gas-poss', 'gasPoss'],
      ['custom-food-gas-vol', 'gasVol'],
      ['custom-food-urine-ratio', 'urineRatio'],
    ];
    for (const [id, key] of numeric) $(id).value = String(CUSTOM_FOOD_DEFAULTS[key]);
    $('custom-food-auto-select').checked = true;
  }

  function syncAutoEatEnabledControls() {
    const enabled = state.values['world.autoEatEnabled'] !== false;
    const master = $('auto-eat-enabled');
    if (master) master.checked = enabled;
    const formControl = document.querySelector('#settings-form [data-field="world.autoEatEnabled"]');
    if (formControl instanceof HTMLInputElement && formControl.type === 'checkbox') {
      formControl.checked = enabled;
    }
  }

  async function toggleAutoEatEnabled(checkbox) {
    if (state.actionBusy || state.saving || !state.loaded) {
      checkbox.checked = !checkbox.checked;
      return;
    }
    const enabled = checkbox.checked;
    checkbox.disabled = true;
    try {
      const result = await api('/api/settings', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'X-Supermanure-Request': '1',
        },
        body: JSON.stringify({ patch: { 'world.autoEatEnabled': enabled } }),
      });
      if (result.ok === false) {
        const detail = Array.isArray(result.errors)
          ? result.errors.map((item) => `${item.field}: ${item.message}`).join('；')
          : '设置未应用';
        throw new Error(detail);
      }
      state.values = result.values || {
        ...state.values,
        'world.autoEatEnabled': enabled,
      };
      syncAutoEatEnabledControls();
      toast(`已${enabled ? '开启' : '关闭'}自动选择食物。`, 'ok');
    } catch (error) {
      checkbox.checked = !enabled;
      if (error.status === 401) showConnectionWarning(AUTH_WARNING);
      toast(error.message || String(error), 'error');
    } finally {
      applyActionState();
    }
  }

  function readCustomFoodNumber(id, label) {
    const raw = $(id).value.trim();
    if (raw === '') throw new Error(`${label}不能为空。`);
    const value = Number(raw);
    if (!Number.isFinite(value)) throw new Error(`${label}必须是数字。`);
    return value;
  }

  async function saveCustomFood() {
    try {
      const name = $('custom-food-name').value.trim();
      if (name === '') throw new Error('请填写自定义食物名称。');
      const custom = {
        displayName: name,
        nutrition: {
          carbohydrate: readCustomFoodNumber('custom-food-carbohydrate', '碳水化合物'),
          protein: readCustomFoodNumber('custom-food-protein', '蛋白质'),
          fat: readCustomFoodNumber('custom-food-fat', '脂肪'),
          vitaminD: readCustomFoodNumber('custom-food-vitaminD', '维生素D'),
          hydrogenoxide: readCustomFoodNumber('custom-food-water', '水'),
          fiber: readCustomFoodNumber('custom-food-fiber', '膳食纤维'),
        },
        defaultSlice: readCustomFoodNumber('custom-food-default-slice', '每份口数'),
        takeInterval: readCustomFoodNumber('custom-food-take-interval', '每口间隔'),
        digestElapse: readCustomFoodNumber('custom-food-digest-elapse', '每口消化耗时'),
        gasPoss: readCustomFoodNumber('custom-food-gas-poss', '产气概率'),
        gasVol: readCustomFoodNumber('custom-food-gas-vol', '满产气量'),
        urineRatio: readCustomFoodNumber('custom-food-urine-ratio', '尿液比例'),
        autoSelect: $('custom-food-auto-select').checked,
      };
      const result = await doAction(
        'save_custom_consumable',
        { custom },
        `已添加自定义食物「${name}」。`,
      );
      if (!result) return;
      resetCustomFoodForm();
      const details = $('custom-food-details');
      if (details) details.open = false;
    } catch (error) {
      toast(error.message || String(error), 'error');
    }
  }

  async function togglePresetAutoSelect(preset, checkbox) {
    const enabled = checkbox.checked;
    const result = await doAction(
      'set_auto_select',
      { name: preset.name, enabled },
      `已${enabled ? '允许' : '禁止'}自动选择「${preset.displayName}」。`,
    );
    if (!result) checkbox.checked = !enabled;
  }

  async function removeCustomFood(preset) {
    const confirmed = await confirmDialog({
      title: '删除自定义食物',
      message: `确定删除自定义食物「${preset.displayName}」吗？已加入餐桌或消化道的内容不受影响。`,
      confirmText: '删除',
      danger: true,
    });
    if (!confirmed) return;
    await doAction(
      'delete_custom_consumable',
      { name: preset.name },
      `已删除自定义食物「${preset.displayName}」。`,
    );
  }

  function populateTimelineKinds() {
    const select = $('timeline-kind');
    if (!select) return;
    clear(select);
    select.append(el('option', { value: '', text: '全部' }));
    for (const item of state.timelineKinds) {
      select.append(el('option', { value: item.value, text: item.label }));
    }
    select.value = state.timeline.kind || '';
  }

  function setTimelineError(error) {
    const box = $('timeline-error');
    clear(box);
    if (!error) {
      box.classList.add('is-hidden');
      return;
    }
    box.classList.remove('is-hidden');
    box.append(
      el('span', {
        text: error.status === 401
          ? AUTH_WARNING
          : `时间线加载失败：${error.message || String(error)}`,
      }),
      el('button', {
        type: 'button',
        text: '重试',
        onClick: () => refreshTimeline({ initial: !state.timeline.loaded }),
      }),
    );
  }

  function renderTimeline(options) {
    const opts = options || {};
    const tbody = $('timeline-body');
    clear(tbody);
    const events = state.timeline.events || [];
    const hasFilter = Boolean(state.timeline.kind);
    if (events.length === 0) {
      tbody.append(el('tr', null, el('td', {
        colspan: '5',
        className: 'hint',
        text: hasFilter ? '没有符合当前筛选条件的事件。' : '暂无事件。',
      })));
    } else {
      for (const event of events) {
        const label = event.label
          || state.timelineKindLabels[event.kind]
          || event.kind
          || '—';
        const llmChildren = [];
        if (!state.timeline.includeLLM) {
          llmChildren.push('—');
        } else if (event.llmError) {
          llmChildren.push(el('span', { className: 'llm-error', text: `失败：${event.llmError}` }));
        } else if (event.llmText) {
          llmChildren.push(event.llmText);
        } else if (event.llmPending) {
          llmChildren.push(el('span', { className: 'llm-pending', text: '生成中…' }));
        } else {
          llmChildren.push('—');
        }
        const pending = Boolean(event.llmPending);
        const actionLabel = pending
          ? '生成中…'
          : (event.llmError ? '重试' : (event.llmText ? '重新生成' : '生成叙事'));
        const actionButton = el('button', {
          type: 'button',
          className: pending ? undefined : 'js-action timeline-generate',
          disabled: pending,
          text: actionLabel,
          onClick: () => requestTimelineNarration(event.id),
        });
        tbody.append(el('tr', null,
          el('td', { className: 'timeline-time', text: formatEventTime(event) }),
          el('td', { className: 'timeline-kind', text: label }),
          el('td', { text: event.text || '（无文本）' }),
          el('td', null, llmChildren),
          el('td', { className: 'timeline-action' }, actionButton),
        ));
      }
    }

    const meta = state.timeline.meta;
    const metaNode = $('timeline-meta');
    if (meta) {
      const parts = [`共 ${formatNumber(meta.total)} 条事件`];
      if (hasFilter) parts.push(`当前筛选 ${formatNumber(meta.filteredTotal)} 条`);
      parts.push(`正在显示 ${events.length} 条`);
      if (meta.dropped > 0) parts.push(`已滚动丢弃最早的 ${formatNumber(meta.dropped)} 条`);
      if (meta.maxEvents) parts.push(`上限 ${formatNumber(meta.maxEvents)} 条`);
      metaNode.textContent = parts.join(' · ');
    } else {
      metaNode.textContent = '';
    }

    const scroller = $('timeline-scroll');
    if (opts.initial || state.timeline.stickToBottom) {
      requestAnimationFrame(() => {
        scroller.scrollTop = scroller.scrollHeight;
      });
    }
    applyActionState();
  }

  async function requestTimelineNarration(eventId) {
    if (state.actionBusy || state.saving || !state.loaded) return;
    const result = await doAction('narrate', { eventId }, '已请求生成叙事文本。');
    if (!result) return;
    await refreshTimeline({ initial: false });
  }

  async function refreshTimeline(options) {
    const opts = options || {};
    const timeline = state.timeline;
    const requestId = ++timeline.requestId;
    timeline.loading = true;
    setTimelineError(null);
    if (opts.initial && !timeline.loaded) {
      $('timeline-meta').textContent = '正在读取时间线…';
    }
    const params = new URLSearchParams();
    params.set('limit', String(timeline.limit));
    if (timeline.kind) params.set('kind', timeline.kind);
    if (!timeline.includeLLM) params.set('includeLLM', '0');
    try {
      const data = await api(`/api/timeline?${params.toString()}`);
      if (requestId !== timeline.requestId) return;
      timeline.events = Array.isArray(data.events) ? data.events : [];
      timeline.meta = data;
      timeline.loaded = true;
      timeline.loading = false;
      if (data.kindLabels && Object.keys(data.kindLabels).length > 0) {
        state.timelineKindLabels = Object.assign({}, state.timelineKindLabels, data.kindLabels);
        if (!state.timelineKinds || state.timelineKinds.length === 0) {
          state.timelineKinds = Object.entries(data.kindLabels).map(([value, label]) => ({ value, label }));
          populateTimelineKinds();
        }
      }
      setTimelineError(null);
      renderTimeline({ initial: Boolean(opts.initial) });
    } catch (error) {
      if (requestId !== timeline.requestId) return;
      timeline.loading = false;
      if (error.status === 401) showConnectionWarning(AUTH_WARNING);
      setTimelineError(error);
      if (!timeline.loaded) {
        clear($('timeline-body'));
        $('timeline-meta').textContent = '时间线加载失败';
      }
    }
  }

  function tabIdFromButton(button) {
    const controls = button.getAttribute('aria-controls') || '';
    return controls.startsWith('tab-') ? controls.slice(4) : 'status';
  }

  function tabIdFromHash() {
    const hash = window.location.hash.replace(/^#/, '');
    if (!hash.startsWith('view-')) return null;
    const id = hash.slice('view-'.length);
    return TAB_IDS.includes(id) ? id : null;
  }

  function rememberTab(tabId) {
    const hash = `#view-${tabId}`;
    if (window.location.hash === hash) return;
    window.history.replaceState(null, '', hash);
  }

  function setActiveTab(tabId) {
    if (!TAB_IDS.includes(tabId)) tabId = 'status';
    state.activeTab = tabId;
    const buttons = Array.from(document.querySelectorAll('#app [role="tab"]'));
    for (const button of buttons) {
      const id = tabIdFromButton(button);
      const selected = id === tabId;
      button.setAttribute('aria-selected', selected ? 'true' : 'false');
      button.tabIndex = selected ? 0 : -1;
      const panel = document.getElementById(`tab-${id}`);
      if (panel) panel.hidden = !selected;
    }
    if (tabId === 'timeline') {
      refreshTimeline({ initial: true });
    }
    if (tabId === 'creative') {
      syncCreativeInputsFromStatus(state.status);
    }
  }

  function initTabs() {
    const buttons = Array.from(document.querySelectorAll('#app [role="tab"]'));
    for (const button of buttons) {
      button.addEventListener('click', () => {
        const tabId = tabIdFromButton(button);
        setActiveTab(tabId);
        rememberTab(tabId);
      });
      button.addEventListener('keydown', (event) => {
        const current = buttons.indexOf(button);
        let next = current;
        if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (current + 1) % buttons.length;
        else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (current - 1 + buttons.length) % buttons.length;
        else if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = buttons.length - 1;
        else return;
        event.preventDefault();
        const target = buttons[next];
        target.focus();
        const tabId = tabIdFromButton(target);
        setActiveTab(tabId);
        rememberTab(tabId);
      });
    }
    window.addEventListener('hashchange', () => {
      const tabId = tabIdFromHash();
      if (tabId && tabId !== state.activeTab) setActiveTab(tabId);
    });
    setActiveTab(tabIdFromHash() || 'status');
  }

  let pollingStarted = false;

  function ensurePolling() {
    if (pollingStarted) return;
    pollingStarted = true;
    setInterval(() => {
      refreshStatus();
      if (state.activeTab === 'timeline' && state.timeline.auto) {
        refreshTimeline({ initial: false });
      }
    }, 2000);
  }

  async function refreshStatus() {
    try {
      const status = await api('/api/status');
      state.status = status;
      state.lastUpdatedAt = new Date();
      hideConnectionWarning();
      renderStatus();
      applyActionState();
      setFooterStatus('已连接 · 超级肥料插件');
    } catch (error) {
      setFooterStatus('连接中断');
      const last = state.lastUpdatedAt ? state.lastUpdatedAt.toLocaleTimeString() : '未知';
      if (error.status === 401) {
        showConnectionWarning(AUTH_WARNING);
      } else {
        showConnectionWarning(`与设置服务器的连接已中断（最后更新：${last}）。正在自动重试…`);
      }
    }
  }

  async function loadBootstrap() {
    const data = await api('/api/bootstrap');
    state.schema = [
      ...(data.schema || []),
      ...(data.adapterSchema || []),
    ];
    state.values = {
      ...(data.values || {}),
      ...(data.adapterValues || {}),
    };
    state.status = data.status || null;
    state.presets = data.presets || [];
    state.info = data.info || null;
    state.timelineKinds = Array.isArray(data.timelineKinds) ? data.timelineKinds : [];
    state.timelineKindLabels = {};
    for (const item of state.timelineKinds) state.timelineKindLabels[item.value] = item.label;
    state.fieldLabels = new Map();
    for (const group of state.schema) {
      for (const field of group.fields || []) {
        state.fieldLabels.set(field.id, field.label);
      }
    }
    state.loaded = true;
    state.lastUpdatedAt = new Date();
    hideConnectionWarning();
    renderAdapterInfo();
    renderStatus();
    renderForm();
    syncAutoEatEnabledControls();
    renderPresets();
    populateCreativePresets();
    syncCreativeInputsFromStatus(state.status);
    populateTimelineKinds();
    applyActionState();
    setFooterStatus('已连接 · 超级肥料插件');
  }

  async function doAction(action, args, successMessage) {
    if (state.actionBusy || state.saving || !state.loaded) return null;
    state.actionBusy = true;
    applyActionState();
    updateDirty();
    toast('正在执行…', '');
    try {
      const result = await api('/api/action', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Supermanure-Request': '1',
        },
        body: JSON.stringify(Object.assign({ action }, args || {})),
      });
      if (result.status) {
        state.status = result.status;
        state.lastUpdatedAt = new Date();
        hideConnectionWarning();
        renderStatus();
      } else {
        await refreshStatus();
      }
      if (result.data && Array.isArray(result.data.presets)) {
        state.presets = result.data.presets;
        renderPresets();
        populateCreativePresets();
      }
      applyActionState();
      toast(successMessage || result.message || '完成。', 'ok');
      return result;
    } catch (error) {
      if (error.status === 401) showConnectionWarning(AUTH_WARNING);
      toast(error.message || String(error), 'error');
      return null;
    } finally {
      state.actionBusy = false;
      applyActionState();
      updateDirty();
    }
  }

  async function saveSettings() {
    if (state.saving || state.actionBusy) return;
    const current = readFormValues();
    const patch = {};
    for (const [key, value] of Object.entries(current)) {
      if (!valuesEqual(value, state.values[key])) patch[key] = value;
    }
    if (Object.keys(patch).length === 0) {
      toast('没有修改。', '');
      return;
    }
    clearAllFieldErrors();
    state.saving = true;
    updateDirty();
    applyActionState();
    setFormDisabled(true);
    const saveButton = $('save-settings');
    saveButton.textContent = '保存中…';
    toast('正在保存…', '');
    try {
      const result = await api('/api/settings', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'X-Supermanure-Request': '1',
        },
        body: JSON.stringify({ patch }),
      });
      state.values = result.values || state.values;
      state.saving = false;
      applyActionState();
      setFormDisabled(false);
      saveButton.textContent = '应用并保存';
      await refreshStatus();
      renderForm();
      syncAutoEatEnabledControls();
      const firstControl = document.querySelector('#settings-form input, #settings-form select, #settings-form textarea');
      if (firstControl) firstControl.focus({ preventScroll: true });
      toast(`已应用并保存（${(result.applied || []).length} 项）。`, 'ok');
    } catch (error) {
      state.saving = false;
      applyActionState();
      setFormDisabled(false);
      saveButton.textContent = '应用并保存';
      if (error.body && Array.isArray(error.body.errors)) {
        const messages = [];
        let firstInvalidWrapper = null;
        let revealHidden = false;
        for (const item of error.body.errors) {
          const label = state.fieldLabels.get(item.field) || item.field;
          messages.push(`${label}：${item.message}`);
          const wrapper = findFieldWrapper(item.field);
          if (wrapper) {
            if (!firstInvalidWrapper) firstInvalidWrapper = wrapper;
            if (wrapper.classList.contains('advanced') && wrapper.classList.contains('is-hidden')) {
              revealHidden = true;
            }
            wrapper.classList.add('invalid');
            const control = wrapper.querySelector('input, select, textarea');
            let errorNode = wrapper.querySelector('.field-error');
            if (!errorNode) {
              errorNode = el('span', { className: 'field-error' });
              wrapper.append(errorNode);
            }
            errorNode.id = `error-${fieldSlug(item.field)}`;
            errorNode.textContent = item.message;
            if (control) {
              control.setAttribute('aria-invalid', 'true');
              control.setAttribute('aria-describedby', errorNode.id);
            }
          }
        }
        if (revealHidden) {
          state.showAdvanced = true;
          const toggle = $('show-advanced');
          if (toggle) toggle.checked = true;
          document.querySelectorAll('#settings-form .form-field.advanced')
            .forEach((node) => node.classList.remove('is-hidden'));
        }
        toast(messages.join('\n'), 'error');
        if (firstInvalidWrapper) {
          firstInvalidWrapper.scrollIntoView({ block: 'center', behavior: 'smooth' });
          const control = firstInvalidWrapper.querySelector('input, select, textarea');
          if (control) control.focus({ preventScroll: true });
        }
      } else {
        toast(error.message || String(error), 'error');
        if (error.status === 401) showConnectionWarning(AUTH_WARNING);
      }
      updateDirty();
    }
  }

  async function retryConnection() {
    toast('正在重试…', '');
    if (state.loaded) {
      await refreshStatus();
      if (state.activeTab === 'timeline') {
        await refreshTimeline({ initial: !state.timeline.loaded });
      }
      return;
    }
    try {
      await loadBootstrap();
      ensurePolling();
      if (state.activeTab === 'timeline') refreshTimeline({ initial: true });
    } catch (error) {
      if (error.status === 401) {
        showConnectionWarning(AUTH_WARNING);
      } else {
        showConnectionWarning(`连接失败：${error.message || String(error)}`);
      }
    }
  }

  function bindUi() {
    $('save-settings').addEventListener('click', saveSettings);
    $('reset-form').addEventListener('click', () => {
      renderForm();
      syncAutoEatEnabledControls();
      toast('已还原未应用的修改。', '');
    });
    $('show-advanced').addEventListener('change', (event) => {
      state.showAdvanced = event.target.checked;
      document.querySelectorAll('#settings-form .form-field.advanced').forEach((node) => {
        node.classList.toggle('is-hidden', !state.showAdvanced);
      });
    });
    $('pause-toggle').addEventListener('click', () => {
      if (!state.status) return;
      const action = state.status.paused ? 'resume' : 'pause';
      doAction(
        action,
        {},
        action === 'pause' ? '已暂停推进（仅本次运行有效）。' : '已继续推进。',
      );
    });
    $('action-flush').addEventListener('click', () => {
      doAction('flush', {});
    });
    $('action-unblock').addEventListener('click', () => {
      doAction('unblock', {});
    });
    $('action-append-registry').addEventListener('click', () => {
      doAction('append_registry', {});
    });
    $('action-reset').addEventListener('click', async () => {
      const confirmed = await confirmDialog({
        title: '重置世界',
        message: '确定要重置世界吗？当前全部身体状态、时间线和餐食都会被清空；未保存的设置修改也会丢失。',
        confirmText: '重置',
        danger: true,
      });
      if (!confirmed) return;
      doAction('reset', {}, '已重置世界。').then((result) => {
        if (!result) return;
        state.timeline.loaded = false;
        state.timeline.events = [];
        state.timeline.meta = null;
        state.timeline.stickToBottom = true;
        loadBootstrap()
          .then(() => {
            if (state.activeTab === 'timeline') refreshTimeline({ initial: true });
          })
          .catch((error) => {
            toast(`刷新设置失败：${error.message || String(error)}`, 'error');
            if (error.status === 401) showConnectionWarning(AUTH_WARNING);
          });
      });
    });
    $('connection-retry').addEventListener('click', retryConnection);

    $('timeline-kind').addEventListener('change', (event) => {
      state.timeline.kind = event.target.value;
      state.timeline.stickToBottom = true;
      refreshTimeline({ initial: true });
    });
    $('timeline-limit').addEventListener('change', (event) => {
      state.timeline.limit = Number(event.target.value) || DEFAULT_TIMELINE_LIMIT;
      state.timeline.stickToBottom = true;
      refreshTimeline({ initial: true });
    });
    $('timeline-auto').addEventListener('change', (event) => {
      state.timeline.auto = event.target.checked;
    });
    $('timeline-llm').addEventListener('change', (event) => {
      state.timeline.includeLLM = event.target.checked;
      state.timeline.stickToBottom = true;
      refreshTimeline({ initial: true });
    });
    $('timeline-refresh').addEventListener('click', () => {
      refreshTimeline({ initial: false });
    });
    $('timeline-scroll').addEventListener('scroll', () => {
      const scroller = $('timeline-scroll');
      state.timeline.stickToBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 48;
    });

    $('creative-refresh').addEventListener('click', () => {
      if (!state.status || !state.status.body) {
        toast('状态尚未加载。', 'error');
        return;
      }
      syncCreativeInputsFromStatus(state.status);
      toast('已读取当前身体数值。', 'ok');
    });
    $('creative-apply-stats').addEventListener('click', applyCreativeStats);
    $('creative-add-dining').addEventListener('click', () => addCreativePreset('diningTable'));
    $('creative-add-stomach').addEventListener('click', () => addCreativePreset('stomach'));
    $('creative-add-stool').addEventListener('click', addCreativeStoolToken);
    $('creative-add-gas').addEventListener('click', addCreativeGasToken);
    $('creative-clear-dining').addEventListener('click', () => clearCreativeTarget('diningTable', '餐桌'));
    $('creative-clear-stomach').addEventListener('click', () => clearCreativeTarget('stomach', '胃'));
    $('creative-clear-large').addEventListener('click', () => clearCreativeTarget('largeIntestine', '大肠'));
    $('custom-food-save').addEventListener('click', saveCustomFood);
    $('custom-food-cancel').addEventListener('click', () => {
      resetCustomFoodForm();
      toast('已清空自定义食物表单。', '');
    });
    $('auto-eat-enabled').addEventListener('change', (event) => {
      toggleAutoEatEnabled(event.target);
    });

    window.addEventListener('beforeunload', (event) => {
      if (!state.dirty && !creativeInputsDifferFromBaseline()) return;
      event.preventDefault();
      event.returnValue = '';
    });
    document.addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        if (!$('save-settings').disabled) {
          event.preventDefault();
          saveSettings();
        }
      }
    });
    initTabs();
    setupExternalSettingsButton();
  }

  async function boot() {
    bindUi();
    applyActionState();
    const form = $('settings-form');
    clear(form);
    form.append(el('p', { className: 'hint', text: '正在加载设置…' }));
    try {
      await loadBootstrap();
      ensurePolling();
    } catch (error) {
      if (error.status === 401) {
        showConnectionWarning(AUTH_WARNING);
      } else {
        showConnectionWarning(`加载设置失败：${error.message || String(error)}。可点击“重试”。`);
      }
      const formNode = $('settings-form');
      clear(formNode);
      formNode.append(el('p', { className: 'hint', text: '设置加载失败，请点击上方“重试”。' }));
      toast(`加载失败：${error.message || String(error)}`, 'error');
    }
  }

  boot();
})();
