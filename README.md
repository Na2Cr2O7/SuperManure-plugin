# 超级肥料插件（SuperManure）

把 Python 原型 `superManure` 实现为可跨 Agent 框架复用的 TypeScript 组件，并提供一个 DeepSeek Harness（DSH）插件。原原型位于 `D:\py\py2\Notebooks\superManure`，本仓库不修改它。

## 仓库结构

| 路径 | 作用 |
|---|---|
| `packages/core` | 框架无关的纯 TypeScript 模拟核心：领域模型、tick 规则、操作、设置 schema、快照、叙事策略。无文件/网络/定时器依赖。 |
| `core` | `packages/core` 的同步副本（构建时由 `scripts/sync-core.mjs` 更新），供其他 Agent 框架适配器直接复用。 |
| `packages/settings-server` | 独立设置服务与静态前端（Node HTTP、无浏览器框架依赖；使用 7.css 的 Windows 7 风格界面，含状态、设置、时间线和预设视图）。可被任意框架适配器复用。 |
| `Deepseek Harness` | DSH 插件包：工具、斜杠命令、定时推进、状态持久化、DSH LLM 叙事、设置页面入口、客户端设置区链接和命令结果浮层。 |
| `packages/core/test`、`packages/settings-server/test`、`Deepseek Harness/test` | 数值/行为/快照/设置 API/适配器测试。 |

修改 `packages/core` 的代码 Agent 请先读 [packages/core/AGENTS.md](packages/core/AGENTS.md)，其中详细说明了模块职责、tick 顺序、叙事流程、快照兼容约束和改动清单。

## 当前实现要点

- **核心语言 TypeScript，Python 仅作原型参考与数值来源。**
- **一个 DSH profile 共享一个身体**，存于该 profile 目录的 `supermanure/world.json`（数据目录由 `ctx.profileContext.dir` 解析；也可用 `SUPERMANURE_DATA_DIR` 覆盖）。
- **只在 DSH 运行时推进**，没有离线补算。插件卸载/重载会保存并恢复状态。
- **斜杠命令**：在 DSH 中执行（如 `/supermanure-status`、`/supermanure-flush`、`/supermanure-eat 白米饭 2`）。DSH 在空白会话里不渲染命令卡片；本插件会通过右下角浮层显示命令结果，开始正常对话后也会保留命令卡片。
- **惰性叙事**：事件发生时不会自动调用模型。在 WebUI 的“时间线”标签页点击某条事件的“生成叙事/重新生成”按钮，才会为该事件请求一次模型生成并保存结果；点击“离开厕所”时，用户提示词会汇总本次如厕期间（从“前往厕所”到“离开厕所”）的全部事件。叙事 system 提示词可在设置页“叙事文本”中编辑（支持 `{{name}}`、`{{description}}` 占位符），user 提示词由 core 根据事件数据自动构造；默认 system 提示词要求用自然语言描述程度，避免把体积、浓度、百分比等模拟内部数值写成数据报告。DSH 适配器可在“叙事模型”中选择模型，默认跟随 DSH 默认模型；优先关闭深度推理（`reasoningEffort: 'off'`），不支持时使用最低档并提高 maxTokens。队列上限 64。user 提示词模板与默认 system 提示词集中在 `packages/core/src/prompts.ts` 和 `narration.ts`。
- **默认人设**：新世界及重置后的默认身体为“缄钥铃”，人设描述内置在 `packages/core/src/defaults.ts`。加载旧快照时，仅当名字和描述仍是未改动的旧默认（`N` / 空字符串）才套用新人设，自定义人设会保留；叙事提示词若仍是未改动的旧版默认，也会升级为新的反数值堆砌版本。
- **设置界面是独立 WebUI**（默认 `127.0.0.1:38471`，端口被占用时自动顺延），由插件启动并与当前运行时共享同一个 World。页面本身不做 iframe 嵌入，而是由 DSH 设置里的链接跳转（`/plugins/supermanure/settings` 重定向到带令牌的地址；也可用 `/supermanure-settings` 命令获取直接链接）。
- **WebUI 时间线**：设置页面提供与 `/supermanure-timeline` 对应的“时间线”标签页，可按类型筛选、调整最近条数、显示/隐藏 LLM 文本、自动刷新；数据来自同一份插件状态，只读展示。
- **WebUI 风格**：设置页使用 7.css v0.21.1 的 Windows 7 风格组件（本地副本 `packages/settings-server/ui/7.css`，MIT）；界面标记遵循 `7CSS/index.html` 的语义与可访问性要求（label、fieldset/legend、role=tab/tabpanel、role=progressbar 等）。详见 `packages/settings-server/README.md`。
- **实时状态详情**：状态页的“餐桌与胃”区域列出餐桌队列（名称、已吃/剩余口数、当前进食、下一口倒计时）和胃内待消化队列（第几口、消化进度、剩余 tick）；对应数据由 `getBodySummary()` 的 `diningTable` / `stomach` 数组提供。厕所设置组新增 `toilet.locked`（手动锁定/解锁，拒绝冲水）。
- **创造模式**：WebUI 新增“创造”标签页，可直接设置饱和度、膀胱容量（尿意阈值）、抗肠易激、肠防御、厕所健康，并添加/删除/清空餐桌、胃和大肠内容。餐桌/胃可从 27 种预设添加（餐桌按份、胃按口）；大肠可添加固体或气体 token（质量、布里斯托等级、含水率、粪臭素 / 体积）。删除时校验刚读取的内容 key，内容已变化会拒绝；修改绕过正常限制并立即保存。DSH `supermanure` 工具的 `creative` action 与 core 的 `applyCreative()` 提供同样能力。
- **兼容层**：`@supermanure/core` 不依赖 DSH；适配器只负责绑定宿主、推进 tick、持久化、暴露工具/命令、实现 LLM 叙事和启动设置服务。未来 OpenCode 适配器可复用全部核心与设置服务，只写对应的宿主胶水。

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

构建会先编译 `packages/core`，再把它同步到根目录副本 `core/`（`scripts/sync-core.mjs`），然后编译设置服务和 `Deepseek Harness` 插件。

当前环境的 `npm` 命令行本身可能不可用（Node 安装路径问题），可直接执行：

```bash
node scripts/build.mjs
node scripts/test.mjs
```

## 在 DSH 中安装

构建后，通过 DSH 的 **插件 → 添加插件** 选择本地目录 `D:\SuperManure\Deepseek Harness`（或使用 `plugin_manager` 的 `install_bundle`）。安装后：

- 模型工具：`supermanure`
- 常用命令：`/supermanure-status`、`/supermanure-timeline`、`/supermanure-eat <预设名> [数量]`、`/supermanure-flush`、`/supermanure-settings` 等
- 设置入口：**设置 → 超级肥料插件**，或 `/supermanure-settings`

更多 DSH 侧说明见 [Deepseek Harness/README.md](Deepseek%20Harness/README.md)；核心 API 的类型声明在 `packages/core/dist/src/index.d.ts`，根目录副本在 `core/`。
