const bridge = window.AstrBotPluginView;

const $ = (id) => document.getElementById(id);
const els = {
  badge: $("state-badge"),
  error: $("error-banner"),
  bodyName: $("body-name"),
  statBody: $("stat-body"),
  statWorld: $("stat-world"),
  statSaturation: $("stat-saturation"),
  statSinceDefecation: $("stat-since-defecation"),
  statUrination: $("stat-urination"),
  statFood: $("stat-food"),
  statIntestine: $("stat-intestine"),
  statTimeline: $("stat-timeline"),
  statToilet: $("stat-toilet"),
  statPending: $("stat-pending"),
  ticker: $("ticker"),
  lastMessage: $("last-message"),
  lastError: $("last-error"),
  linkInput: $("settings-link"),
  copyBtn: $("copy-btn"),
  copyFeedback: $("copy-feedback"),
  provider: $("narration-provider"),
  persona: $("narration-persona"),
  togglePauseBtn: $("toggle-pause-btn"),
  saveBtn: $("save-btn"),
  resetBtn: $("reset-btn"),
  dataDir: $("data-dir"),
  refreshBtn: $("refresh-btn"),
};

const state = {
  summary: null,
  linkUrl: "",
  error: "",
  busy: false,
  copiedTimer: null,
};

function t(key, fallback) {
  const value = bridge.t(key, fallback);
  return value === undefined || value === null || value === "" ? fallback : value;
}

function formatNumber(value, digits = 1) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return "—";
  }
  return Number.isInteger(value) ? String(value) : value.toFixed(digits);
}

function formatElapsed(ticks) {
  const total = Math.max(0, Math.floor(Number(ticks) || 0));
  const days = Math.floor(total / 86400);
  const rest = total % 86400;
  const hours = Math.floor(rest / 3600);
  const minutes = Math.floor((rest % 3600) / 60);
  const seconds = rest % 60;
  if (days > 0) {
    return `${days}天${hours > 0 ? `${hours}小时` : ""}${minutes > 0 ? `${minutes}分钟` : ""}${seconds > 0 ? `${seconds}秒` : ""}`;
  }
  if (hours > 0) {
    return `${hours}小时${minutes > 0 ? `${minutes}分钟` : ""}${seconds > 0 ? `${seconds}秒` : ""}`;
  }
  if (minutes > 0) return `${minutes}分钟${seconds > 0 ? `${seconds}秒` : ""}`;
  return `${seconds}秒`;
}

// 插件页运行在不含 allow-modals 的 sandbox iframe 中，window.confirm 会静默返回
// false，因此使用页面内自绘确认框保证重置等操作可用。
function confirmDialog({ title, message, confirmText, cancelText, danger = false }) {
  return new Promise((resolve) => {
    const previousFocus = document.activeElement;
    let settled = false;
    const overlay = document.createElement("div");
    overlay.className = "confirm-overlay";
    const dialog = document.createElement("div");
    dialog.className = "confirm-dialog";
    dialog.setAttribute("role", "alertdialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "confirm-dialog-title");
    dialog.setAttribute("aria-describedby", "confirm-dialog-message");
    const heading = document.createElement("h2");
    heading.id = "confirm-dialog-title";
    heading.textContent = title;
    const body = document.createElement("p");
    body.id = "confirm-dialog-message";
    body.textContent = message;
    const actions = document.createElement("div");
    actions.className = "confirm-actions";
    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "btn";
    cancelBtn.textContent = cancelText;
    const acceptBtn = document.createElement("button");
    acceptBtn.type = "button";
    acceptBtn.className = danger ? "btn danger" : "btn primary";
    acceptBtn.textContent = confirmText;
    const close = (result) => {
      if (settled) {
        return;
      }
      settled = true;
      document.removeEventListener("keydown", onKeyDown, true);
      overlay.remove();
      if (previousFocus && typeof previousFocus.focus === "function") {
        try {
          previousFocus.focus();
        } catch (_) {
          // ignore detached focus target
        }
      }
      resolve(result);
    };
    const onKeyDown = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close(false);
      } else if (event.key === "Tab") {
        event.preventDefault();
        (document.activeElement === cancelBtn ? acceptBtn : cancelBtn).focus();
      }
    };
    cancelBtn.addEventListener("click", () => close(false));
    acceptBtn.addEventListener("click", () => close(true));
    overlay.addEventListener("mousedown", (event) => {
      if (event.target === overlay) {
        close(false);
      }
    });
    actions.append(cancelBtn, acceptBtn);
    dialog.append(heading, body, actions);
    overlay.append(dialog);
    document.addEventListener("keydown", onKeyDown, true);
    document.body.append(overlay);
    cancelBtn.focus();
  });
}

function applyI18n() {
  document.querySelectorAll("[data-i18n]").forEach((node) => {
    const key = node.getAttribute("data-i18n");
    const fallback = node.textContent || "";
    node.textContent = t(key, fallback);
  });
  document.querySelectorAll("[data-i18n-placeholder]").forEach((node) => {
    const key = node.getAttribute("data-i18n-placeholder");
    const fallback = node.getAttribute("placeholder") || "";
    node.setAttribute("placeholder", t(key, fallback));
  });
  document.title = t("views.panel.title", "超级肥料插件");
  render();
}

function setError(message) {
  state.error = typeof message === "string" ? message.trim() : "";
  if (state.error) {
    els.error.textContent = `${t("views.panel.error_prefix", "出错了：")}${state.error}`;
    els.error.hidden = false;
  } else {
    els.error.hidden = true;
    els.error.textContent = "";
  }
}

function setBusy(busy) {
  state.busy = busy;
  for (const button of [els.togglePauseBtn, els.saveBtn, els.resetBtn, els.refreshBtn, els.copyBtn]) {
    if (button) {
      button.disabled = busy;
    }
  }
}

function render() {
  const summary = state.summary;
  if (!summary) {
    els.badge.textContent = t("views.panel.loading", "加载中…");
    els.badge.className = "badge";
    return;
  }

  const { body = {}, world = {}, narration = {} } = summary;
  let badgeText = t("views.panel.running", "运行中");
  let badgeClass = "running";
  if (summary.enabled === false) {
    badgeText = t("views.panel.disabled", "已禁用推进");
    badgeClass = "disabled";
  } else if (summary.paused) {
    badgeText = t("views.panel.paused", "已暂停");
    badgeClass = "paused";
  }
  els.badge.textContent = badgeText;
  els.badge.className = `badge ${badgeClass}`;

  els.bodyName.textContent = body.name || "—";
  els.statBody.textContent = body.name
    ? `${body.name} · 第 ${body.day ?? "—"} 天（${formatNumber(body.dayTick, 0)} / ${formatNumber(world.tps, 0)} tick·s⁻¹）`
    : "—";
  els.statWorld.textContent = `已推进 ${formatNumber(world.elapsed, 0)} tick · tps ${formatNumber(world.tps, 0)}`;
  els.statSaturation.textContent =
    typeof body.saturation === "number" ? `${formatNumber(body.saturation, 1)}` : "—";
  els.statSinceDefecation.textContent =
    typeof body.sinceLastDefecationTicks === "number"
      ? formatElapsed(body.sinceLastDefecationTicks)
      : "尚无记录";
  els.statUrination.textContent =
    typeof body.urination === "number" ? `${formatNumber(body.urination, 1)} mL` : "—";
  els.statFood.textContent = `${body.diningCount ?? 0} 份 / ${body.stomachCount ?? 0} 份`;
  els.statIntestine.textContent = `${body.solidTokenCount ?? 0} 块 / ${body.gasTokenCount ?? 0} 团`;
  els.statTimeline.textContent = `${body.timelineCount ?? 0} 条事件`;

  const toilet = body.toilet;
  if (toilet && typeof toilet === "object") {
    const clogged = toilet.locked || toilet.cloggedFactor ? " · 堵塞中" : "";
    els.statToilet.textContent = `库存 ${toilet.stockCount ?? 0} · 健康 ${formatNumber(toilet.health, 1)}${clogged}`;
  } else {
    els.statToilet.textContent = body.inToilet ? "使用中" : "空闲 / 无厕所数据";
  }
  els.statPending.textContent = `${summary.pendingNarration ?? 0}`;
  els.ticker.textContent = summary.ticker || "—";

  if (body.lastMessage) {
    els.lastMessage.textContent = `最近消息：${body.lastMessage}`;
    els.lastMessage.hidden = false;
  } else {
    els.lastMessage.hidden = true;
  }
  if (body.lastGenerationError) {
    els.lastError.textContent = `最近生成错误：${body.lastGenerationError}`;
    els.lastError.hidden = false;
  } else {
    els.lastError.hidden = true;
  }

  const provider = narration.provider || "";
  const persona = narration.persona || "";
  els.provider.textContent = provider || t("views.panel.follow_default", "跟随 AstrBot 默认");
  els.persona.textContent = persona || t("views.panel.follow_default", "跟随 AstrBot 默认");

  els.togglePauseBtn.textContent = summary.paused
    ? t("views.panel.resume", "恢复")
    : t("views.panel.pause", "暂停");

  els.dataDir.textContent = summary.dataDir || "—";

  if (state.linkUrl) {
    if (els.linkInput.value !== state.linkUrl) {
      els.linkInput.value = state.linkUrl;
    }
  } else {
    els.linkInput.value = "";
  }
}

async function refresh() {
  try {
    const [summary, link] = await Promise.all([
      bridge.apiGet("summary"),
      bridge.apiGet("settings-link"),
    ]);
    state.summary = summary || null;
    if (link && (link.linkUrl || link.url)) {
      state.linkUrl = link.linkUrl || link.url;
    }
    setError("");
  } catch (error) {
    setError(error instanceof Error ? error.message : String(error || "未知错误"));
  }
  render();
}

async function sendAction(action, extra = {}) {
  if (state.busy) {
    return;
  }
  setBusy(true);
  try {
    await bridge.apiPost("action", { action, ...extra });
    setError("");
    await refresh();
  } catch (error) {
    setError(error instanceof Error ? error.message : String(error || "未知错误"));
  } finally {
    setBusy(false);
    render();
  }
}

function showFeedback(text, isError = false) {
  els.copyFeedback.textContent = text;
  els.copyFeedback.classList.toggle("error", isError);
  els.copyFeedback.hidden = false;
  if (state.copiedTimer) {
    clearTimeout(state.copiedTimer);
  }
  state.copiedTimer = setTimeout(() => {
    els.copyFeedback.hidden = true;
    state.copiedTimer = null;
  }, 2600);
}

async function copyLink() {
  const value = state.linkUrl || els.linkInput.value;
  if (!value) {
    showFeedback(t("views.panel.link_unavailable", "暂未取得设置页链接"), true);
    return;
  }
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(value);
      showFeedback(t("views.panel.copied", "已复制链接"));
      return;
    }
    throw new Error("clipboard unavailable");
  } catch {
    // Sandboxed iframe without same-origin permission: fall back to execCommand.
    try {
      els.linkInput.focus();
      els.linkInput.select();
      els.linkInput.setSelectionRange(0, value.length);
      const ok = document.execCommand("copy");
      if (!ok) {
        throw new Error("execCommand failed");
      }
      showFeedback(t("views.panel.copied", "已复制链接"));
    } catch {
      showFeedback(t("views.panel.copy_failed", "复制失败，请手动选中链接复制"), true);
    }
  }
}

els.refreshBtn.addEventListener("click", async () => {
  if (state.busy) {
    return;
  }
  setBusy(true);
  try {
    await refresh();
  } finally {
    setBusy(false);
    render();
  }
});

els.copyBtn.addEventListener("click", copyLink);
els.linkInput.addEventListener("focus", () => els.linkInput.select());

els.togglePauseBtn.addEventListener("click", () => {
  const paused = Boolean(state.summary && state.summary.paused);
  void sendAction(paused ? "resume" : "pause");
});

els.saveBtn.addEventListener("click", () => {
  void sendAction("save");
});

els.resetBtn.addEventListener("click", async () => {
  const confirmed = await confirmDialog({
    title: t("views.panel.confirm_title", "确认重置"),
    message: t(
      "views.panel.reset_confirm",
      "确定要重置世界吗？当前身体状态、时间线与叙事都会被清空，且无法撤销。",
    ),
    confirmText: t("views.panel.confirm_reset", "重置"),
    cancelText: t("views.panel.confirm_cancel", "取消"),
    danger: true,
  });
  if (!confirmed) {
    return;
  }
  void sendAction("reset", { confirm: true });
});

async function main() {
  try {
    await bridge.ready();
  } catch (error) {
    setError(error instanceof Error ? error.message : String(error || ""));
  }
  applyI18n();
  bridge.onContext(() => applyI18n());
  await refresh();
  setInterval(() => {
    if (!state.busy && document.visibilityState !== "hidden") {
      void refresh();
    }
  }, 5000);
}

void main();
