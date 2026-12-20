import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  OPERATION_NAMES,
  World,
  runOperation,
  type NarrationRequest,
  type OperationParams,
} from '@supermanure/core';
import {
  createSettingsServer,
  WorldSettingsBackend,
  type SettingsServerHandle,
} from '@supermanure/settings-server';

declare const __PLUGIN_VERSION__: string;

export const inject = ['tools', 'commands'];

const BODY_ID = 'default';
const MAX_NARRATION_QUEUE = 64;
const SAVE_INTERVAL_MS = 5000;

type Disposer = () => void;

interface CommandInvocationLike {
  rawInput?: string;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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
  config: { dataDir?: unknown; settingsPort?: unknown } | undefined,
  profileDir?: string,
): string {
  if (typeof process.env.SUPERMANURE_DATA_DIR === 'string' && process.env.SUPERMANURE_DATA_DIR.trim() !== '') {
    return process.env.SUPERMANURE_DATA_DIR;
  }
  if (typeof config?.dataDir === 'string' && config.dataDir.trim() !== '') {
    return config.dataDir;
  }
  if (typeof profileDir === 'string' && profileDir.trim() !== '') {
    return path.join(profileDir, 'supermanure');
  }
  const envProfileDir = process.env.DSH_PROFILE_DIR;
  if (typeof envProfileDir === 'string' && envProfileDir.trim() !== '') {
    return path.join(envProfileDir, 'supermanure');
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

interface NarrationQueueItem {
  request: NarrationRequest;
  generation: number;
}

export function apply(ctx: any, config: any = {}): void {
  const logger: Console = console;
  const profileContext = typeof ctx.get === 'function' ? ctx.get('profileContext') : undefined;
  const dataDir = resolveDataDir(
    config,
    typeof profileContext?.dir === 'string' ? profileContext.dir : undefined,
  );
  fs.mkdirSync(dataDir, { recursive: true });
  const worldFile = path.join(dataDir, 'world.json');
  const tokenFile = path.join(dataDir, 'settings-token.txt');
  const token = loadOrCreateToken(tokenFile);

  let world = loadWorld(worldFile, logger);
  world.ensureBody(BODY_ID, 'N', '');

  let disposed = false;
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
  let webServerRouteDisposer: Disposer | null = null;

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

  async function processNarration(item: NarrationQueueItem): Promise<void> {
    const { request, generation } = item;
    const llm = typeof ctx.get === 'function' ? ctx.get('llm') : undefined;
    const defaultModel = typeof ctx.get === 'function' ? ctx.get('agentDefaultModel') : undefined;
    if (!llm || typeof llm.stream !== 'function') {
      throw new Error('DSH LLM 服务不可用');
    }
    if (!defaultModel || typeof defaultModel.currentSelection !== 'function') {
      throw new Error('没有可用的 DSH 默认模型');
    }
    const selection = defaultModel.currentSelection();
    if (!selection || !selection.provider || !selection.model) {
      throw new Error('DSH 默认模型选择为空');
    }
    const abort = new AbortController();
    currentAbort = abort;
    try {
      const stream = llm.stream({
        provider: selection.provider,
        model: selection.model,
        reasoningEffort: 'off',
        system: request.system,
        messages: [
          { role: 'user', content: [{ type: 'text', text: request.prompt }] },
        ],
        maxTokens: 256,
        temperature: 0.8,
        signal: abort.signal,
      });
      let text = '';
      let failure: string | null = null;
      let finishKind: string | null = null;
      let reasoningChars = 0;
      for await (const chunk of stream) {
        if (!chunk || typeof chunk !== 'object') continue;
        if (chunk.type === 'text-delta' && typeof chunk.text === 'string') {
          text += chunk.text;
        } else if (chunk.type === 'reasoning-delta' && typeof chunk.text === 'string') {
          reasoningChars += chunk.text.length;
        } else if (
          chunk.type === 'block-end'
          && text === ''
          && chunk.block?.type === 'text'
          && typeof chunk.block.text === 'string'
        ) {
          // Some providers settle the text block without emitting deltas.
          text = chunk.block.text;
        } else if (chunk.type === 'finish') {
          const reason = chunk.reason;
          finishKind = reason?.kind ?? null;
          if (reason?.kind === 'error') {
            failure = reason.failure?.message ?? '模型调用失败';
          } else if (reason?.kind === 'aborted') {
            failure = '模型调用被取消';
          }
        }
      }
      if (failure) throw new Error(failure);
      const answer = text.trim();
      if (!answer) {
        throw new Error(
          `模型返回空文本${finishKind ? `（finish=${finishKind}${reasoningChars > 0 ? `，含推理片段 ${reasoningChars} 字符` : ''}）` : ''}`,
        );
      }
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
    // Abort any in-flight narration and invalidate queued completions.
    narrationGeneration += 1;
    narrationQueue = [];
    const abort = currentAbort;
    currentAbort = null;
    abort?.abort();
    world.failAllPendingNarrations('世界已重制');
    world.reset();
    world.ensureBody(BODY_ID, 'N', '');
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
      description: 'SuperManure · 代号 雷霆 · 身体模拟设置',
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
        runtime: 'DeepSeek Harness',
        version: __PLUGIN_VERSION__,
        dataDir,
        profile: typeof profileContext?.name === 'string' ? profileContext.name : null,
        narrationModel: (() => {
          try {
            const model = typeof ctx.get === 'function' ? ctx.get('agentDefaultModel') : undefined;
            const selection = model?.currentSelection?.();
            return selection
              ? {
                provider: selection.provider ?? null,
                model: selection.model ?? null,
                reasoningEffort: selection.reasoningEffort ?? null,
              }
              : null;
          } catch {
            return null;
          }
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
    return params;
  }

  const tool = {
    name: 'supermanure',
    description:
      'Read or act on the profile-wide 超级肥料插件 (SuperManure) digestion and toilet simulation. '
      + 'Actions: status, timeline, presets, registry, toilet, toilet_available, flush, unblock, '
      + 'eat (preset, count), append_registry, preview_stool (preset), world_settings, ticker.',
    parameters: {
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
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'string' },
      render(_args: unknown, value: unknown) {
        return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }];
      },
    },
    async execute(args: any) {
      const input = (args && typeof args === 'object') ? args as Record<string, unknown> : {};
      const action = typeof input.action === 'string' ? input.action : '';
      const result = runOperation(world, BODY_ID, action, operationParams(input));
      if (!result.ok) throw new Error(result.text);
      return result.text;
    },
  };

  const tools = ctx?.tools;
  if (tools && typeof tools.register === 'function') {
    ctx.effect(() => tools.register(tool), 'supermanure tool');
  }

  function registerCommand(
    name: string,
    description: string,
    hint: string | null,
    handler: (rawInput: string) => string | Promise<string>,
  ): void {
    const commands = ctx?.commands;
    if (!commands || typeof commands.register !== 'function') return;
    const definition: Record<string, unknown> = {
      name,
      description,
      handler: async (invocation: CommandInvocationLike) => {
        try {
          const text = await handler(typeof invocation.rawInput === 'string' ? invocation.rawInput : '');
          return { kind: 'success', text };
        } catch (error) {
          return { kind: 'error', text: messageOf(error) };
        }
      },
    };
    if (hint) definition.input = { hint };
    ctx.effect(() => commands.register(definition), `supermanure command ${name}`);
  }

  function operationCommand(
    commandName: string,
    description: string,
    action: string,
    hint: string | null = null,
    params: (raw: string) => OperationParams = () => ({}),
  ): void {
    registerCommand(commandName, description, hint, (raw) => {
      const result = runOperation(world, BODY_ID, action, params(raw));
      if (!result.ok) throw new Error(result.text);
      return result.text;
    });
  }

  operationCommand('supermanure', '查看 superManure 身体状态', 'status');
  operationCommand('supermanure-status', '查看 superManure 身体状态', 'status');
  operationCommand(
    'supermanure-timeline',
    '查看 superManure 时间线',
    'timeline',
    '[limit] [--kind <kind>] [--offset N] [--no-llm] [--flat]',
    parseTimelineArgs,
  );
  operationCommand('supermanure-presets', '列出 superManure 预设食物与药品', 'presets');
  operationCommand('supermanure-registry', '列出已登记的消耗物模板', 'registry');
  operationCommand('supermanure-toilet', '查看厕所状态', 'toilet');
  operationCommand('supermanure-toilet-available', '查看厕所是否可用', 'toilet_available');
  operationCommand('supermanure-flush', '冲厕所', 'flush');
  operationCommand('supermanure-unblock', '疏通厕所', 'unblock');
  operationCommand('supermanure-append', '把注册表中的消耗物加入餐桌', 'append_registry');
  operationCommand(
    'supermanure-eat',
    '把指定预设加入餐桌',
    'eat',
    '<预设名> [数量]',
    (raw) => {
      const tokens = splitArgs(raw);
      if (tokens.length === 0) throw new Error('用法：/supermanure-eat <预设名> [数量]');
      return {
        preset: tokens[0],
        count: tokens[1] === undefined ? 1 : tokens[1],
      };
    },
  );
  operationCommand(
    'supermanure-preview',
    '预览一份预设消化后的固体 token',
    'preview_stool',
    '<预设名>',
    (raw) => {
      const tokens = splitArgs(raw);
      if (tokens.length === 0) throw new Error('用法：/supermanure-preview <预设名>');
      return { preset: tokens[0] };
    },
  );
  operationCommand('supermanure-world', '查看世界设置摘要', 'world_settings');
  operationCommand('supermanure-ticker', '查看世界时钟', 'ticker');

  registerCommand('supermanure-settings', '获取独立设置页面的链接', null, async () => {
    try {
      const handle = await ensureServer();
      return `超级肥料插件设置页面：${handle.linkUrl}\n（也可在浏览器中打开；链接包含访问令牌，请勿分享给不可信的人。）`;
    } catch (error) {
      throw new Error(`设置页面暂不可用：${messageOf(error)}`);
    }
  });

  // Start the settings server and give the Web GUI a stable same-origin link.
  ctx.effect(() => {
    void ensureServer().catch(() => undefined);
    const webServer = typeof ctx.get === 'function' ? ctx.get('webServer') : undefined;
    if (webServer && typeof webServer.register === 'function') {
      webServerRouteDisposer = webServer.register({
        kind: 'exact',
        path: '/plugins/supermanure/settings',
        auth: 'required',
        handler: async (_req: unknown, res: any) => {
          try {
            const handle = await ensureServer();
            res.writeHead(302, {
              Location: handle.linkUrl,
              'Cache-Control': 'no-store',
            });
            res.end();
          } catch (error) {
            res.writeHead(503, {
              'Content-Type': 'text/plain; charset=utf-8',
              'Cache-Control': 'no-store',
            });
            res.end(`超级肥料插件设置页面暂不可用：${messageOf(error)}`);
          }
        },
      });
    }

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
      webServerRouteDisposer?.();
      webServerRouteDisposer = null;
      if (serverHandle) {
        void serverHandle.close();
        serverHandle = null;
      } else if (serverPromise) {
        void serverPromise.then((handle) => handle.close()).catch(() => undefined);
      }
    };
  }, 'supermanure runtime');
}
