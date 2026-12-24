"""Generate the embedded MaiBot custom-page HTML from the local settings UI.

The MaiBot dashboard renders custom pages in a sandboxed ``srcDoc`` iframe
(CSP ``default-src 'none'``, no same-origin, no network).  This script inlines
the complete 7.css settings UI and adds a ``fetch`` shim that routes API calls
through ``window.maibot.query`` / ``window.maibot.action`` (declared in
``webui.json``), so the full SuperManure settings page works inside MaiBot's
WebUI without a separate origin, token or cookie.

Run from anywhere::

    python scripts/build_embedded_html.py
"""

from __future__ import annotations

import re
from pathlib import Path

PLUGIN_DIR = Path(__file__).resolve().parents[1]
UI_DIR = PLUGIN_DIR / "packages_py" / "settings_server_py" / "ui"
OUTPUT = PLUGIN_DIR / "views" / "embedded.html"

FETCH_SHIM = r"""
<script>
(() => {
  const bridge = window.maibot;
  if (!bridge || !bridge.ready) {
    document.body.innerHTML = '<p style="padding:16px">MaiBot WebUI 桥接未就绪，请刷新页面。</p>';
    return;
  }
  const asResponse = (envelope) => {
    // MaiBot's custom-page RPC wraps plugin @API returns as { success, result }.
    const result = envelope && typeof envelope === 'object' && 'result' in envelope
      ? envelope.result
      : envelope;
    const ok = !(result && result.ok === false);
    return new Response(JSON.stringify(result), {
      status: ok ? 200 : 400,
      headers: { 'content-type': 'application/json; charset=utf-8' },
    });
  };
  window.fetch = async (input, options = {}) => {
    await bridge.ready;
    const raw = typeof input === 'string' ? input : (input && input.url) || '/';
    const url = new URL(raw, 'http://supermanure.local');
    const method = String(options.method || 'GET').toUpperCase();
    let body = options.body;
    if (typeof body === 'string') {
      try { body = JSON.parse(body); } catch (_) { body = {}; }
    }
    const path = url.pathname;
    if (method === 'GET' && path === '/api/bootstrap') {
      return asResponse(await bridge.query('webui_get', { path: 'bootstrap' }));
    }
    if (method === 'GET' && path === '/api/status') {
      return asResponse(await bridge.query('webui_get', { path: 'status' }));
    }
    if (method === 'GET' && path === '/api/timeline') {
      const params = url.searchParams;
      const query = {};
      // 与独立服务器一致：limit/offset 必须以数字传给后端，字符串会被忽略并回退默认值 50。
      for (const key of ['limit', 'offset']) {
        if (!params.has(key)) continue;
        const value = Number(params.get(key));
        if (Number.isFinite(value)) query[key] = value;
      }
      if (params.has('kind') && params.get('kind')) {
        query.kind = params.get('kind');
      }
      if (params.has('includeLLM')) {
        query.includeLLM = !['0', 'false'].includes(params.get('includeLLM'));
      }
      return asResponse(await bridge.query('webui_get', {
        path: 'timeline',
        queryJson: JSON.stringify(query),
      }));
    }
    if (method === 'PATCH' && path === '/api/settings') {
      const patch = body && typeof body.patch === 'object' ? body.patch : {};
      return asResponse(await bridge.action('webui_patch', {
        patchJson: JSON.stringify(patch),
      }));
    }
    if (method === 'POST' && path === '/api/action') {
      const action = body && typeof body.action === 'string' ? body.action : '';
      const args = {};
      if (body && typeof body === 'object') {
        for (const [key, value] of Object.entries(body)) {
          if (key !== 'action') args[key] = value;
        }
      }
      return asResponse(await bridge.action('webui_action', {
        action,
        argsJson: JSON.stringify(args),
      }));
    }
    return new Response(JSON.stringify({ ok: false, error: '未知设置接口: ' + method + ' ' + path }), {
      status: 404,
      headers: { 'content-type': 'application/json; charset=utf-8' },
    });
  };
})();
</script>
"""


def build() -> str:
    seven_css = (UI_DIR / "7.css").read_text(encoding="utf-8")
    style_css = (UI_DIR / "style.css").read_text(encoding="utf-8")
    html = (UI_DIR / "index.html").read_text(encoding="utf-8")
    app_js = (UI_DIR / "app.js").read_text(encoding="utf-8")

    # Keep only the body markup; drop <head>, stylesheet links and app.js tag.
    body = re.search(r"<body[^>]*>([\s\S]*)</body>", html, flags=re.IGNORECASE)
    if body is None:
        raise ValueError("index.html 缺少 <body> 标签")
    fragment = body.group(1)
    fragment = re.sub(r'<script\s+src="/app\.js"\s*></script>', "", fragment, flags=re.IGNORECASE)
    fragment = re.sub(r'<link\s+rel="stylesheet"[^>]*>', "", fragment, flags=re.IGNORECASE)

    # Escape closing script tags inside JS so inline script cannot break out.
    safe_app_js = app_js.replace("</script>", "<\\/script>")
    document = (
        "<style>\n" + seven_css + "\n</style>\n"
        "<style>\n" + style_css + "\n</style>\n"
        + fragment.strip() + "\n"
        + FETCH_SHIM.strip() + "\n"
        + "<script>\n" + safe_app_js + "\n</script>\n"
    )
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT.write_text(document, encoding="utf-8")
    return document


if __name__ == "__main__":
    doc = build()
    print(f"wrote {OUTPUT} ({len(doc.encode('utf-8'))} bytes)")
