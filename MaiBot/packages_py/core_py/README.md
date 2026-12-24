# core_py — `@supermanure/core` 的 Python 移植

面向 Python 端 Agent 框架适配器的纯标准库模拟核心：食物上桌 → 逐口进食 → 胃内 FIFO 消化 → 大肠产气/失水/产粪臭素/整理 → 如厕/失禁/冲水结算。规则、数值公式、tick 顺序、随机数序列、快照格式与文本输出均移植自 `packages/core`（TypeScript 规范源），并通过跨语言 fixture 逐项比对。

- **零第三方依赖**：仅用 Python 标准库，支持 Python ≥ 3.10（已在 3.12.10 验证）。
- **不碰 I/O、定时器、模型、UI**：宿主（Agent 框架适配器）负责推进 `tick`、持久化 `world.json`、调用 LLM、提供设置接口与界面。
- **与 TypeScript 版存档互通**：`World.to_json()` / `World.from_json()` 的字段名、结构、`version: 1` 与 JS 版一致（包括 `UrinaryBladderReflact`、`DefualtTrimTime`、`DefecationReflact` 等刻意保留的拼写），JS 适配器写出的 `world.json` 可以直接加载，反之亦然。

## 使用

方式一：把 `core_py/` 目录放到项目的 `sys.path` 中（例如直接复制整个 `core_py/` 目录）。方式二：`pip install ./core_py`（`pyproject.toml` 已配置包目录映射）。本仓库自带 Python 位于 `ProjectPython/python.exe`，在仓库根目录运行：

```python
from core_py import World, create_preset, run_operation

world = World(seed=1)
body = world.ensure_body()  # 使用内置默认人设（DEFAULT_NAME / DEFAULT_DESCRIPTION）
body.add_consumables_to_dining_table(create_preset("白米饭", 1, world.settings))

world.tick(20)  # 一次 tick = 一个游戏秒；由宿主按 world.settings.tps 调度
print(run_operation(world, body.id, "status").text)

# 存档与恢复（JSON 兼容 JS 版 world.json）
snapshot = world.to_json()
restored = World.from_json(snapshot)  # 恢复后 RNG 状态一致，可继续复现同一轨迹

# 惰性叙事：只有显式请求某个事件时才需要宿主调用 LLM
event_id = body.timeline.events[-1].id
world.request_narration_for_event(body.id, event_id)
for request in world.take_narration_requests():
    # request.system / request.prompt -> 交给宿主 LLM
    world.complete_narration(request.bodyId, request.eventId, "一段叙事正文")
```

## 模块地图

| Python 模块 | 对应 TS 模块 | 职责 |
|---|---|---|
| `constants.py` | `constants.ts` | `DAY_TICKS = 86400`、`SNAPSHOT_VERSION = 1`、正餐时刻（`MEAL_TICKS`）与自动进餐阈值、如厕/失禁时间常量 |
| `catalog.py` | `catalog.ts` | 自定义消耗物 CRUD、内置/自定义候选项、逐项自动选择开关、`create_consumables_for_world` |
| `util.py` | `util.ts` | `Deque`、`fixed`（JS `toFixed` 语义）、`round_to`、`format_hms`、`format_duration`、路径读写、JS 数字/布尔字符串化 |
| `rng.py` | `rng.ts` | `SeededRng`（mulberry32 位级一致，状态可入快照） |
| `nutrition.py` | `nutrition.ts` | 营养字段、便量系数、饱腹系数、`estimate_bristol_stool_scale`（营养推算布里斯托分级） |
| `defaults.py` | `defaults.ts` | 默认人设常量与旧默认标记 |
| `prompts.py` | `prompts.ts` | 默认/旧版 system 提示词、占位符渲染、专用 user 提示词模板 |
| `narration.py` | `narration.ts` | 按事件构造 user 提示词、离开厕所时汇总整趟如厕事件并从数据重建可读行 |
| `settings.py` | `settings.ts` | `WorldSettings` 与默认值 |
| `stool.py` | `stool.ts` | `StoolToken` 脱水/粪臭素/合并/预计排出耗时、布里斯托等级说明与含水率、`format_stool_emission` |
| `timeline.py` | `timeline.ts` | `TimelineEvent`、有上限的 `Timeline` |
| `toilet.py` | `toilet.ts` | 马桶存留、溢出、冲水、堵塞、健康值、臭味 |
| `consumables.py` | `consumables.ts` | `Consumable`（布里斯托由营养计算且只读）、三种药品子类、`ConsumableRegistry` |
| `presets.py` | `presets.ts` | 27 种预设工厂、`PRESET_FACTORIES`、`preview_stool` |
| `body.py` | `body.ts` | 单个身体状态与 `tick()` 流程、反射、排泄事件、如厕时间重排与大肠合并切块 |
| `world.py` | `world.ts` | 身体集合、时钟（含 `advance_clock_silently`）、RNG、事件 ID、叙事请求队列、快照、`upgrade_legacy_defaults` |
| `schema.py` | `schema.ts` | `SETTINGS_GROUPS`、`get_settings_values`、`apply_settings_patch`（全有或全无校验） |
| `status.py` | `status.ts` | 长文本状态渲染、时间线文本、`TIMELINE_KIND_LABELS` |
| `commands.py` | `commands.ts` | 文本命令操作（`e_flush`、`eat_preset` 等） |
| `operations.py` | `operations.ts` | `OPERATION_NAMES` 与统一入口 `run_operation()` |
| `summary.py` | `summary.ts` | 给 UI/工具用的结构化摘要与稳定删除 key（JSON key 与 JS 输出一致） |
| `creative.py` | `creative.ts` | 创造模式：`apply_creative` / `e_creative_status` |

数据对象属性保持 TS 字段名（camelCase，属于存档/设置/事件契约）；方法使用 Python 的 snake_case。

## 适配器需要的公开入口

- 世界与时间：`World(seed=...)`、`world.ensure_body()`、`world.tick(n)`、`world.reset(seed)`、`world.to_json()` / `World.from_json(raw)`。
- 模型工具统一入口：`run_operation(world, body_id, operation, params)`，返回 `OperationResult(ok, text, data)`（`to_dict()` 可直接 JSON 化）。操作名见 `OPERATION_NAMES`：`status`、`timeline`、`presets`、`registry`、`toilet`、`toilet_available`、`flush`、`unblock`、`eat`、`append_registry`、`preview_stool`、`world_settings`、`ticker`、`creative`、`save_custom_consumable`、`delete_custom_consumable`、`set_auto_select`。常见业务错误会转换为 `ok=False` 的结果而非抛异常。
- 状态注入文本：`build_role_state_report(world, body_id)` 返回可注入宿主对话上下文的多行角色状态简报（不修改世界、不调用模型），同时有 `buildRoleStateReport` 别名。
- 设置 schema/页面数据：`SETTINGS_GROUPS`（纯 dict/list，可直接 `json.dumps`）、`all_settings_fields()`、`get_settings_values(world, body_id)`、`apply_settings_patch(world, body_id, patch)`（返回 `ApplySettingsResult`，支持 `.to_dict()`；任一项校验失败则整体不应用）。`timeline.maxEvents` 类型的联动规则已在补丁应用内处理。
- 结构化摘要：`get_body_summary(world, body_id)`、`get_preset_summaries(world)`、`TIMELINE_KIND_LABELS`；队列项带稳定 `key`，供创造模式删除时做一次性校验。
- 创造模式：`apply_creative(world, body_id, request)`（或 `run_operation(..., "creative", {"creative": {...}})`）、`e_creative_status(world, body_id)`。
- 惰性叙事：`world.request_narration_for_event(body_id, event_id)`、`world.take_narration_requests()`（返回 `NarrationRequest(eventId, bodyId, prompt, system, kind)`，取走即清空）、`world.complete_narration(...)`、`world.fail_narration(...)`、`world.fail_all_pending_narrations(reason)`；`World.from_json()` 会把遗留 pending 标记为中断。
- 新适配器加载存档后可显式调用 `upgrade_legacy_defaults(world)` 升级未改动的旧默认人设/旧 system 提示词（`from_json` 本身保持无损往返）。
- 预设与预览：`PRESET_FACTORIES`、`preset_names()`、`create_preset(name, count, settings)`、`preview_stool(consumable, settings)`。

### 与 TypeScript 名称对照

- 函数：`run_operation` ↔ `runOperation`、`get_body_summary` ↔ `getBodySummary`、`apply_settings_patch` ↔ `applySettingsPatch`、`apply_creative` ↔ `applyCreative`、`create_preset` ↔ `createPreset`、`upgrade_legacy_defaults` ↔ `upgradeLegacyDefaults`、`e_agent_status` ↔ `EAgentstatus` 等。
- 方法示例：`world.to_json` ↔ `toJSON`、`World.from_json` ↔ `fromJSON`、`body.record_event` ↔ `recordEvent`、`body.add_consumables_to_dining_table` ↔ `addConsumablesToDiningTable`、`event.to_dict` ↔ `toDict`、`timeline.set_max_events` ↔ `setMaxEvents`、`toilet.un_block` ↔ `unBlock`。
- 为方便从 TS 文档/测试迁移，包顶层与常用类同时保留了 camelCase 兼容别名（如 `core.runOperation`、`core.getBodySummary`、`core.applyCreative`、`World.fromJSON`、`World.toJSON`、`Body.addConsumablesToDiningTable`、`Toilet.addToStock`）。规范名仍是 snake_case。

## 兼容性要点（与 `packages/core/AGENTS.md` 一致）

1. **tick 顺序不能改**：`dayTick` 结算 → 肠防御恢复 → 饱腹衰减 → 自动选食 → 进食 → 消化 → 大肠蠕动 → 大肠整理/自动排气 → 反射/失禁/如厕判定 → 马桶 tick。
2. **拼写错误的字段名保留**：`UrinaryBladderReflact`、`DefualtTrimTime`、`DefecationReflact`、`antiBowelSyndrome` 等被快照、设置 ID 和测试引用，不要"顺手修正"。
3. **RNG 消耗顺序一致**：`Consumable.digest()` 即使 `GasPoss == 0` 也会调用一次 `rng.random()`，与 TS 版保持相同随机序列。
4. **文本数值格式按 JS 语义**：`fixed()` 复现 `Number.prototype.toFixed`（正数半值远离零、按精确二进制值），`js_num()` / `js_bool()` 用于模板插值，保证状态/时间线/命令文本与 JS 输出逐字一致。
5. **设置补丁全有或全无**：`apply_settings_patch` 先校验所有键（未知键、类型、有限性、整数、min/max、字符串长度），全部通过才写入。
6. **叙事只在显式请求后发生**，core 只构造提示词与队列，不调用模型；离开厕所事件会汇总从"前往厕所"到"离开厕所"的整趟事件，并从结构化数据重建可读的布里斯托说明与预计用时。
7. **改字段要成对处理**：`to_json()`、`from_json()`、`clone`、构造默认值、`schema`、摘要与测试；新增事件 kind 要补 `TIMELINE_KIND_LABELS` 与 `narration`/`prompts`，并更新 parity fixture。
8. **布里斯托为营养推导属性**：`Consumable.bristolStoolScale` 是只读属性，自定义食物/预设不接受 `bristol` 配置，旧快照字段被忽略；`StoolToken`/事件仍保留该字段以便快照与文案兼容。固体 token 每 tick 随 `fluidP` 失水，并用 `bristol_stool_scale_from_water_percent` 的逆映射前后差值同步降低 `bristolStoolScale`（保留消化/维生素D/药品的初始偏差，气体不变），等级会缓慢变硬。每份食物饱腹改为 `kcal × 0.04`（原 ×0.4），旧快照的 `saturation` 在反序列化时按新公式重算。脱水抗性还会乘以 `clamp(DefaultManureFactor, 0.01, 100)`：默认 1 不变，0.5→失水 2 倍、0.01→100 倍、2→一半、100→0.01 倍；`_enterocinesia` 每 tick 同步到已有固体。
9. **如厕/失禁时间跳表**：`Body._apply_toilet_visit_timing()` 与 `World.advance_clock_silently()` 推进 `elapsed`/`day`/`dayTick`，不执行消化或饥饿；每跨过一个午夜会调用 `day_reset()` 结算营养、记录 `day` 事件并按 `tick` 稳定排序时间线。目标块质量（`1000 × (20/1000)^((bristol/100−1)/6)`，7 级=20g）在整数布里斯托上对 `Math.pow` 末位有兼容修正，以保持与 TS 快照逐字一致。
10. **定时补水**：`Body._tick_hydration()` 每天在 06:00–22:00 的四个 4 小时窗口中各抽一个随机时刻，自动向餐桌加入一份「白开水」（四份共 500×4=2000mL）。计划保存在 `waterPlanDay` / `waterPlan`，受 `autoEatEnabled` 与 `autoSelectPresets` 中“白开水”开关共同控制；每次补水记录 `reason='hydration'` 的 `autoEat` 事件，跨日清零。
11. **维生素D过量阈值与上次排便**：世界设置 `vitaminDExcessThreshold` 默认 1250μg，`getVitaminDExcessRatio()` 改为 `clamp((nutrition.vitaminD − threshold)/threshold, 0, 90)`，`oneDayNutrition.vitaminD` 只用于每日结算；鱼肝油为 1μg/份。`Body.lastDefecationTick` 持久化最近固体排便事件的绝对 tick（旧快照从最后一个 `defecate` 事件回填），`getTicksSinceLastDefecation()` 计算至今时长；实时状态、状态文本、角色状态注入、“前往厕所（排便反射）”事件以及大便/尿失禁顶层事件都会显示/携带该时长。离开厕所叙事提示词显式写“截至离开厕所时，距上次排便：…”，旧“前往厕所（排便反射）”通用提示词缺失时按历史排便事件补算，大便/尿失禁专用提示词模板也输出 `sinceLastDefecationText`。

## 测试

在仓库根目录执行（本仓库自带解释器为 `ProjectPython/python.exe`）：

```bash
# 单元测试 + 跨语言 parity 测试（共 35 项）
ProjectPython/python.exe -m unittest discover -s core_py/tests -t .
```

- `tests/test_core.py`：移植自 `packages/core/test/core.test.ts` 的数值、反射、失禁、马桶、时间线、惰性叙事、快照、设置、摘要、创造模式与操作入口测试。
- `tests/test_parity.py`：读取 `tests/fixtures/reference.json`（由 `tests/js_reference.mjs` 在 TS core 上生成），与 `tests/scenario.py` 在 Python core 上运行同一场景的输出逐项比较，覆盖 RNG 序列、约 10k tick 的多次快照、状态/时间线/预设文本、叙事提示词、设置 schema、创造模式和旧人设升级。
- 修改了 `packages/core` 或 `core_py` 后重新生成 fixture（需要已构建的 `packages/core/dist`）：

```bash
node core_py/tests/js_reference.mjs > core_py/tests/fixtures/reference.json
ProjectPython/python.exe -m unittest discover -s core_py/tests -t .
```

## 宿主职责边界

core 不包含：文件读写与 `world.json` 持久化、`tps` 定时器、LLM 调用/重试/并发控制、HTTP 设置服务与 WebUI、平台斜杠命令注册、模型目录选择。上述均由 Python 端 Agent 框架适配器实现；适配器应只调用本包公开 API，不再复制模拟规则。
