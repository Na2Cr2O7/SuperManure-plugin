# SuperManure Android 移植方案（前台服务 + 无头 JS 引擎 + WebView UI）

状态：方案已定，待实施。实现范围仅 TS 版（`packages/core` + `packages/settings-server`）；`packages_py` 不参与 Android。

阶段 2 的具体接口契约见 [android-engine-jni.md](./android-engine-jni.md)。

## 0. 决策记录

| 议题 | 结论 |
|---|---|
| 移植路线 | 放弃 Cordova（Node）与 BeeWare/Briefcase+Toga（Python）；不引入 Node/Python 运行时 |
| UI | 现有 WebUI 四个静态文件**零改动** |
| 模型配置 | 复用设置页 `adapterSchema`/`adapterValues` 扩展位，不再手改配置文件；apiKey 以掩码回传（见 §4.3） |
| 后台 tick | **真实后台持续 tick**：前台服务 + 无头 JS 引擎持有 World 并 tick；WebView 只做 UI |
| 密钥存储 | 阶段 1 明文 localStorage（仅验证，勿用真 key）；阶段 2 走 Keystore |

## 1. 目标与非目标

目标：

- Android 上后台持续按 `tps` 推进模拟；切前台/锁屏/切到其他应用都不停。
- 继续用现有 WebUI，模型配置（endpoint / apiKey / model / maxTokens）在设置页完成。
- 无端口、无 token cookie、无 HTTP 服务、不跳外部浏览器。
- 阶段 1 零 Android 工具链完成验证；阶段 2 出 APK。

非目标：多用户、iOS、端侧本地模型、动态拉取模型列表（后续可选）、被杀后的离线补算（不做，重启从存档恢复）。

关键前置事实（已核对源码）：

- `packages/core` 零第三方依赖、无 IO/定时器、无 DOM；`World.toJSON()`/`fromJSON()` 现成。
- `packages/settings-server/src/backend.ts`、`types.ts` 无 `node:` 依赖；只有 `server.ts` 与 `index.ts` 引用 `node:http`/`fs`/`crypto`。
- WebUI 请求全部收敛在 `ui/app.js` 的 `api()` → 相对路径 `fetch()`，仅 5 个端点：`/api/bootstrap`、`/api/status`、`/api/timeline`、`/api/settings`、`/api/action`。
- 设置页已内置扩展位：`loadBootstrap()` 合并 `adapterSchema`/`adapterValues`，`PATCH /api/settings` 把非 core 键交给 `adapter.apply()`。
- `saveSettings()` 只提交与 `state.values` 不同的键（diff patch，`ui/app.js` 1501–1508）。这是密钥掩码不回写的前提。
- `LiveMCP/src/config.ts` 已有 OpenAI 兼容配置校验、`publicConfig()` 掩码（`****` + 末 4 位，key ≤4 位为 `****`）、保留原 key 的更新逻辑；`LiveMCP/src/narration.ts` 有调用逻辑可借鉴。
- 现有宿主（DSH/OpenCode/LiveMCP/ManureCopilot）都是「宿主运行中推进、无离线补算」。Android 版保留这一语义，但把「运行中」扩展到前台服务保活的后台。

## 2. 架构

```
┌─ 前台服务（specialUse FGS）────────────────────────────┐
│  EngineHost（单线程 HandlerThread）                     │
│    └─ QuickJS 运行 core bundle + api-router（同步）      │
│         World / WorldSettingsBackend / adapterSettings  │
│  Ticker：Handler.postDelayed(engine.tickNow())          │
│  NarrationClient：OkHttp 调远程 OpenAI 兼容 API          │
│  Store：文件（world JSON）+ Keystore（模型配置）           │
└───────────────────┬────────────────────────────────────┘
                    │ 同进程单例 + Bridge
┌─ Activity + WebView ─▼────────────────────────────────┐
│  ui/（4 文件不改）→ fetch shim → SuperManureBridge.api  │
└────────────────────────────────────────────────────────┘
```

- **单一数据源在引擎**：World 只存在于 QuickJS 上下文；WebView 无状态，只渲染与发指令。
- **API 契约层抽成平台无关的 `api-router`**：同步函数，浏览器（阶段 1）与引擎（阶段 2）共用；浏览器侧只加一层 `Response` 包装，Android 侧只加一层 Bridge。
- 同进程通信：Service 与 Activity 同进程，`EngineHost` 用应用级单例持有；`@JavascriptInterface` 方法同步调用引擎线程并等待结果（微秒级，可接受）。
- 引擎侧**必须全同步**：router、hooks、存储均同步；网络（叙事）全部在 Kotlin 侧，不进入 JS 事件循环。

## 3. 文件清单

新增 `packages/android-web/`（`packages/*` 自动纳入 pnpm workspace）：

| 文件 | 职责 | 运行位置 |
|---|---|---|
| `src/api-router.ts` | 5 个端点的平台无关分派：请求解析、调用 `WorldSettingsBackend`、错误映射（同步，无 DOM/Response） | 浏览器 + 引擎 |
| `src/adapter-settings.ts` | 模型配置 `AdapterSettingsBackend`：schema、校验、掩码、apply | 浏览器 + 引擎 |
| `src/storage.ts` | `getKV/setKV` 抽象：浏览器 localStorage / 引擎 `__host` 注入 | 双端 |
| `src/engine-main.ts` | 引擎入口：组装 World、hooks、ticker 步进、叙事 job 接口，挂 `globalThis.__supermanure` | 仅引擎 |
| `src/web-main.ts` | 浏览器/WebView 入口：安装 `window.fetch` 拦截（优先 `window.SuperManureBridge`，否则本地 router） | 仅浏览器 |
| `scripts/build.mjs` | esbuild 两个 bundle（`web.js` / `engine.js`，`target es2020`，`platform browser`）+ 拷贝 `ui/` 四文件 → `dist-web/`、`dist-engine/` | 构建 |
| `test/*.test.mjs` | router 契约、adapterSettings 语义（掩码/清空/覆盖）、UI 逐字节一致 | Node 跑 |

修改：

- `packages/settings-server/package.json`：`exports` 增加 `./backend` 子路径（`./dist/src/backend.js`），浏览器 bundle 只引后端逻辑不拖 `node:*`。不改源码。

不改：`packages/core/**`、`packages/settings-server/src/**`、`packages/settings-server/ui/**`、`packages_py/**`。

阶段 2 新增 `Android/`（Kotlin）：

| 文件 | 职责 |
|---|---|
| `app/.../MainActivity.kt` | WebView（WebViewAssetLoader 提供 `assets/web/`）、Bridge 注册、启动/绑定服务 |
| `app/.../SuperManureService.kt` | 前台服务（`specialUse`），生命周期、通知、Ticker、叙事泵调度 |
| `app/.../EngineHost.kt` | QuickJS JNI 封装层 + 单线程 HandlerThread + 同步调用桥 |
| `app/.../ApiBridge.kt` | `@JavascriptInterface api(method, pathAndQuery, bodyText): String` 等 |
| `app/.../NarrationClient.kt` | OkHttp 调 `/chat/completions`、截断重试、写回结果 |
| `app/.../ModelConfigStore.kt` | 模型配置持久化（Keystore / EncryptedSharedPreferences） |
| `app/.../Store.kt` | 世界快照文件读写 |
| `cpp/quickjs_jni.c` + `CMakeLists.txt` | QuickJS 绑定：创建 runtime/context、eval bundle、调用全局函数、注入宿主函数、microtask drain |
| `app/src/main/assets/web/` | `dist-web/` 拷贝（`index.html`、`app.js`、`style.css`、`7.css`、`web.js`） |
| `app/src/main/assets/engine/` | `dist-engine/engine.js` |

## 4. 模块规格

### 4.1 api-router（`src/api-router.ts`）

同步契约，不抛异常：

```ts
handleApiRequest(input: {
  method: string;          // 'GET' | 'PATCH' | 'POST' | ...
  pathname: string;        // '/api/bootstrap' 等
  query: Record<string, string>;   // 已解析的 searchParams
  bodyText: string;        // 原始请求体，空串视为 '{}'
}): { status: number; body: unknown }
```

- 路由与 `packages/settings-server/src/server.ts` 逐项对齐：

| 方法 + 路径 | 调用 |
|---|---|
| `GET /api/bootstrap` | `backend.getBootstrap()` |
| `GET /api/status` | `backend.getStatus()` |
| `GET /api/timeline` | `backend.getTimeline(query)` |
| `PATCH /api/settings` | `backend.updateSettings(patch)`（解析 `{patch}`） |
| `POST /api/action` | `backend.action(action)` |

- 错误语义沿用 `server.ts`：未知 `/api/*` → 404 `{ok:false,error:'Not found'}`；方法不匹配 → 405；非法 JSON → 500 `{ok:false,error:'请求体不是合法 JSON'}`；body 超 1 MiB → 500 `请求体过大`；未捕获异常 → 500 `{ok:false,error:message}` 并 `console.error('[supermanure-settings] ...')`。
- 不校验 token/cookie/Origin（无网络面）；忽略 `X-Supermanure-Request`。
- 因为引擎侧全同步，`WorldSettingsBackend` 的 async 方法在此用「受控执行」取结果：**引擎入口创建 backend 时即可把所有 hooks 实现为同步**；`WorldSettingsBackend` 的 async 方法内部只 await 这些同步值，在 QuickJS 中由调用方 drain microtask 后取结果（见 §5 JNI 约束）。若实现时发现难以同步取值，退路是在 `api-router` 外包一层同步适配，仅限本包内，不改 `settings-server`。

### 4.2 fetch shim（`src/web-main.ts`）

- 保存原 `fetch`，覆盖 `window.fetch`；仅拦截 `new URL(input, location.href)` 同源且 `pathname.startsWith('/api/')` 的请求，其余透传。
- 取 method（`init.method` 或 `Request.method`，默认 GET）、解析 body text（`init.body` 或 `Request.text()`）、拼 `query`。
- 优先调用 `window.SuperManureBridge.api(method, pathAndQuery, bodyText)`（返回 JSON 字符串）→ 解析后包装；无 Bridge（阶段 1 浏览器）时直接调 `handleApiRequest`。
- 包装：`new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } })`，保证 `app.js` 走 `response.json()` 分支。Bridge 抛错视为 500 JSON。
- 静态资源（`/`、`/index.html`、`/app.js`、`/style.css`、`/7.css`）不经 shim：阶段 1 由静态服务器返回，阶段 2 由 `WebViewAssetLoader` 返回。
- `index.html` 只加一行 `<script src="web.js"></script>`（在 `app.js` 之前）。

### 4.3 模型配置 adapterSettings（`src/adapter-settings.ts`）

字段（单组，标题「叙事模型（Android）」）：

| 字段 id | type | 约束 |
|---|---|---|
| `adapter.endpoint` | `string` | 非空、`http:`/`https:` 合法 URL（完整 chat/completions 地址） |
| `adapter.apiKey` | `string` | 非空；空串表示清空 |
| `adapter.model` | `string` | 非空 |
| `adapter.maxTokens` | `number` | 64–32768 整数，默认 1024 |

语义：

- `read()` 返回 `{ schema, values }`；`values["adapter.apiKey"]` 永远只回传掩码（`****` + 末 4 位）。
- `apply(patch)`：
  - 未知键报「未知设置项」；core 键不会到这（`updateSettings` 已分流）。
  - `apiKey` 等于当前掩码 → 视为未修改，保留原值；`''` → 清空；其它非空串 → 覆盖。
  - 其余字段按上表校验；全有或全无，返回 `{ ok, applied, errors, values }`（`values` 仍掩码）。
  - 成功后写入存储并即时更新内存配置；Kotlin 侧下次叙事请求前读取最新配置。
- 掩码不被回写的双保险：UI 只提交 diff；`apply` 识别掩码串为 no-op。
- 未配置时：`adapterInfo()` 返回 `{ runtime: 'Android', endpoint, model, apiKeyConfigured: false }`（永不含 key）；设置页不阻塞；点「生成叙事」返回错误「尚未配置叙事模型：请在设置页填写接口地址、API Key 与模型名」。
- 配置与存档分离：`world.toJSON()` 不含模型配置。存储位置：阶段 1 为 localStorage `supermanure.android.model.v1`；阶段 2 为引擎经 `__host.getSecret/setSecret` → Kotlin `ModelConfigStore`（Keystore/EncryptedSharedPreferences）。

### 4.4 叙事（引擎出 job，Kotlin 发请求）

- 引擎侧，`hooks.onNarrationRequested` → 调 `__host.narrationRequested()`（Kotlin 置标志并唤醒泵）。引擎暴露：
  - `takeNarrationJob(): string | null` → JSON `{ eventId, systemPrompt, userPrompt, maxTokens, endpoint? }`（模型配置不放进 job，Kotlin 自己从 `ModelConfigStore` 读，避免 key 进 JS 内存）
  - `completeNarration(eventId, text): string` / `failNarration(eventId, errorMessage): string` → 写 timeline 对应字段并保存
- Kotlin `NarrationClient`（OkHttp）：读 `ModelConfigStore` 组 `chat/completions` 请求体；`finish_reason === 'length'` 时按 2 倍 `maxTokens` 重试（上限 32768，最多 3 次）；失败/截断写 `failNarration`。非流式即可（只在点击时单次生成）。
- 叙事队列、prompt 构造、时间线写回仍全部在 TS（core）；Kotlin 只做网络与重试。
- 因网络在 Kotlin 侧，**不存在 CORS 问题**；阶段 1 浏览器直连远程 API 可能被 CORS 拦，仅影响阶段 1 的叙事实测（可换支持 CORS 的端点验证）。

### 4.5 Ticker 与前台服务

- 引擎暴露 `tickNow(): number`：内部执行一次 `world.tick()`（若未暂停），返回下次间隔 ms；`0` 表示暂停或无需调度。
- Kotlin `SuperManureService`：`Handler(Looper.getMainLooper())` 循环 `postDelayed { delay = callEngine("tickNow") }`；每次 tick 前取间隔，tps 修改自动生效（引擎在设置应用后即反映在 `tickNow` 返回值里）。
- 引擎调用统一 post 到专用 `HandlerThread` 并 `CountDownLatch` 等待；所有入口（Bridge、Ticker、Narration 回调）走同一线程，天然串行。
- 前台服务：`startForeground` + 常驻通知（标题「超级肥料正在运行」，可放暂停/恢复动作）；申请 `POST_NOTIFICATIONS`（Android 13+ 运行时）引导授权。
- 服务类型用 `specialUse`（manifest 加 `FOREGROUND_SERVICE_SPECIAL_USE` + `foregroundServiceType="specialUse"` + `PROPERTY_SPECIAL_USE_FGS_SUBTYPE` 说明），**避免 `dataSync`**（Android 15 对 dataSync 有 6h/24h 限制，长期 tick 会被掐）。
- 启动：Activity `onCreate` 时若服务未运行则 `startForegroundService`；服务进程被系统杀死后 `START_STICKY` 重启并从存档恢复（不补算）。
- 存档：`save()` 防抖写文件；`onSettingsApplied`、动作成功、每 15s 触发。
- 生命周期：锁屏/切后台不停；Activity 销毁不影响服务；用户主动「退出」才停服务并存档。

### 4.6 存储

- 接口：`getKV(key): string | null`、`setKV(key, value): void`。
- 浏览器（阶段 1）：localStorage，前缀 `supermanure.`。
- 引擎（阶段 2）：`globalThis.__host` 由 Kotlin 注入同步函数 `getKV/setKV`（文件实现）与 `getSecret/setSecret`（Keystore）；引擎内 `storage.ts` 检测 `__host` 即用之。
- 存档键：`world.v1`（`world.toJSON()` 原样，不额外包装）；模型配置键：`model.v1`（仅阶段 1 放 localStorage，阶段 2 挪 Keystore）。

## 5. 引擎选型与 JNI 约束

| 候选 | 体积 | ES 支持 | 集成 | 风险 |
|---|---|---|---|---|
| **QuickJS（quickjs-ng）自编译**（推荐） | ~1–1.5 MB / ABI | ES2020 完整 | NDK + CMake，自写 JNI 约 150 行 | 需维护 JNI 包装 |
| J2V8（maven 预编译） | ~10 MB+ | V8 6.7 → ES2018（`target es2018`） | 直接引依赖 | 2019 停更；Android 15 的 16KB page 对齐可能不满足 |
| Hermes | 中等 | ES2015+ | 需自写绑定 | 集成成本高，收益低 |

- 推荐 QuickJS：单线程同步模型与需求完全吻合、体积小、`quickjs-ng` 活跃、NDK r27 编译自带 16KB page 支持。
- JNI 要点：创建 runtime/context → 注入 `__host` 宿主函数 → `eval` 引擎 bundle → 暴露 `callGlobal(name, argsJson): string`；**每次调用后 `JS_ExecutePendingJob` 排空 microtask**（`WorldSettingsBackend` 的 async 方法返回 Promise）；异常转为 JSON 错误返回，不让 C 层 panic。
- esbuild：`target: 'es2020'`、`platform: 'browser'`（无 DOM 依赖，core 与 backend 均已满足）；`format: 'iife'` 便于 QuickJS `eval`。esbuild 打包后不引任何 `node:*`（靠 `./backend` 子路径导出 + tree-shake）。
- 引擎 bundle **不得**包含：`fetch`/`DOM`/`localStorage`/`console` 依赖（`console` 用注入的 `__host.log` 回退）。router、adapter、tick 逻辑须是纯函数 + 注入的 `__host`。

## 6. 阶段 1：浏览器静态验证

- `pnpm --filter @supermanure/android-web build` 产出 `dist-web/`；任意静态服务器托管，手机浏览器直接打开。
- 验证范围：五标签页渲染、PATCH 校验报错、时间线筛选/刷新、预设/创造操作、世界存档恢复、`adapterSettings` 的掩码/清空/覆盖、未配置模型时的可读报错。
- 阶段 1 无后台 tick、无 Keystore：token 等真密钥不要放进公共环境。
- 自动化：`node --test packages/android-web/test`，含 `ui/` 四文件与 `packages/settings-server/ui/` 逐字节一致校验；`api-router` 用例对照 `packages/settings-server/test/server.test.ts` 的契约（状态码、JSON 形状、错误文案）。

## 7. 阶段 2：APK

- `minSdk 26`、`targetSdk 35`；NDK r27（16KB page 对齐）；权限：`INTERNET`、`FOREGROUND_SERVICE`、`FOREGROUND_SERVICE_SPECIAL_USE`、`POST_NOTIFICATIONS`。
- 依赖：OkHttp、AndroidX WebKit（`WebViewAssetLoader`）、security-crypto（或直接 Keystore API）、quickjs-ng 源码（`cpp/`）。
- WebView 配置：`javascriptEnabled=true`、`domStorageEnabled=true`、`allowFileAccess=false`；用 `https://appassets.androidplatform.net/` 提供 `assets/web/`。
- 构建：`dist-web/` → `assets/web/`，`dist-engine/engine.js` → `assets/engine/`。
- 通知：常驻、低优先级、点击回 Activity；提供暂停/恢复操作（可选）。
- 验收重点：锁屏 10 分钟、切后台 10 分钟后时间线时间与 tick 数持续增长；回到应用状态一致；改 tps 立即生效；配置模型后可从后台触发叙事写回 `llmText`；杀进程后重开从存档恢复。

## 8. 风险与待验证

| 项 | 说明 | 处理 |
|---|---|---|
| QuickJS JNI 维护 | 需自写 ~150 行绑定 | 绑定面极小（eval/call/drain/inject），隔离在 `EngineHost` |
| 引擎内 async 取值 | `WorldSettingsBackend` 方法为 async | 调用后 drain microtask；hooks 全同步 |
| 长时间后台 | 厂商省电策略可能杀服务 | `specialUse` FGS + 电池优化白名单引导；不做开机自启 |
| Keystore 读写时序 | 引擎 `read()` 需同步取配置 | 配置在服务启动时读入内存，写入时同步落盘 |
| WebView 版本 | 老设备语法支持 | esbuild `target es2020` |
| 阶段 1 CORS | 浏览器直连远程 API 可能被拦 | 仅影响阶段 1 叙事验证；阶段 2 在 Kotlin 侧无 CORS |
| 无离线补算 | 进程被杀期间不推进 | 与现有宿主一致；重启从存档恢复 |

## 9. 可直接借鉴的现有实现

- `LiveMCP/src/config.ts`：字段校验、`publicConfig()` 掩码、保留 key 的局部更新。
- `LiveMCP/src/narration.ts`：OpenAI 兼容请求体与错误处理（移到 Kotlin 实现）。
- `Deepseek Harness/src/index.ts`：`adapterSettings` 的 `read/apply` 结构、`onSettingsApplied` 中按 `world.tps` 重排定时器、`adapterInfo` 写法。
- `packages/settings-server/test/server.test.ts`：router 契约测试用例来源。
