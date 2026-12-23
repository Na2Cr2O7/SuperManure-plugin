# 超级肥料插件（SuperManure）— DSH 插件

给 DSH Agent 添加一套**档案级共享**的身体模拟：食物进入餐桌、逐口进食、胃内 FIFO 消化、大肠产气/失水/产粪臭素、如厕/失禁/冲水、厕所堵塞与臭味。所有数值与规则来自 Python 原型 `superManure`；核心逻辑在本仓库的 TypeScript 包中，DSH 只是一个薄适配器。

## 使用方式

- **模型工具**：注册一个 `supermanure` 工具，支持 `status`、`timeline`、`presets`、`registry`、`toilet`、`toilet_available`、`flush`、`unblock`、`eat`、`append_registry`、`preview_stool`、`world_settings`、`ticker`、`creative`、`save_custom_consumable`、`delete_custom_consumable`、`set_auto_select`。`creative` 不传 `creative` 参数时返回当前创造模式状态；传入 `creative: { type: "set" | "add" | "addToken" | "remove" | "clear", ... }` 请求可改写身体数值或餐桌/胃/大肠内容。`save_custom_consumable` 接收 `custom` 对象，`set_auto_select` 接收 `name`/`enabled`。
- **斜杠命令**：`/supermanure`（状态）、`/supermanure-status`、`/supermanure-timeline [limit] [--kind <kind>] [--offset N] [--no-llm] [--flat]`、`/supermanure-presets`、`/supermanure-registry`、`/supermanure-toilet`、`/supermanure-toilet-available`、`/supermanure-flush`、`/supermanure-unblock`、`/supermanure-append`、`/supermanure-eat <预设名> [数量]`、`/supermanure-preview <预设名>`、`/supermanure-world`、`/supermanure-ticker`、`/supermanure-settings`。
- **命令结果提示**：在 DSH 的空白会话里，聊天区在首次模型回合前不渲染命令卡片；此时插件会在右下角浮层显示命令结果。开始正常对话后，命令结果也会作为会话中的命令卡片保留。
- **设置页面**：独立的本地 Web 页面（7.css Windows 7 风格，提供状态、设置、时间线、预设和创造模式标签页）。打开方式：
  1. 在 DSH 的 **设置 → 超级肥料插件**（插件行也可进入）点击“打开超级肥料插件设置”；
  2. 或运行 `/supermanure-settings` 获取带令牌的直接链接。

设置页包含实时状态（含餐桌队列与胃内消化队列详情）、世界/营养/身体/厕所/叙事参数编辑、27 种内置预设与自定义食物列表、暂停/继续、冲水、疏通、重置和“预设加入餐桌”按钮；**预设**标签页提供“添加自定义食物”表单，以及每个内置/自定义消耗物的“允许自动选择”开关。厕所设置含手动“锁定厕所”开关；**时间线**标签页可查看最近事件（按类型筛选、显示 LLM 文本、自动刷新、滚动到较早事件），并逐条点击“生成叙事”按需调用模型；**创造**标签页可直接设置饱和度、膀胱容量、抗肠易激、肠防御、厕所健康及碳水、蛋白质、脂肪、维生素D、水、膳食纤维六项营养素，添加/删除/清空餐桌、胃和大肠内容（大肠支持粪便/气体 token）。

## 行为与限制

- **一个档案只有一个共享身体**（默认人设“缄钥铃”，内置外貌、性格描述），不随会话创建多个副本。旧快照里未改动的 `N` / 空描述会自动升级为新人设，已自定义的人设保持不变。
- **上下文注入**：DSH 适配器注册一个 system prompt section，常驻提醒角色“开始处理用户请求前和结束本次回复前关注角色状态”；每次主会话新回合（`agent/pre-step` 的 step 1）在用户消息前注入一条 `source.kind = 'supermanure'` 的状态快照上下文，内容来自 core 的 `buildRoleStateReport()`。快照是自动注入的上下文，不是用户发言；子代理会话不注入。它不使用自定义 Session 事件类型。
- **自动选食与自定义食物**：预设页可创建/删除自定义食物；自定义食物不再填写布里斯托等级，该值会按六项营养自动计算并显示在预设详情中（维生素D 仍沿用原有修正），创造模式添加固体 token 时仍可手动填写。可关闭“自动选择食物（总开关）”，关闭后保留各消耗物勾选状态但停止自动选食。开启后按游戏内时间运行——饱腹 `<20` 时补到 `≥30`，每天游戏内 `07:30 / 12:30 / 18:30` 补到 `≥90`，另外每天 06:00–22:00 的四个 4 小时窗口各随机一个时刻自动补一份「白开水」（四份共 2L）；补水同样受“白开水”自身的允许自动选择开关控制。每次选食/补水记录 `autoEat` 事件。普通日常内置食物和自定义食物默认允许自动选择，创造模式极端预设和药品默认关闭，全部可逐项切换。分享相同 core 的 OpenCode 适配器也自动获得同一套规则；AstrBot 使用独立 Python 核心，本轮未同步该功能。
- **自动冲水**：`body.autoFlushToilet` 默认开启；角色结束一次如厕、离开前会自动冲水，成功/失败都写入时间线（失败包括停水或被锁定）。可在“设置 → 身体与反射阈值”关闭。
- **如厕/失禁时间**：如厕结束后会按访问期间的排泄/冲水/离开步骤重算该次事件的时间，并一次性推进世界时钟；失禁（大便或尿）结束后追加 600 tick。跳过的时间不会补跑消化或饥饿等 tick 逻辑，但跨过午夜会结算每日营养并插入 `day` 事件。
- **模拟只在 DSH 插件运行期间推进**，没有离线补算。插件卸载时保存；重新加载后保留状态继续。
- **设置页的“暂停”仅在本次运行有效**：插件重载或 DSH 重启后会从保存的状态继续推进。需要持久暂停时请直接停用插件。
- **惰性叙事**：事件发生时不会自动调用模型。WebUI 的“时间线”标签页中每条事件都有“生成叙事”按钮；点击后只对这条事件请求一次模型生成，完成后把文本写回该事件（可“重新生成/重试”）。请求“离开厕所”时，user 提示词会汇总本次如厕期间从“前往厕所”到“离开厕所”的全部动作。设置页“叙事文本”分组可编辑 system 提示词（支持 `{{name}}`、`{{description}}` 占位符）；user 提示词由 core 根据事件数据构造，并附带布里斯托 1–7 型的简短质地说明及“1小时50秒”这类可读预计用时（由给定模型按质量与布里斯托标度计算），避免只给模型一堆原始数值。默认 system 提示词要求用“一点点”“憋得发胀”“刺鼻”等自然表达描述程度，不把模拟数值写成数据报告；旧快照里未改动的旧版默认提示词会自动升级。“叙事生成（DSH 适配器）”可从 DSH 当前可路由模型中选择生成模型，默认跟随 DSH 默认模型；选择保存在 `narration-model.json`。最大输出默认 **1024 tokens**（原为 256，已调高），可在同一分组修改，保存在 `narration-max-tokens.txt`。每条请求优先关闭深度推理（`reasoningEffort: 'off'`）；若所选模型不支持关闭，则使用最低可用推理档位。响应因 `max-tokens` 截断时会自动提高上限重试（最多 3 次）；仍被截断则报错且不保存截断文本。队列上限 64，超出时对应事件记录失败原因。
- **不写入自定义 Session 事件类型**：模拟状态和时间线保存在插件自己的状态文件中，模型通过工具结果、命令结果和上述上下文快照看到它们。
- **状态文件**：默认位于当前 DSH profile 目录下的 `supermanure/world.json`（没有 profile 上下文时退回 `~/.supermanure/`）；设置访问令牌位于同目录的 `settings-token.txt`。可用 `SUPERMANURE_DATA_DIR`、`SUPERMANURE_SETTINGS_PORT` 覆盖；默认端口 `38471`，被占用时自动尝试后续端口。
- **设置服务安全**：只监听 `127.0.0.1`；页面和 API 需要访问令牌（浏览器通过 `?token=` 换取 HttpOnly Cookie）；修改请求还要求 `X-Supermanure-Request: 1` 和同源 Origin 检查。不要把 `/supermanure-settings` 输出的链接分享给不可信的人。
- 原型的数值（营养、便量、阈值、厕所健康值/臭味、Duplication、维生素D 过量等）沿用；零质量固体/零体积气体不再生成，注册表加入餐桌时使用独立副本，避免多次添加共享进食进度。
- 原型的“清洁/衣物/社交后果/饥饿惩罚”等未实现；预设配方暂不支持在设置页编辑。设置页的 TPS 修改会立即调整推进频率；其余设置立即生效并保存。

## 数据与兼容

- 核心包：`packages/core`（纯 TypeScript，无框架依赖、无 I/O、注入 RNG/时钟接口）。
- 核心包只有一个源码位置：`packages/core`；根目录 `core/` 副本已删除，适配器通过 `@supermanure/core` 复用。
- 设置服务：`packages/settings-server`（Node HTTP + 无依赖静态前端；可被其他框架适配器复用）。
- DSH 适配器：本目录 `Deepseek Harness/`（工具、命令、定时推进、持久化、叙事 LLM、设置链接、命令结果浮层）。
- 其他框架适配器只需要实现同一套适配器职责：绑定身体、按 tps 推进、调用 `runOperation`、提供设置服务器并链接到它；不要复制模拟规则。

## 开发

在本仓库根目录：

```bash
pnpm install
pnpm run build
pnpm test
```

构建产物位于本目录的 `dist/`（`index.js`、`client.js`、`ui/`）。通过 DSH 的 **插件 → 添加插件** 安装本地目录 `Deepseek Harness`。

## 在 DSH 中安装

下载完整仓库后...才能使用

构建后，通过 DSH 的 **插件 → 添加插件** 选择本地目录 `Deepseek Harness`（或使用 `plugin_manager` 的 `install_bundle`）。安装后：

- 模型工具：`supermanure`
- 常用命令：`/supermanure-status`、`/supermanure-timeline`、`/supermanure-eat <预设名> [数量]`、`/supermanure-flush`、`/supermanure-settings` 等
- 设置入口：**设置 → 超级肥料插件**，或 `/supermanure-settings`

更多 DSH 侧说明见 [Deepseek Harness/README.md](Deepseek%20Harness/README.md)；核心 API 的类型声明在 `packages/core/dist/src/index.d.ts`（执行构建后生成）。

## 开源协议

MITNC
