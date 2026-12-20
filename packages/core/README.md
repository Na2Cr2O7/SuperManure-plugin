# @supermanure/core

Framework-agnostic TypeScript simulation core for 超级肥料插件（SuperManure）. It has no file, network, timer, React, or DSH dependency: hosts supply the clock/tick driver, persistence, narration LLM, and UI.

代码 Agent 修改本包前请先读 [AGENTS.md](./AGENTS.md)：其中说明了模块边界、tick 顺序、惰性叙事状态机、快照兼容性和常见改动清单。

```ts
import {
  World,
  createPreset,
  runOperation,
} from '@supermanure/core';

const world = new World({ seed: 1 });
const body = world.ensureBody(); // 使用内置默认人设
body.addConsumablesToDiningTable(createPreset('白米饭', 1, world.settings));

world.tick(20); // one tick = one game second at TPS 20
console.log(runOperation(world, body.id, 'status').text);

const snapshot = world.toJSON();             // persist this
const restored = World.fromJSON(snapshot);   // resume with identical RNG state
```

Key exports:

- `World`, `Body`, `StoolToken`, `Toilet`, `Consumable`, presets and the `runOperation` facade.
- `SETTINGS_GROUPS`, `getSettingsValues`, `applySettingsPatch` for schema-driven settings UI.
- `World.toJSON()` / `World.fromJSON()` snapshots, with a versioned envelope.
- `getBodySummary()` includes detailed `diningTable`, `stomach`, and `largeIntestine` queue entries (with stable keys for deletion).
- `applyCreative()` / `ECreativeStatus()` (and `runOperation(world, bodyId, 'creative', { creative })`) expose creative-mode edits: body values plus add/remove/clear for dining table, stomach, and large-intestine tokens.
- `DEFAULT_NAME` / `DEFAULT_DESCRIPTION` define the bundled default persona used by new worlds. `upgradeLegacyDefaults(world)` explicitly upgrades only untouched legacy default persona/prompt data after loading a user snapshot; `World.fromJSON()` itself remains a lossless round-trip.
- Lazy narration: `World.requestNarrationForEvent(bodyId, eventId)` builds one event's prompt only on demand; `takeNarrationRequests()` plus `completeNarration` / `failNarration` handle the asynchronous host side. `world.settings.narrationSystemPrompt` is the editable system prompt (`{{name}}`, `{{description}}`); `buildNarrationUserPrompt()` is the built-in user prompt builder.
- `prompts.ts` holds the provisional narration prompt templates.

`packages/core` is the canonical source. The top-level `core/` directory is a synchronized copy for reuse in other agent-framework adapters; the repository build regenerates it with `scripts/sync-core.mjs`.
