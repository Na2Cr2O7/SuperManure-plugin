import { IMPORTANT_NARRATION_KINDS, SNAPSHOT_VERSION } from './constants.js';
import { Body, type BodyData } from './body.js';
import {
  ConsumableRegistry,
  consumableFromJSON,
  type ConsumableJSON,
} from './consumables.js';
import { Nutrition, type NutritionData } from './nutrition.js';
import { SeededRng, type Rng } from './rng.js';
import {
  createDefaultWorldSettings,
  type NarrationMode,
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
    Duplication: number;
    oneDayNutrition: NutritionData;
    MaxStoolTokensPerSplit: number;
    TimelineMaxEvents: number;
    narrationMode: NarrationMode;
    narrationThrottleTicks: number;
  };
  bodies: BodyData[];
  registry: ConsumableJSON[];
  rngState: number;
  elapsed: number;
  nextEventId: number;
  lastNarrationTick: number | null;
}

export interface WorldOptions {
  seed?: number;
  rng?: Rng;
  settings?: Partial<WorldSettings>;
}

export class World {
  settings: WorldSettings;
  bodies = new Map<string, Body>();
  rng: Rng;
  registry = new ConsumableRegistry();
  elapsed = 0;
  nextEventId = 1;
  lastNarrationTick: number | null = null;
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

  createBody(id = 'default', name = 'N', description = ''): Body {
    if (this.bodies.has(id)) throw new Error(`body already exists: ${id}`);
    const body = new Body(this, id, name, description);
    this.bodies.set(id, body);
    return body;
  }

  ensureBody(id = 'default', name = 'N', description = ''): Body {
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
    this.lastNarrationTick = null;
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

  requestNarration(
    body: Body,
    event: TimelineEvent,
    prompt: string,
    system: string,
  ): boolean {
    const mode = this.settings.narrationMode;
    if (mode === 'off') return false;
    if (mode === 'important') {
      if (!IMPORTANT_NARRATION_KINDS.has(event.kind)) return false;
      const throttle = this.settings.narrationThrottleTicks;
      if (
        throttle > 0
        && this.lastNarrationTick !== null
        && this.elapsed - this.lastNarrationTick < throttle
      ) {
        return false;
      }
      this.lastNarrationTick = this.elapsed;
    }

    event.llmPrompt = prompt;
    event.llmText = null;
    event.llmError = null;
    this.pendingNarrations.push({
      eventId: event.id,
      bodyId: body.id,
      prompt,
      system,
      kind: event.kind,
    });
    return true;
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
        Duplication: this.settings.Duplication,
        oneDayNutrition: this.settings.oneDayNutrition.toJSON(),
        MaxStoolTokensPerSplit: this.settings.MaxStoolTokensPerSplit,
        TimelineMaxEvents: this.settings.TimelineMaxEvents,
        narrationMode: this.settings.narrationMode,
        narrationThrottleTicks: this.settings.narrationThrottleTicks,
      },
      bodies: Array.from(this.bodies.values()).map((body) => body.toJSON()),
      registry: this.registry.list().map((item) => item.toJSON()),
      rngState: this.rng instanceof SeededRng
        ? this.rng.snapshot()
        : Math.floor(Math.random() * 0xffffffff),
      elapsed: this.elapsed,
      nextEventId: this.nextEventId,
      lastNarrationTick: this.lastNarrationTick,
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
      settings.Duplication = rawSettings.Duplication ?? settings.Duplication;
      settings.oneDayNutrition = rawSettings.oneDayNutrition
        ? Nutrition.from(rawSettings.oneDayNutrition)
        : settings.oneDayNutrition;
      settings.MaxStoolTokensPerSplit = rawSettings.MaxStoolTokensPerSplit ?? settings.MaxStoolTokensPerSplit;
      settings.TimelineMaxEvents = rawSettings.TimelineMaxEvents ?? settings.TimelineMaxEvents;
      settings.narrationMode = rawSettings.narrationMode ?? settings.narrationMode;
      settings.narrationThrottleTicks = rawSettings.narrationThrottleTicks ?? settings.narrationThrottleTicks;
    }
    const world = new World({ settings });
    world.rng = SeededRng.fromState(data.rngState ?? 1);
    world.elapsed = data.elapsed ?? 0;
    world.nextEventId = data.nextEventId ?? 1;
    world.lastNarrationTick = data.lastNarrationTick ?? null;
    for (const rawBody of data.bodies ?? []) {
      const body = Body.fromJSON(world, rawBody);
      world.bodies.set(body.id, body);
    }
    if (world.bodies.size === 0) world.createBody('default', 'N', '');
    for (const item of data.registry ?? []) {
      world.registry.register(consumableFromJSON(item));
    }
    world.failInterruptedNarrations();
    return world;
  }
}
