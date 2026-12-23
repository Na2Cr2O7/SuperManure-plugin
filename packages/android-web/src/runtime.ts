import {
  applyCreative,
  applySettingsPatch,
  allSettingsFields,
  getBodySummary,
  getPresetSummaries,
  getSettingsValues,
  runOperation,
  SETTINGS_GROUPS,
  TIMELINE_KIND_LABELS,
  World,
  type NarrationRequest,
  type PresetSummary,
  type SettingsValidationError,
} from '@supermanure/core';
import type {
  SettingsActionResponse,
  SettingsBootstrap,
  SettingsStatus,
  SettingsUpdateResponse,
  TimelineEventView,
  TimelineQuery,
  TimelineResponse,
} from '@supermanure/settings-server/types';
import { adapterInfo, adapterSettings, MAX_TOKENS_FIELD, NOT_CONFIGURED_MESSAGE } from './adapter-settings.js';
import { getKV, setKV, hostLog } from './storage.js';

export const WORLD_SAVE_KEY = 'world.v1';
export const BODY_ID = 'default';

export interface NarrationJob {
  eventId: number;
  systemPrompt: string;
  userPrompt: string;
  maxTokens: number;
}

export interface SyncBackend {
  readonly world: World;
  getBootstrap(): SettingsBootstrap;
  getStatus(): SettingsStatus;
  getTimeline(query?: TimelineQuery): TimelineResponse;
  updateSettings(patch: Record<string, unknown>): SettingsUpdateResponse;
  action(action: string, args: Record<string, unknown>): SettingsActionResponse;
}

export interface RuntimeOptions {
  /** Called when a narration request is queued. Stage 1: browser pump; stage 2: __host.narrationRequested(). */
  onNarrationRequested?: () => void;
  /** Override storage load/save (used by tests). */
  loadWorld?: () => string | null;
  saveWorld?: (json: string) => void;
}

export interface Runtime {
  readonly world: World;
  readonly backend: SyncBackend;
  isPaused(): boolean;
  pause(): void;
  resume(): void;
  save(): void;
  /** Advance one tick and return the next delay in ms; 0 means paused. */
  tickNow(): number;
  takeNarrationJob(): NarrationJob | null;
  completeNarration(eventId: number, text: string): boolean;
  failNarration(eventId: number, message: string): void;
}

function loadPersistedWorld(load?: () => string | null): World {
  const reader = load ?? (() => getKV(WORLD_SAVE_KEY));
  try {
    const raw = reader();
    if (raw) return World.fromJSON(JSON.parse(raw) as unknown);
  } catch (error) {
    hostLog('warn', `[supermanure] 存档读取失败，已重新开始：${error instanceof Error ? error.message : String(error)}`);
  }
  const world = new World();
  world.ensureBody(BODY_ID);
  return world;
}

export function createRuntime(options: RuntimeOptions = {}): Runtime {
  const world = loadPersistedWorld(options.loadWorld);
  const writer = options.saveWorld ?? ((json: string) => setKV(WORLD_SAVE_KEY, json));
  let paused = false;
  const pendingBodyByEvent = new Map<number, string>();
  const narrationQueue: NarrationRequest[] = [];

  function enqueueNarrationRequests(): void {
    for (const request of world.takeNarrationRequests()) {
      pendingBodyByEvent.set(request.eventId, request.bodyId);
      narrationQueue.push(request);
    }
  }

  function bodyId(): string {
    if (world.bodies.has(BODY_ID)) return BODY_ID;
    const first = world.bodies.keys().next().value as string | undefined;
    if (first === undefined) throw new Error('世界中没有任何身体');
    return first;
  }

  function save(): void {
    writer(JSON.stringify(world.toJSON()));
  }

  function locateBodyForEvent(eventId: number): string | undefined {
    const known = pendingBodyByEvent.get(eventId);
    if (known && world.bodies.has(known)) return known;
    for (const body of world.bodies.values()) {
      if (body.timeline.events.some((event) => event.id === eventId)) return body.id;
    }
    return undefined;
  }

  function buildStatus(): SettingsStatus {
    return {
      paused,
      world: {
        elapsed: world.elapsed,
        tps: world.settings.tps,
        Duplication: world.settings.Duplication,
        bodies: world.bodies.size,
        registryCount: world.registry.list().length,
      },
      body: getBodySummary(world, bodyId()),
    };
  }

  function dispatchNarration(): void {
    options.onNarrationRequested?.();
  }

  const backend: SyncBackend = {
    world,

    getBootstrap(): SettingsBootstrap {
      const adapter = adapterSettings.read();
      return {
        schema: SETTINGS_GROUPS,
        values: getSettingsValues(world, bodyId()),
        status: buildStatus(),
        presets: getPresetSummaries(world),
        info: {
          title: '超级肥料插件',
          description: 'SuperManure · Android',
          adapter: adapterInfo(),
        },
        timelineKinds: Object.entries(TIMELINE_KIND_LABELS).map(([value, label]) => ({ value, label })),
        adapterSchema: adapter.schema,
        adapterValues: adapter.values,
      };
    },

    getStatus(): SettingsStatus {
      return buildStatus();
    },

    getTimeline(query: TimelineQuery = {}): TimelineResponse {
      const body = world.bodies.get(bodyId());
      if (!body) throw new Error('世界中没有任何身体');
      const rawLimit = Number.isFinite(query.limit) ? Math.trunc(query.limit as number) : 50;
      const limit = Math.max(1, Math.min(1000, rawLimit || 50));
      const rawOffset = Number.isFinite(query.offset) ? Math.trunc(query.offset as number) : 0;
      const offset = Math.max(0, rawOffset);
      const kind = typeof query.kind === 'string' && query.kind !== '' ? query.kind : null;
      const includeLLM = query.includeLLM !== false;
      const selected = body.timeline.recent({ limit, offset, kind });
      const filteredTotal = body.timeline.recent({ kind }).length;
      const events: TimelineEventView[] = selected.map((event) => {
        const base = event.toDict();
        if (!includeLLM) {
          base.llmPrompt = null;
          base.llmText = null;
          base.llmError = null;
        }
        return {
          ...base,
          label: TIMELINE_KIND_LABELS[event.kind] ?? event.kind,
          llmPending: event.llmPending,
          timestamp: event.timestamp,
        };
      });
      return {
        events,
        total: body.timeline.length,
        filteredTotal,
        dropped: body.timeline.dropped,
        maxEvents: body.timeline.maxEvents,
        kindLabels: { ...TIMELINE_KIND_LABELS },
      };
    },

    updateSettings(patch: Record<string, unknown>): SettingsUpdateResponse {
      const coreIds = new Set(allSettingsFields().map((item) => item.id));
      const corePatch: Record<string, unknown> = {};
      const adapterPatch: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(patch)) {
        if (coreIds.has(key)) corePatch[key] = value;
        else adapterPatch[key] = value;
      }

      let coreResult: ReturnType<typeof applySettingsPatch> | null = null;
      if (Object.keys(corePatch).length > 0) {
        coreResult = applySettingsPatch(world, bodyId(), corePatch);
      }
      if (coreResult && !coreResult.ok) {
        const adapter = adapterSettings.read();
        return {
          ok: false,
          applied: [],
          errors: coreResult.errors,
          values: { ...coreResult.values, ...adapter.values },
        };
      }

      let adapterResult: ReturnType<typeof adapterSettings.apply> | null = null;
      if (Object.keys(adapterPatch).length > 0) {
        adapterResult = adapterSettings.apply(adapterPatch);
      }
      const errors: SettingsValidationError[] = [...(adapterResult?.errors ?? [])];
      if (adapterResult && !adapterResult.ok && errors.length === 0) {
        errors.push({ field: '*', message: '适配器设置保存失败' });
      }
      const applied = [
        ...(coreResult?.applied ?? []),
        ...(adapterResult?.applied ?? []),
      ];
      const adapterValues = adapterResult?.values ?? adapterSettings.read().values;
      const values = {
        ...(coreResult?.values ?? getSettingsValues(world, bodyId())),
        ...adapterValues,
      };
      const ok = !adapterResult || adapterResult.ok;
      if (ok && applied.length > 0) {
        save();
      }
      return { ok, applied, errors, values };
    },

    action(action: string, args: Record<string, unknown>): SettingsActionResponse {
      switch (action) {
        case 'pause': {
          paused = true;
          return { ok: true, message: '已暂停推进。', status: buildStatus() };
        }
        case 'resume': {
          paused = false;
          return { ok: true, message: '已继续推进。', status: buildStatus() };
        }
        case 'reset': {
          world.failAllPendingNarrations('世界已重制');
          pendingBodyByEvent.clear();
          narrationQueue.length = 0;
          world.reset();
          world.ensureBody(BODY_ID);
          save();
          return { ok: true, message: '已重置世界。', status: buildStatus() };
        }
        case 'save': {
          save();
          return { ok: true, message: '已保存。', status: buildStatus() };
        }
        case 'creative': {
          const result = applyCreative(world, bodyId(), args);
          if (result.ok) save();
          return {
            ok: result.ok,
            message: result.text,
            status: buildStatus(),
            data: result.data,
          };
        }
        case 'narrate': {
          const eventId = typeof args.eventId === 'number'
            ? args.eventId
            : Number(args.eventId);
          if (!Number.isInteger(eventId)) {
            return { ok: false, message: 'eventId 必须是整数。', status: buildStatus() };
          }
          const result = world.requestNarrationForEvent(bodyId(), eventId);
          if (!result.ok) {
            return { ok: false, message: result.text, status: buildStatus() };
          }
          pendingBodyByEvent.set(eventId, bodyId());
          enqueueNarrationRequests();
          save();
          dispatchNarration();
          return { ok: true, message: result.text, status: buildStatus() };
        }
        case 'flush':
        case 'unblock':
        case 'append_registry':
        case 'eat':
        case 'save_custom_consumable':
        case 'delete_custom_consumable':
        case 'set_auto_select': {
          const result = runOperation(world, bodyId(), action, {
            preset: typeof args.preset === 'string' ? args.preset : undefined,
            name: typeof args.name === 'string' ? args.name : undefined,
            count: typeof args.count === 'number' || typeof args.count === 'string'
              ? args.count
              : undefined,
            custom: args.custom,
            enabled: typeof args.enabled === 'boolean' ? args.enabled : undefined,
          });
          if (result.ok) save();
          const catalogChanged = action === 'save_custom_consumable'
            || action === 'delete_custom_consumable'
            || action === 'set_auto_select';
          let presets: PresetSummary[] | undefined;
          if (catalogChanged && result.ok) presets = getPresetSummaries(world);
          return {
            ok: result.ok,
            message: result.text,
            status: buildStatus(),
            ...(presets
              ? { data: { ...(result.data as Record<string, unknown> | undefined), presets } }
              : {}),
          };
        }
        default:
          return { ok: false, message: `未知操作：${action}` };
      }
    },
  };

  function tickNow(): number {
    if (paused) return 0;
    const tps = Math.trunc(world.settings.tps);
    if (tps <= 0) return 0;
    world.tick(1);
    return Math.max(4, Math.floor(1000 / tps));
  }

  function takeNarrationJob(): NarrationJob | null {
    const request = narrationQueue.shift();
    if (!request) return null;
    pendingBodyByEvent.set(request.eventId, request.bodyId);
    const values = adapterSettings.read().values;
    const maxTokens = values[MAX_TOKENS_FIELD];
    return {
      eventId: request.eventId,
      systemPrompt: request.system,
      userPrompt: request.prompt,
      maxTokens: typeof maxTokens === 'number' ? maxTokens : 1024,
    };
  }

  function completeNarration(eventId: number, text: string): boolean {
    const body = locateBodyForEvent(eventId);
    if (!body) return false;
    const ok = world.completeNarration(body, eventId, text);
    if (ok) save();
    return ok;
  }

  function failNarration(eventId: number, message: string): void {
    const body = locateBodyForEvent(eventId);
    if (!body) return;
    world.failNarration(body, eventId, message || NOT_CONFIGURED_MESSAGE);
    save();
  }

  return {
    world,
    backend,
    isPaused: () => paused,
    pause: () => { paused = true; },
    resume: () => { paused = false; },
    save,
    tickNow,
    takeNarrationJob,
    completeNarration,
    failNarration,
  };
}
