# 超级肥料插件（SuperManure）· AstrBot 适配插件

超级肥料插件（SuperManure）的 AstrBot 适配器，复用 Python 移植包 `packages_py/core_py` 与 `packages_py/settings_server_py`，为 AstrBot 提供消化道/排泄模拟、时间线叙事、插件专属设置与 WebUI 控制台页面。

## 功能

- **定时推进与持久化**：在 AstrBot 事件循环上按世界 `tps` 推进 `world.tick(1)`，每 5 秒将 `world.json` 原子写回插件数据目录；重载插件或重启 AstrBot 后自动恢复。损坏的快照会被重命名为 `world.json.corrupt-<毫秒时间戳>` 并重新开始。
- **聊天命令**：注册整套 `/supermanure*` 命令（与 DSH / OpenCode 适配器一致），命令回复不会触发默认 LLM 回复。

  | 命令 | 作用 |
  |---|---|
  | `/supermanure`、`/supermanure-status` | 查看身体状态 |
  | `/supermanure-timeline [limit] [--kind <kind>] [--offset N] [--no-llm] [--flat]` | 查看时间线 |
  | `/supermanure-presets` | 列出预设食物与药品 |
  | `/supermanure-registry` | 列出已登记消耗物模板 |
  | `/supermanure-toilet`、`/supermanure-toilet-available` | 查看厕所状态 / 是否可用 |
  | `/supermanure-flush`、`/supermanure-unblock` | 冲厕所 / 疏通厕所 |
  | `/supermanure-append` | 把注册表中的消耗物加入餐桌 |
  | `/supermanure-eat <预设名> [数量]` | 把指定预设加入餐桌 |
  | `/supermanure-preview <预设名>` | 预览一份预设消化后的固体 token |
  | `/supermanure-world`、`/supermanure-ticker` | 查看世界设置摘要 / 世界时钟 |
  | `/supermanure-settings` | 获取独立设置页链接 |

- **LLM 函数工具 `supermanure`**：`action` 枚举覆盖 core 的全部操作（`status` / `timeline` / `presets` / `registry` / `toilet` / `toilet_available` / `flush` / `unblock` / `eat` / `append_registry` / `preview_stool` / `world_settings` / `ticker` / `creative` / `save_custom_consumable` / `delete_custom_consumable` / `set_auto_select`），支持 `preset`、`name`、`custom`、`enabled`、`count`、`kind`、`limit`、`offset`、`includeLLM`、`groupConsecutive` 与 `creative` 请求对象。模型可使用 JSON Schema 完整描述的参数直接操作模拟，包括添加/删除自定义食物、切换“允许自动选择”，以及在创造模式中调整饱和度等身体指标和碳水、蛋白质、脂肪、维生素D、水、膳食纤维六项营养素。
- **角色状态提示词注入**：每次主会话 `on_llm_request` 时，把 `core_py.build_role_state_report()` 的角色状态简报（角色名、时间与饱腹/自动进餐目标、餐桌/胃/如厕/自动冲水、膀胱/大肠/厕所、抗肠易激与肠防御）包在 `<system-reminder>` 中追加到 `req.system_prompt`，并附常驻提醒（开始处理请求前与结束回复前关注角色状态，可用 `supermanure` 工具如 `status` / `eat` / `flush`）。同一请求带标记不重复注入；注入失败只记录警告，不影响聊天。
- **自动选食与自动冲水**：同步最新 core 规则——饱腹 `<20` 时自动进餐补到 `≥30`，每天 `07:30 / 12:30 / 18:30` 正餐补到 `≥90`（只从开启“允许自动选择”的内置/自定义食物中随机选取，可在独立设置页“预设”分组管理总开关、逐项勾选与自定义食物）；离开厕所前自动冲水（`body.autoFlushToilet`，默认开启，停水/堵塞会记录失败并保留内容），气体不计入厕所容量。
- **布里斯托与排出用时**：食物的布里斯托分级由六项营养自动计算（`estimate_bristol_stool_scale`，自定义食物不再填写等级，旧快照值被忽略），消化时按该分级推出含水率并保留维生素D过量修正；大肠整理按最近的布里斯托等级合并固体再按等级目标质量切块。事件文本、状态与叙事提示词使用 1–7 型质地说明（如“接近 6 型：蓬松的糊状…”）和可读时长（如“1小时50秒”），离开厕所的叙事汇总会从结构化事件数据重建可读行。厕所溢出的状态输出改为汇总统计与最近 3 项，不再逐条倾倒全部 token。
- **如厕与失禁时间**：如厕和失禁仍瞬间结算，但离厕时会把本次事件时间重排为真实耗时并一次推进世界时钟（进入→首次排泄 +60 tick、每次排便/排气按其预计用时、每次冲水前 +120/后 +30 tick；大便或尿失禁结束后各追加 600 tick），跳过的时间不补跑消化、饥饿或每日结算。
- **复用 AstrBot 人格与模型**：在 SuperManure 设置页点击“生成叙事”时才调用模型（惰性叙事，队列上限 64）。默认跟随 AstrBot 当前默认对话模型与默认人格；也可以在插件设置或设置页的“叙事模型与人格（AstrBot 适配器）”分组中单独指定。生成时会把所选人格的提示词与 core 的叙事系统提示词组合后发送（`人格提示词\n\n叙事系统提示词`），模型返回的文本写回事件。每次请求携带“叙事最大输出”（默认 1024 tokens，范围 64–32768）；若返回因 `max-tokens` 被截断，会自动把上限翻倍重试（最多 3 次；达到 32768 上限时停止），仍被截断则报错且不保存半截文本。模型调用失败、返回空文本（会附带 finish 原因与推理片段长度）或达到上限仍截断都会记录在事件与身体的 `lastGenerationError` 中，不会导致插件崩溃。
- **AstrBot 插件专属设置**（`config.schema.json`，位于 WebUI「插件 → 超级肥料插件 → 配置」）：
  - `enabled`：启用世界推进（关闭等同暂停）。
  - `narrationProviderId`：叙事模型（AstrBot 模型选择器，留空跟随默认对话模型）。
  - `narrationPersonaId`：叙事人格（AstrBot 人格选择器，留空跟随默认人格）。
  - `narrationMaxTokens`：叙事最大输出（整数，默认 `1024`，范围 `64–32768`）。
  - `settingsPort`：独立设置页起始端口（默认 `38471`，被占用时自动顺延）。
  - `dataDir`：数据目录（留空使用 `data/plugin_data/supermanure`）。
- **WebUI 控制台页面**（`views/panel`，位于 WebUI 插件详情页与侧边栏）：展示身体状态摘要、待生成叙事数量与最近错误，提供“暂停 / 恢复 / 立即保存 / 重置世界”按钮，并引导获取独立设置页链接（一键复制）。由于 AstrBot 插件页 iframe 的沙箱限制（`allow-scripts allow-forms allow-downloads`，不含 `allow-popups`），页面不能直接打开新标签页，因此以可复制链接的形式呈现（链接包含访问令牌，请勿分享）。
- **独立设置 WebUI**：本地 `127.0.0.1` 服务复用 `settings_server_py` 的完整 7.css 界面（状态、设置、时间线/生成叙事、预设、创造），除 core 设置外还包含“叙事模型与人格（AstrBot 适配器）”分组（叙事模型、叙事人格、叙事最大输出），与插件配置共享同一份 `narrationProviderId` / `narrationPersonaId` / `narrationMaxTokens`。

## 目录

```text
AstrBot/                     插件根目录（也是 AstrBot 源码所在位置的上一级）
├─ main.py                   AstrBot 插件入口：Star 子类、命令、FunctionTool、Web API
├─ runtime.py                框架无关运行时：tick/保存循环、叙事泵、设置服务、适配器设置
├─ metadata.yaml             插件元数据（name: supermanure，views: panel）
├─ config.schema.json        插件专属设置 schema
├─ .astrbot-plugin/i18n/     WebUI 插件文案（zh-CN / en-US）
├─ views/panel/              独立插件页（index.html / app.js / style.css / icon.svg）
├─ tests/test_plugin.py      运行时、插件、HTTP 与适配器设置测试
└─ AstrBot/                  AstrBot v4.30.5 框架源码（克隆，不属于插件文件）
```

`runtime.py` 定位 `packages_py` 的顺序：`packages_dir` 参数 → 环境变量 `SUPERMANURE_PACKAGES_PY` → `<插件目录>/packages_py` → 插件目录或当前工作目录的各级上级目录中的 `packages_py` → 已可导入的 `core_py` / `settings_server_py`。本仓库中 `AstrBot/AstrBot/data/plugins/supermanure` 向上回溯即可找到 `D:/SuperManure/packages_py`，无需复制。

## 安装

把**插件文件**复制到 AstrBot 的 `data/plugins/supermanure/`（不要复制内层 `AstrBot/` 框架源码与 `tests/`）。在仓库根目录执行（Git Bash）：

```bash
DST="AstrBot/AstrBot/data/plugins/supermanure"
rm -rf "$DST" && mkdir -p "$DST"
cp AstrBot/main.py AstrBot/runtime.py AstrBot/metadata.yaml AstrBot/config.schema.json "$DST/"
cp -r AstrBot/.astrbot-plugin AstrBot/views "$DST/"
```

也可以直接使用已打好的自包含发行包 `AstrBot/supermanure-astrbot.zip`（顶层目录为 `supermanure/`，已内置 `packages_py/core_py` 与 `packages_py/settings_server_py`）：解压后把 `supermanure/` 整个目录放到 AstrBot 的 `data/plugins/` 下即可，无需再配置 `SUPERMANURE_PACKAGES_PY`。该 zip 由 `Self-Compression-Executable/SCX.exe` 按清单 `supermanure-astrbot.SCX` 生成；生成的 `supermanure-astrbot.exe` 与清单 `supermanure-astrbot.SCX` 同 zip 一起保留在 `AstrBot/` 目录。需要重新打包时，在 `AstrBot/` 目录下运行 `supermanure-astrbot.exe` 即可（按清单中的相对路径读取插件文件与 `../packages_py/...` 并写出 zip）；修改清单后可用 `../Self-Compression-Executable/SCX.exe supermanure-astrbot.SCX` 重新生成 exe。

安装后启动 AstrBot（`D:/SuperManure/ProjectPython/python.exe AstrBot/AstrBot/main.py`，工作目录 `AstrBot/AstrBot`），插件默认启用。WebUI 在 `http://127.0.0.1:6185`，日志中会出现：

```text
[supermanure-settings] http://127.0.0.1:38471/
[supermanure] settings page: http://127.0.0.1:38471/?token=...
```

如果插件目录不在仓库内（向上找不到 `packages_py`），设置环境变量 `SUPERMANURE_PACKAGES_PY=/path/to/packages_py`，或把 `packages_py` 复制到插件目录下。

## 数据与配置

- 数据目录：`AstrBot/data/plugin_data/supermanure/`（`world.json`、`settings-token.txt`），可用 `SUPERMANURE_DATA_DIR` 或插件配置 `dataDir` 覆盖；相对路径相对插件数据目录解析。
- 插件配置：`AstrBot/data/config/supermanure_config.json`（由 `config.schema.json` 决定）。在 WebUI 保存插件配置会热重载插件：旧运行时会中断待生成叙事、保存世界并关闭设置服务，新实例从同一份 `world.json` 与令牌继续。
- 环境变量：
  - `SUPERMANURE_DATA_DIR`：覆盖数据目录。
  - `SUPERMANURE_PACKAGES_PY`：指定 `packages_py` 位置。
  - `SUPERMANURE_SETTINGS_PORT`：覆盖设置页端口（`0` 表示由系统分配临时端口，主要用于测试）。

## 测试

在仓库根目录运行（测试会加载真实 `core_py` / `settings_server_py` 与 AstrBot API，并用假宿主替换 AstrBot 上下文）：

```bash
D:/SuperManure/ProjectPython/python.exe -m unittest discover -s AstrBot/tests -t . -v
```

覆盖内容：世界持久化/损坏恢复、tick 与暂停恢复、布里斯托营养计算/等级说明与时长格式、如厕与失禁时间推进、大肠按等级合并切块、厕所溢出摘要、创造模式六项营养素、惰性叙事（模型/人格组合、配置切换、失败与空文本、卸载中断、叙事最大输出注入与截断重试/上限报错）、“跟随默认/指定模型与人格/最大输出”的设置校验与回滚、命令与命令参数解析、`supermanure` 工具（含自定义食物与自动选择开关）、角色状态提示词注入（内容、标记去重、实时状态）、插件 Web API（摘要/链接/操作）、设置服务 HTTP 认证与适配器设置。
