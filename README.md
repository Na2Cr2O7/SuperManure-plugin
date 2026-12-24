<img src="Icon.png" width=200 />

# 超级肥料插件（SuperManure）

>~~空前绝后的~~拉屎插件

<div align="center">
一个以<b>世界计时器</b>驱动的消化道/排泄模拟原型：食物进入餐桌 → 逐口进食 → 胃内 FIFO 消化 → 大肠内产气、失水、产臭、整理与排出 → 厕所/失禁/冲水结算。所有状态都由数值驱动。

具有**可复用**的跨 Agent 框架组件。(普惠众Agent?)
</div>
<!-- 。" align="center"> -->

提供 `DeepSeek Harness（DSH）`、`OpenCode`、`AstrBot`、`MaiBot` 适配插件，以及独立的 `LiveMCP` MCP服务端与 `ManureCopilot Agent` 宿主。原原型位于 `.\Origin\superManure`。

> **潜在的"工作场所不宜"提示:** 
> 使用LLM生成文本时可能出现NSFW的结果。
>
> 模型质量不足(综合能力≤GLM-4)除外。

## 安装并使用

 - [Deepseek Harness](<Deepseek Harness/README.md>)

 - [AstrBot](AstrBot/README.md)

 - [LiveMCP](LiveMCP/README.md)

 - [ManureCopilot](ManureCopilot/README.md)

 - [OpenCode](OpenCode/README.md)

 - [MaiBot](MaiBot/README.md)

 - [Android](Android/app-release.apk) 
    > Android推荐在Webview版本>100以上使用。



## 开发

依赖：Node.js（已在 v26 上验证）、TypeScript、esbuild。使用 pnpm 安装依赖：

```bash
pnpm install
```

构建与测试（脚本见根 `package.json`）：

```bash
pnpm run build
pnpm test
```

构建会先编译 `packages/core`，然后编译设置服务、`Deepseek Harness` 插件、`OpenCode` 插件、`LiveMCP` 服务端和 `ManureCopilot` Agent 宿主。各适配器直接复用工作区包 `@supermanure/core`，不再保留根目录下的源码副本。

LiveMCP 单独运行（配置见 [LiveMCP/README.md](LiveMCP/README.md)）：

```bash
node LiveMCP/dist/index.js --http --config LiveMCP/config.json   # HTTP + 浏览器直连设置页
node LiveMCP/dist/index.js --config LiveMCP/config.json          # stdio，供 MCP 客户端接入
```

ManureCopilot 单独运行（配置见 [ManureCopilot/README.md](ManureCopilot/README.md)）：

```bash
node ManureCopilot/dist/index.js                 # 从 ManureCopilot/config.json 读取配置，WebUI 默认 38500
node ManureCopilot/dist/index.js --config <path> # 指定配置文件；首次运行自动生成配置模板
```

Python 移植包与 AstrBot 适配器测试：

```bash
python -m unittest discover -s packages_py/core_py/tests -t packages_py
python -m unittest discover -s packages_py/settings_server_py/tests -t packages_py
python -m unittest discover -s AstrBot/tests -t .
python -m unittest discover -s MaiBot/tests -t MaiBot
```


当前环境的 `npm` 命令行本身可能不可用（Node 安装路径问题），可直接执行：

```bash
node scripts/build.mjs
node scripts/test.mjs
```
 
## 当前实现要点

- **核心语言 TypeScript，Python 端提供功能等价的移植包 `core_py` 与 `settings_server_py`（均为纯标准库实现）**，分别对应 `packages/core` 与 `packages/settings-server`，供 Python Agent 框架适配器直接复用；原原型 Python 代码仍作数值来源参考。
- **惰性叙事**：事件发生时不会自动调用模型。在 WebUI 的“时间线”标签页点击某条事件的“生成叙事/重新生成”按钮，才会为该事件请求一次模型生成并保存结果以节约token消耗；点击“离开厕所”时，用户提示词会汇总本次如厕期间（从“前往厕所”到“离开厕所”）的全部事件。叙事 system 提示词可在设置页“叙事文本”中编辑（支持 `{{name}}`、`{{description}}` 占位符）.

- **如厕与失禁时间**：如厕和失禁是瞬间完成，但结束后会一次性推进世界时钟并回填事件时间：跳过的时段不执行饥饿或消化；如果跨过午夜，会按新的 `DayReset` 结算每日营养并插入 `day` 事件。
- **默认人设**：新世界及重置后的默认身体为“缄钥铃”，人设描述内置在 `packages/core/src/defaults.ts`。
- **自定义食物与自动选食**：WebUI 的“预设”标签可添加/删除自定义食物，提供“自动选择食物（总开关）”，并可为每个内置或自定义消耗物勾选“允许自动选择”。普通日常内置食物与自定义食物默认允许自动选择，创造模式极端预设和药品默认关闭；每次自动选食写入时间线。每份食物饱腹按 `kcal × 0.04` 折算（为原值的 1/10）；大肠内固体 token 随失水同步降低布里斯托等级，个体化排便系数越低失水越快、越高越慢。

    额外的，每天 06:00–22:00 分为四个 4 小时窗口，每个窗口随机一个时刻自动补一份「白开水」（共四份/2L）；受总开关与白开水自身的“允许自动选择”同时控制。


- **角色状态注入**：DSH 适配器在每次会话新回合（`agent/pre-step` 的 step 1）自动把 `buildRoleStateReport()` 生成的角色状态快照放在用户消息前注入，并通过 system prompt section 常驻“开始处理请求前与结束回复前关注角色状态”的提醒。

    AstrBot 适配器同样在每次 `on_llm_request` 前把快照与常驻提醒追加到 `system_prompt`（`<system-reminder>` 内，带标记避免重复注入）；
    
    Python 版提供 `build_role_state_report(world, body_id)` / `buildRoleStateReport`。core 只提供状态文本和模拟规则，不依赖会话。

- **设置界面是独立 WebUI**（默认 `127.0.0.1:38471`，端口被占用时自动顺延），由插件启动并与当前运行时共享同一个 World。可用 `/supermanure-settings` 命令获取直接链接）。
- **WebUI 时间线**：设置页面提供与 `/supermanure-timeline` 对应的“时间线”标签页，可按类型筛选、调整最近条数、显示/隐藏 LLM 文本、自动刷新；数据来自同一份插件状态，只读展示。


- **WebUI 风格**：设置页使用 7.css v0.21.1 的 Windows 7 风格组件（本地副本 `packages/settings-server/ui/7.css`，MIT）；界面标记遵循 `7CSS/index.html` 的语义与可访问性要求（label、fieldset/legend、role=tab/tabpanel、role=progressbar 等）。详见 `packages/settings-server/README.md`。


- **实时状态详情**：状态页的“餐桌与胃”区域列出餐桌队列（名称、已吃/剩余口数、当前进食、下一口倒计时）和胃内待消化队列（第几口、消化进度、剩余 tick）；对应数据由 `getBodySummary()` 的 `diningTable` / `stomach` 数组提供。实时状态增加“距上次排便”卡片，`supermanure-status`、`supermanure` 与角色状态快照同步显示；排便反射触发的“前往厕所”事件也带上该时长。厕所设置组新增 `toilet.locked`（手动锁定/解锁，拒绝冲水）。

- **维生素D过量阈值**：默认 1250μg，可在“每日推荐营养”设置组修改；超过阈值才触发过量效应（比例按超出阈值的百分比计算），不再用每日推荐量判断。鱼肝油每份改为 1μg 维生素D。

- **自动冲水**：每次结束如厕、离开前会自动冲一次水；停水、堵塞/锁定会记录冲水失败并保留桶内内容，之后可手动处理。可在“设置 → 身体与反射阈值”关闭。

- **创造模式**：可直接设置饱和度、膀胱容量（尿意阈值）、抗肠易激、肠防御、厕所健康，以及六大营养素（碳水化合物、蛋白质、脂肪、维生素D、水、膳食纤维），并添加/删除/清空餐桌、胃和大肠内容。餐桌/胃可从 27 种内置预设及自定义食物添加（餐桌按份、胃按口）；大肠可添加固体或气体 token（质量、布里斯托等级、含水率、粪臭素 / 体积）。删除时校验刚读取的内容 key，内容已变化会拒绝；修改绕过正常限制并立即保存。DSH `supermanure` 工具的 `creative` action 与 core 的 `applyCreative()` 提供同样能力。

- **兼容层**：`@supermanure/core` 不依赖任何宿主；适配器只负责绑定宿主、推进 tick、持久化、暴露工具/命令、实现 LLM 叙事和启动设置服务。OpenCode、DSH 与 AstrBot 适配器都复用全部核心与设置服务，只写各自的宿主胶水。


- **OpenCode 适配**：`OpenCode/` 是 OpenCode V2 插件（`Plugin.define({ id: 'supermanure', setup })`），复用全部 core 与设置服务。项目本地安装只需在项目根 `opencode.jsonc` 写入 `"plugins": ["./OpenCode"]`。它注册 `supermanure` 工具与同套 `/supermanure-*` 命令（完整命令结果以合成消息写入当前会话，不主动触发模型回合），默认数据目录为项目根下 `.opencode/supermanure/`（可用 `SUPERMANURE_DATA_DIR` 或 `options.dataDir` 覆盖）；叙事使用 `ctx.experimental.generate.text` 无状态生成并支持在设置页选择叙事模型/最低推理变体。详见 [OpenCode/README.md](OpenCode/README.md)。

- **AstrBot 适配**：`AstrBot/` 是 AstrBot v4.30.5 插件（`main.py` 继承 `Star`，`runtime.py` 承载框架无关运行时），直接复用 `packages_py/core_py` 与 `packages_py/settings_server_py`。安装时把插件文件复制到 `AstrBot/AstrBot/data/plugins/supermanure/`；插件默认启用并注册 15 个 `/supermanure*` 命令与 `supermanure` FunctionTool。插件专属设置（`config.schema.json`）提供启用推进、`叙事模型`（`select_provider`）、`叙事人格`（`select_persona`）、`叙事最大输出`（整数 tokens，默认 1024，范围 64–32768）、设置页端口与数据目录；叙事默认跟随 AstrBot 当前默认对话模型与默认人格，也可在设置页“叙事模型与人格（AstrBot 适配器）”分组中单独选择，生成时把所选人格提示词与叙事系统提示词组合后发送。每次叙事请求携带“叙事最大输出”：因 `max-tokens` 被截断会自动提高上限重试（最多 3 次，达到 32768 上限即停止），仍截断则报错且不保存半截文本。`supermanure` 工具包含全部 core 操作（含 `save_custom_consumable` / `delete_custom_consumable` / `set_auto_select` 与创造模式六大营养素调整），每次主会话 `on_llm_request` 会把角色状态快照与常驻提醒注入 `system_prompt`。WebUI 侧边栏的“超级肥料插件”页面展示状态摘要、暂停/恢复/保存/重置按钮，并引导复制独立设置页链接（受插件页 iframe 沙箱限制不能直接打开新标签页）。在 WebUI 保存插件配置会热重载插件并保留世界快照与设置令牌。详见 [AstrBot/README.md](AstrBot/README.md)

- **MaiBot 适配**：`MaiBot/` 是 MaiBot SDK v2 插件（`_manifest.json` + `plugin.py` + `runtime.py`），自包含内嵌 `packages_py/core_py` 与 `packages_py/settings_server_py`。安装到实例目录 `bots/<id>/plugins/supermanure/` 后即自动注册 14 个 `/supermanure*` 命令、`supermanure` LLM 工具、`maisaka.replyer.before_request` 角色状态注入 Hook 与惰性叙事（走 `ctx.llm.generate`，默认 `utils` 任务）。新建世界时把 MaiBot `bot.nickname` 作为角色名、`personality.personality` 作为人设描述（已自定义人设不会被覆盖）；提供 `[plugin] enabled`、`[simulation] enabled`（推进开关）、`[persona] sync_from_maibot`、`[persona] inject_role_state` 开关，设置页「MaiBot 适配器设置」分组亦可实时调整。**内嵌设置 WebUI**：MaiBot 控制台「插件扩展 → 超级肥料插件 · 设置」通过 `webui.json` 自定义页直接渲染完整 7.css 设置界面（`views/embedded.html` 内联 UI 资源并以 `fetch` 桥接 `window.maibot.query/action`，绕开 iframe 沙箱的同源/CSP 限制），同时保留 38471 独立设置页。页面右上角的「在浏览器中打开独立设置页」按钮经 `open_settings_page` 动作让插件在宿主默认浏览器打开带令牌链接（无法打开时弹出链接与复制引导）；破坏性操作（清空消化道、删除自定义食物、重置世界）使用页内自绘确认框以适配无 `allow-modals` 的沙箱。详见 [MaiBot/README.md](MaiBot/README.md)。

- **LiveMCP 独立服务端**：`LiveMCP/` 是独立的 TypeScript MCP 服务端（不依赖任何 Agent 框架），单进程持有 World、推进 tick、执行叙事并启动本地设置 WebUI，浏览器直连该设置页。MCP 接口提供 `supermanure`（全部 17 项 core 操作）、`role_state`、`narrate` 工具与 `supermanure://role-state` 资源；支持 stdio 与 Streamable HTTP 两种传输（HTTP 端口默认 38470，设置页默认 38472 以避开 DSH 占用的 38471）。叙事走 OpenAI 兼容 chat completions，配置从 `config.json` 每次请求前热重载（apiKey/model/endpoint/maxTokens，key 不进入日志与 API）；HTTP 模式每个会话一个独立 server/transport 实例，可安全断开重连。**上下文注入**：MCP 协议无每轮请求前钩子，故只提供可拉取的 `role_state` 工具与 resource，不自动前置注入。详见 [LiveMCP/README.md](LiveMCP/README.md)。

- **ManureCopilot 独立 Agent 宿主**：`ManureCopilot/` 是独立的 TypeScript AI Agent 宿主（不依赖任何 Agent 框架），单进程持有 World、推进 tick、持久化、执行惰性叙事并启动本地设置 WebUI（默认 `127.0.0.1:38500`，设置页默认 38471、端口顺延）。提供 React + assistant-ui 聊天页（按提供商分组的多模型下拉、图片附件、工具调用过程可见）、服务端角色状态注入与 `supermanure` 工具 Agent loop（≤8 轮工具回灌、重复调用熔断）；叙事走自带 SSE 客户端副本，配置每次请求前热重载、截断自动翻倍重试并写回时间线 `llmText`。配置支持多提供商 × 多模型（`providers[]` + `active`，各提供商独立 endpoint/apiKey/models），密钥不进入前端、日志与 API。对外还提供 OpenAI 兼容端口 `GET /v1/models`、`POST /v1/chat/completions`（流式/非流式、`serverToken` Bearer 鉴权、三态 `externalMode`、`provider/model` 路由），标准 OpenAI SDK 将 `baseURL` 设为 `http://127.0.0.1:38500/v1` 即可接入。详见 [ManureCopilot/README.md](ManureCopilot/README.md)。


## 仓库结构

| 路径 | 作用 |
|---|---|
| `packages/core` | 框架无关的纯 TypeScript 模拟核心：领域模型、tick 规则、操作、设置 schema、快照、叙事策略。无文件/网络/定时器依赖。 |
| `packages_py/core_py` | `packages/core` 的 Python 移植（`core_py/` 即 Python 包，纯标准库、无第三方依赖）：相同的领域模型、tick 规则、快照格式、设置 schema、惰性叙事与文本输出，供 Python 端 Agent 框架适配器复用；与 JS 版通过 `core_py/tests/fixtures/reference.json` 跨语言比对。详见 [core_py/README.md](packages_py/core_py/README.md)。 |
| `packages/settings-server` | 独立设置服务与静态前端（Node HTTP、无浏览器框架依赖；使用 7.css 的 Windows 7 风格界面，含状态、设置、时间线和预设视图）。可被任意框架适配器复用。 |
| `packages_py/settings_server_py` | `packages/settings-server` 的 Python 移植（`settings_server_py/` 即 Python 包，当前用标准库实现、自带 `ui/` 静态资源副本）：同一套 HTTP API、认证/同源校验、端口顺延、状态码与 JSON 响应，提供 `WorldSettingsBackend`、`WorldBackendHooks`、`create_settings_server` 与 7.css WebUI，可配合 `core_py` 供 Python 端 Agent 框架适配器复用；与 JS 版通过 `settings_server_py/tests/fixtures/backend_reference.json` 跨语言比对。详见 [settings_server_py/README.md](packages_py/settings_server_py/README.md)。 |
| `Deepseek Harness` | DSH 插件包：工具、斜杠命令、定时推进、状态持久化、DSH LLM 叙事、设置页面入口、客户端设置区链接和命令结果浮层。 |
| `OpenCode` | OpenCode V2 适配插件包：`Plugin.define` 入口、`supermanure` 工具与斜杠命令、定时推进、状态持久化、OpenCode 无状态文本生成叙事、设置页面入口与叙事模型选择。 |
| `AstrBot` | AstrBot 适配插件（Python）：`Star` 插件入口、`/supermanure*` 命令、`supermanure` FunctionTool、tick/保存/惰性叙事运行时、插件专属配置（`config.schema.json`）、WebUI 控制台页面（`views/panel`）与独立设置页适配设置（叙事模型/人格复用/叙事最大输出）。目录内同时包含 AstrBot 源码；详见 [AstrBot/README.md](AstrBot/README.md)。 |
| `MaiBot` | MaiBot SDK v2 适配插件（Python）：`_manifest.json`、`plugin.py`、`runtime.py`、`webui.json` 与内嵌完整 7.css 设置页（`views/embedded.html`），内置 `packages_py`；MaiBot 名称/人设同步、开关、命令、工具、角色状态注入 Hook 与惰性叙事。详见 [MaiBot/README.md](MaiBot/README.md)。 |
| `LiveMCP` | 独立 MCP 服务端（TypeScript）：单进程持有 World、tick、持久化与叙事，提供 `supermanure`/`role_state`/`narrate` 工具与 `supermanure://role-state` 资源，支持 stdio/HTTP 传输，配置从 `config.json` 热重载，自带设置页直连。详见 [LiveMCP/README.md](LiveMCP/README.md)。 |
| `ManureCopilot` | 独立 AI Agent 宿主（TypeScript + React/assistant-ui）：单进程持有 World、tick、持久化与叙事，多提供商多模型聊天与图片附件、`supermanure` 工具 Agent loop、对外 OpenAI 兼容 `/v1` 端口与设置页直连。详见 [ManureCopilot/README.md](ManureCopilot/README.md)。 |
| `packages/core/test`、`packages/settings-server/test`、`Deepseek Harness/test`、`OpenCode/test`、`AstrBot/tests`、`LiveMCP/test`、`ManureCopilot/test`、`packages_py/core_py/tests`、`packages_py/settings_server_py/tests` | 数值/行为/快照/设置 API/适配器测试，以及 Python 移植包的单元、HTTP 与跨语言 parity 测试。 |

修改 `packages/core` 的代码 Agent 请先读 [packages/core/AGENTS.md](packages/core/AGENTS.md)，其中详细说明了模块职责、tick 顺序、叙事流程、快照兼容约束和改动清单。



# 开源协议

各个Agent框架的开源协议各不相同，core在 `MITNC` 协议下 开源。
