# settings_server_py — `@supermanure/settings-server` 的 Python 移植

面向 Python 端 Agent 框架适配器的独立本地 WebUI 与 HTTP API：把 `core_py.World` 通过统一的设置后端接口暴露给浏览器/工具，规则、路由、认证、同源校验、状态码、JSON 字段和文案均移植自 `packages/settings-server`（TypeScript 规范源）。自带与 `packages/settings-server/ui/` 相同的 7.css Windows 7 风格静态界面。

- **零第三方依赖**（当前服务器层用 Python 标准库 `http.server` 实现，Python ≥ 3.10；已在 3.12.10 验证）：宿主无需安装 aiohttp/FastAPI 等依赖，任何 Python Agent 框架都可以直接 `import`。服务器层与 `WorldSettingsBackend` 解耦，后续若宿主希望共用 aiohttp/FastAPI 等依赖，可以只替换 `server.py`，不影响接口契约。
- **不复制模拟规则**：状态、设置 schema/校验、时间线、摘要、创造模式、惰性叙事全部来自 `core_py`；本包只做适配与 HTTP/UI。
- **与 TypeScript 版 API/响应兼容**：`/api/bootstrap`、`/api/status`、`/api/timeline`、`PATCH /api/settings`、`POST /api/action` 的路径、查询参数、JSON 结构、中文提示、状态码一致；后端返回值通过 `fixtures/backend_reference.json` 与 TS 版跨语言比对。

## 依赖与安装

需要 `core_py` 可导入。仓库内直接使用（把仓库根目录加入 `sys.path`）：

```python
from core_py import World
from settings_server_py import (
    WorldBackendHooks,
    WorldSettingsBackend,
    create_settings_server,
)
```

或 pip 安装（先装核心包，再装本包）：

```bash
pip install ./core_py
pip install ./settings_server_py
```

`pyproject.toml` 已声明依赖 `supermanure-core-py>=0.1.0`，包内包含 `ui/` 静态资源。

## 快速开始

```python
import asyncio
from core_py import World
from settings_server_py import (
    WorldBackendHooks,
    WorldSettingsBackend,
    create_settings_server,
)

world = World(seed=1)
world.ensure_body()

paused = {"value": False}

def save_now() -> None:
    # 宿主负责把 world.to_json() 写入磁盘（例如 world.json）
    ...

hooks = WorldBackendHooks(
    title="超级肥料插件",
    description="SuperManure · 身体模拟设置",
    is_paused=lambda: paused["value"],
    pause=lambda: paused.__setitem__("value", True),
    resume=lambda: paused.__setitem__("value", False),
    reset=lambda: (world.reset(), world.ensure_body()),  # 重置后可继续推进
    save=save_now,
    on_settings_applied=lambda applied: save_now(),
    on_narration_requested=lambda: wake_narration_pump(),  # 可选：唤醒宿主的 LLM 泵
)
backend = WorldSettingsBackend(world, body_id="default", hooks=hooks)
server = create_settings_server(
    backend=backend,
    token="至少十六个字符的随机令牌-0123456789",
    host="127.0.0.1",
    port=38471,
)
try:
    print("设置页：", server.link_url)  # 带 token 的链接，打开后换取 HttpOnly cookie
    # ... 宿主在自己的事件循环/线程里按 world.settings.tps 推进 world.tick() ...
    # 例如：asyncio.run(...) 中等待退出信号
finally:
    server.close()
```

`create_settings_server` 为同步函数（启动后台线程提供请求服务），`server.close()` 同步停止并关闭活动连接。`WorldSettingsBackend` 中会等待异步钩子的方法（`get_bootstrap` / `update_settings` / `action`）是 `async def`，适配器在 `async`/`asyncio` 环境直接 `await` 即可；`get_status` 与 `get_timeline` 与 TS 版一样是同步方法。

### 兼容 TypeScript 风格的调用

- 方法别名：`backend.getBootstrap / getStatus / getTimeline / updateSettings`、`createSettingsServer`、`defaultUiDir`、`handle.linkUrl`。
- 构造参数：`WorldSettingsBackend(world, {"bodyId": "default", "hooks": hooks})`、`create_settings_server({"backend": backend, "token": token, "port": 38471, "maxPortTries": 20, "uiDir": ui_dir, "logger": logger})`，以及 `SettingsServerOptions(...)` / `WorldBackendOptions(...)` 数据类。
- 钩子既可以用 Python 的 snake_case 字段，也可以传 TS 的 camelCase 关键字或字典键（`isPaused`、`onSettingsApplied`、`adapterInfo`、`extraStatus`、`onNarrationRequested`、`adapterSettings`）。

## 钩子（`WorldBackendHooks`）

| 字段 / TS 别名 | 作用 |
|---|---|
| `title` / `description` | 页面标题与说明（`/api/bootstrap` 的 `info`）。`title` 缺省为 `"超级肥料插件"`。 |
| `is_paused`, `pause`, `resume`, `reset` | 暂停/继续/重置。`reset` 必须在返回时保持同一个 `World` 可用（如 `world.reset(); world.ensure_body()`），之后会自动调用 `save`。`is_paused` 在同步的 `get_status` 中调用，应为普通函数。 |
| `save` | 保存钩子：在 `reset` / `save` / 成功的 `creative` / `narrate` / `flush` / `unblock` / `append_registry` / `eat` / `save_custom_consumable` / `delete_custom_consumable` / `set_auto_select` 后等待调用。 |
| `on_settings_applied(applied)` | 设置应用成功后调用，参数为已应用键列表；宿主通常在这里重排定时器并保存。 |
| `adapter_info()` | `/api/bootstrap` 的 `info.adapter`（运行时、版本、数据目录、当前叙事模型等）。同步调用。 |
| `extra_status()` | 注入 `/api/status` 的 `extra`（如待处理叙事数）。同步调用，返回 `None` 时不输出该键。 |
| `on_narration_requested()` | `action: "narrate"` 成功入队后等待调用，用于立即唤醒宿主的 LLM 泵（模拟暂停时也可用）。 |
| `adapterSettings` | 宿主自有设置的读写后端（见下）。 |

除 `is_paused` / `adapter_info` / `extra_status`（同步路径）外，钩子函数返回普通值或 awaitable（协程）都可以。HTTP 请求在线程池的工作线程中处理；当后端方法返回协程时，在该线程用 `asyncio.run` 执行它。如果某个异步钩子必须回到宿主的 asyncio 主循环（例如依赖主循环里的定时器/锁），请把它写成同步函数，并在函数里通过 `asyncio.run_coroutine_threadsafe(coro, host_loop)` 调度到主循环（或 `loop.call_soon_threadsafe`）。

## 宿主自有设置（`adapterSettings`）

`hooks.adapter_settings`（或 `adapterSettings`）是实现 `read()` / `apply(patch)` 的对象（同步或 async 均可；也可返回普通 dict）：

```python
class NarrationAdapterSettings:
    def read(self):
        return {
            "schema": [
                {
                    "id": "adapter.narration",
                    "title": "叙事模型",
                    "fields": [
                        {"id": "adapter.model", "label": "叙事模型", "type": "string"},
                    ],
                }
            ],
            "values": {"adapter.model": "qwen2.5-7b"},
        }

    async def apply(self, patch):
        # 校验并持久化 patch；失败时返回 errors
        return {"ok": True, "applied": list(patch), "errors": [], "values": {...}}
```

- `/api/bootstrap` 会附带 `adapterSchema` 与 `adapterValues`；core 的设置组在前，适配器字段在后。
- `PATCH /api/settings` 的 `patch` 里，键属于 `core_py.all_settings_fields()` 的交给 core，其余键交给 `adapter.apply`。
- core 校验失败时不会调用 `adapter.apply`，`applied` 为空且返回 core 错误与当前合并值；`apply` 返回 `ok: false` 且无错误详情时补 `{"field": "*", "message": "适配器设置保存失败"}`。
- `applied` 依次包含 core 成功应用的键与适配器成功应用的键；仅当整体成功且 `applied` 非空时触发 `on_settings_applied`。

## HTTP API

- `GET /api/bootstrap` — core 设置 schema/当前值、状态、27 种预设摘要、适配器信息、时间线类型选项，以及可选的 `adapterSchema` / `adapterValues`。
- `GET /api/status` — 实时状态（`paused`、`world`、`body` 详情、可选 `extra`）。
- `GET /api/timeline?limit=50&offset=0&kind=&includeLLM=1` — 最近时间线（`recent()` 最新切片；`limit` 默认 50、限制 1–1000，`offset` 跳过最新 N 条；`kind` 为空串视为不筛选；`includeLLM` 为 `0` 或 `false` 时把 `llmPrompt` / `llmText` / `llmError` 置为 null，`llmPending` 仍反映待生成状态）。返回 `events`、`total`、`filteredTotal`、`dropped`、`maxEvents`、`kindLabels`。
- `PATCH /api/settings` — 请求体 `{"patch": {...}}`，全有或全无校验；成功 200，校验失败 400 并返回 `errors`/`values`。
- `POST /api/action` — `{"action": ...}`：`pause`、`resume`、`reset`、`save`、`flush`、`unblock`、`append_registry`、`eat`（`preset`、`count`）、`narrate`（`eventId`）、`creative`（`set`、`add`、`addToken`、`remove`、`clear`，字段同 core 的 `apply_creative`）、自定义食物目录动作 `save_custom_consumable`（`custom`）、`delete_custom_consumable`（`name`）、`set_auto_select`（`name`、`enabled`）。成功 200，业务失败 400，返回 `{ok, message, status?, data?}`；目录动作成功时 `data.presets` 返回刷新后的预设/自定义消耗物摘要。
- 其余 `/api/*` 返回 JSON 404 `{"ok": false, "error": "Not found"}`；其它未知路径返回纯文本 `Not found`；方法不匹配返回 405 JSON。

### 认证与安全

- 服务默认监听 `127.0.0.1`；`token` 至少 16 个字符，否则拒绝创建。
- 每次请求接受三种凭据之一：`Authorization: Bearer <token>`、查询参数 `?token=<token>`（仅用于首次打开页面换取 cookie，或做脚本调试）、cookie `supermanure_settings_token`。常量时间比较（`hmac.compare_digest`）。
- `GET /` 或 `GET /index.html` 且查询参数 token 有效时，返回 302 `Location: /` 并设置 `supermanure_settings_token=<token>; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000`（token 按 `encodeURIComponent` 等价方式编码）。`server.link_url` 即 `http://127.0.0.1:<port>/?token=...`，发给用户直接打开即可。
- 未认证：`/api/*` 返回 401 JSON；页面/静态路径返回 401 纯文本提示。
- 写请求（`PATCH /api/settings`、`POST /api/action`）必须带 `X-Supermanure-Request: 1`，否则 400；若带 `Origin` 头则必须匹配 `http://127.0.0.1:<port>` 或 `http://localhost:<port>`（端口 80 时也接受无端口写法），否则 403。
- 请求体上限 1 MiB（超出返回 500 `请求体过大`）；非法 JSON 返回 500 `请求体不是合法 JSON`；空请求体按 `{}` 处理。支持 `Content-Length` 与 `Transfer-Encoding: chunked`。
- 所有后端调用经服务器级可重入锁串行化，避免并发 HTTP 请求交错修改非线程安全的 `core_py` 状态（效果对齐 Node 单线程事件循环）。
- 所有响应带 `Cache-Control: no-store`；静态 UI 在创建服务器时读入内存，修改 `ui/` 资源后需重新创建服务器（或重载宿主插件）才会生效。
- 默认端口 38471；被占用（`EADDRINUSE`/`EACCES`，Windows 对应 `10048`/`10013`）时依次尝试后续端口，默认最多顺延 20 次；`port=0` 由系统分配端口。`host` 含 `:` 时使用 IPv6。实际地址/端口见 `server.url` / `server.port`。
- 默认 `logger` 为 `logging.getLogger("supermanure.settings")`；可传入任何带 `info` / `warn`（或 `warning`）/ `error` 方法的对象。异常会记录 `[supermanure-settings] ...` 并返回 500 JSON `{ok: false, error: ...}`。

## WebUI

`settings_server_py/ui/` 是 `packages/settings-server/ui/` 的原样副本（`index.html`、`app.js`、`style.css`、`7.css`），由本服务器直接提供：

- `/`、`/index.html` → `text/html; charset=utf-8`
- `/app.js` → `text/javascript; charset=utf-8`
- `/style.css`、`/7.css` → `text/css; charset=utf-8`

界面与 TS 版相同：状态 / 设置 / 时间线 / 预设 / 创造 五个标签页（`#view-status` 等），语义化可访问标记；时间线按类型筛选、调整条数、显示/隐藏 LLM 文本、自动刷新，并逐条点击“生成叙事/重新生成”触发 `narrate`；状态页展示餐桌/胃/大肠队列、进餐目标与厕所摘要；设置页由 core schema + 适配器 schema 驱动；预设页列出内置与自定义消耗物（含营养推算的布里斯托分级与预计耗时），支持添加/删除自定义食物（不再填写布里斯托等级）、总开关“自动选择食物（总开关）”与每一项“允许自动选择”复选框，改动后立即刷新列表；创造页绕过限制编辑身体数值、六大营养素（碳水、蛋白质、脂肪、维生素D、水、膳食纤维）与消化道内容（可选择自定义食物）。破坏性操作（清空餐桌/胃/大肠、删除自定义食物、重置世界）使用页面内自绘确认框 `confirmDialog`（支持取消/Esc/点击遮罩关闭），不再调用 `window.confirm`，因此在沙箱不含 `allow-modals` 的内嵌宿主与普通浏览器中行为一致。界面里的模型选择等适配器设置通过 `bootstrap.adapterSchema` / `adapterValues` 与 `PATCH /api/settings` 完成。

更新 TS 侧 UI 后，同步到 Python 包（仓库根执行）：

```bash
cp packages/settings-server/ui/index.html packages/settings-server/ui/app.js \
   packages/settings-server/ui/style.css packages/settings-server/ui/7.css \
   settings_server_py/ui/
```

`tests/test_server.py` 会逐字节比对两处资源，防止漂移。

## 模块地图

| Python 模块 | 对应 TS 模块 | 职责 |
|---|---|---|
| `types.py` | `types.ts` | `TypedDict` 响应/请求结构、`SettingsBackend` / `AdapterSettingsBackend` / `LoggerLike` 协议。仅类型说明，运行时传递普通 dict/list。 |
| `backend.py` | `backend.ts` | `WorldBackendHooks`、`WorldBackendOptions`、`WorldSettingsBackend`：状态/引导数据、时间线查询、设置校验与适配器设置拆分合并、动作分发、惰性叙事请求与保存钩子。 |
| `server.py` | `server.ts` | `SettingsServerOptions`、`SettingsServerHandle`、`create_settings_server`、`default_ui_dir`；路由、认证、cookie 重定向、写保护、请求体解析、端口顺延、静态资源与优雅关闭。 |
| `ui/` | `ui/` | 静态 WebUI 资源副本（含 7.css v0.21.1，MIT，© KhangND）。 |

## 与 TypeScript 版的约定/差异

- 方法名用 snake_case（`get_bootstrap`、`update_settings`、`get_timeline`、`create_settings_server`、`link_url`、`close`），同时保留 TS 风格别名。数据字段（`/api` JSON、快照、事件 `data`、设置 id）保持 TS 的 camelCase 契约。
- `create_settings_server` 与 `handle.close()` 是同步函数（后台线程 + `ThreadingHTTPServer`），不是 Promise；`WorldSettingsBackend.get_bootstrap` / `update_settings` / `action` 为 `async def`，`get_status` / `get_timeline` 为同步函数。
- 响应中的可选字段按 `JSON.stringify` 习惯省略（`description`、`adapter`、`extra`、`data`、`adapterSchema`/`adapterValues` 等缺失时不输出）；`NaN`/`Infinity` 在序列化前转为 `null`。
- `narrate` 的 `eventId` 复现 TS 的 `Number(eventId)` 语义：`"2"` 可用，缺失属性为 `NaN`（报 `eventId 必须是整数。`），显式 `null` 会转为 `0`（随后报事件不存在）。
- 时间线的 `offset` 与 TS 相同表示“跳过最新的 N 条”，`limit` 再取切片末尾；`limit=0`/非有限值回落为 50，负数下限为 1，上限 1000。
- HTTP 层由 Python 标准库提供，不提供 Node 的 keep-alive 请求管道/HTTP2 等特性；`close()` 会直接关闭活动连接（对应 TS `closeAllConnections` + `server.close`）。请求处理线程为 daemon 线程。
- 与 TS 版一样不依赖 DSH；任何框架适配器只需实现自己的钩子并把 `WorldSettingsBackend` 交给服务器。

## 测试

在仓库根目录执行（自带解释器 `ProjectPython/python.exe`）：

```bash
# 单元/HTTP 测试 + 跨语言 parity 测试（共 17 项）
ProjectPython/python.exe -m unittest discover -s settings_server_py/tests -t . -v
```

- `tests/test_server.py`：移植 `packages/settings-server/test/server.test.ts` 的完整流程（bootstrap、401、link→cookie 重定向、静态资源、时间线筛选/分页/includeLLM、设置 PATCH 与校验失败、eat/creative/pause/reset 动作、404、关闭），并补充未知操作、适配器设置拆分/合并/失败回退、同步/异步钩子、认证方式、方法 405、同源头、非法 JSON/NaN、请求体形状校验、chunked 请求、未知 API 路径、UI 资源逐字节一致性、参数校验、端口顺延与关闭等用例。
- `tests/test_parity.py`：读取 `tests/fixtures/backend_reference.json`（由 `tests/js_reference.mjs` 在构建后的 TS `@supermanure/settings-server` + `@supermanure/core` 上生成），与 `tests/scenario.py` 在 Python 后端上运行同一场景的 JSON 结果逐项比较，覆盖 `/api/bootstrap`/状态/时间线/设置/各动作/叙事/重置，以及适配器设置的引导、混合补丁、core 校验失败中止、适配器拒绝与静默失败等路径。

修改 `packages/settings-server` 或 `packages/core` 后重新生成 fixture（需先构建 TS 包）：

```bash
node node_modules/typescript/bin/tsc -p packages/core/tsconfig.json
node node_modules/typescript/bin/tsc -p packages/settings-server/tsconfig.json
node settings_server_py/tests/js_reference.mjs > settings_server_py/tests/fixtures/backend_reference.json
ProjectPython/python.exe -m unittest discover -s settings_server_py/tests -t . -v
```
