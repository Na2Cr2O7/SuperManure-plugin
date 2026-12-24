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
- `applyCreative()` / `ECreativeStatus()` (and `runOperation(world, bodyId, 'creative', { creative })`) expose creative-mode edits: body values, all six nutrition counters (`carbohydrate`, `protein`, `fat`, `vitaminD`, `hydrogenoxide`, `fiber`), plus add/remove/clear for dining table, stomach, and large-intestine tokens.
- `getPresetSummaries(world)` merges the 27 built-in presets with `world.customConsumables`; each entry includes `source` and the effective `autoSelect` flag. `saveCustomConsumable()` / `deleteCustomConsumable()` / `setConsumableAutoSelect()` (and the matching operations) manage the custom-food catalog and switches. `createConsumablesForWorld()` is the shared name resolver used by eating, previews, and creative-mode insertion.
- Automatic food selection lives in `Body._autoSelectFood()`: `world.settings.autoEatEnabled` is the master switch; when off it clears any pending target without forgetting per-food flags. Hunger below 20 starts a target-30 episode; at in-game 07:30 / 12:30 / 18:30 a target-90 meal episode starts even when not hungry. Enabled foods are chosen randomly and added to the dining table until the projected/actual satiety target is met. New worlds enable ordinary built-in foods and custom foods by default; creation-mode presets and medicines start disabled. `autoEat` events and `body.autoEatTarget` are persisted in snapshots.
- Satiety is derived from nutrition: `Nutrition.saturationFactor()` is `kcal × 0.04` (the old `× 0.4` value divided by 10). `Consumable` sets `saturation` from that formula, and `consumableFromJSON()` ignores stale serialized `saturation` values and recomputes them, so existing custom and queued foods use the new scale after loading.
- Scheduled hydration (`Body._tickHydration()`) runs after automatic food selection: each day from 06:00 to 22:00, four four-hour windows each draw one random `dayTick` via `world.rng` for one serving of 「白开水」 (500 mL). The plan is stored in `Body.waterPlanDay` / `Body.waterPlan` (null = not planned, number = target dayTick, -1 = handled/skipped) and is part of snapshots. It only plans/serves while `world.settings.autoEatEnabled` and `world.autoSelectPresets.has('白开水')` are both true; when enabled it pushes one water clone onto the dining table and records an `autoEat` event with `reason: 'hydration'`, `slot` and `scheduledTick`. It is independent of `autoEatTarget`, and `DayReset()` clears the plan.
- `buildRoleStateReport(world, bodyId)` returns a compact, read-only role snapshot for host context injection. Conversation/session injection itself belongs to the host adapter, not core.
- Toilet capacity (`MaxStockStool`) is checked against solid mass in grams and urine volume in millilitres separately. Gas tokens may remain available to odor and flush reporting, but they never consume toilet capacity or count as stored contents (`Toilet.storedItemCount()`, `getBodySummary().toilet.stockCount`).
- `body.autoFlushToilet` (default `true`) makes the character flush once when leaving the toilet. `Toilet.flush(true)` marks the success event with `auto: true`; locked/no-water failures are logged as automatic flush events while leaving stored contents untouched. Disable it to require manual flushing. Old snapshots default to enabled.
- `describeBristolStoolScale()` maps the internal ×100 Bristol value to its nearest 1–7 grade plus a short texture explanation (for example `570` → "接近 6 型：蓬松的糊状…"), and `formatDuration(ticks)` turns durations into readable Chinese spans such as `3650` → "1小时50秒". `Body.emit()` event text and narration prompts use both. `estimateDefecationTicks(mass, bristolScale)` (and `StoolToken.defecateTicks()` for solids) uses the supplied model `250 + 6950*(1-v^0.5)*exp(-0.2*u) + 50*v*(u-1)` with clamped `u=(mass-450)/50`, `v=(bristolScale-100)/600`, divided by `(700-9*bristolScale)/(-200)`: `f(450,100)=7200`, `f(500,700)=250/28≈8.93`. Pass the internal ×100 Bristol scale, not the 1–7 grade. Gas keeps the older `ceil(volume/200)` estimate.
- Large-intestine consolidation is two-sided: `Body.getStoolTokenSplitMess(bristol)` is the target chunk mass (`1000 × (20/1000)^((bristol/100−1)/6)`: `100 → 1000g`, `400 → 141.4g`, `700 → 20g`). `_largeIntestineTrim()` groups solids by nearest Bristol grade, merges all tokens in a group, then re-splits the merged mass into target-size chunks (the remainder stays as the final chunk, capped by `MaxStoolTokensPerSplit`). Total solid mass is preserved; gas still moves to the end and merges there.
- Food Bristol values are **computed**, not configured: `Consumable.bristolStoolScale` is a read-only getter calling `estimateBristolStoolScale(nutrition)` (water/fiber softening, excess unsupported fiber penalty, protein/fat hardening, small carb contribution). Custom-food/preset inputs no longer accept Bristol; legacy snapshot values are ignored by `consumableFromJSON()`. `Consumable.digest()` derives base faecal water via `bristolWaterPercent()` (type 1 ≈55%, type 4 75%, type 7 92%) and then applies the existing vitamin-D excess adjustment. Creative-mode direct `addToken` still accepts a manual Bristol value.
- Solid tokens continue to lose `fluidP` in the large intestine; each tick also applies the `bristolStoolScaleFromWaterPercent()` inverse-map delta for that water loss to `bristolStoolScale` (clamped 100–700). The delta preserves offsets introduced by digestion, vitamin D, or medicine, so stool gradually hardens without a jump on entry. Gas tokens neither dehydrate nor change Bristol grade.
- `Body.getStoolDehydrationResistance()` multiplies the anti-bowel-syndrome base resistance by `clamp(DefaultManureFactor, 0.01, 100)`: factor `1` is the baseline, lower values accelerate water loss (`0.5` → 2×, `0.01` → 100×), higher values slow it (`2` → 0.5×, `100` → 0.01×). `_enterocinesia()` refreshes every solid token's resistance from the body before ticking, so changing the factor applies to existing stool immediately.
- Vitamin D excess is controlled by `world.settings.vitaminDExcessThreshold` (default `1250` μg, schema `world.vitaminDExcessThreshold`, minimum 1): `getVitaminDExcessRatio()` is `clamp((nutrition.vitaminD − threshold) / threshold, 0, 90)`. `oneDayNutrition.vitaminD` only drives daily settlement. Cod-liver oil (`鱼肝油`) provides `1` μg vitamin D per serving; legacy snapshots without the threshold default to 1250.
- `Body.lastDefecationTick` stores the absolute tick of the latest solid defecation event (including incontinence) and is snapshotted; old snapshots fall back to the last `defecate` event in the timeline. `getTicksSinceLastDefecation()` returns elapsed game ticks or `null`. `EAgentstatus()`, the role-state report, the WebUI live status, defecation-reflex toilet-entry events, and the top-level faecal/urinary incontinence events show the elapsed time (`前往厕所（排便反射，距上次排便 …）` / `…失禁：…，距上次排便 …`, with `data.sinceLastDefecationTicks`). Leave-toilet narration prompts explicitly prepend the elapsed time at leaving; legacy defecation-reflex entry prompts without the wording compute it from the preceding `defecate` event, and faecal/urinary incontinence prompt templates include `sinceLastDefecationText`.
- Toilet visits still run instantaneously, but `Body._applyToiletVisitTiming()` retimes the visit's events when leaving and calls `World.advanceClockSilently()`: +60 ticks from entering to the first excretion, each subsequent `defecate`/`flatulence` contributes its stored `defecateTicks`, each flush gets +120 before and +30 after, and the final departure is at the resulting clock. Silently jumped ticks advance `elapsed` and every body's `day`/`dayTick` without running digestion or hunger, but every crossed midnight runs `DayReset()` (nutrition settlement + day event) and the timeline is stably re-sorted by tick. Each faecal or urinary incontinence episode adds a single +600 ticks after its events.
- `DEFAULT_NAME` / `DEFAULT_DESCRIPTION` define the bundled default persona used by new worlds. `upgradeLegacyDefaults(world)` explicitly upgrades only untouched legacy default persona/prompt data after loading a user snapshot; `World.fromJSON()` itself remains a lossless round-trip.
- Lazy narration: `World.requestNarrationForEvent(bodyId, eventId)` builds one event's prompt only on demand; `takeNarrationRequests()` plus `completeNarration` / `failNarration` handle the asynchronous host side. `world.settings.narrationSystemPrompt` is the editable system prompt (`{{name}}`, `{{description}}`); `buildNarrationUserPrompt()` is the built-in user prompt builder.
- `prompts.ts` holds the provisional narration prompt templates.

`packages/core` is the single source package; host adapters consume it through the workspace dependency `@supermanure/core`. There is no top-level source copy to synchronize.

## Android WebView 81 compatibility（Android 低版本 WebView 兼容）

`core` avoids ES2021+ built-in methods that are missing on Android System WebView 81 (Chromium 81), so the Android WebView host does not need global prototype polyfills:

- `prompts.ts` — `renderNarrationSystemPrompt()` uses `split().join()` instead of `String.prototype.replaceAll()`（Chrome 85+，影响叙事提示词渲染）。
- `timeline.ts` — `Timeline.at()` computes negative indices manually instead of `Array.prototype.at()`（Chrome 92+，影响时间线与创意模式删除 token）。

Behaviour is identical to the native APIs (including negative indices and literal replacement). `TokenQueue.replaceAll()` is a core-defined queue method, not `String.prototype.replaceAll`, and is unchanged. Keep this constraint when adding new core code that runs in the Android WebView host.
