# 超级肥料插件（SuperManure）— OpenCode 插件

非常遗憾暂时只能通过这种方式进入了……
![alt text](image.png)

给 OpenCode V2 添加一套**按项目位置共享**的身体模拟：食物进入餐桌、逐口进食、胃内 FIFO 消化、大肠产气/失水/产粪臭素、如厕/失禁/冲水、厕所堵塞与臭味。核心逻辑来自 `@supermanure/core`，WebUI 来自 `@supermanure/settings-server`；本目录只是 OpenCode 适配器。

## 安装（项目本地）

在项目根目录添加 `opencode.jsonc`（或 `.opencode/opencode.jsonc`），把插件目录加入 `plugins`。相对路径从包含该条目的配置文件所在目录解析：

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["./OpenCode"]
}
```

构建后 OpenCode 会自动加载 `OpenCode/dist/index.js`。修改插件源码后先重新构建：

```bash
node scripts/build.mjs
node scripts/test.mjs
```

## 使用方式

- **模型工具**：注册一个 `supermanure` 工具，支持 `status`、`timeline`、`presets`、`registry`、`toilet`、`toilet_available`、`flush`、`unblock`、`eat`、`append_registry`、`preview_stool`、`world_settings`、`ticker`、`creative`、`save_custom_consumable`、`delete_custom_consumable`、`set_auto_select`。`creative` 不传 `creative` 参数时返回当前创造模式状态；传入 `creative: { type: "set" | "add" | "addToken" | "remove" | "clear", ... }` 请求可改写身体数值或餐桌/胃/大肠内容。
- **斜杠命令**：`/supermanure`（状态）、`/supermanure-status`、`/supermanure-timeline [limit] [--kind <kind>] [--offset N] [--no-llm] [--flat]`、`/supermanure-presets`、`/supermanure-registry`、`/supermanure-toilet`、`/supermanure-toilet-available`、`/supermanure-flush`、`/supermanure-unblock`、`/supermanure-append`、`/supermanure-eat <预设名> [数量]`、`/supermanure-preview <预设名>`、`/supermanure-world`、`/supermanure-ticker`、`/supermanure-settings`。
- **命令结果**：OpenCode V2 的命令执行器没有直接的返回值卡片，插件会把完整结果文本以合成消息写入当前会话（`resume: false`，不会主动触发模型回合）；不设置 `description`，因为 OpenCode 会用该标签代替正文显示，导致看不到命令输出。错误结果会在正文前加上失败命令名。
- **设置页面**：独立的本地 Web 页面（7.css Windows 7 风格，提供状态、设置、时间线、预设和创造模式标签页）。运行 `/supermanure-settings` 获取带令牌的直接链接；也可在设置服务启动后打开日志输出的地址。页面包含完整 core 设置、时间线按需生成叙事、叙事 system 提示词编辑、27 种内置预设、自定义食物与逐项自动选择开关、创造模式；OpenCode 适配器额外提供“叙事模型（OpenCode 适配器）”选择。自动选食规则（饥饿 `<20 → ≥30`，游戏内三餐 `07:30 / 12:30 / 18:30 → ≥90`）由共享 core 执行。

## OpenCode 侧行为

- **一个项目位置共享一个身体**：插件实例绑定 OpenCode location，数据目录默认是项目根目录下的 `.opencode/supermanure/`（可通过 `SUPERMANURE_DATA_DIR` 或插件 `options.dataDir` 覆盖）。同一项目位置的所有会话共享同一个 `world.json`。
- **只在 OpenCode 运行时推进**：定时器按 `world.settings.tps` 推进 tick；插件卸载/重载时保存并恢复状态，没有离线补算。设置页的“暂停”只在本次运行有效。
- **惰性叙事**：事件发生时不自动调用模型。在 WebUI“时间线”标签页点击事件的“生成叙事/重新生成”按钮，才会为该事件请求一次 OpenCode 无状态文本生成（`ctx.experimental.generate.text`），并把结果写回事件。离开厕所事件会汇总本次如厕期间的全部事件。系统提示词可在设置页编辑（支持 `{{name}}`、`{{description}}` 占位符）；适配器把 system 与事件 user 提示词一起交给生成接口。
- **叙事模型**：默认跟随 OpenCode 默认模型（`ctx.model.default()`），也可在设置页的 OpenCode 适配器分组里从当前可用模型中选择，选择保存在数据目录的 `narration-model.json`。生成时优先选择模型提供的最低推理档位变体（如 `none` / `minimal` / `low`）；接口不可用时记录失败原因。队列上限 64。
- **状态文件**：`world.json`、`settings-token.txt`、`narration-model.json` 均在数据目录。设置访问令牌与 DSH 适配器格式一致。
- **设置服务安全**：只监听 `127.0.0.1`；页面和 API 需要访问令牌（`?token=` 换取 HttpOnly Cookie）；修改请求要求 `X-Supermanure-Request: 1` 和同源 Origin 检查。默认端口 `38471`，被占用时自动顺延；可用 `SUPERMANURE_SETTINGS_PORT` 或 `options.settingsPort` 覆盖。
- **不复制模拟规则**：所有数值、tick 顺序、快照格式、设置校验、摘要与创造模式均来自 `packages/core`；设置服务来自 `packages/settings-server`。

## 构建产物

`dist/index.js`（esbuild 打包的 ESM，外部化 `@opencode/plugin` 与 `node:*`）和 `dist/ui/`（设置页面静态资源）。OpenCode 加载插件时会把 `@opencode/plugin` 解析到宿主运行时模块。
