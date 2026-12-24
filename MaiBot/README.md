# 超级肥料插件（SuperManure）· MaiBot 适配插件

复用内嵌的 `packages_py/core_py` 与 `packages_py/settings_server_py`，为 MaiBot 提供消化道/排泄模拟、时间线惰性叙事、角色状态注入、命令与 LLM 工具，以及**内嵌进 MaiBot WebUI 的完整 7.css 设置界面**。

## 功能

- **自包含安装**：`packages_py/` 已内嵌在插件目录内，无需额外设置 `SUPERMANURE_PACKAGES_PY`；也可用环境变量覆盖。
- **MaiBot 身份同步**：新建世界时读取 `bot.nickname` 作为角色名称、`personality.personality` 作为人设描述；若用户在设置页改过人设，则不会被覆盖。同步开关可关闭。
- **开关**：
  - `[plugin] enabled`：MaiBot 原生总开关，关闭后 Runner 不加载插件。
  - `[simulation] enabled`：世界推进开关（等同暂停；查询、叙事与设置仍可用）。
  - `[persona] sync_from_maibot`：是否从 MaiBot 同步名称与人设。
  - `[persona] inject_role_state`：是否每轮回复前注入角色状态快照。
  - 独立设置页「MaiBot 适配器设置」分组也可实时修改上述开关与叙事任务/最大输出，改动写入 `adapter-config.json` 并回显到插件内存配置。
- **角色状态注入**：`@HookHandler("maisaka.replyer.before_request")` 把 `build_role_state_report()` 的快照与关注提醒追加到 `extra_prompt`（带标记去重，失败不影响聊天）。
- **命令**：`/supermanure`、`/supermanure-status`、`/supermanure-timeline [limit] [--kind <kind>] [--offset N] [--no-llm] [--flat]`、`/supermanure-presets`、`/supermanure-registry`、`/supermanure-toilet`、`/supermanure-toilet-available`、`/supermanure-flush`、`/supermanure-unblock`、`/supermanure-append`、`/supermanure-eat <预设名> [数量]`、`/supermanure-preview <预设名>`、`/supermanure-world`、`/supermanure-ticker`、`/supermanure-settings`。
- **LLM 工具 `supermanure`**：`action` 枚举覆盖 core 全部 17 项操作（含创造模式、自定义食物与自动选择开关）。
- **惰性叙事**：点击时间线「生成叙事」时经 `ctx.llm.generate` 调用 MaiBot 模型任务（默认 `utils`，可在插件配置或设置页修改），最大输出默认 1024 tokens，截断自动翻倍重试（最多 3 次）。
- **内嵌设置 WebUI**：MaiBot 控制台「插件扩展 → 超级肥料插件 · 设置」直接渲染完整 7.css 设置页（状态、设置、时间线、预设、创造）。MaiBot 自定义页 iframe 使用 `sandbox="allow-scripts allow-forms"` 且 CSP 禁止 `connect-src` / `frame-src`，因此 `views/embedded.html` 内联了 `7.css`、`style.css`、`index.html` 与 `app.js`，并用 `fetch` 桥接把 `/api/*` 转为 `window.maibot.query/action`（`webui.json` 声明），无需同源 Cookie、令牌或独立端口。该沙箱不含 `allow-modals`，原生 `window.confirm` 会被静默拦截为 `false`，因此清空餐桌/胃/大肠、删除自定义食物与重置世界都使用页面内自绘确认框（`confirmDialog`，支持取消按钮、Esc 与点击遮罩关闭、键盘焦点在按钮间循环），不依赖任何浏览器弹窗。页面右上角在检测到 MaiBot 桥接时显示「在浏览器中打开独立设置页」按钮：调用 `open_settings_page` 动作由插件在宿主系统默认浏览器中打开带令牌的独立设置页；若无法自动打开，则弹出链接并提供「复制链接」引导。
- **最新 core 同步**：内嵌设置页自动呈现 schema 新增内容（如「维生素D过量阈值 `vitaminDExcessThreshold`」，默认 1250μg；鱼肝油每份 1μg）与实时状态「距上次排便」卡片（`lastDefecationTick` / `sinceLastDefecationTicks`）；角色状态注入、状态命令与“前往厕所（排便反射，距上次排便 …）”事件同步包含距上次排便时长。时间线「显示条数 / 偏移」在桥接层转换为数字后传给后端（此前按字符串传递被忽略而回退为默认 50 条）。
- **独立设置页**：`settings.port`（默认 38471）仍照常启动，适合浏览器新标签页打开；`/supermanure-settings` 返回带令牌链接。

## 安装

把整个插件目录（本仓库中为 `MaiBot/`，发布压缩包解压后为 `supermanure/`）复制到 **Bot 实例**的 `plugins/` 目录（例如 `MaiBot Repo/bots/<bot_id>/plugins/supermanure/`；注意不是源码根目录的 `plugins/`），重启或在 WebUI 中重载插件即可。安装后的目录结构：

```text
supermanure/
├─ _manifest.json         manifest v2
├─ plugin.py              MaiBotPlugin 入口、配置、命令、工具、Hook、WebUI API
├─ runtime.py             框架无关运行时（tick/保存/叙事/设置服务）
├─ webui.json             自定义页声明与 API 绑定
├─ views/embedded.html    内嵌的完整设置页（由 scripts/build_embedded_html.py 生成）
├─ packages_py/           内嵌 core_py 与 settings_server_py
└─ README.md
```

更新 `packages_py/settings_server_py/ui/` 后重新生成内嵌页：

```bash
python scripts/build_embedded_html.py
```

## 数据与配置

- 数据目录：`self.ctx.paths.data_dir`（`<实例>/data/plugins/supermanure.supermanure/`），含 `world.json`、`settings-token.txt`、`adapter-config.json`（设置页覆盖值）、`maibot-identity.json`（已同步的 MaiBot 名称与人设，用于判断是否被用户改过）。可用 `SUPERMANURE_DATA_DIR` 或 `[settings] dir` 覆盖。
- 环境变量：`SUPERMANURE_DATA_DIR`、`SUPERMANURE_PACKAGES_PY`、`SUPERMANURE_SETTINGS_PORT`（`0` 为临时端口）。

## 打包

目录中保留了 SCX 自解压工具产物：

- `supermanure-maibot.SCX`：SCX 清单（`target:supermanure-maibot.zip`，打包为 `supermanure/`）。
- `supermanure-maibot.exe`：运行后在当前目录生成压缩包的自解压 exe。
- `supermanure-maibot.zip`：插件安装包（解压得到 `supermanure/`，含 `packages_py` 与内嵌设置页，不含 `scripts/`、`tests/`）。

重新生成（在 `MaiBot/` 目录运行，先执行 `..\Self-Compression-Executable\SCX.exe supermanure-maibot.SCX`，再运行 `.\supermanure-maibot.exe`）。

## 测试

```bash
D:/SuperManure/ProjectPython/python.exe -m unittest discover -s MaiBot/tests -t MaiBot -v
```
