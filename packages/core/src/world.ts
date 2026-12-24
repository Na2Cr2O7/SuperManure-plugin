import { SNAPSHOT_VERSION } from './constants.js';
import { Body, type BodyData } from './body.js';
import {
  defaultAutoSelectPresetNames,
  isBuiltinPresetName,
} from './catalog.js';
import {
  type Consumable,
  ConsumableRegistry,
  consumableFromJSON,
  type ConsumableJSON,
} from './consumables.js';
import {
  DEFAULT_DESCRIPTION,
  DEFAULT_NAME,
  LEGACY_DEFAULT_DESCRIPTION,
  LEGACY_DEFAULT_NAME,
} from './defaults.js';
import { Nutrition, type NutritionData } from './nutrition.js';
import { buildNarrationUserPrompt } from './narration.js';
import {
  DEFAULT_NARRATION_SYSTEM_PROMPT,
  LEGACY_NARRATION_SYSTEM_PROMPT,
  renderNarrationSystemPrompt,
} from './prompts.js';
import { SeededRng, type Rng } from './rng.js';
import {
  createDefaultWorldSettings,
  type WorldSettings,
} from './settings.js';
import type { TimelineEvent } from './timeline.js';

export interface NarrationRequest {
  eventId: number;
  bodyId: string;
  prompt: string;
  system: string;
  kind: string;
}

export interface WorldData {
  version: number;
  settings: {
    tps: number;
    autoEatEnabled: boolean;
    Duplication: number;
    oneDayNutrition: NutritionData;
    vitaminDExcessThreshold: number;
    MaxStoolTokensPerSplit: number;
    TimelineMaxEvents: number;
    narrationSystemPrompt: string;
  };
  bodies: BodyData[];
  registry: ConsumableJSON[];
  rngState: number;
  elapsed: number;
  nextEventId: number;
  /** Names of built-in presets currently allowed to be auto-selected. */
  autoSelectPresets?: string[];
  /** User-created food templates; cleared only by editing the catalog, not by reset(). */
  customConsumables?: ConsumableJSON[];
}

export interface WorldOptions {
  seed?: number;
  rng?: Rng;
  settings?: Partial<WorldSettings>;
}

export interface NarrationRequestResult {
  ok: boolean;
  text: string;
}

export class World {
  settings: WorldSettings;
  bodies = new Map<string, Body>();
  rng: Rng;
  registry = new ConsumableRegistry();
  elapsed = 0;
  nextEventId = 1;
  autoSelectPresets = new Set<string>(defaultAutoSelectPresetNames());
  customConsumables: Consumable[] = [];
  private pendingNarrations: NarrationRequest[] = [];

  constructor(options: WorldOptions = {}) {
    this.settings = createDefaultWorldSettings();
    if (options.settings) {
      const incoming = options.settings;
      if (incoming.oneDayNutrition !== undefined) {
        const need = incoming.oneDayNutrition as unknown;
        this.settings.oneDayNutrition = need instanceof Nutrition
          ? need
          : Nutrition.from(need as NutritionData);
      }
      const { oneDayNutrition: _ignored, ...rest } = incoming;
      Object.assign(this.settings, rest);
    }
    this.rng = options.rng ?? new SeededRng(options.seed);
  }

  createBody(
    id = 'default',
    name = DEFAULT_NAME,
    description = DEFAULT_DESCRIPTION,
  ): Body {
    if (this.bodies.has(id)) throw new Error(`body already exists: ${id}`);
    const body = new Body(this, id, name, description);
    this.bodies.set(id, body);
    return body;
  }

  ensureBody(
    id = 'default',
    name = DEFAULT_NAME,
    description = DEFAULT_DESCRIPTION,
  ): Body {
    return this.bodies.get(id) ?? this.createBody(id, name, description);
  }

  getBody(id = 'default'): Body {
    const body = this.bodies.get(id);
    if (!body) throw new Error(`body not found: ${id}`);
    return body;
  }

  /**
   * Clear the simulated world while keeping the tuned world settings.
   * Event ids stay monotonic so an in-flight narration can never resolve
   * against an unrelated event created after the reset.
   */
  reset(seed?: number): void {
    this.bodies.clear();
    this.registry = new ConsumableRegistry();
    this.rng = new SeededRng(seed);
    this.elapsed = 0;
    this.pendingNarrations = [];
  }

  recordEvent(
    body: Body,
    kind: string,
    text: string,
    data: Record<string, unknown> = {},
  ): TimelineEvent {
    const id = this.nextEventId;
    this.nextEventId += 1;
    return body.timeline.record(id, body._absoluteTick(), kind, text, data);
  }

  tick(ticks = 1): void {
    const n = Math.max(0, Math.trunc(ticks));
    for (let i = 0; i < n; i += 1) {
      this.elapsed += 1;
      for (const body of this.bodies.values()) body.tick();
    }
  }

  /**
   * Jump the shared clock without running ordinary per-tick simulation (used
   * for toilet visit and incontinence time costs). Every body clock is
   * advanced by the same amount; crossed midnights still call DayReset for
   * nutrition settlement and day-event recording.
   */
  advanceClockSilently(ticks: number): void {
    const delta = Math.max(0, Math.trunc(ticks));
    if (delta === 0) return;
    this.elapsed += delta;
    for (const body of this.bodies.values()) body.advanceClockSilently(delta);
  }

  /**
   * Lazy narration: only an explicit request for one timeline event queues an
   * LLM call. The user prompt is rebuilt from stored event data at request time.
   */
  requestNarrationForEvent(bodyId: string, eventId: number): NarrationRequestResult {
    const body = this.bodies.get(bodyId);
    if (!body) return { ok: false, text: `身体不存在：${bodyId}` };
    const event = body.timeline.events.find((item) => item.id === eventId);
    if (!event) return { ok: false, text: `事件 #${eventId} 不存在或已被时间线丢弃。` };
    if (event.llmPending) {
      return { ok: false, text: `事件 #${eventId} 的叙事文本正在生成中。` };
    }
    const prompt = buildNarrationUserPrompt(body, event);
    const system = renderNarrationSystemPrompt(
      this.settings.narrationSystemPrompt,
      body.name,
      body.description,
    );
    event.llmPrompt = prompt;
    event.llmText = null;
    event.llmError = null;
    body.lastGenerationError = null;
    this.pendingNarrations.push({
      eventId: event.id,
      bodyId: body.id,
      prompt,
      system,
      kind: event.kind,
    });
    return { ok: true, text: `已请求为事件 #${eventId} 生成叙事文本。` };
  }

  takeNarrationRequests(): NarrationRequest[] {
    if (this.pendingNarrations.length === 0) return [];
    return this.pendingNarrations.splice(0, this.pendingNarrations.length);
  }

  private locateEvent(bodyId: string, eventId: number): {
    body: Body;
    event: TimelineEvent | undefined;
  } | null {
    const body = this.bodies.get(bodyId);
    if (!body) return null;
    return { body, event: body.timeline.events.find((item) => item.id === eventId) };
  }

  completeNarration(bodyId: string, eventId: number, text: string): boolean {
    const found = this.locateEvent(bodyId, eventId);
    if (!found) return false;
    found.body.lastMessage = text;
    found.body.lastGenerationError = null;
    if (found.event) {
      found.event.llmText = text;
      found.event.llmError = null;
    }
    return found.event !== undefined;
  }

  failNarration(bodyId: string, eventId: number, error: string): void {
    const found = this.locateEvent(bodyId, eventId);
    if (!found) return;
    found.body.lastGenerationError = error;
    if (found.event) found.event.llmError = error;
  }

  failAllPendingNarrations(reason: string): void {
    const pending = this.pendingNarrations.splice(0, this.pendingNarrations.length);
    for (const request of pending) {
      this.failNarration(request.bodyId, request.eventId, reason);
    }
  }

  failInterruptedNarrations(): void {
    for (const body of this.bodies.values()) {
      for (const event of body.timeline.events) {
        if (event.llmPending) event.llmError = '生成被中断（宿主重启）';
      }
    }
  }

  toJSON(): WorldData {
    return {
      version: SNAPSHOT_VERSION,
      settings: {
        tps: this.settings.tps,
        autoEatEnabled: this.settings.autoEatEnabled,
        Duplication: this.settings.Duplication,
        oneDayNutrition: this.settings.oneDayNutrition.toJSON(),
        vitaminDExcessThreshold: this.settings.vitaminDExcessThreshold,
        MaxStoolTokensPerSplit: this.settings.MaxStoolTokensPerSplit,
        TimelineMaxEvents: this.settings.TimelineMaxEvents,
        narrationSystemPrompt: this.settings.narrationSystemPrompt,
      },
      bodies: Array.from(this.bodies.values()).map((body) => body.toJSON()),
      registry: this.registry.list().map((item) => item.toJSON()),
      rngState: this.rng instanceof SeededRng
        ? this.rng.snapshot()
        : Math.floor(Math.random() * 0xffffffff),
      elapsed: this.elapsed,
      nextEventId: this.nextEventId,
      autoSelectPresets: Array.from(this.autoSelectPresets),
      customConsumables: this.customConsumables.map((item) => item.toJSON()),
    };
  }

  static fromJSON(raw: unknown): World {
    if (raw === null || typeof raw !== 'object') {
      throw new Error('invalid world snapshot');
    }
    const data = raw as Partial<WorldData>;
    if (data.version !== undefined && data.version !== SNAPSHOT_VERSION) {
      throw new Error(`unsupported world snapshot version: ${String(data.version)}`);
    }
    const settings = createDefaultWorldSettings();
    const rawSettings = data.settings;
    if (rawSettings) {
      settings.tps = rawSettings.tps ?? settings.tps;
      settings.autoEatEnabled = rawSettings.autoEatEnabled ?? settings.autoEatEnabled;
      settings.Duplication = rawSettings.Duplication ?? settings.Duplication;
      settings.oneDayNutrition = rawSettings.oneDayNutrition
        ? Nutrition.from(rawSettings.oneDayNutrition)
        : settings.oneDayNutrition;
      settings.vitaminDExcessThreshold = rawSettings.vitaminDExcessThreshold
        ?? settings.vitaminDExcessThreshold;
      settings.MaxStoolTokensPerSplit = rawSettings.MaxStoolTokensPerSplit ?? settings.MaxStoolTokensPerSplit;
      settings.TimelineMaxEvents = rawSettings.TimelineMaxEvents ?? settings.TimelineMaxEvents;
      settings.narrationSystemPrompt = rawSettings.narrationSystemPrompt ?? settings.narrationSystemPrompt;
    }
    const world = new World({ settings });
    world.rng = SeededRng.fromState(data.rngState ?? 1);
    world.elapsed = data.elapsed ?? 0;
    world.nextEventId = data.nextEventId ?? 1;
    world.autoSelectPresets = new Set(
      Array.isArray(data.autoSelectPresets)
        ? data.autoSelectPresets.filter((name): name is string => (
          typeof name === 'string' && isBuiltinPresetName(name)
        ))
        : defaultAutoSelectPresetNames(),
    );
    for (const rawItem of data.customConsumables ?? []) {
      if (rawItem === null || typeof rawItem !== 'object') continue;
      const item = consumableFromJSON(rawItem);
      if (item.kind !== 'consumable' || item.displayName.trim() === '') continue;
      if (isBuiltinPresetName(item.displayName)) continue;
      if (world.customConsumables.some((existing) => existing.displayName === item.displayName)) continue;
      world.customConsumables.push(item);
    }
    for (const rawBody of data.bodies ?? []) {
      const body = Body.fromJSON(world, rawBody);
      world.bodies.set(body.id, body);
    }
    if (world.bodies.size === 0) world.createBody();
    for (const item of data.registry ?? []) {
      world.registry.register(consumableFromJSON(item));
    }
    world.failInterruptedNarrations();
    return world;
  }
}

/**
 * Upgrade snapshots made before the bundled persona and number-averse
 * narration prompt. Only untouched legacy defaults are changed; custom names,
 * descriptions, and prompts are left exactly as stored. Call this explicitly
 * after loading a user's snapshot so plain JSON round-trips stay deterministic.
 */
export function upgradeLegacyDefaults(world: World): boolean {
  let changed = false;
  if (world.settings.narrationSystemPrompt === LEGACY_NARRATION_SYSTEM_PROMPT) {
    world.settings.narrationSystemPrompt = DEFAULT_NARRATION_SYSTEM_PROMPT;
    changed = true;
  }
  for (const body of world.bodies.values()) {
    if (body.name === LEGACY_DEFAULT_NAME
      && body.description.trim() === LEGACY_DEFAULT_DESCRIPTION) {
      body.name = DEFAULT_NAME;
      body.description = DEFAULT_DESCRIPTION;
      changed = true;
    }
  }
  return changed;
}
