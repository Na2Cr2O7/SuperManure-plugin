import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  World,
  upgradeLegacyDefaults,
  type NarrationRequest,
} from '@supermanure/core';
import {
  WorldSettingsBackend,
  createSettingsServer,
  type AdapterSettingsApplyResult,
  type AdapterSettingsBackend,
  type AdapterSettingsContribution,
  type SettingsServerHandle,
} from '@supermanure/settings-server';
import {
  DEFAULT_MAX_TOKENS,
  loadConfig,
  publicConfig,
  seedConfig,
  updateConfigFields,
  type ConfigPatch,
} from './config.js';
import { generateNarration } from './narration.js';

const MAX_NARRATION_QUEUE = 64;
const SAVE_INTERVAL_MS = 5000;
const ADAPTER_PROVIDER_FIELD = 'copilot.provider';
const ADAPTER_MODEL_FIELD = 'copilot.model';
const ADAPTER_MAX_TOKENS_FIELD = 'copilot.maxTokens';

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function defaultSettingsUiDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.join(here, 'settings-ui');
}

function loadOrCreateToken(file: string): string {
  try {
    const value = fs.readFileSync(file, 'utf8').trim();
    if (value.length >= 32) return value;
  } catch {
    // create fresh below
  }
  const token = randomBytes(32).toString('hex');
  fs.writeFileSync(file, token, { encoding: 'utf8', mode: 0o600 });
  return token;
}

function loadWorld(file: string, logger: Pick<Console, 'info' | 'warn' | 'error'>): World {
  if (!fs.existsSync(file)) return new World();
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    const world = World.fromJSON(raw);
    if (upgradeLegacyDefaults(world)) {
      logger.info('[copilot] upgraded untouched legacy persona and narration defaults');
    }
    logger.info(`[copilot] loaded world from ${file}`);
    return world;
  } catch (error) {
    const backup = `${file}.corrupt-${Date.now()}`;
    try {
      fs.renameSync(file, backup);
      logger.warn(`[copilot] world snapshot unreadable (${messageOf(error)}); backed up to ${backup}`);
    } catch {
      logger.warn(`[copilot] world snapshot unreadable (${messageOf(error)}); starting fresh`);
    }
    return new World();
  }
}

export interface CopilotRuntimeOptions {
  dataDir: string;
  configFile: string;
  bodyId?: string;
  /** Legacy seed values, used only when config.json does not exist yet. */
  baseURL?: string;
  apiKey?: string;
  model?: string;
  maxTokens?: number;
  settingsPort?: number;
  host?: string;
  settingsUiDir?: string;
  logger?: Pick<Console, 'info' | 'warn' | 'error'>;
}

interface NarrationQueueItem {
  request: NarrationRequest;
  generation: number;
}

export interface CopilotRuntime {
  readonly world: World;
  readonly backend: WorldSettingsBackend;
  readonly token: string;
  readonly bodyId: string;
  readonly configFile: string;
  readonly dataDir: string;
  ensureSettingsServer(): Promise<SettingsServerHandle>;
  start(): void;
  stop(): Promise<void>;
  saveNow(): void;
  reset(): void;
  isPaused(): boolean;
}

export function createRuntime(options: CopilotRuntimeOptions): CopilotRuntime {
  const logger = options.logger ?? console;
  const bodyId = options.bodyId ?? 'default';
  const settingsPort = options.settingsPort ?? 38471;
  const settingsHost = options.host ?? '127.0.0.1';
  const settingsUiDir = options.settingsUiDir ?? defaultSettingsUiDir();
  const configFile = options.configFile;
  fs.mkdirSync(options.dataDir, { recursive: true });
  seedConfig(configFile, {
    endpoint: options.baseURL,
    apiKey: options.apiKey,
    model: options.model,
    maxTokens: options.maxTokens,
  });

  const worldFile = path.join(options.dataDir, 'world.json');
  const tokenFile = path.join(options.dataDir, 'settings-token.txt');
  const token = loadOrCreateToken(tokenFile);
  const world = loadWorld(worldFile, logger);
  world.ensureBody(bodyId);

  let disposed = false;
  let started = false;
  let paused = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  let saveTimer: ReturnType<typeof setInterval> | null = null;
  let dirty = true;
  let narrationQueue: NarrationQueueItem[] = [];
  let narrationBusy = false;
  let narrationGeneration = 0;
  let currentAbort: AbortController | null = null;
  let serverHandle: SettingsServerHandle | null = null;
  let serverPromise: Promise<SettingsServerHandle> | null = null;
  let serverError: unknown = null;

  function saveNow(): void {
    try {
      const temporary = `${worldFile}.tmp`;
      fs.writeFileSync(temporary, JSON.stringify(world.toJSON()), 'utf8');
      fs.renameSync(temporary, worldFile);
      dirty = false;
    } catch (error) {
      logger.warn(`[copilot] failed to save world: ${messageOf(error)}`);
    }
  }

  async function processNarration(item: NarrationQueueItem): Promise<void> {
    const { request, generation } = item;
    const abort = new AbortController();
    currentAbort = abort;
    try {
      const outcome = await generateNarration(configFile, request, abort.signal);
      if (!outcome.ok) throw new Error(outcome.error ?? '叙事生成失败');
      if (!disposed && generation === narrationGeneration) {
        world.completeNarration(request.bodyId, request.eventId, outcome.text);
        dirty = true;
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
          logger.warn(`[copilot] narration failed: ${message}`);
        }
      }
    } finally {
      narrationBusy = false;
    }
  }

  function requestNarrationDrain(): void {
    const requests = world.takeNarrationRequests();
    for (const request of requests) {
      if (narrationQueue.length >= MAX_NARRATION_QUEUE) {
        world.failNarration(request.bodyId, request.eventId, '文本生成队列已满，丢弃本次请求');
        continue;
      }
      narrationQueue.push({ request, generation: narrationGeneration });
    }
    void pumpNarrations();
  }

  function stopTimer(): void {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  }

  function startTimer(): void {
    stopTimer();
    if (paused || disposed || !started) return;
    const tps = Math.max(1, Math.min(1000, Number(world.settings.tps) || 20));
    const delay = Math.max(4, Math.floor(1000 / tps));
    timer = setInterval(() => {
      if (paused || disposed) return;
      try {
        world.tick(1);
        requestNarrationDrain();
        dirty = true;
      } catch (error) {
        logger.warn(`[copilot] tick failed: ${messageOf(error)}`);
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
    world.ensureBody(bodyId);
    dirty = true;
  }

  function narrationAdapterSettings(): AdapterSettingsBackend {
    return {
      read(): AdapterSettingsContribution {
        const loaded = loadConfig(configFile);
        const values: Record<string, unknown> = {
          [ADAPTER_PROVIDER_FIELD]: '',
          [ADAPTER_MODEL_FIELD]: '',
          [ADAPTER_MAX_TOKENS_FIELD]: DEFAULT_MAX_TOKENS,
        };
        let description = '叙事模型从 config.json 读取，每次叙事请求前自动热重载。';
        if (loaded.ok && loaded.config) {
          const config = loaded.config;
          values[ADAPTER_PROVIDER_FIELD] = config.active.provider;
          values[ADAPTER_MODEL_FIELD] = config.active.model;
          values[ADAPTER_MAX_TOKENS_FIELD] = config.maxTokens;
          const publicProviders = publicConfig(config).providers as Array<{
            id: string;
            name: string;
            apiKeyMasked: string;
            models: Array<{ id: string }>;
          }>;
          const activeProvider = publicProviders.find((provider) => provider.id === config.active.provider);
          description += ` 当前密钥：${activeProvider?.apiKeyMasked ?? '****'}（在 config.json 中修改）。`;
          description += ` 可用：${publicProviders
            .map((provider) => `${provider.id}/${provider.name}（${provider.models.map((model) => model.id).join('、')}）`)
            .join('；')}`;
        } else {
          description += ` 当前配置无效：${loaded.error}`;
        }
        return {
          schema: [{
            id: 'copilot-narration',
            title: '叙事生成（ManureCopilot）',
            description,
            fields: [
              {
                id: ADAPTER_PROVIDER_FIELD,
                label: '当前提供商 ID',
                type: 'string',
                description: 'config.json 中 providers 里的提供商 id；与模型一起写回 active。',
              },
              {
                id: ADAPTER_MODEL_FIELD,
                label: '当前模型 ID',
                type: 'string',
                description: '必须是当前提供商 models 列表中的模型 id，写回 active。',
              },
              {
                id: ADAPTER_MAX_TOKENS_FIELD,
                label: '叙事最大输出（tokens）',
                type: 'number',
                min: 64,
                max: 32768,
                step: 64,
                integer: true,
                description: '因截断会自动提高上限重试；仍截断则报错不保存半截文本。',
              },
            ],
          }],
          values,
        };
      },
      apply(patch: Record<string, unknown>): AdapterSettingsApplyResult {
        const currentValues = (): Record<string, unknown> => {
          const read = narrationAdapterSettings().read();
          return 'values' in read ? read.values : {};
        };
        const errors: AdapterSettingsApplyResult['errors'] = [];
        const fields: ConfigPatch = {};
        for (const [key, value] of Object.entries(patch)) {
          if (key === ADAPTER_PROVIDER_FIELD) {
            if (typeof value === 'string' && value.trim() !== '') fields.provider = value.trim();
            else errors.push({ field: key, message: '必须是非空字符串' });
          } else if (key === ADAPTER_MODEL_FIELD) {
            if (typeof value === 'string' && value.trim() !== '') fields.model = value.trim();
            else errors.push({ field: key, message: '必须是非空字符串' });
          } else if (key === ADAPTER_MAX_TOKENS_FIELD) {
            if (typeof value === 'number' && Number.isInteger(value)) fields.maxTokens = value;
            else errors.push({ field: key, message: '必须是整数' });
          } else {
            errors.push({ field: key, message: '未知设置项' });
          }
        }
        if (errors.length > 0) {
          return { ok: false, applied: [], errors, values: currentValues() };
        }
        const applied: string[] = [];
        if (fields.provider !== undefined) applied.push(ADAPTER_PROVIDER_FIELD);
        if (fields.model !== undefined) applied.push(ADAPTER_MODEL_FIELD);
        if (fields.maxTokens !== undefined) applied.push(ADAPTER_MAX_TOKENS_FIELD);
        const result = updateConfigFields(configFile, fields);
        if (!result.ok) {
          return {
            ok: false,
            applied: [],
            errors: [{ field: '*', message: result.error ?? '保存配置失败' }],
            values: currentValues(),
          };
        }
        return { ok: true, applied, errors: [], values: currentValues() };
      },
    };
  }

  const backend = new WorldSettingsBackend(world, {
    bodyId,
    hooks: {
      title: 'ManureCopilot · 超级肥料',
      description: 'SuperManure · 独立 AI Agent（Stage 1）',
      adapterSettings: narrationAdapterSettings(),
      onNarrationRequested: () => requestNarrationDrain(),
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
      adapterInfo: () => {
        const loaded = loadConfig(configFile);
        return {
          runtime: 'ManureCopilot',
          dataDir: options.dataDir,
          configFile,
          settingsPort,
          narration: loaded.ok && loaded.config ? publicConfig(loaded.config) : { error: loaded.error },
        };
      },
      extraStatus: () => ({
        dataDir: options.dataDir,
        pendingNarration: narrationQueue.length,
      }),
    },
  });

  async function ensureSettingsServer(): Promise<SettingsServerHandle> {
    if (serverHandle) return serverHandle;
    if (serverPromise) return serverPromise;
    if (serverError) return Promise.reject(serverError);
    if (!fs.existsSync(settingsUiDir)) {
      throw new Error(`设置页资源缺失：${settingsUiDir}；请先构建（复制.settings-ui）。`);
    }
    serverPromise = createSettingsServer({
      backend,
      token,
      host: settingsHost,
      port: settingsPort,
      uiDir: settingsUiDir,
      logger,
    }).then((handle) => {
      serverHandle = handle;
      // Never log linkUrl: it embeds the settings token.
      logger.info(`[copilot] settings page: ${handle.url}`);
      return handle;
    }).catch((error) => {
      serverError = error;
      logger.warn(`[copilot] settings server failed: ${messageOf(error)}`);
      throw error;
    });
    return serverPromise;
  }

  function start(): void {
    if (disposed || started) return;
    started = true;
    startTimer();
    saveTimer = setInterval(() => {
      if (dirty) saveNow();
    }, SAVE_INTERVAL_MS);
    (saveTimer as { unref?: () => void }).unref?.();
    if (dirty) saveNow();
  }

  async function stop(): Promise<void> {
    if (disposed) return;
    disposed = true;
    started = false;
    stopTimer();
    if (saveTimer) {
      clearInterval(saveTimer);
      saveTimer = null;
    }
    narrationGeneration += 1;
    const queued = narrationQueue;
    narrationQueue = [];
    for (const item of queued) {
      world.failNarration(item.request.bodyId, item.request.eventId, '生成被中断（服务退出）');
    }
    const abort = currentAbort;
    currentAbort = null;
    abort?.abort();
    world.failAllPendingNarrations('生成被中断（服务退出）');
    saveNow();
    if (serverHandle) {
      await serverHandle.close();
      serverHandle = null;
    } else if (serverPromise) {
      await serverPromise.then((handle) => handle.close()).catch(() => undefined);
    }
  }

  function reset(): void {
    resetInPlace();
    startTimer();
  }

  return {
    world,
    backend,
    token,
    bodyId,
    configFile,
    dataDir: options.dataDir,
    ensureSettingsServer,
    start,
    stop,
    saveNow,
    reset,
    isPaused: () => paused,
  };
}
