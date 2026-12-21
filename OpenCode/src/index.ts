import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Plugin } from '@opencode/plugin';
import {
  OPERATION_NAMES,
  World,
  runOperation,
  upgradeLegacyDefaults,
  type NarrationRequest,
  type OperationParams,
} from '@supermanure/core';
import {
  createSettingsServer,
  WorldSettingsBackend,
  type AdapterSettingsApplyResult,
  type AdapterSettingsBackend,
  type AdapterSettingsContribution,
  type AdapterSettingsGroupDef,
  type SettingsServerHandle,
} from '@supermanure/settings-server';

declare const __PLUGIN_VERSION__: string;

const PLUGIN_ID = 'supermanure';
const BODY_ID = 'default';
const MAX_NARRATION_QUEUE = 64;
const SAVE_INTERVAL_MS = 5000;
const NARRATION_MODEL_FIELD = 'opencode.narrationModel';

interface NarrationModelChoice {
  provider: string;
  model: string;
}

interface OpenCodeModelInfo {
  providerID: string;
  modelID: string;
  name?: string;
  variants: { id: string }[];
}

interface OpenCodeLocation {
  directory?: string;
  workspaceID?: string;
  project?: {
    id?: string;
    directory?: string;
    canonical?: string;
  };
}

interface ToolTransformEditor {
  add(tool: Record<string, unknown>): void;
}

interface CommandTransformEditor {
  add(definition: Record<string, unknown>): void;
}

interface CommandInvocationLike {
  sessionID?: string;
  prompt?: { text?: string };
  delivery?: 'steer' | 'queue';
}

interface OpenCodeAdapterContext {
  location?: OpenCodeLocation;
  options?: Record<string, unknown>;
  tool?: {
    transform(callback: (editor: ToolTransformEditor) => void): Promise<unknown> | unknown;
  };
  command?: {
    transform(callback: (editor: CommandTransformEditor) => void): Promise<unknown> | unknown;
  };
  session?: {
    synthetic(input: Record<string, unknown>): Promise<unknown> | unknown;
  };
  model?: {
    list(): Promise<unknown> | unknown;
    default(): Promise<unknown> | unknown;
  };
  generate?: {
    text(input: Record<string, unknown>, options?: Record<string, unknown>): Promise<unknown> | unknown;
  };
  experimental?: {
    generate?: {
      text?: (input: Record<string, unknown>, options?: Record<string, unknown>) => Promise<unknown> | unknown;
    };
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function narrationChoiceKey(choice: NarrationModelChoice | null): string {
  return choice ? JSON.stringify([choice.provider, choice.model]) : '';
}

function parseNarrationChoiceKey(value: string): NarrationModelChoice | null {
  if (value === '') return null;
  const parsed = JSON.parse(value) as unknown;
  if (
    !Array.isArray(parsed)
    || parsed.length !== 2
    || typeof parsed[0] !== 'string'
    || typeof parsed[1] !== 'string'
    || parsed[0] === ''
    || parsed[1] === ''
  ) {
    throw new Error('模型选择应为 [provider, model]');
  }
  return { provider: parsed[0], model: parsed[1] };
}

function loadNarrationChoice(file: string, logger: Console): NarrationModelChoice | null {
  if (!fs.existsSync(file)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as {
      provider?: unknown;
      model?: unknown;
    };
    if (typeof raw?.provider === 'string' && typeof raw?.model === 'string'
      && raw.provider !== '' && raw.model !== '') {
      return { provider: raw.provider, model: raw.model };
    }
  } catch (error) {
    logger.warn(`[supermanure] narration model file was unreadable: ${messageOf(error)}`);
  }
  return null;
}

function splitArgs(raw: string): string[] {
  const trimmed = raw.trim();
  if (trimmed === '') return [];
  return trimmed.split(/\s+/);
}

function parseTimelineArgs(raw: string): OperationParams {
  const tokens = splitArgs(raw);
  const params: OperationParams = { limit: 20 };
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    if (token === '--kind' || token === '-k') {
      params.kind = tokens[i + 1] ?? null;
      i += 1;
    } else if (token === '--limit' || token === '-n') {
      const value = tokens[i + 1];
      params.limit = value === 'all' ? null : value;
      i += 1;
    } else if (token === '--offset') {
      params.offset = tokens[i + 1] ?? '0';
      i += 1;
    } else if (token === '--no-llm') {
      params.includeLLM = false;
    } else if (token === '--flat') {
      params.groupConsecutive = false;
    } else if (/^\d+$/.test(token)) {
      params.limit = token;
    }
  }
  return params;
}

function resolveDataDir(
  config: Record<string, unknown> | undefined,
  location: OpenCodeLocation | undefined,
): string {
  if (typeof process.env.SUPERMANURE_DATA_DIR === 'string' && process.env.SUPERMANURE_DATA_DIR.trim() !== '') {
    return process.env.SUPERMANURE_DATA_DIR;
  }
  if (typeof config?.dataDir === 'string' && config.dataDir.trim() !== '') {
    return config.dataDir;
  }
  const projectBase = typeof location?.project?.canonical === 'string' && location.project.canonical.trim() !== ''
    ? location.project.canonical
    : (typeof location?.project?.directory === 'string' && location.project.directory.trim() !== ''
      ? location.project.directory
      : (typeof location?.directory === 'string' && location.directory.trim() !== ''
        ? location.directory
        : undefined));
  if (projectBase) {
    return path.join(projectBase, '.opencode', 'supermanure');
  }
  return path.join(os.homedir(), '.supermanure');
}

function loadOrCreateToken(file: string): string {
  try {
    const existing = fs.readFileSync(file, 'utf8').trim();
    if (existing.length >= 32) return existing;
  } catch {
    // missing or unreadable: create a fresh token below
  }
  const token = randomBytes(32).toString('hex');
  fs.writeFileSync(file, token, { encoding: 'utf8', mode: 0o600 });
  return token;
}

function loadWorld(worldFile: string, logger: Console): World {
  if (!fs.existsSync(worldFile)) {
    return new World();
  }
  try {
    const raw = JSON.parse(fs.readFileSync(worldFile, 'utf8')) as unknown;
    const world = World.fromJSON(raw);
    if (upgradeLegacyDefaults(world)) {
      logger.info('[supermanure] upgraded untouched legacy persona and narration defaults');
    }
    logger.info(`[supermanure] loaded world from ${worldFile}`);
    return world;
  } catch (error) {
    const backup = `${worldFile}.corrupt-${Date.now()}`;
    try {
      fs.renameSync(worldFile, backup);
      logger.warn(`[supermanure] world snapshot was unreadable (${messageOf(error)}); backed up to ${backup}`);
    } catch {
      logger.warn(`[supermanure] world snapshot was unreadable (${messageOf(error)}); starting fresh`);
    }
    return new World();
  }
}

function unwrapData(value: unknown): unknown {
  if (value && typeof value === 'object' && 'data' in value) {
    return (value as { data?: unknown }).data;
  }
  return value;
}

function normalizeModelInfo(value: unknown): OpenCodeModelInfo | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const providerID = typeof raw.providerID === 'string' ? raw.providerID : '';
  const modelID = typeof raw.modelID === 'string'
    ? raw.modelID
    : (typeof raw.id === 'string' ? raw.id : '');
  if (!providerID || !modelID) return null;
  const variants = Array.isArray(raw.variants)
    ? raw.variants
      .filter((item): item is { id: string } => Boolean(
        item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string',
      ))
      .map((item) => ({ id: item.id }))
    : [];
  return {
    providerID,
    modelID,
    name: typeof raw.name === 'string' ? raw.name : undefined,
    variants,
  };
}

function readModelsResponse(value: unknown): OpenCodeModelInfo[] {
  const raw = unwrapData(value);
  if (!Array.isArray(raw)) return [];
  const models: OpenCodeModelInfo[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rawItem = item as Record<string, unknown>;
    if (rawItem.enabled === false) continue;
    if (typeof rawItem.type === 'string' && rawItem.type !== 'chat') continue;
    const model = normalizeModelInfo(item);
    if (!model) continue;
    const key = narrationChoiceKey({ provider: model.providerID, model: model.modelID });
    if (seen.has(key)) continue;
    seen.add(key);
    models.push(model);
  }
  return models;
}

function modelLabel(model: OpenCodeModelInfo): string {
  return model.name && model.name !== model.modelID
    ? `${model.providerID} · ${model.name}`
    : `${model.providerID} / ${model.modelID}`;
}

function pickNarrationVariant(model: OpenCodeModelInfo | null): string | undefined {
  if (!model) return undefined;
  const ids = model.variants.map((variant) => variant.id);
  const preference = ['none', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
  return preference.find((candidate) => ids.includes(candidate)) ?? ids[0];
}

function composeNarrationPrompt(request: NarrationRequest): string {
  const system = request.system.trim();
  return system === '' ? request.prompt : `${system}\n\n${request.prompt}`;
}

function extractGeneratedText(value: unknown): string {
  if (typeof value === 'string') return value;
  const raw = unwrapData(value);
  if (typeof raw === 'string') return raw;
  if (raw && typeof raw === 'object' && typeof (raw as { text?: unknown }).text === 'string') {
    return (raw as { text: string }).text;
  }
  return '';
}

export async function apply(
  ctx: OpenCodeAdapterContext,
  config: Record<string, unknown> = {},
): Promise<() => void> {
  const logger: Console = console;
  const dataDir = resolveDataDir(config, ctx.location);
  fs.mkdirSync(dataDir, { recursive: true });
  const worldFile = path.join(dataDir, 'world.json');
  const tokenFile = path.join(dataDir, 'settings-token.txt');
  const token = loadOrCreateToken(tokenFile);

  let world = loadWorld(worldFile, logger);
  world.ensureBody(BODY_ID);

  let disposed = false;
  let paused = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  let saveTimer: ReturnType<typeof setInterval> | null = null;
  let dirty = true;
  let narrationQueue: { request: NarrationRequest; generation: number }[] = [];
  let narrationBusy = false;
  let narrationGeneration = 0;
  let currentAbort: AbortController | null = null;
  let serverHandle: SettingsServerHandle | null = null;
  let serverPromise: Promise<SettingsServerHandle> | null = null;
  let serverError: unknown = null;

  const narrationChoiceFile = path.join(dataDir, 'narration-model.json');
  let narrationChoice = loadNarrationChoice(narrationChoiceFile, logger);

  function saveNarrationChoiceFile(choice: NarrationModelChoice | null): void {
    const temporary = `${narrationChoiceFile}.tmp`;
    const payload = choice
      ? { provider: choice.provider, model: choice.model }
      : { provider: null, model: null };
    fs.writeFileSync(temporary, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(temporary, narrationChoiceFile);
  }

  async function readModelCatalog(): Promise<{
    models: OpenCodeModelInfo[];
    defaultModel: OpenCodeModelInfo | null;
  }> {
    if (!ctx.model || typeof ctx.model.list !== 'function') {
      throw new Error('OpenCode 模型目录服务不可用');
    }
    const listResult = ctx.model.list();
    const modelsValue = await listResult;
    const models = readModelsResponse(modelsValue);
    let defaultModel: OpenCodeModelInfo | null = null;
    if (typeof ctx.model.default === 'function') {
      try {
        defaultModel = normalizeModelInfo(unwrapData(await ctx.model.default()));
      } catch {
        defaultModel = null;
      }
    }
    if (!defaultModel && models.length > 0) {
      defaultModel = models[0]!;
    }
    return { models, defaultModel };
  }

  function buildNarrationAdapterSettings(
    catalog: { models: OpenCodeModelInfo[]; defaultModel: OpenCodeModelInfo | null } | null,
    catalogError?: string,
  ): AdapterSettingsContribution {
    const options: { value: string; label: string }[] = [];
    options.push({
      value: '',
      label: catalog?.defaultModel
        ? `跟随 OpenCode 默认模型（当前：${modelLabel(catalog.defaultModel)}）`
        : '跟随 OpenCode 默认模型',
    });
    const seen = new Set<string>();
    for (const model of catalog?.models ?? []) {
      const value = narrationChoiceKey({ provider: model.providerID, model: model.modelID });
      if (seen.has(value)) continue;
      seen.add(value);
      options.push({ value, label: modelLabel(model) });
    }
    const currentKey = narrationChoiceKey(narrationChoice);
    if (currentKey && !seen.has(currentKey) && narrationChoice) {
      options.push({
        value: currentKey,
        label: `已保存但当前不可用：${narrationChoice.provider} / ${narrationChoice.model}`,
      });
    }
    const notes = [
      '仅用于叙事文本的后台生成请求，不影响主对话模型。默认跟随 OpenCode 默认模型。',
      '生成使用 OpenCode 的无状态文本生成接口；如模型提供低推理档位变体，会优先选择最低档。',
      '修改会在后续叙事请求中生效。',
    ];
    if (catalogError) notes.push(`无法读取 OpenCode 模型列表：${catalogError}`);
    const group: AdapterSettingsGroupDef = {
      id: 'opencode-narration-model',
      title: '叙事模型（OpenCode 适配器）',
      description: '从 OpenCode 当前可用的模型中选择一个，用于额外生成叙事文本。',
      fields: [{
        id: NARRATION_MODEL_FIELD,
        label: '叙事文本模型',
        type: 'enum',
        options,
        description: notes.join(' '),
      }],
    };
    return { schema: [group], values: { [NARRATION_MODEL_FIELD]: currentKey } };
  }

  const narrationAdapterSettings: AdapterSettingsBackend = {
    async read(): Promise<AdapterSettingsContribution> {
      try {
        return buildNarrationAdapterSettings(await readModelCatalog());
      } catch (error) {
        return buildNarrationAdapterSettings(null, messageOf(error));
      }
    },
    async apply(patch: Record<string, unknown>): Promise<AdapterSettingsApplyResult> {
      const errors: AdapterSettingsApplyResult['errors'] = [];
      let nextChoice = narrationChoice;
      let changed = false;
      for (const [key, value] of Object.entries(patch)) {
        if (key !== NARRATION_MODEL_FIELD) {
          errors.push({ field: key, message: '未知设置项' });
          continue;
        }
        if (typeof value !== 'string') {
          errors.push({ field: key, message: '必须是字符串' });
          continue;
        }
        if (value === narrationChoiceKey(narrationChoice)) continue;
        if (value === '') {
          nextChoice = null;
          changed = true;
          continue;
        }
        let parsed: NarrationModelChoice | null = null;
        try {
          parsed = parseNarrationChoiceKey(value);
        } catch {
          errors.push({ field: key, message: '模型选择格式无效' });
          continue;
        }
        if (!parsed) {
          errors.push({ field: key, message: '模型选择格式无效' });
          continue;
        }
        let catalog: { models: OpenCodeModelInfo[]; defaultModel: OpenCodeModelInfo | null };
        try {
          catalog = await readModelCatalog();
        } catch (error) {
          errors.push({ field: key, message: `无法读取 OpenCode 模型列表：${messageOf(error)}` });
          continue;
        }
        const available = catalog.models.some((model) => model.providerID === parsed!.provider
          && model.modelID === parsed!.model);
        if (!available) {
          errors.push({ field: key, message: '所选模型当前不可用' });
          continue;
        }
        nextChoice = parsed;
        changed = true;
      }
      if (errors.length > 0) {
        return {
          ok: false,
          applied: [],
          errors,
          values: { [NARRATION_MODEL_FIELD]: narrationChoiceKey(narrationChoice) },
        };
      }
      if (changed) {
        try {
          saveNarrationChoiceFile(nextChoice);
          narrationChoice = nextChoice;
        } catch (error) {
          return {
            ok: false,
            applied: [],
            errors: [{ field: NARRATION_MODEL_FIELD, message: `保存叙事模型设置失败：${messageOf(error)}` }],
            values: { [NARRATION_MODEL_FIELD]: narrationChoiceKey(narrationChoice) },
          };
        }
      }
      return {
        ok: true,
        applied: changed ? [NARRATION_MODEL_FIELD] : [],
        errors: [],
        values: { [NARRATION_MODEL_FIELD]: narrationChoiceKey(narrationChoice) },
      };
    },
  };

  function saveNow(): void {
    try {
      const temporary = `${worldFile}.tmp`;
      fs.writeFileSync(temporary, JSON.stringify(world.toJSON()), 'utf8');
      fs.renameSync(temporary, worldFile);
      dirty = false;
    } catch (error) {
      logger.warn(`[supermanure] failed to save world: ${messageOf(error)}`);
    }
  }

  function requestNarrationDrain(): void {
    const requests = world.takeNarrationRequests();
    for (const request of requests) {
      if (narrationQueue.length >= MAX_NARRATION_QUEUE) {
        world.failNarration(
          request.bodyId,
          request.eventId,
          '文本生成队列已满，丢弃本次请求',
        );
        continue;
      }
      narrationQueue.push({ request, generation: narrationGeneration });
    }
    void pumpNarrations();
  }

  async function processNarration(item: { request: NarrationRequest; generation: number }): Promise<void> {
    const { request, generation } = item;
    const generator = ctx.experimental?.generate?.text ?? ctx.generate?.text;
    if (typeof generator !== 'function') {
      throw new Error('OpenCode 文本生成服务不可用');
    }
    const catalog = await readModelCatalog();
    let providerID: string;
    let modelID: string;
    if (narrationChoice) {
      providerID = narrationChoice.provider;
      modelID = narrationChoice.model;
    } else {
      if (!catalog.defaultModel) throw new Error('没有可用的 OpenCode 默认模型');
      providerID = catalog.defaultModel.providerID;
      modelID = catalog.defaultModel.modelID;
    }
    const modelInfo = catalog.models.find((model) => model.providerID === providerID && model.modelID === modelID)
      ?? (catalog.defaultModel?.providerID === providerID && catalog.defaultModel?.modelID === modelID
        ? catalog.defaultModel
        : null);
    const variant = pickNarrationVariant(modelInfo);
    const abort = new AbortController();
    currentAbort = abort;
    try {
      const input = {
        model: {
          providerID,
          id: modelID,
          ...(variant ? { variant } : {}),
        },
        prompt: composeNarrationPrompt(request),
      };
      const receiver = ctx.experimental?.generate ?? ctx.generate;
      const response = await generator.call(receiver, input, { signal: abort.signal });
      const answer = extractGeneratedText(response).trim();
      if (!answer) throw new Error('模型返回空文本');
      if (!disposed && generation === narrationGeneration) {
        world.completeNarration(request.bodyId, request.eventId, answer);
      }
    } finally {
      if (currentAbort === abort) currentAbort = null;
    }
  }

  async function pumpNarrations(): Promise<void> {
    if (narrationBusy || disposed) return;
    narrationBusy = true;
    try {
      while (!disposed && narrationQueue.length > 0) {
        const item = narrationQueue.shift()!;
        if (item.generation !== narrationGeneration) continue;
        try {
          await processNarration(item);
        } catch (error) {
          const message = messageOf(error);
          if (item.generation === narrationGeneration) {
            world.failNarration(item.request.bodyId, item.request.eventId, message);
          }
          logger.warn(`[supermanure] narration failed: ${message}`);
        }
      }
    } finally {
      narrationBusy = false;
    }
  }

  function stopTimer(): void {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  }

  function startTimer(): void {
    stopTimer();
    if (paused || disposed) return;
    const tps = Math.max(1, Math.min(1000, Number(world.settings.tps) || 20));
    const delay = Math.max(4, Math.floor(1000 / tps));
    timer = setInterval(() => {
      if (paused || disposed) return;
      try {
        world.tick(1);
        requestNarrationDrain();
        dirty = true;
      } catch (error) {
        logger.warn(`[supermanure] tick failed: ${messageOf(error)}`);
      }
    }, delay);
    (timer as { unref?: () => void }).unref?.();
  }

  function resetInPlace(): void {
    narrationGeneration += 1;
    narrationQueue = [];
    const abort = currentAbort;
    currentAbort = null;
    abort?.abort();
    world.failAllPendingNarrations('世界已重制');
    world.reset();
    world.ensureBody(BODY_ID);
    dirty = true;
  }

  function ensureServer(): Promise<SettingsServerHandle> {
    if (serverHandle) return Promise.resolve(serverHandle);
    if (serverPromise) return serverPromise;
    if (serverError) return Promise.reject(serverError);
    const requestedPort = Number(
      process.env.SUPERMANURE_SETTINGS_PORT ?? config?.settingsPort ?? 38471,
    );
    const port = Number.isFinite(requestedPort) && requestedPort >= 0 ? requestedPort : 38471;
    const uiDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'ui');
    serverPromise = createSettingsServer({
      backend,
      token,
      host: '127.0.0.1',
      port,
      uiDir,
      logger,
    }).then((handle) => {
      serverHandle = handle;
      logger.info(`[supermanure] settings page: ${handle.url}`);
      return handle;
    }).catch((error) => {
      serverError = error;
      logger.warn(`[supermanure] settings server failed: ${messageOf(error)}`);
      throw error;
    });
    return serverPromise;
  }

  const backend = new WorldSettingsBackend(world, {
    bodyId: BODY_ID,
    hooks: {
      title: '超级肥料插件',
      description: 'SuperManure · 身体模拟设置',
      adapterSettings: narrationAdapterSettings,
      onNarrationRequested: () => {
        requestNarrationDrain();
      },
      isPaused: () => paused,
      pause: () => {
        paused = true;
        stopTimer();
      },
      resume: () => {
        paused = false;
        startTimer();
      },
      reset: () => {
        resetInPlace();
        startTimer();
      },
      onSettingsApplied: (applied) => {
        if (applied.includes('world.tps')) startTimer();
        saveNow();
      },
      save: () => saveNow(),
      adapterInfo: () => ({
        runtime: 'OpenCode',
        version: __PLUGIN_VERSION__,
        dataDir,
        project: typeof ctx.location?.project?.id === 'string' ? ctx.location.project.id : null,
        location: typeof ctx.location?.directory === 'string' ? ctx.location.directory : null,
        narrationModel: (() => {
          if (narrationChoice) {
            return {
              provider: narrationChoice.provider,
              model: narrationChoice.model,
              source: 'configured',
            };
          }
          return null;
        })(),
      }),
      extraStatus: () => ({
        dataDir,
        pendingNarration: narrationQueue.length,
      }),
    },
  });

  function operationParams(args: Record<string, unknown>): OperationParams {
    const params: OperationParams = {};
    if (typeof args.preset === 'string') params.preset = args.preset;
    if (typeof args.name === 'string') params.name = args.name;
    if (typeof args.count === 'number' || typeof args.count === 'string') params.count = args.count;
    if (typeof args.kind === 'string' || args.kind === null) params.kind = args.kind as string | null;
    if (typeof args.limit === 'number' || typeof args.limit === 'string' || args.limit === null) {
      params.limit = args.limit as number | string | null;
    }
    if (typeof args.offset === 'number' || typeof args.offset === 'string') params.offset = args.offset;
    if (typeof args.includeLLM === 'boolean') params.includeLLM = args.includeLLM;
    if (typeof args.groupConsecutive === 'boolean') params.groupConsecutive = args.groupConsecutive;
    if (args.creative !== undefined) params.creative = args.creative;
    if (args.custom !== undefined) params.custom = args.custom;
    if (typeof args.enabled === 'boolean') params.enabled = args.enabled;
    return params;
  }

  if (ctx.tool && typeof ctx.tool.transform === 'function') {
    await ctx.tool.transform((editor) => {
      editor.add({
        name: 'supermanure',
        description:
          'Read or act on the location-wide 超级肥料插件 (SuperManure) digestion and toilet simulation. '
          + 'Actions: status, timeline, presets, registry, toilet, toilet_available, flush, unblock, '
          + 'eat (preset, count), append_registry, preview_stool (preset), world_settings, ticker, '
          + 'creative (read creative state or pass a creative request object to directly edit body values or lists), '
          + 'save_custom_consumable (custom), delete_custom_consumable (name), set_auto_select (name, enabled).',
        input: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              enum: [...OPERATION_NAMES],
              description: 'Operation to perform.',
            },
            preset: {
              type: 'string',
              description: 'Preset display name used by eat and preview_stool.',
            },
            count: {
              type: 'integer',
              minimum: 1,
              maximum: 10000,
              description: 'Number of servings to add for eat.',
            },
            kind: {
              type: 'string',
              description: 'Timeline event kind filter (for example defecate or eat).',
            },
            limit: {
              type: 'integer',
              minimum: 0,
              description: 'Maximum timeline events to return; 0 shows all.',
            },
            offset: {
              type: 'integer',
              minimum: 0,
              description: 'Skip this many of the newest timeline events.',
            },
            includeLLM: {
              type: 'boolean',
              description: 'Include generated narration text in timeline output.',
            },
            creative: {
              type: 'object',
              description:
                'Creative-mode request used when action="creative"; omit it to read the current editable state and list indices. '
                + 'Requests: {"type":"set","values":{"saturation"?:number,"bladderCapacity"?:number,"antiBowelSyndrome"?:number,"intestineDefense"?:number,"toiletHealth"?:number,"carbohydrate"?:number,"protein"?:number,"fat"?:number,"vitaminD"?:number,"hydrogenoxide"?:number,"fiber"?:number}}; '
                + '{"type":"add","target":"diningTable"|"stomach","preset":string,"count"?:integer}; '
                + '{"type":"addToken","kind":"solid"|"gas","mass"?:number,"volume"?:number,"bristol"?:number,"fluidP"?:number,"skatole"?:number}; '
                + '{"type":"remove","target":"diningTable"|"stomach"|"largeIntestine","index":integer,"expected"?:string}; '
                + '{"type":"clear","target":"diningTable"|"stomach"|"largeIntestine"}. '
                + 'List indices are zero-based. For add: diningTable count means servings, stomach count means bites; '
                + 'bristol is 1–7, fluidP/skatole are 0–100. This bypasses normal simulation limits.',
              additionalProperties: true,
            },
            custom: {
              type: 'object',
              description:
                'Custom-food definition for action="save_custom_consumable": '
                + '{"displayName":string,"nutrition":{"carbohydrate":number,"protein":number,"fat":number,"vitaminD":number,"hydrogenoxide":number,"fiber":number},'
                + '"defaultSlice"?:integer,"takeInterval"?:integer,"digestElapse"?:integer,"bristol"?:1-7,"gasPoss"?:0-100,"gasVol"?:number,"urineRatio"?:number,"autoSelect"?:boolean}. '
                + 'Set originalName to the current name when editing an existing custom food. Built-in names cannot be reused.',
              additionalProperties: true,
            },
            enabled: {
              type: 'boolean',
              description: 'For set_auto_select: whether automatic hunger/meal selection may choose this consumable.',
            },
            name: {
              type: 'string',
              description: 'Built-in or custom consumable name for set_auto_select and delete_custom_consumable.',
            },
          },
          required: ['action'],
          additionalProperties: false,
        },
        async execute(args: unknown) {
          const input = (args && typeof args === 'object') ? args as Record<string, unknown> : {};
          const action = typeof input.action === 'string' ? input.action : '';
          const result = runOperation(world, BODY_ID, action, operationParams(input));
          if (!result.ok) throw new Error(result.text);
          return { content: result.text };
        },
      });
    });
  }

  async function emitCommandResult(
    invocation: CommandInvocationLike,
    name: string,
    text: string,
    ok: boolean,
  ): Promise<void> {
    const session = ctx.session;
    const sessionID = typeof invocation?.sessionID === 'string' ? invocation.sessionID : '';
    if (!session || typeof session.synthetic !== 'function' || sessionID === '') return;
    try {
      // Omit description: OpenCode renders it instead of the full text, which
      // would hide the command output behind a short label.
      await session.synthetic({
        sessionID,
        text: ok ? text : `超级肥料插件命令失败：/${name}\n${text}`,
        metadata: {
          source: 'supermanure-command',
          command: name,
          ok,
        },
        ...(invocation.delivery ? { delivery: invocation.delivery } : {}),
        resume: false,
      });
    } catch (error) {
      logger.warn(`[supermanure] failed to deliver command result: ${messageOf(error)}`);
    }
  }

  type CommandHandler = (rawInput: string) => Promise<string> | string;

  function commandDefinition(name: string, description: string, handler: CommandHandler): Record<string, unknown> {
    return {
      name,
      description,
      async execute(invocation: CommandInvocationLike) {
        const raw = typeof invocation?.prompt?.text === 'string' ? invocation.prompt.text : '';
        let text: string;
        let ok = true;
        try {
          text = await handler(raw);
        } catch (error) {
          text = messageOf(error);
          ok = false;
        }
        await emitCommandResult(invocation, name, text, ok);
      },
    };
  }

  function operationCommand(
    commandName: string,
    description: string,
    action: string,
    params: (raw: string) => OperationParams = () => ({}),
  ): Record<string, unknown> {
    return commandDefinition(commandName, description, (raw) => {
      const result = runOperation(world, BODY_ID, action, params(raw));
      if (!result.ok) throw new Error(result.text);
      return result.text;
    });
  }

  const commandDefinitions: Record<string, unknown>[] = [
    operationCommand('supermanure', '查看 superManure 身体状态', 'status'),
    operationCommand('supermanure-status', '查看 superManure 身体状态', 'status'),
    operationCommand(
      'supermanure-timeline',
      '查看 superManure 时间线（参数：[limit] [--kind <kind>] [--offset N] [--no-llm] [--flat]）',
      'timeline',
      parseTimelineArgs,
    ),
    operationCommand('supermanure-presets', '列出 superManure 预设食物与药品', 'presets'),
    operationCommand('supermanure-registry', '列出已登记的消耗物模板', 'registry'),
    operationCommand('supermanure-toilet', '查看厕所状态', 'toilet'),
    operationCommand('supermanure-toilet-available', '查看厕所是否可用', 'toilet_available'),
    operationCommand('supermanure-flush', '冲厕所', 'flush'),
    operationCommand('supermanure-unblock', '疏通厕所', 'unblock'),
    operationCommand('supermanure-append', '把注册表中的消耗物加入餐桌', 'append_registry'),
    operationCommand(
      'supermanure-eat',
      '把指定预设加入餐桌（用法：/supermanure-eat <预设名> [数量]）',
      'eat',
      (raw) => {
        const tokens = splitArgs(raw);
        if (tokens.length === 0) throw new Error('用法：/supermanure-eat <预设名> [数量]');
        return {
          preset: tokens[0],
          count: tokens[1] === undefined ? 1 : tokens[1],
        };
      },
    ),
    operationCommand(
      'supermanure-preview',
      '预览一份预设消化后的固体 token（用法：/supermanure-preview <预设名>）',
      'preview_stool',
      (raw) => {
        const tokens = splitArgs(raw);
        if (tokens.length === 0) throw new Error('用法：/supermanure-preview <预设名>');
        return { preset: tokens[0] };
      },
    ),
    operationCommand('supermanure-world', '查看世界设置摘要', 'world_settings'),
    operationCommand('supermanure-ticker', '查看世界时钟', 'ticker'),
    commandDefinition('supermanure-settings', '获取独立设置页面的链接', async () => {
      try {
        const handle = await ensureServer();
        return `超级肥料插件设置页面：${handle.linkUrl}\n（也可在浏览器中打开；链接包含访问令牌，请勿分享给不可信的人。）`;
      } catch (error) {
        throw new Error(`设置页面暂不可用：${messageOf(error)}`);
      }
    }),
  ];

  if (ctx.command && typeof ctx.command.transform === 'function') {
    await ctx.command.transform((editor) => {
      for (const definition of commandDefinitions) {
        editor.add(definition);
      }
    });
  }

  void ensureServer().catch(() => undefined);
  startTimer();
  saveTimer = setInterval(() => {
    if (dirty) saveNow();
  }, SAVE_INTERVAL_MS);
  (saveTimer as { unref?: () => void }).unref?.();
  if (dirty) saveNow();

  return () => {
    disposed = true;
    stopTimer();
    if (saveTimer) {
      clearInterval(saveTimer);
      saveTimer = null;
    }
    narrationGeneration += 1;
    const queued = narrationQueue;
    narrationQueue = [];
    for (const item of queued) {
      world.failNarration(
        item.request.bodyId,
        item.request.eventId,
        '生成被中断（插件卸载）',
      );
    }
    const abort = currentAbort;
    currentAbort = null;
    abort?.abort();
    world.failAllPendingNarrations('生成被中断（插件卸载）');
    saveNow();
    if (serverHandle) {
      void serverHandle.close();
      serverHandle = null;
    } else if (serverPromise) {
      void serverPromise.then((handle) => handle.close()).catch(() => undefined);
    }
  };
}

export default Plugin.define({
  id: PLUGIN_ID,
  async setup(ctx) {
    return apply(
      ctx as unknown as OpenCodeAdapterContext,
      (ctx.options ?? {}) as Record<string, unknown>,
    );
  },
});
