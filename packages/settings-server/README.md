# @supermanure/settings-server

Standalone local WebUI and Node HTTP API for a SuperManure-compatible simulation backend. It has no browser-framework or DSH dependency; any agent-framework adapter can provide a `WorldSettingsBackend` and expose its link.

## API

- `GET /api/bootstrap` — core settings schema/values, status, presets, adapter info, timeline kinds, plus adapter-defined `adapterSchema` / `adapterValues` (for host-specific settings such as DSH model selection).
- `GET /api/status` — live status.
- `GET /api/timeline?limit=50&kind=&offset=0&includeLLM=1` — recent timeline events (newest slice) with labels and `llmPending` flags.
- `PATCH /api/settings` — validated settings patch. Keys not owned by the core schema are handed to the optional `hooks.adapterSettings` backend.
- `POST /api/action` — pause, resume, flush, unblock, eat, append_registry, reset, save.

The server binds to `127.0.0.1`, exchanges the link token for an HttpOnly cookie, and requires the `X-Supermanure-Request: 1` header plus same-origin validation for mutations.

## WebUI

The static UI is in `ui/` and is served by the same server:

- Windows 7-style interface built with [7.css](https://github.com/khang-nd/7.css) v0.21.1 (`ui/7.css`, MIT, © KhangND). The markup follows the semantic/accessibility requirements documented in the workspace's `7CSS/index.html`: real `<button>`/`<input>` elements, labels bound with `for`/`id`, `fieldset`/`legend` groups, `role="tablist"`/`role="tab"`/`role="tabpanel"` tabs, `role="progressbar"` bars, and semantic tables.
- Tabs: 状态 / 设置 / 时间线 / 预设. Tabs are addressable via `#view-status`, `#view-settings`, `#view-timeline`, and `#view-presets`.
- The timeline tab uses the `/api/timeline` endpoint; it supports kind filtering, limit selection, hiding LLM text, manual and automatic refresh, and sticks to the bottom while new events arrive.
- The status tab renders detailed dining-table and stomach queues from `getBodySummary()` (`diningTable` / `stomach`), refreshed with the live status.
- `WorldSettingsBackend` accepts an optional `hooks.adapterSettings` contribution. It is merged after the core settings groups and the adapter owns validation/persistence for those keys.

`createSettingsServer` loads the UI files from `ui/` at server creation. After changing any UI asset, recreate the settings server (or reload the DSH plugin) so the new assets are served.
