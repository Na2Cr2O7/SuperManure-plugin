# @supermanure/settings-server

Standalone local WebUI and Node HTTP API for a SuperManure-compatible simulation backend. It has no browser-framework or DSH dependency; any agent-framework adapter can provide a `WorldSettingsBackend` and expose its link.

## API

- `GET /api/bootstrap` — core settings schema/values, status, presets, adapter info, timeline kinds, plus adapter-defined `adapterSchema` / `adapterValues` (for host-specific settings such as DSH model selection).
- `GET /api/status` — live status.
- `GET /api/timeline?limit=50&kind=&offset=0&includeLLM=1` — recent timeline events (newest slice) with labels and `llmPending` flags.
- `PATCH /api/settings` — validated settings patch. Keys not owned by the core schema are handed to the optional `hooks.adapterSettings` backend.
- `POST /api/action` — pause, resume, flush, unblock, eat, append_registry, reset, save, `narrate` (`eventId`), `creative` (raw creative request: `set`, `add`, `addToken`, `remove`, `clear`), and catalog actions: `save_custom_consumable` (`custom`), `delete_custom_consumable` (`name`), `set_auto_select` (`name`, `enabled`). Successful catalog actions return the refreshed `presets` in `data.presets` so the page can update without reloading unrelated forms.

The server binds to `127.0.0.1`, exchanges the link token for an HttpOnly cookie, and requires the `X-Supermanure-Request: 1` header plus same-origin validation for mutations.

## WebUI

The static UI is in `ui/` and is served by the same server:

- Windows 7-style interface built with [7.css](https://github.com/khang-nd/7.css) v0.21.1 (`ui/7.css`, MIT, © KhangND). The markup follows the semantic/accessibility requirements documented in the workspace's `7CSS/index.html`: real `<button>`/`<input>` elements, labels bound with `for`/`id`, `fieldset`/`legend` groups, `role="tablist"`/`role="tab"`/`role="tabpanel"` tabs, `role="progressbar"` bars, and semantic tables.
- Tabs: 状态 / 设置 / 时间线 / 预设 / 创造. Tabs are addressable via `#view-status`, `#view-settings`, `#view-timeline`, `#view-presets`, and `#view-creative`.
- The timeline tab uses the `/api/timeline` endpoint; it supports kind filtering, limit selection, hiding LLM text, manual and automatic refresh, and sticks to the bottom while new events arrive. Narration is lazy: each row has a “生成叙事 / 重新生成” button calling `action: "narrate"` with its event id; no model call happens automatically. The narration system prompt is an editable core setting (`world.narrationSystemPrompt`), rendered by the host with `{{name}}` and `{{description}}`.
- The status tab renders detailed dining-table and stomach queues from `getBodySummary()` (`diningTable` / `stomach`), refreshed with the live status. The creative tab also uses the `largeIntestine` token summaries and stale-key checks when deleting.
- The creative tab edits body values (saturation, bladder capacity, anti-bowel-syndrome, intestine defense, toilet health) and adds/removes/clears dining-table, stomach, and large-intestine contents. Requests go through `POST /api/action` with `action: "creative"`.
- The presets tab lists built-in and custom consumables (from `getPresetSummaries()`, including `source` and `autoSelect`), lets the user add/delete custom foods, and has a master `自动选择食物（总开关）` bound to `world.autoEatEnabled` plus an `允许自动选择` checkbox (with a real adjacent label for 7.css) for every entry. Catalog changes call the catalog actions above; the master switch PATCHes the core setting. Custom foods are also offered by the creative-tab add selectors and may be eaten by name like built-ins.
- `WorldSettingsBackend` accepts an optional `hooks.adapterSettings` contribution. It is merged after the core settings groups and the adapter owns validation/persistence for those keys.
- `WorldSettingsBackend` also accepts `hooks.onNarrationRequested`, which is awaited after `action: "narrate"` queues an event; adapters use this to wake their LLM pump immediately (including while the simulation is paused).

`createSettingsServer` loads the UI files from `ui/` at server creation. After changing any UI asset, recreate the settings server (or reload the DSH plugin) so the new assets are served.
