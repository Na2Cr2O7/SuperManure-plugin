# ManureCopilot 实施计划（Stage 1–3）

> 交付文档：编码 AI 凭本文件即可开工。
> 项目定位：一个类似 Codex / Claude Code / Deepseek Harness 的独立 AI Agent，但**不操作电脑、不编写代码**——把 `@supermanure/core` 的领域能力直接内置于框架，只保留模拟相关的领域工具。同时提供 CoreWebUI（现有设置页）与 Copilot WebUI（assistant-ui 聊天 + 设置），支持含图片的 ChatCompletion，并对外暴露带 Core 能力的 OpenAI 兼容端口。

---

## 0. 全局约束（贯穿三个 Stage，不可违背）

1. **现有代码零改动**：`packages/`、`packages_py/`、`Deepseek Harness/`、`OpenCode/`、`AstrBot/`、`LiveMCP/` 一律不碰。唯一例外是根目录的 `pnpm-workspace.yaml` 与 `package.json` 各加接入行（若希望连这两个也不动，则改为手动命令构建）。
2. **core 与 settings-server 直接复用**：`@supermanure/core`（纯模拟引擎）与 `@supermanure/settings-server`（Node HTTP + 7.css WebUI）作为 workspace 依赖，通过 `WorldSettingsBackend` 接入，不改源码。
3. **自带副本**：叙事 SSE 客户端从 `LiveMCP/src/narration.ts` 复制一份到 `ManureCopilot/src/narration.ts`，之后副本独立演进，不改原件。
4. **密钥只存本地**：`config.json`（含 apiKey / serverToken）加入 `.gitignore`，只提交 `config.example.json`；`publicConfig` 脱敏，不向前端或日志泄露密钥。
5. **职责边界**：core 只管模拟规则；宿主（ManureCopilot）负责 tick、持久化、LLM 调用、会话、HTTP 服务、工具编排。工具面**只有** `supermanure` 领域操作，无任何文件/终端/网络操作工具。

---

## 1. 总体架构

```
ManureCopilot 进程
├─ Copilot 主服务 (:38500)
│   ├─ /                React + Vite + assistant-ui（聊天 + 设置，含模型下拉/快捷切换）
│   ├─ /copilot/bootstrap|health   状态 + 设置页 linkUrl（服务端注入 token）
│   ├─ /api/chat        SSE 聊天端点（Stage 2）
│   ├─ /api/models      上游模型列表，缓存 60s（Stage 2）
│   ├─ /api/config      PATCH { model }（Stage 2/3）
│   └─ /v1/chat/completions  带 Core 能力的对外 Agent 端点（Stage 3）
└─ 设置服务 (:38471 顺延，独立进程内另一 server)
    └─ 现有 createSettingsServer，原样调用，共享同一 World 实例
         ↓ 前端按钮跳转到 linkUrl（不做 iframe 内嵌）
```

三层入口（WebUI 聊天 / 对外端口 / 设置页）共用同一个 `World` 与同一套 Agent loop。

---

## 2. 目录骨架（最终形态）

```
ManureCopilot/
  package.json              @supermanure/copilot，type module
  tsconfig.json             extends ../tsconfig.base.json, noEmit
  .gitignore                config.json、dist/、node_modules/
  config.example.json       字段见 §7，密钥留空
  start.mjs                 启动器：node dist/index.js
  README.md
  src/
    index.ts                CLI 入口 + 优雅退出（SIGINT/SIGTERM）
    config.ts               配置热重载 + publicConfig 脱敏
    runtime.ts              World 持有 + tick + saveNow(tmp+rename,5s) + 叙事队列/generation + resetInPlace + 设置服务生命周期
    narration.ts            自带副本：叙事 SSE（复用 LiveMCP，字段用 endpoint）
    models.ts               /v1/models 拉取 + 缓存 60s + 模型选择
    chat-client.ts          通用聊天客户端：tools + 多轮 + SSE 工具调用累积
    tools.ts                supermanure 工具 schema（自带副本）+ executeTool
    agent.ts                Agent loop：system 注入角色状态 + 工具执行循环
    session.ts              会话消息历史（浏览器内存为主）
    openai-compat.ts        对外端口协议适配（Stage 3）
    server.ts               主 HTTP 服务 + 静态产物 + 全部路由
  ui/                       React + Vite + assistant-ui
    src/lib/chat-adapter.ts ChatModelAdapter + 附件适配器
    src/components/...      Thread / Composer / 设置面板 / 模型选择器
  scripts/build.mjs         esbuild bundle + vite build + 复制 ui
  test/                     *.test.mjs
```

---

## 3. 配置（config.example.json）

```json
{
  "endpoint": "https://api.example.com/v1/chat/completions",
  "apiKey": "",
  "model": "",
  "maxTokens": 1024,
  "modelsEndpoint": "",
  "host": "127.0.0.1",
  "port": 38500,
  "settingsPort": 38471,
  "serverToken": "",
  "externalMode": "agent",
  "maxBodyBytes": 20971520
}
```

| 字段 | 说明 | 默认 |
|---|---|---|
| `endpoint` | 完整 chat completions URL | 必填 |
| `apiKey` | 上游密钥，仅存本地 | 必填 |
| `model` | 当前选择模型 | 必填 |
| `maxTokens` | 叙事/聊天最大输出 | 1024 |
| `modelsEndpoint` | 模型列表 URL；缺省从 `endpoint` 去 `/chat/completions` 补 `/models` 推导 | 可选 |
| `host` / `port` | Copilot 主服务 | 127.0.0.1 / 38500 |
| `settingsPort` | 设置服务端口（占用顺延） | 38471 |
| `serverToken` | 对外端口 Bearer 认证；缺省仅本机、不强制 | 可选 |
| `externalMode` | `agent` / `readonly` / `off` | `agent` |
| `maxBodyBytes` | 含图片请求体上限 | 20971520（20MB） |

`src/config.ts` 接口：
```ts
export function loadConfig(file: string): ConfigLoadResult;   // { ok, config?, error? }
export function publicConfig(c: CopilotConfig): Record<string, unknown>; // 不含 apiKey/serverToken
```
每次调用前重新 `loadConfig` 实现热重载（照搬 LiveMCP）。

---

## 4. Stage 1 — 骨架 + 链接跳转（不做内嵌、不做聊天）

**决策**：不重构 settings-server，跳过 iframe 内嵌，React 占位页一个按钮跳转到设置页 `linkUrl`。两服务共享同一 `World`。

```ts
// src/runtime.ts
export interface CopilotRuntimeOptions {
  dataDir: string; bodyId?: string;              // 默认 'default'
  baseURL?: string; apiKey?: string; model?: string; maxTokens?: number;
  settingsPort?: number; host?: string;          // 默认 38471 / 127.0.0.1
}
export interface CopilotRuntime {
  readonly world: World;
  readonly backend: WorldSettingsBackend;        // hooks 含 adapterSettings：叙事模型字段
  readonly token: string;                        // loadOrCreateToken，≥16 字符
  ensureSettingsServer(): Promise<SettingsServerHandle>; // 惰性启动，含端口顺延
  start(): void; stop(): void; saveNow(): void; reset(): void;
}
export function createRuntime(options: CopilotRuntimeOptions): CopilotRuntime;

// src/server.ts
export interface CopilotServerOptions {
  host: string; port: number; uiDir: string; runtime: CopilotRuntime;
}
export interface CopilotServerHandle {
  url: string; port: number; close(): Promise<void>;
}
export function createCopilotServer(options: CopilotServerOptions): Promise<CopilotServerHandle>;
```

路由（Stage 1 最小集）：
| 路径 | 处理 |
|---|---|
| `GET /`、`/assets/*` | React 占位产物 |
| `GET /copilot/bootstrap` | `{ status: { elapsed, paused }, settingsLinkUrl }`（linkUrl 由服务端注入，含 token） |
| `GET /copilot/health` | `{ ok: true, elapsed }` |

启动顺序：`resolveDataDir → loadOrCreateToken → loadWorld(+upgradeLegacyDefaults) → createRuntime → http.createServer(分发) → listen(端口顺延) → runtime.start()`。

`src/narration.ts` 副本接口（逐行照搬 LiveMCP，仅把 `NarrationConfig` 换成本地 `CopilotConfig`）：
```ts
export interface NarrationOutcome { ok: boolean; text: string; error: string | null; }
export async function generateNarration(
  configFile: string, request: NarrationRequest, signal: AbortSignal,
): Promise<NarrationOutcome>;
```
保留：fetch SSE + TextDecoder 分帧、reasoning 统计、`finish_reason=length/max_tokens` 时 token 翻倍重试（≤3 次、≤32768）、空文本/取消/HTTP 错误分支。

**Stage 1 验收**：① build 全绿；② 占位页按钮打开设置页五标签全可用；③ 生成叙事写回 `llmText`；④ world.json 5 秒落盘、重启恢复；⑤ 无 token 访问设置页 401。

---

## 5. Stage 2 — LLM 聊天 + Agent loop + assistant-ui

`narration.ts` 副本不动；聊天走新建的 `chat-client.ts`，职责分离。

```ts
// src/chat-client.ts
export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;                       // Stage 3 升级为 string | ContentPart[]
  tool_calls?: ToolCall[];
  tool_call_id?: string;
}
export interface ToolCall { id: string; name: string; arguments: string; }
export interface ChatStreamEvent =
  | { type: 'text-delta'; text: string }
  | { type: 'tool-call'; id: string; name: string; argumentsDelta: string }
  | { type: 'tool-call-done'; id: string }
  | { type: 'finish'; reason: string };
export async function* streamChat(req: ChatRequest): AsyncGenerator<ChatStreamEvent>;

// src/tools.ts
export const SUPERMANURE_TOOL: ToolDefinition;    // 自带副本，照搬 DSH 的 parameters（17 操作）
export function executeTool(
  runtime: CopilotRuntime, name: string, argsJson: string,
): ToolExecutionResult;                          // 执行后 saveNow，不触发 tick

// src/agent.ts
export async function* runAgent(opts: AgentRunOptions): AsyncGenerator<ChatStreamEvent>;
// system = ROLE_STATE_GUIDANCE + buildRoleStateReport(world, bodyId)
// 流式事件透传；有 tool_calls 则 executeTool 回灌，最多 8 轮

// src/models.ts
export async function listModels(config: CopilotConfig): Promise<ModelInfo[]>;
export function getSelectedModel(config: CopilotConfig): string;
```

路由增量：
- `POST /api/chat`：请求 `{ messages }`，响应 `text/event-stream`，逐条 `data: <ChatStreamEvent JSON>`，末尾 `data: [DONE]`。
- `GET /api/models`：返回 `{ models, selected, error? }`，缓存 60 秒。
- `PATCH /api/config`：只写允许字段（如 model），不碰密钥。

前端 `ui/src/lib/chat-adapter.ts`：
```ts
export const copilotAdapter: ChatModelAdapter = {
  async *run({ messages, abortSignal }) {
    // fetch /api/chat，解析 SSE，累积 text
    // text-delta → yield { content: [{ type:'text', text: 累计 }] }
    // 工具调用以 assistant-ui tool part 呈现（默认可见，便于调试）
  }
};
// useLocalRuntime(copilotAdapter)；thread 浏览器内存，刷新即失（Stage 2/3 不做落盘）
```

**Stage 2 验收**：① 流式聊天正常；② "吃一份白米饭"触发工具并改变 world，刷新设置页可见；③ 模型下拉列出上游模型并可切换生效；④ 工具调用过程前端可见；⑤ 可中断、密钥不泄露。

---

## 6. Stage 3 — 多模态 + 对外 Agent 端口 + 模型选择整合

### 6.1 图片多模态
技术验证结论：assistant-ui 内置 `SimpleImageAttachmentAdapter` 把图片读成 base64 data URL 的 image part 并入 message content，`ChatModelAdapter.run` 内映射即可，**无需自定义附件 adapter**。

```ts
// 前端 useLocalRuntime 注册
useLocalRuntime(copilotAdapter, {
  adapters: { attachments: new SimpleImageAttachmentAdapter() }   // accept: image/*
});
// toChatMessages 映射：part.type === 'image' → { type:'image_url', image_url:{ url: part.image } }

// src/chat-client.ts 增量
export type ContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };
// ChatMessage.content: string | ContentPart[]；streamChat 透传给上游
```
`/api/chat` body 上限提到 `maxBodyBytes`（20MB）；校验 `image_url.url` 必须是 `data:image/...` 或 `http(s)://`，否则 400。

### 6.2 对外 `/v1/chat/completions`（带 Core 能力的 Agent 端点）
复用 `runAgent`，加一层 OpenAI 协议适配。`src/openai-compat.ts`：
```ts
export interface OpenAICompatRequest {
  model?: string;
  messages: Array<{ role: string; content: string | ContentPart[] }>;
  stream?: boolean;
  max_tokens?: number;
  temperature?: number;
}
export function normalizeToChatMessages(req: OpenAICompatRequest): ChatMessage[];
export function toCompletionChunk(event: ChatStreamEvent, id: string, model: string): string;
export function toCompletionResponse(text: string, id: string, model: string): object;
```
路由流程：认证 → 解析 → `externalMode` 检查 → `runAgent` → 按 `stream` 分流输出。

三项已定决策：
| 项 | 决策 |
|---|---|
| 认证 | 独立 `config.serverToken`，`Authorization: Bearer <token>`；缺省仅监听 127.0.0.1、不强制，配了才校验 |
| 权限 | `externalMode`: `agent`（默认，可执行工具）/ `readonly`（只注入角色状态，`tools: []`）/ `off`（503） |
| 模型 | 请求 `model` 可覆盖，但必须在可用列表内否则 400；缺省用 `config.model` |

### 6.3 模型选择最终整合
聊天页顶部快捷选择器 → `PATCH /api/config { model }`，新回合生效、进行中的流不受影响；设置页下拉（Stage 2 已做）保留。`publicConfig` 返回 `{ models, selectedModel, externalMode, ... }`，不含 `apiKey`/`serverToken`。

**Stage 3 验收**：① 上传图片被视觉模型正确理解；② 标准 OpenAI SDK 配 baseURL 即可调通；③ `stream:true` 逐块、`stream:false` 完整 JSON；④ `readonly` 不改 world、`off` 返回 503；⑤ 不可用模型 400；⑥ 无密钥泄露。

---

## 7. 构建与脚本接入

- `pnpm-workspace.yaml`：`packages` 列表加 `ManureCopilot`。
- 根 `package.json`：`build:copilot` / `typecheck:copilot` 脚本。
- `scripts/run-steps.mjs`：`buildSteps()` 加 copilot typecheck + esbuild bundle + `vite build`；`testSteps()` 加 `ManureCopilot/test/*.test.mjs`。
- `scripts/build.mjs` 中 copilot 构建需把 `ui/dist` 拷到 `ManureCopilot/dist/ui`。

---

## 8. 测试清单

| 文件 | 覆盖 |
|---|---|
| `test/server.test.mjs` | bootstrap/health、linkUrl 注入、无 token 401、存档恢复 |
| `test/narration.test.mjs` | SSE 分帧、reasoning 统计、max-tokens 重试、空文本报错 |
| `test/chat-client.test.mjs` | SSE 分帧、工具调用按 index 累积 arguments |
| `test/agent.test.mjs` | 工具回灌、8 轮上限、角色状态注入 |
| `test/api-chat.test.mjs` | 端到端流、取消 |
| `test/image-compat.test.mjs` | image part → image_url 映射、非法 URL、body 超限 |
| `test/openai-compat.test.mjs` | string/数组归一化、SSE chunk、非流式、stream 开关 |
| `test/external-port.test.mjs` | token 认证、三态 externalMode、model 白名单 |

---

## 9. 全局不做事项

- 不改任何现有包与副本（§0）。
- 不做 iframe 内嵌、不做服务端会话落盘。
- 不做图片生成（仅图片理解）、不做工具审批 gate。
- 不引入任何文件/终端/网络操作工具——Agent 只操作模拟世界。

---

## 10. 交接说明

- 三个 Stage 按序实施，Stage 1 产物是 Stage 2 的基础，依此类推。
- 每 Stage 完成后跑 `node scripts/test.mjs` 全绿再进入下一 Stage。
- 所有接口签名以本文件为准；实现细节可在不违背 §0 约束下调整。
- 规划负责人：仅出方案；实现由编码 AI 完成。

---

## 11. Stage 1 详细实施交接（编码 AI 直接照此实现）

> 本节是 §4 的可执行展开。已逐项核对现有源码，凡与 §4/§7 表层描述冲突处，以本节决策为准；其余仍遵守 §0。

### 11.1 源码核对结论与计划补正（6 项）

| # | 发现 | 决策 |
|---|---|---|
| 1 | §4 options 写 `baseURL`，§3 与 narration 副本用完整 chat completions URL `endpoint` | 统一以 `config.json` 的 `endpoint` 为唯一叙事端点（完整 URL）。`baseURL` 仅保留为历史别名、不参与请求；不自行拼 `/chat/completions`，避免重复拼接 |
| 2 | §4 `start(): void` 与 `ensureSettingsServer(): Promise<Handle>` 并存 | `start()` 只启动 tick 计时器与 5 秒存档计时器；设置服务由 `ensureSettingsServer()` 惰性启动，`GET /copilot/bootstrap` 内部 await 它再返回 `settingsLinkUrl` |
| 3 | narrative 每次调用前 `loadConfig(configFile)` 热重载；§4 options 未列出 configFile | runtime options 增补必填 `configFile`、可选 `settingsUiDir`（默认 `dist/settings-ui`）、可选 `logger`；options 里的 model/maxTokens 只作为首次生成 config.example.json 的种子，运行期配置源始终是 config.json |
| 4 | §7 只提 `ui/dist → dist/ui`；但 `createSettingsServer` 的 `loadUi()` 需要 index.html/app.js/style.css/7.css（server.ts:50–62） | 构建时额外把 `packages/settings-server/ui` 拷到 `ManureCopilot/dist/settings-ui`，`uiDir` 显式传它，不依赖 `import.meta.url` 推导 |
| 5 | 设置服务要求 token ≥16 字符（server.ts:150） | 沿用 LiveMCP 方案：`randomBytes(32).toString('hex')`（64 字符），文件 `dataDir/settings-token.txt`，mode 0o600 |
| 6 | 五标签已核实为 `status / settings / timeline / presets / creative`（settings-server/ui/index.html） | 设置页原样使用、零改动；验收②按这五个标签逐一点开 |

### 11.2 落地文件清单（建议顺序）

1. `ManureCopilot/package.json`、`tsconfig.json`、`.gitignore`、`config.example.json`、`start.mjs`
2. `src/config.ts` → `src/narration.ts`（副本）→ `src/runtime.ts` → `src/server.ts` → `src/index.ts`
3. `ui/` 占位页（React + Vite）→ `scripts/build.mjs`
4. `test/server.test.mjs`、`test/narration.test.mjs`
5. 根目录 `pnpm-workspace.yaml`、`package.json`、`scripts/run-steps.mjs` 接入（§0 唯一允许改的三个文件）

### 11.3 src/config.ts

- `CopilotConfig` 覆盖 §3 全部字段。`loadConfig(file): ConfigLoadResult` 校验规则照搬 `LiveMCP/src/config.ts:50–99`：`apiKey`/`model`/`endpoint` 非空，`endpoint` 必须是 http(s) 合法 URL，`maxTokens` 缺省 1024、范围 64–32768 整数；失败返回 `{ ok:false, config:null, error }`，不抛异常。
- 新增字段校验：`host/port/settingsPort` 用默认值兜底；`maxBodyBytes` 缺省 20971520（Stage 3 用）；`externalMode` 属于 `agent|readonly|off`，缺省 `agent`；`serverToken` 为空字符串视为未配置（Stage 3 用）。Stage 1 只读，不强制这些新字段。
- `publicConfig(c)` 只返回 `model / endpoint / maxTokens / host / port / settingsPort / externalMode / apiKeyMasked`；**任何情况下不返回 `apiKey`、`serverToken`**。掩码规则同 LiveMCP：末四位以外全星号。
- `updateConfigFields(file, { model?, endpoint?, maxTokens? })`：先 loadConfig 校验再写，tmp + rename、mode 0o600；UI 永不写密钥。

### 11.4 src/runtime.ts（与 LiveMCP/src/runtime.ts 同构，直接改写）

- 常量：`BODY_ID='default'`、`MAX_NARRATION_QUEUE=64`、`SAVE_INTERVAL_MS=5000`。`fs.mkdirSync(dataDir,{recursive:true})`；`worldFile=dataDir/world.json`。
- token：`loadOrCreateToken` 照搬 runtime.ts:57–67；`world` 加载照搬 69–89（`World.fromJSON` + `upgradeLegacyDefaults` + 损坏文件改名备份 `.corrupt-<ts>`），随后 `world.ensureBody(bodyId)`。
- 存档：`dirty` 标记，`saveNow()` 写 `world.json.tmp` 后 `renameSync`，失败仅 warn；`start()` 里 `setInterval(...,5000)` 仅 dirty 时写，timer `.unref()`；`stop()` 先 saveNow。
- tick：`tps = clamp(Number(world.settings.tps)||20, 1, 1000)`；`delay = max(4, floor(1000/tps))`；每拍 `world.tick(1)` → `requestNarrationDrain()` → `dirty=true`。
- 叙事队列：`takeNarrationRequests()` 入队（满 64 则 failNarration）；`pumpNarrations()` 串行消费；结果 `world.completeNarration(bodyId,eventId,text)`，失败 `world.failNarration(...)`；`generation` 计数 + `AbortController` 用于 reset/stop 作废旧请求。
- `backend = new WorldSettingsBackend(world, { bodyId, hooks })`（构造签名见 settings-server/src/backend.ts:45–59）：
  - `title: 'ManureCopilot · 超级肥料'`；`description: 'SuperManure · 独立 AI Agent（Stage 1）'`
  - `adapterSettings` 三个字段：`copilot.model`、`copilot.endpoint`、`copilot.maxTokens`（字段定义照搬 LiveMCP runtime.ts:226–316，仅改 id/标题，description 写明“从 config.json 读取、热重载、密钥不写入”）；`apply` 调 `updateConfigFields`。
  - `onSettingsApplied(applied)`：`world.tps` 变更则重排 tick timer，并 `saveNow()`；`pause/resume/isPaused` 控制 timer；`reset` 调 `resetInPlace()` 后重启 timer（保持同一个 World 实例）；`save: saveNow`；`adapterInfo` 只返回脱敏后的 `publicConfig`；`extraStatus` 含 `dataDir/pendingNarration`。
- `ensureSettingsServer()`：`createSettingsServer({ backend, token, host:'127.0.0.1', port: settingsPort, uiDir: settingsUiDir, logger, maxPortTries:20 })`；缓存 handle/promise/error（照搬 LiveMCP runtime.ts:361–382）；返回原 handle，`linkUrl` 由它提供，禁止自行拼接 token。
- `resetInPlace()`：照搬 LiveMCP runtime.ts:214–224（`generation++`、清队列、abort、`failAllPendingNarrations`、`world.reset()`、`ensureBody()`、dirty）。

### 11.5 src/server.ts

- `createCopilotServer(options)`：`http.createServer` 分发；`uiDir=ManureCopilot/dist/ui`（含 index.html/assets）；静态文件用路径白名单（仅 `/` 与 `/assets/*`，`path.resolve` 后校验仍位于 uiDir 内），MIME 至少 html/js/css/svg/png/ico；其余 404。主服务 Stage 1 不做鉴权。
- 路由（JSON 均 `Cache-Control: no-store`）：
  - `GET /copilot/bootstrap` → `await runtime.ensureSettingsServer()`，返回 `{ status: { elapsed: runtime.world.elapsed, paused: /* hooks.isPaused */ }, settingsLinkUrl: handle.linkUrl }`
  - `GET /copilot/health` → `{ ok: true, elapsed: runtime.world.elapsed }`，不启动设置服务
- 端口顺延照搬 settings-server/server.ts:334–350：候选 `port .. port+19`，仅 `EADDRINUSE/EACCES` 继续；`handle.url/port/close()`；`close()` 先 `closeAllConnections?.()` 再 `server.close()`。

### 11.6 src/index.ts 与 start.mjs

- `parseOptions`：支持 `--data-dir/--config/--host/--port/--settings-port/--ui-dir/--settings-ui-dir`；缺省 `dataDir=~/.supermanure/copilot`、`configFile=cwd/config.json`、`host=127.0.0.1`、`port=38500`、`settingsPort=38471`。Windows 下路径处理用 `fileURLToPath(new URL(...))`，勿手工切盘符。
- 启动顺序：`resolveOptions → loadConfig(校验失败直接 fatal 退出) → 解析 dataDir → createRuntime → createCopilotServer(listen 顺延) → runtime.start()`。若 `dist/ui` 或 `dist/settings-ui` 缺失，启动前给出明确错误提示。
- `SIGINT/SIGTERM` 一次性注册：`await server.close(); await runtime.stop(); process.exit(0)`；`main()` 顶层 catch 打印 stack 并 `exit(1)`。`start.mjs` 内容仅 `await import('./dist/index.js')`（由 dist 相对定位）。

### 11.7 src/narration.ts 副本

- 从 `LiveMCP/src/narration.ts` **逐行复制**：SSE `data:` 分帧 + TextDecoder 流式解码、`reasoning_content/reasoning` 计数、`finish_reason=length|max_tokens` 翻倍重试（最多 3 次、上限 32768）、空文本报错、取消与 HTTP 错误分支、每次调用前 loadConfig 热重载。唯一改动：`import { loadConfig, type CopilotConfig } from './config.js'`（NarrationConfig 换 CopilotConfig，字段兼容）。
- 接口 `generateNarration(configFile, request: NarrationRequest, signal): Promise<NarrationOutcome>` 与 §4 一致；不改 LiveMCP 原件。

### 11.8 ui/ 占位页

- Vite + React 最小工程：`vite.config.ts` 设 `base:'./'`、`build.outDir:'dist'`；Stage 1 只装 `react/react-dom/vite/@vitejs/plugin-react`，assistant-ui 依赖留到 Stage 2。
- `App` 只做一件事：按钮 `fetch('/copilot/bootstrap')` → `window.location.href = data.settingsLinkUrl`；失败显示错误文本。`settingsLinkUrl` 含 token，**不得 console.log、不得写入前端存储**；token 仅由设置服务 HttpOnly Cookie 承接（server.ts:199–206）。
- 构建产物 `ui/dist` → `ManureCopilot/dist/ui`；不做 iframe、不做内嵌 fetch。

### 11.9 构建、测试与验收

- `pnpm-workspace.yaml` 加 `ManureCopilot`；根 `package.json` 加 `build:copilot`（tsc --noEmit + `node ManureCopilot/scripts/build.mjs`）、`typecheck:copilot`；`scripts/run-steps.mjs` 的 `buildSteps()` 加 copilot typecheck、esbuild bundle（`platform:node,format:esm,target:node20,external:['node:*']`，同 LiveMCP/scripts/build.mjs）、`vite build`、两处 UI 拷贝；`testSteps()` 加 `ManureCopilot/test/*.test.mjs`。
- `scripts/build.mjs` 本身只调 `buildSteps()`，拷贝逻辑放 `ManureCopilot/scripts/build.mjs`（esbuild 后 `fs.cpSync` 两处 UI），避免污染其他包。
- `test/server.test.mjs`（node:test）：bootstrap/health 字段、linkUrl 含 token 且与 handle.linkUrl 一致、无 token 访问设置页 401（`/` 返回 401 文本、`/api/status` 返回 401 JSON）、`?token=` 访问触发 302 种 Cookie、world.json 存档恢复（写入 world → saveNow → 新建 runtime 读回）、端口占用顺延。
- `test/narration.test.mjs`：用本地 stub HTTP 上游覆盖 SSE 分帧/跨 chunk、`reasoning_content` 计数、`finish_reason=length` 翻倍重试与 3 次上限、空文本报错、abort 分支；不接真实上游。
- 验收命令与观察点：`pnpm install && node scripts/test.mjs` 全绿 → 启动 `node ManureCopilot/dist/index.js` → `curl http://127.0.0.1:38500/copilot/bootstrap` 带 `settingsLinkUrl` → 浏览器打开该 URL 五标签全可用 → 触发一次叙事后时间线事件 `llmText` 非空 → 等 5 秒观察 `world.json` mtime 更新、重启后状态恢复 → 不带 token 访问设置页返回 401。
- Stage 1 明确不做：聊天/工具/Agent loop（Stage 2）、图片/对外端口（Stage 3）、iframe、服务端会话落盘、任何现有包改动。
