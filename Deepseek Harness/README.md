# 超级肥料插件（SuperManure）— DSH 插件

给 DSH Agent 添加一套**档案级共享**的身体模拟：食物进入餐桌、逐口进食、胃内 FIFO 消化、大肠产气/失水/产粪臭素、如厕/失禁/冲水、厕所堵塞与臭味。所有数值与规则来自 Python 原型 `superManure`；核心逻辑在本仓库的 TypeScript 包中，DSH 只是一个薄适配器。

## 在 DSH 中安装

下载完整仓库后才能使用

[构建](../build.cmd)后，通过 DSH 的 **插件 → 添加插件** 选择本地目录 `Deepseek Harness`（或使用 `plugin_manager` 的 `install_bundle`）。安装后：

- 模型工具：`supermanure`
- 常用命令：`/supermanure-status`、`/supermanure-timeline`、`/supermanure-eat <预设名> [数量]`、`/supermanure-flush`、**`/supermanure-settings`** 等
- 设置入口：**设置 → 超级肥料插件**，或 `/supermanure-settings`
API 的类型声明在 `packages/core/dist/src/index.d.ts`（执行构建后生成）。


## 使用方式

- **模型工具**：注册一个 `supermanure` 工具，支持 `status`、`timeline`、`presets`、`registry`、`toilet`、`toilet_available`、`flush`、`unblock`、`eat`、`append_registry`、`preview_stool`、`world_settings`、`ticker`、`creative`、`save_custom_consumable`、`delete_custom_consumable`、`set_auto_select`。`creative` 不传 `creative` 参数时返回当前创造模式状态；传入 `creative: { type: "set" | "add" | "addToken" | "remove" | "clear", ... }` 请求可改写身体数值或餐桌/胃/大肠内容。`save_custom_consumable` 接收 `custom` 对象，`set_auto_select` 接收 `name`/`enabled`。
- **斜杠命令**：`/supermanure`（状态）、`/supermanure-status`、`/supermanure-timeline [limit] [--kind <kind>] [--offset N] [--no-llm] [--flat]`、`/supermanure-presets`、`/supermanure-registry`、`/supermanure-toilet`、`/supermanure-toilet-available`、`/supermanure-flush`、`/supermanure-unblock`、`/supermanure-append`、`/supermanure-eat <预设名> [数量]`、`/supermanure-preview <预设名>`、`/supermanure-world`、`/supermanure-ticker`、**`/supermanure-settings`**。
- **命令结果提示**：在 DSH 的空白会话里，聊天区在首次模型回合前不渲染命令卡片；此时插件会在右下角浮层显示命令结果。开始正常对话后，命令结果也会作为会话中的命令卡片保留。

## 行为与限制

- **一个档案只有一个共享身体**（默认人设“缄钥铃”，内置外貌、性格描述），不随会话创建多个副本。旧快照里未改动的 `N` / 空描述会自动升级为新人设，已自定义的人设保持不变。
- **上下文注入**：DSH 适配器注册一个 system prompt section，常驻提醒角色“开始处理用户请求前和结束本次回复前关注角色状态”；每次主会话新回合（`agent/pre-step` 的 step 1）在用户消息前注入一条 `source.kind = 'supermanure'` 的状态快照上下文，内容来自 core 的 `buildRoleStateReport()`。快照是自动注入的上下文，不是用户发言；子代理会话不注入。它不使用自定义 Session 事件类型。
- **不写入自定义 Session 事件类型**：模拟状态和时间线保存在插件自己的状态文件中，模型通过工具结果、命令结果和上述上下文快照看到它们。
- **状态文件**：默认位于当前 DSH profile 目录下的 `supermanure/world.json`（没有 profile 上下文时退回 `~/.supermanure/`）；设置访问令牌位于同目录的 `settings-token.txt`。可用 `SUPERMANURE_DATA_DIR`、`SUPERMANURE_SETTINGS_PORT` 覆盖；默认端口 `38471`，被占用时自动尝试后续端口。
- **设置服务安全**：只监听 `127.0.0.1`；页面和 API 需要访问令牌（浏览器通过 `?token=` 换取 HttpOnly Cookie）；修改请求还要求 `X-Supermanure-Request: 1` 和同源 Origin 检查。不要把 `/supermanure-settings` 输出的链接分享给不可信的人。

## 数据与兼容

- 核心包：`packages/core`（纯 TypeScript，无框架依赖、无 I/O、注入 RNG/时钟接口）。
- 核心包只有一个源码位置：`packages/core`；适配器通过 `@supermanure/core` 复用。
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



## 开源协议

MITNC
