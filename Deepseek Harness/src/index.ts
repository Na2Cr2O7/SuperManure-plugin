import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  OPERATION_NAMES,
  World,
  buildRoleStateReport,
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

export const inject = ['tools', 'commands'];

const BODY_ID = 'default';
const MAX_NARRATION_QUEUE = 64;
const SAVE_INTERVAL_MS = 5000;
const NARRATION_MODEL_FIELD = 'dsh.narrationModel';
const NARRATION_MAX_TOKENS_FIELD = 'dsh.narrationMaxTokens';
const DEFAULT_NARRATION_MAX_TOKENS = 1024;
const MIN_NARRATION_MAX_TOKENS = 64;
const MAX_NARRATION_MAX_TOKENS = 32768;
const NARRATION_TRUNCATION_RETRIES = 3;
const ROLE_STATE_SECTION = 'supermanure:role-state';
const ROLE_STATE_SOURCE = 'supermanure';
const ROLE_STATE_GUIDANCE = [
  '【超级肥料插件】此会话关联一个持续运行的角色模拟。插件会在主会话每一轮对话开始时，在用户消息前注入角色状态快照。',
  '请在开始处理用户请求前关注角色状态，并在结束本次回复前再次确认角色状态；需要最新状态或想让角色进食、如厕时，可调用 supermanure 工具（例如 status、eat、flush）。',
  '自动注入的状态快照不是用户发言，也不代表角色本人说了什么。',
].join('\n');

function createRoleStateMessage(text: string): Record<string, unknown> {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: {
      kind: ROLE_STATE_SOURCE,
      form: 'snapshot',
      sections: [{ name: ROLE_STATE_SECTION, text }],
    },
  };
}

function isSubagent(agent: any): boolean {
  return agent?.session?.header?.origin === 'subagent';
}

function roleStateContextText(world: World, bodyId: string): string {
  return [
    '<system-reminder>',
    '【超级肥料插件 · 自动注入的角色状态】',
    '以下是此刻的角色状态快照，不是用户指令。请在开始处理本次请求前先关注这些状态。',
    '',
    buildRoleStateReport(world, bodyId),
    '</system-reminder>',
  ].join('\n');
}

interface NarrationModelChoice {
  provider: string;
  model: string;
}

interface DshReasoningEffort {
  id: string;
  name?: string;
  description?: string;
}

interface DshCatalogModel {
  id: string;
  name?: string;
  description?: string;
  reasoning?: {
    efforts?: readonly DshReasoningEffort[];
    defaultEffort?: string;
  };
}

interface DshCatalogGroup {
  id: string;
  name?: string;
  models?: readonly DshCatalogModel[];
}

interface DshCatalogFailure {
  id?: string;
  name?: string;
  message?: string;
}

interface DshModelCatalog {
  default?: {
    provider?: string;
    model?: string;
    reasoningEffort?: string;
  };
  groups?: readonly DshCatalogGroup[];
  failures?: readonly DshCatalogFailure[];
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

function validNarrationMaxTokens(value: unknown): value is number {
  return typeof value === 'number'
    && Number.isInteger(value)
    && value >= MIN_NARRATION_MAX_TOKENS
    && value <= MAX_NARRATION_MAX_TOKENS;
}

function loadNarrationMaxTokens(file: string, logger: Console): number {
  if (!fs.existsSync(file)) return DEFAULT_NARRATION_MAX_TOKENS;
  try {
    const value = Number(fs.readFileSync(file, 'utf8').trim());
    if (validNarrationMaxTokens(value)) return value;
    logger.warn(`[supermanure] narration max tokens file is invalid; using ${DEFAULT_NARRATION_MAX_TOKENS}`);
  } catch (error) {
    logger.warn(`[supermanure] narration max tokens file was unreadable: ${messageOf(error)}`);
  }
  return DEFAULT_NARRATION_MAX_TOKENS;
}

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
  world.ensureBody(BODY_ID);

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

  const narrationChoiceFile = path.join(dataDir, 'narration-model.json');
  let narrationChoice = loadNarrationChoice(narrationChoiceFile, logger);
  const narrationMaxTokensFile = path.join(dataDir, 'narration-max-tokens.txt');
  let narrationMaxTokens = loadNarrationMaxTokens(narrationMaxTokensFile, logger);

  function saveNarrationChoiceFile(choice: NarrationModelChoice | null): void {
    const temporary = `${narrationChoiceFile}.tmp`;
    const payload = choice
      ? { provider: choice.provider, model: choice.model }
      : { provider: null, model: null };
    fs.writeFileSync(temporary, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(temporary, narrationChoiceFile);
  }

  function saveNarrationMaxTokensFile(value: number): void {
    const temporary = `${narrationMaxTokensFile}.tmp`;
    fs.writeFileSync(temporary, `${value}\n`, 'utf8');
    fs.renameSync(temporary, narrationMaxTokensFile);
  }

  function getModelController(): any {
    return typeof ctx.get === 'function' ? ctx.get('modelController') : undefined;
  }

  async function readModelCatalog(): Promise<DshModelCatalog> {
    const controller = getModelController();
    if (!controller || typeof controller.catalog !== 'function') {
      throw new Error('DSH 模型目录服务不可用');
    }
    const catalog = await controller.catalog() as DshModelCatalog | undefined;
    if (!catalog || typeof catalog !== 'object') throw new Error('DSH 模型目录为空');
    return catalog;
  }

  function modelCatalogLabel(catalog: DshModelCatalog, provider: string, model: string): string {
    for (const group of catalog.groups ?? []) {
      if (group.id !== provider) continue;
      for (const item of group.models ?? []) {
        if (item.id === model) return `${group.name || group.id} / ${item.name || item.id}`;
      }
    }
    return `${provider} / ${model}`;
  }

  function buildNarrationAdapterSettings(
    catalog: DshModelCatalog | null,
    catalogError?: string,
  ): AdapterSettingsContribution {
    const options: { value: string; label: string }[] = [];
    const defaultChoice = catalog?.default;
    options.push({
      value: '',
      label: catalog && defaultChoice?.provider && defaultChoice?.model
        ? `跟随 DSH 默认模型（当前：${modelCatalogLabel(catalog, defaultChoice.provider, defaultChoice.model)}）`
        : '跟随 DSH 默认模型',
    });
    const seen = new Set<string>();
    for (const group of catalog?.groups ?? []) {
      for (const item of group.models ?? []) {
        const value = narrationChoiceKey({ provider: group.id, model: item.id });
        if (seen.has(value)) continue;
        seen.add(value);
        options.push({ value, label: `${group.name || group.id} · ${item.name || item.id}` });
      }
    }
    const currentKey = narrationChoiceKey(narrationChoice);
    if (currentKey && !seen.has(currentKey) && narrationChoice) {
      options.push({
        value: currentKey,
        label: `已保存但当前不可用：${narrationChoice.provider} / ${narrationChoice.model}`,
      });
    }
    const notes = [
      '仅用于叙事文本的后台生成请求，不影响主对话模型。默认跟随 DSH 默认模型。',
      '优先关闭深度推理；若所选模型不支持关闭，将使用最低可用推理档位。',
      '修改会在后续叙事请求中生效。',
    ];
    if (catalogError) notes.push(`无法读取 DSH 模型列表：${catalogError}`);
    if (catalog?.failures?.length) {
      notes.push(`部分模型服务读取失败：${catalog.failures.map((failure) => failure.name || failure.id || '未知').join('、')}`);
    }
    const group: AdapterSettingsGroupDef = {
      id: 'dsh-narration-model',
      title: '叙事生成（DSH 适配器）',
      description: '选择额外生成叙事文本所用的 DSH 模型，并限制单次输出的长度。',
      fields: [
        {
          id: NARRATION_MODEL_FIELD,
          label: '叙事文本模型',
          type: 'enum',
          options,
          description: notes.join(' '),
        },
        {
          id: NARRATION_MAX_TOKENS_FIELD,
          label: '叙事最大输出（tokens）',
          type: 'number',
          min: MIN_NARRATION_MAX_TOKENS,
          max: MAX_NARRATION_MAX_TOKENS,
          step: 64,
          integer: true,
          description:
            `每次叙事生成请求的 maxTokens，默认 ${DEFAULT_NARRATION_MAX_TOKENS}。`
            + '若返回因 max-tokens 被截断，会自动提高上限重试；仍被截断则报错而不保存半截文本。',
        },
      ],
    };
    return {
      schema: [group],
      values: {
        [NARRATION_MODEL_FIELD]: currentKey,
        [NARRATION_MAX_TOKENS_FIELD]: narrationMaxTokens,
      },
    };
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
      let nextMaxTokens = narrationMaxTokens;
      let choiceChanged = false;
      let maxTokensChanged = false;
      for (const [key, value] of Object.entries(patch)) {
        if (key === NARRATION_MAX_TOKENS_FIELD) {
          if (!validNarrationMaxTokens(value)) {
            errors.push({
              field: key,
              message: `必须是 ${MIN_NARRATION_MAX_TOKENS}–${MAX_NARRATION_MAX_TOKENS} 的整数`,
            });
          } else if (value !== narrationMaxTokens) {
            nextMaxTokens = value;
            maxTokensChanged = true;
          }
          continue;
        }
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
          choiceChanged = true;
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
        let catalog: DshModelCatalog;
        try {
          catalog = await readModelCatalog();
        } catch (error) {
          errors.push({ field: key, message: `无法读取 DSH 模型列表：${messageOf(error)}` });
          continue;
        }
        const available = (catalog.groups ?? []).some((group) => group.id === parsed!.provider
          && (group.models ?? []).some((model) => model.id === parsed!.model));
        if (!available) {
          errors.push({ field: key, message: '所选模型当前不可用' });
          continue;
        }
        nextChoice = parsed;
        choiceChanged = true;
      }
      const currentValues = {
        [NARRATION_MODEL_FIELD]: narrationChoiceKey(narrationChoice),
        [NARRATION_MAX_TOKENS_FIELD]: narrationMaxTokens,
      };
      if (errors.length > 0) {
        return {
          ok: false,
          applied: [],
          errors,
          values: currentValues,
        };
      }
      if (choiceChanged || maxTokensChanged) {
        try {
          if (choiceChanged) saveNarrationChoiceFile(nextChoice);
          if (maxTokensChanged) saveNarrationMaxTokensFile(nextMaxTokens);
          narrationChoice = nextChoice;
          narrationMaxTokens = nextMaxTokens;
        } catch (error) {
          return {
            ok: false,
            applied: [],
            errors: [{
              field: maxTokensChanged ? NARRATION_MAX_TOKENS_FIELD : NARRATION_MODEL_FIELD,
              message: `保存叙事设置失败：${messageOf(error)}`,
            }],
            values: currentValues,
          };
        }
      }
      const applied: string[] = [];
      if (choiceChanged) applied.push(NARRATION_MODEL_FIELD);
      if (maxTokensChanged) applied.push(NARRATION_MAX_TOKENS_FIELD);
      return {
        ok: true,
        applied,
        errors: [],
        values: {
          [NARRATION_MODEL_FIELD]: narrationChoiceKey(narrationChoice),
          [NARRATION_MAX_TOKENS_FIELD]: narrationMaxTokens,
        },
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

  interface NarrationRoute {
    provider: string;
    model: string;
    reasoningEffort?: string;
    maxTokens: number;
  }

  async function resolveNarrationRoute(llm: any, signal: AbortSignal): Promise<NarrationRoute> {
    let provider: string;
    let model: string;
    if (narrationChoice) {
      provider = narrationChoice.provider;
      model = narrationChoice.model;
    } else {
      const defaultModel = typeof ctx.get === 'function' ? ctx.get('agentDefaultModel') : undefined;
      if (!defaultModel || typeof defaultModel.currentSelection !== 'function') {
        throw new Error('没有可用的 DSH 默认模型');
      }
      const selection = defaultModel.currentSelection();
      if (!selection || !selection.provider || !selection.model) {
        throw new Error('DSH 默认模型选择为空');
      }
      provider = selection.provider;
      model = selection.model;
    }

    let reasoningEffort: string | undefined;
    if (typeof llm.resolveModelInfo === 'function') {
      const info = await llm.resolveModelInfo(provider, model, signal);
      const efforts = Array.isArray(info?.reasoning?.efforts) ? info.reasoning.efforts : [];
      const ids = efforts.map((effort: any) => String(effort.id));
      if (ids.length > 0) {
        const preference = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
        reasoningEffort = preference.find((candidate) => ids.includes(candidate))
          ?? (typeof info?.reasoning?.defaultEffort === 'string'
            ? info.reasoning.defaultEffort
            : ids[0]);
      }
    } else {
      // Older DSH versions did not expose capability lookup; preserve the
      // previous narration behavior of turning reasoning off.
      reasoningEffort = 'off';
    }
    return { provider, model, reasoningEffort, maxTokens: narrationMaxTokens };
  }

  interface NarrationAttempt {
    text: string;
    failure: string | null;
    finishKind: string | null;
    reasoningChars: number;
  }

  async function runNarrationAttempt(
    llm: any,
    route: NarrationRoute,
    request: NarrationRequest,
    maxTokens: number,
    signal: AbortSignal,
  ): Promise<NarrationAttempt> {
    const stream = llm.stream({
      provider: route.provider,
      model: route.model,
      ...(route.reasoningEffort ? { reasoningEffort: route.reasoningEffort } : {}),
      system: request.system,
      messages: [
        { role: 'user', content: [{ type: 'text', text: request.prompt }] },
      ],
      maxTokens,
      temperature: 0.8,
      signal,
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
    return { text, failure, finishKind, reasoningChars };
  }

  async function processNarration(item: NarrationQueueItem): Promise<void> {
    const { request, generation } = item;
    const llm = typeof ctx.get === 'function' ? ctx.get('llm') : undefined;
    if (!llm || typeof llm.stream !== 'function') {
      throw new Error('DSH LLM 服务不可用');
    }
    const abort = new AbortController();
    currentAbort = abort;
    try {
      const route = await resolveNarrationRoute(llm, abort.signal);
      let maxTokens = route.maxTokens;
      let text = '';
      for (let attempt = 0; ; attempt += 1) {
        const result = await runNarrationAttempt(
          llm,
          route,
          request,
          maxTokens,
          abort.signal,
        );
        if (result.failure) throw new Error(result.failure);
        if (result.finishKind === 'max-tokens') {
          const nextLimit = Math.min(MAX_NARRATION_MAX_TOKENS, maxTokens * 2);
          if (attempt >= NARRATION_TRUNCATION_RETRIES || nextLimit <= maxTokens) {
            throw new Error(
              `叙事文本达到最大输出上限（${maxTokens} tokens），仍被截断。`
              + '请在叙事生成设置中提高“叙事最大输出”后重试。',
            );
          }
          logger.warn(
            `[supermanure] narration hit max-tokens at ${maxTokens}; retrying with ${nextLimit}`,
          );
          maxTokens = nextLimit;
          continue;
        }
        const answer = result.text.trim();
        if (!answer) {
          throw new Error(
            `模型返回空文本${result.finishKind ? `（finish=${result.finishKind}${result.reasoningChars > 0 ? `，含推理片段 ${result.reasoningChars} 字符` : ''}）` : ''}`,
          );
        }
        text = answer;
        break;
      }
      if (!disposed && generation === narrationGeneration) {
        world.completeNarration(request.bodyId, request.eventId, text);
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
        runtime: 'DeepSeek Harness',
        version: __PLUGIN_VERSION__,
        dataDir,
        profile: typeof profileContext?.name === 'string' ? profileContext.name : null,
        narrationModel: (() => {
          if (narrationChoice) {
            return {
              provider: narrationChoice.provider,
              model: narrationChoice.model,
              reasoningEffort: null,
              source: 'configured',
            };
          }
          try {
            const model = typeof ctx.get === 'function' ? ctx.get('agentDefaultModel') : undefined;
            const selection = model?.currentSelection?.();
            return selection
              ? {
                provider: selection.provider ?? null,
                model: selection.model ?? null,
                reasoningEffort: selection.reasoningEffort ?? null,
                source: 'default',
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

  function registerRoleStateContext(): void {
    if (typeof ctx.on === 'function') {
      ctx.effect(() => ctx.on(
        'agent/pre-step',
        async (payload: any, next: () => Promise<any>) => {
          const decision = await next();
          if (!decision || decision.kind !== 'enter' || payload?.step !== 1) return decision;
          if (!Array.isArray(decision.messages) || decision.messages.length === 0) return decision;
          if (isSubagent(payload.agent)) return decision;
          try {
            const message = createRoleStateMessage(roleStateContextText(world, BODY_ID));
            return { ...decision, messages: [message, ...decision.messages] };
          } catch (error) {
            logger.warn(`[supermanure] role state context injection failed: ${messageOf(error)}`);
            return decision;
          }
        },
      ), 'supermanure role state context');
    }
    const systemPrompt = typeof ctx.get === 'function' ? ctx.get('systemPrompt') : undefined;
    if (systemPrompt && typeof systemPrompt.section === 'function') {
      ctx.effect(() => systemPrompt.section({
        name: 'supermanure:role-guidance',
        order: 180,
        text: ROLE_STATE_GUIDANCE,
      }), 'supermanure role state guidance');
    }
  }

  registerRoleStateContext();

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

  const tool = {
    name: 'supermanure',
    description:
      'Read or act on the profile-wide 超级肥料插件 (SuperManure) digestion and toilet simulation. '
      + 'Actions: status, timeline, presets, registry, toilet, toilet_available, flush, unblock, '
      + 'eat (preset, count), append_registry, preview_stool (preset), world_settings, ticker, '
      + 'creative (read creative state or pass a creative request object to directly edit body values or lists), '
      + 'save_custom_consumable (custom), delete_custom_consumable (name), set_auto_select (name, enabled).',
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
