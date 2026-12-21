import {
  applySettingsPatch,
  applyCreative,
  allSettingsFields,
  getBodySummary,
  getPresetSummaries,
  getSettingsValues,
  runOperation,
  SETTINGS_GROUPS,
  TIMELINE_KIND_LABELS,
  type World,
} from '@supermanure/core';
import type {
  AdapterSettingsApplyResult,
  AdapterSettingsBackend,
  SettingsActionResponse,
  SettingsBackend,
  SettingsBootstrap,
  SettingsStatus,
  TimelineEventView,
  TimelineQuery,
  TimelineResponse,
  SettingsUpdateResponse,
} from './types.js';

export interface WorldBackendHooks {
  isPaused?: () => boolean;
  pause?: () => void;
  resume?: () => void;
  /** Must keep the same World instance usable when it returns. */
  reset?: () => void | Promise<void>;
  /** Called after settings are applied; use it to reschedule timers and save. */
  onSettingsApplied?: (applied: string[]) => void | Promise<void>;
  save?: () => void | Promise<void>;
  adapterInfo?: () => Record<string, unknown>;
  extraStatus?: () => Record<string, unknown>;
  /** Wake the adapter's narration pump after a timeline event is requested. */
  onNarrationRequested?: () => void | Promise<void>;
  /** Adapter-specific schema and persistence, merged after the core settings. */
  adapterSettings?: AdapterSettingsBackend;
  title?: string;
  description?: string;
}

export interface WorldBackendOptions {
  bodyId?: string;
  hooks?: WorldBackendHooks;
}

export class WorldSettingsBackend implements SettingsBackend {
  readonly world: World;
  private readonly requestedBodyId: string;
  private readonly hooks: WorldBackendHooks;

  constructor(world: World, options: WorldBackendOptions = {}) {
    this.world = world;
    this.requestedBodyId = options.bodyId ?? 'default';
    this.hooks = options.hooks ?? {};
  }

  private bodyId(): string {
    if (this.world.bodies.has(this.requestedBodyId)) return this.requestedBodyId;
    const first = this.world.bodies.keys().next().value as string | undefined;
    if (first === undefined) throw new Error('世界中没有任何身体');
    return first;
  }

  private buildStatus(): SettingsStatus {
    return {
      paused: this.hooks.isPaused?.() ?? false,
      world: {
        elapsed: this.world.elapsed,
        tps: this.world.settings.tps,
        Duplication: this.world.settings.Duplication,
        bodies: this.world.bodies.size,
        registryCount: this.world.registry.list().length,
      },
      body: getBodySummary(this.world, this.bodyId()),
      extra: this.hooks.extraStatus?.(),
    };
  }

  async getBootstrap(): Promise<SettingsBootstrap> {
    const bodyId = this.bodyId();
    const adapter = this.hooks.adapterSettings
      ? await this.hooks.adapterSettings.read()
      : undefined;
    return {
      schema: SETTINGS_GROUPS,
      values: getSettingsValues(this.world, bodyId),
      status: this.buildStatus(),
      presets: getPresetSummaries(this.world),
      info: {
        title: this.hooks.title ?? '超级肥料插件',
        description: this.hooks.description,
        adapter: this.hooks.adapterInfo?.(),
      },
      timelineKinds: Object.entries(TIMELINE_KIND_LABELS).map(([value, label]) => ({ value, label })),
      ...(adapter ? {
        adapterSchema: adapter.schema,
        adapterValues: adapter.values,
      } : {}),
    };
  }

  getStatus(): SettingsStatus {
    return this.buildStatus();
  }

  getTimeline(query: TimelineQuery = {}): TimelineResponse {
    const body = this.world.bodies.get(this.bodyId());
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
  }

  async updateSettings(
    patch: Record<string, unknown>,
  ): Promise<SettingsUpdateResponse> {
    const adapterSettings = this.hooks.adapterSettings;
    if (!adapterSettings) {
      const result = applySettingsPatch(this.world, this.bodyId(), patch);
      if (result.ok) {
        await this.hooks.onSettingsApplied?.(result.applied);
      }
      return {
        ok: result.ok,
        applied: result.applied,
        errors: result.errors,
        values: result.values,
      };
    }

    const coreIds = new Set(allSettingsFields().map((item) => item.id));
    const corePatch: Record<string, unknown> = {};
    const adapterPatch: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(patch)) {
      if (coreIds.has(key)) corePatch[key] = value;
      else adapterPatch[key] = value;
    }

    let coreResult: ReturnType<typeof applySettingsPatch> | null = null;
    if (Object.keys(corePatch).length > 0) {
      coreResult = applySettingsPatch(this.world, this.bodyId(), corePatch);
    }
    if (coreResult && !coreResult.ok) {
      const adapter = await adapterSettings.read();
      return {
        ok: false,
        applied: [],
        errors: coreResult.errors,
        values: { ...coreResult.values, ...adapter.values },
      };
    }

    let adapterResult: AdapterSettingsApplyResult | null = null;
    if (Object.keys(adapterPatch).length > 0) {
      adapterResult = await adapterSettings.apply(adapterPatch);
    }
    const errors = [...(adapterResult?.errors ?? [])];
    if (adapterResult && !adapterResult.ok && errors.length === 0) {
      errors.push({ field: '*', message: '适配器设置保存失败' });
    }
    const applied = [
      ...(coreResult?.applied ?? []),
      ...(adapterResult?.applied ?? []),
    ];
    const adapterValues = adapterResult?.values ?? (await adapterSettings.read()).values;
    const values = {
      ...(coreResult?.values ?? getSettingsValues(this.world, this.bodyId())),
      ...adapterValues,
    };
    const ok = !adapterResult || adapterResult.ok;
    if (ok && applied.length > 0) {
      await this.hooks.onSettingsApplied?.(applied);
    }
    return {
      ok,
      applied,
      errors,
      values,
    };
  }

  async action(
    action: string,
    args: Record<string, unknown>,
  ): Promise<SettingsActionResponse> {
    switch (action) {
      case 'pause': {
        if (!this.hooks.pause) {
          return { ok: false, message: '此适配器不支持暂停。' };
        }
        this.hooks.pause();
        return { ok: true, message: '已暂停推进。', status: this.buildStatus() };
      }
      case 'resume': {
        if (!this.hooks.resume) {
          return { ok: false, message: '此适配器不支持继续。' };
        }
        this.hooks.resume();
        return { ok: true, message: '已继续推进。', status: this.buildStatus() };
      }
      case 'reset': {
        if (!this.hooks.reset) {
          return { ok: false, message: '此适配器不支持重置。' };
        }
        await this.hooks.reset();
        await this.hooks.save?.();
        return { ok: true, message: '已重置世界。', status: this.buildStatus() };
      }
      case 'save': {
        await this.hooks.save?.();
        return { ok: true, message: '已保存。', status: this.buildStatus() };
      }
      case 'creative': {
        const result = applyCreative(this.world, this.bodyId(), args);
        if (result.ok) await this.hooks.save?.();
        return {
          ok: result.ok,
          message: result.text,
          status: this.buildStatus(),
          data: result.data,
        };
      }
      case 'narrate': {
        const eventId = typeof args.eventId === 'number'
          ? args.eventId
          : Number(args.eventId);
        if (!Number.isInteger(eventId)) {
          return { ok: false, message: 'eventId 必须是整数。', status: this.buildStatus() };
        }
        const result = this.world.requestNarrationForEvent(this.bodyId(), eventId);
        if (!result.ok) {
          return { ok: false, message: result.text, status: this.buildStatus() };
        }
        await this.hooks.onNarrationRequested?.();
        await this.hooks.save?.();
        return { ok: true, message: result.text, status: this.buildStatus() };
      }
      case 'flush':
      case 'unblock':
      case 'append_registry':
      case 'eat':
      case 'save_custom_consumable':
      case 'delete_custom_consumable':
      case 'set_auto_select': {
        const result = runOperation(this.world, this.bodyId(), action, {
          preset: typeof args.preset === 'string' ? args.preset : undefined,
          name: typeof args.name === 'string' ? args.name : undefined,
          count: typeof args.count === 'number' || typeof args.count === 'string'
            ? args.count
            : undefined,
          custom: args.custom,
          enabled: typeof args.enabled === 'boolean' ? args.enabled : undefined,
        });
        if (result.ok) await this.hooks.save?.();
        const catalogChanged = action === 'save_custom_consumable'
          || action === 'delete_custom_consumable'
          || action === 'set_auto_select';
        return {
          ok: result.ok,
          message: result.text,
          status: this.buildStatus(),
          ...(catalogChanged && result.ok
            ? { data: { ...(result.data as Record<string, unknown> | undefined), presets: getPresetSummaries(this.world) } }
            : {}),
        };
      }
      default:
        return { ok: false, message: `未知操作：${action}` };
    }
  }
}
