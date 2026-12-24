# AGENTS.md — `@supermanure/core` 开发指南

本文件面向要修改 `packages/core` 的代码 Agent。先读本文件，再读 `README.md` 和目标模块；不要只根据函数名猜行为。下面描述的 tick 顺序、字段名、存档格式和事件语义都属于兼容性约束。

## 1. 先记住的约束

1. **唯一可编辑的源在 `packages/core/`。** 仓库不再保留根目录 `core/` 源码副本；改完直接构建本包，各宿主适配器通过工作区依赖 `@supermanure/core` 复用。
2. **core 是纯 TypeScript 模拟核心。** 不依赖文件、网络、定时器、DSH、WebUI、设置服务，也不调用 LLM。宿主负责推进 tick、持久化、注入 RNG、调用模型和显示界面。不要在这里 `import 'node:fs'` 或发送网络请求。
3. **`World.tick()` 一次 = 一个游戏秒。** 宿主按 `world.settings.tps` 决定现实时间里的推进频率。不要把这个换算写进 core。
4. **`Body.tick()` 的调用顺序会影响数值结果。** 见第 5 节；没有充分理由不要调整顺序。
5. **存档字段名和数值公式属于兼容性契约。** 许多看起来拼错的字段名（例如 `UrinaryBladderReflact`、`DefualtTrimTime`、`DefecationReflact`、`antiBowelSyndrome`）被 JSON 快照、设置项和测试引用，不能"顺手修正"。数值公式是原型标定结果，不要为了通过测试反向改公式。
6. **`World.fromJSON()` 必须是无损、确定的往返。** 归档迁移不要偷偷塞进 `fromJSON()`；目前旧默认数据升级由显式函数 `upgradeLegacyDefaults()` 完成，DSH 适配器在加载后调用。
7. **`World.reset()` 不重置设置、自定义消耗物、自动选择开关，也不重置 `nextEventId`。** 它清空身体、注册表、RNG、elapsed 与待生成叙事；事件 ID 仍单调递增。重置后的身体由宿主 `ensureBody()` 重建。
8. **叙事只在显式请求后发生。** core 只构造提示词和管理待处理队列，不自动调用模型，也没有 `off/important/all` 叙事模式。
9. **设置补丁要么全部成功，要么全部不应用。** 不要在校验失败前偷偷写入部分字段。
10. **改完要构建并测试。** 命令见第 11 节；不要提交仅存在于 `dist/` 或本地的临时产物。

## 2. 仓库位置与外围边界

| 路径 | 作用 |
|---|---|
| `packages/core` | 本指南所在包；模拟核心的规范源 |
| `packages/settings-server` | WebUI 与 HTTP API；只调用 core 的公开接口 |
| `Deepseek Harness` | DSH 适配器：工具、命令、定时 tick、world.json 持久化、LLM 队列、设置页入口 |
| `packages/core/test/core.test.ts` | 核心行为与回归测试 |
| `scripts/test.mjs` | 完整构建 + 测试入口 |

core 不知道 DSH 的模型目录、设置服务端口或页面标签；适配器也不知道 core 的具体规则。新增业务规则时先判断它应属于哪一层：食物、消化道、厕所、时间线、设置校验和叙事素材构造属于 core；定时器、保存文件、模型调用和 UI 交互属于宿主。

## 3. 模块地图

| 文件 | 职责 | 常见修改点 |
|---|---|---|
| `src/index.ts` | 公开导出入口（barrel） | 新模块若是对外 API，要在此导出 |
| `src/constants.ts` | `DAY_TICKS = 86400`、`SNAPSHOT_VERSION` | 改快照结构时先看版本策略 |
| `src/settings.ts` | `WorldSettings` 与默认值 | 新增世界级设置及其默认值 |
| `src/defaults.ts` | 默认人设 `DEFAULT_NAME` / `DEFAULT_DESCRIPTION`、旧默认标记 | 不要在其他地方复制一份人设常量 |
| `src/catalog.ts` | 内置/自定义消耗物解析、自动选择候选、自定义食物增删改与 `autoSelect` 开关 | 名称校验、营养/口感参数校验、候选与开关规则 |
| `src/prompts.ts` | 默认/旧版 system 提示词、占位符渲染、专用 user 提示词模板 | 修改叙事口吻、单位/数值约束、模板占位符 |
| `src/narration.ts` | 按事件构造 user 提示词、收集一次如厕的完整事件 | 新增事件专用叙事、改进"离开厕所"汇总 |
| `src/util.ts` | `Deque`、取整、`fixed`、`pct`、路径读写、时间格式化 | 不要在此加入 I/O |
| `src/rng.ts` | 可注入的确定性 RNG | 任何影响随机消耗顺序的改动都会改变快照重放结果 |
| `src/nutrition.ts` | 营养字段、每日需求、便量/饱和度折算 | 营养素到便量、维 D 过量相关的换算 |
| `src/consumables.ts` | `Consumable`、三种药品子类、`ConsumableRegistry` | 新食物属性、新药、序列化字段 |
| `src/presets.ts` | 27 个预设工厂、`PRESET_FACTORIES`、预览 stool | 新预设、配方数值、别名 |
| `src/stool.ts` | `StoolToken` 的脱水、粪臭素、合并与排出耗时 | 大肠内 token 的 tick 规则 |
| `src/toilet.ts` | 马桶存留、溢出、冲水、健康、锁定与臭味 | 冲水/堵塞/恶化/臭味规则 |
| `src/timeline.ts` | `TimelineEvent` 与有上限的 `Timeline` | 事件字段、裁剪、查询、时间显示 |
| `src/body.ts` | 一个身体的完整状态、每 tick 流程、反射和排泄事件 | 最重要也最容易破坏标定的模块 |
| `src/world.ts` | 身体集合、时钟、RNG、事件 ID、待生成叙事、快照 | tick 驱动、存档、叙事请求状态机、默认值升级 |
| `src/commands.ts` | 面向用户/命令的文本操作函数（`E...`/`EatPreset`） | 命令文本和简单操作 |
| `src/status.ts` | 结构化状态的长文本渲染、时间线文本、事件类型中文标签 | Agent 工具输出、新事件 kind 的标签 |
| `src/operations.ts` | `OPERATION_NAMES` 与 `runOperation()` 统一入口 | 新操作；适配器复用这里，不要复制规则 |
| `src/schema.ts` | `SETTINGS_GROUPS`、扁平设置 ID、校验与补丁应用 | 新设置项、范围、显示提示 |
| `src/summary.ts` | 给 UI/创造模式用的结构化只读摘要与稳定 key | 新摘要字段、队列展示、删除 token 的 key |
| `src/creative.ts` | 绕过正常规则的创造模式读取与修改 | 新可编辑指标、队列增删清空、防误删 |
| `test/core.test.ts` | 核心回归测试 | 每个行为改动都补测试 |

### 模块依赖方向

`body.ts` 是领域中心，依赖营养、消耗物、stool、toilet、timeline；`world.ts` 管理 `Body`、RNG、叙事队列和快照；`operations.ts` 编排 `commands.ts`、`status.ts`、`creative.ts`；`schema.ts`、`summary.ts` 是面向宿主的适配面。避免让底层领域对象依赖 `operations`/`schema`/`summary`，也避免 `World` 依赖 DSH 概念。

## 4. 核心领域模型

### World

- `bodies: Map<string, Body>`；当前 DSH 世界只有一个 `default` 身体，但 core 支持多个。
- `settings`：`tps`、`autoEatEnabled`、`Duplication`、`oneDayNutrition`、`vitaminDExcessThreshold`（默认 1250μg）、`MaxStoolTokensPerSplit`、`TimelineMaxEvents`、`narrationSystemPrompt`。
- `elapsed`：已推进的 tick 数；`nextEventId`：全局单调事件 ID；`rng`：种子随机数。
- `autoSelectPresets: Set<string>`：当前允许自动选择的内置预设名称；默认来自各预设的 `Consumable.autoSelect`（普通日常食物开启，创造模式极端预设和药品关闭）。
- `customConsumables: Consumable[]`：用户创建的食物模板（仅普通 `Consumable`），名称唯一且不能与内置预设同名。它们不是 `world.registry`，重置世界时保留。
- `pendingNarrations` 是私有队列；只能通过 `requestNarrationForEvent`、`takeNarrationRequests` 等公开方法操作。
- `createBody(id, name?, description?)` / `ensureBody(...)`：省略名字和描述时使用 `DEFAULT_NAME` / `DEFAULT_DESCRIPTION`；显式传入则尊重调用者。默认 id 是 `default`。
- `tick(n)`：循环 `elapsed += 1`，再对每个身体调用 `body.tick()`。如厕/失禁的时间成本会在 `body.tick()` 内调用 `advanceClockSilently()` 一次性跳表，因此一次 `tick(1)` 后 `elapsed` 可能增大远超过 1；不要假设 `world.elapsed` 每轮只加 1。
- `recordEvent(body, kind, text, data)`：分配事件 ID 并写入该身体的 timeline；`body.recordEvent()` 是它的便捷包装。

### Body

`Body` 保存一个模拟人的全部可变状态：`name`/`description`、`nutrition`、`toilet`（可为 `null`，表示没有厕所）、`inToilet`、`autoGotoToilet`、`autoFlushToilet`、`stomach`、`largeIntestine`、`diningTable`、`saturation`、自动进餐目标 `autoEatTarget`、白天定时补水计划 `waterPlanDay` / `waterPlan`、上次排便绝对 tick `lastDefecationTick`、尿意 `urination`、抗肠易激 `antiBowelSyndrome`、`IntestineDefense`，以及各反射/失禁阈值和 `timeline`。`autoFlushToilet` 默认 `true`。

几个容易混淆的点：

- `diningTable` 是尚未吃完的队列；`stomach` 是已吃下、等待消化的口/药品队列；`largeIntestine` 是粪便和气体 token 的队列。
- 每个预设的一份食物有 `DefaultSlice`（默认 20 口）。每吃一口，会向 `stomach` 推入当前消耗物的克隆；真正进入大肠是在 `stomach` 队首消化完成时。
- `urination` 是膀胱内累计尿量（mL），达到 `UrinaryBladderReflact` 触发尿意；`solidMass()` 是固体 token 总质量。
- `inToilet` 与 `toilet !== null` 是两件事；能否自动入厕还要看厕所是否存在且未锁定（`_hasUsableToilet()`）。
- `DefaultManureFactor`、`antiBowelSyndrome`、`IntestineDefense` 等会影响消化/排便结果；改动前先看对应公式和测试。
- `Body.timeline` 属于身体，事件 ID 由 `World` 分配，不能由 Body 自己造 ID。

### Consumable 与 StoolToken

- `Consumable` 既承载营养，也承载口感/消化参数：`DefaultSlice`、`slice`、`TakeInterval`、`DigestElapse`、`DefectateMess`、`GasPoss`、`GasVol`、`Urination` 相关字段和 `autoSelect` 开关等。普通日常食物与自定义食物默认允许自动选择；创造模式预设与药品构造时 `autoSelect = false`。`Consumable.bristolStoolScale` 是**只读 getter**，不是可配置状态：由 `estimateBristolStoolScale(nutrition)` 计算；`toJSON()` 仍输出计算结果以兼容旧读取方，但 `consumableFromJSON()` 必须忽略旧快照里的 `bristolStoolScale` 并重新计算。
- 饱腹折算：`Nutrition.saturationFactor()` 现在是 `kcal × 0.04`（原为 ×0.4，即每份食物饱腹直接除以 10）。`Consumable` 构造时据此设置 `saturation`；`consumableFromJSON()` 忽略旧快照里的 `saturation` 并按当前公式重新计算，避免旧自定义食物/在途食物继续带旧值。
- `estimateBristolStoolScale(nutrition)` 返回内部 ×100 的 100–700：`score = 4.2 + 0.65*tanh(water/300) + 0.45*tanh(fiber/5) + 0.0007*min(carb,300) - 0.12*max(0, fiber-(3+water/50+fat*0.25)) - 0.012*protein - 0.018*fat`，再 `round(clamp(score,1,7)*100)`。高水的软化、纤维在缺水/缺脂时结块的惩罚、脂肪/蛋白偏高偏硬都在这个函数里；碳水的排便体积主要仍由 `stoolMessFactor()` / `DefectateMess` 体现，维生素D 不进入此函数。`Consumable.digest()` 先取该基线的布里斯托与 `bristolWaterPercent()` 的含水率（1 型约 55%、4 型 75%、7 型 92%），再保持原有维生素D 过量分支（`DefaultManureFactor >= 1`：mess×1.5、fluidP+20、bristol+130；否则 mess×0.5、fluidP−20 下限 40、bristol−300 下限 100）。
- 维生素D过量检测使用世界设置 `vitaminDExcessThreshold`（schema `world.vitaminDExcessThreshold`，默认 1250μg，最小 1）：`getVitaminDExcessRatio() = clamp((nutrition.vitaminD − threshold)/threshold, 0, 90)`；超过阈值才开始过量，比例以阈值为分母。`oneDayNutrition.vitaminD` 只负责每日结算，不再当过量阈值；旧快照缺失该设置时默认 1250。鱼肝油每份维生素D 为 1μg。
- `catalog.ts` 的 `createConsumablesForWorld(world, name, count)` 统一解析内置/自定义名称并返回新实例；`eat`、创造模式的添加、`preview_stool` 都走这里。不要再在调用方只调用 `createPreset()`，否则自定义食物不可用。
- `take()` 处理一口的进度、营养与饱腹度；`digest()` 在一口消化完时产生固体 token（可能产生气体 token）并增加尿量。两者共用 `tick`/`prevTick`，不要随意拆分。
- `GlycerinSuppository`、`Lactulose`、`Montmorillonite` 是 `Consumable` 的子类，覆盖 `digest()` 并通过 `kind` 区分；新增子类时必须同时更新 `consumableFromJSON()`、`ConsumableJSON` 和测试。
- `StoolToken` 的核心字段：`mess`（固体 g）、`vol`（气体 mL）、`isGas`、`fluidP`、`bristolStoolScale`（内部放大 100 倍，例如 570 表示 5.70）、`skatole`、`elapsed`、`dehydrationResistance`。固体大肠内每 tick 按原公式降低 `fluidP`，同时用 `bristolStoolScaleFromWaterPercent()`（`bristolWaterPercent()` 的分段逆映射，55%↔100、75%↔400、92%↔700）的**前后差值**降低 `bristolStoolScale` 并夹在 100–700；这样等级随失水逐渐变硬，又与消化/维生素D/药品产生的初始等级连续衔接（保留初始偏差，不重新绝对映射）。气体不脱水也不改等级；气体和固体不能直接 `merge()`。
- 失水抗性同时受个体化排便系数影响：`getStoolDehydrationResistance() = min(1000, 10000/max(1, antiBowelSyndrome)) × clamp(DefaultManureFactor, 0.01, 100)`，所以默认系数 1 不变；系数越低失水越快（0.5→2 倍、0.01→100 倍），越高越慢（2→0.5 倍、100→0.01 倍）。`_enterocinesia()` 每 tick 把当前抗性同步到所有固体 token 后再 `tick()`，因此运行中修改系数/抗肠易激会立即作用于已有固体。
- 布里斯托等级用 `describeBristolStoolScale(scale)` / `bristolStoolGrade(scale)` 转成 1–7 类型和简短质地说明（非整百值如 570 显示“接近 6 型”）；`formatDuration(seconds)` 把 tick 数格式化为“1小时50秒”这类自然中文时长。`Body.emit` 的事件文本、`stoolNarrationPrompt()` 和离开厕所汇总都要带上这些可读信息，不要只给等级数字或 `N tick`。
- 大肠整理的目标质量由布里斯托决定：`Body.getStoolTokenSplitMess(bristol)` 返回 `1000 * (20/1000)^((bristol/100 - 1)/6)`（按 1–7 级几何递减：`100→1000g`、`200→521g`、`300→271.4g`、`400→141.4g`、`500→73.7g`、`600→38.4g`、`700→20g`）。`_largeIntestineTrim()` 不是只拆分：先按 `bristolStoolGrade` 把同级的固体 token 聚合，再将合并后的总量按目标质量重新切块（余量保留为最后一块，受 `MaxStoolTokensPerSplit` 限制，总质量不变）；气体仍移到末尾并合并。
- `StoolToken.defecateTicks()`：气体为 `ceil(vol / 200)`；固体为 `Math.ceil(estimateDefecationTicks(mess, bristolStoolScale))`。`estimateDefecationTicks(x, y, a=0.5, k=0.2, lam=50)` 是当前给定的预计用时模型：`u=clamp((x-450)/50,0,1)`、`v=clamp((y-100)/600,0,1)`、`z=250+6950*(1-v^a)*exp(-k*u)+lam*v*(u-1)`，再除以 `(700-9*y)/(-200)`；`x` 是质量（g），`y` 是内部 ×100 的布里斯托标度（100–700，例如 `f(450,100)=7200`、`f(500,700)=250/28≈8.93`、`f(450,400)≈155.90`），不是 1–7 级。不要再使用旧的每克倍率或无除数版本。

### Toilet

- `health` 表示堵塞程度/健康值（到 0 通常意味着堵塞并上锁）；`locked` 可手动锁定，`CanFlush` 可停水；`stock` 存尿液或粪便，`overflow` 记录溢出的内容。
- `MaxStockStool` 按两类分别检查：固体按 `mess`（g）、尿液按 mL；**气体 token 不计入厕所容量**，仅保留在 `stock` 中用于臭味与冲水展示。`Toilet.storedItemCount()` 和 `BodySummary.toilet.stockCount` 只数固体/尿液条目，气体另有 `gasCount`；不要因气体体积触发 overflow 或按它计算堵塞健康损失。
- 冲水可能成功、因停水失败、或堵塞；`flush()` 返回 `FlushResult | null`。锁定/停水/堵塞均由独立逻辑处理，不要只看 `locked`。
- `eventSink` 把马桶事件写到所属 Body 的 timeline。持久化和恢复时不要丢 `eventSink`（见 `Body.attachToilet`）。

### TimelineEvent

每条事件含 `id`、`tick`、`kind`、`text`、`data`、`llmPrompt`、`llmText`、`llmError`。

- `tick` 是绝对 tick；`day` 为 `floor(tick / 86400) + 1`，`timestamp` 生成"第N天 HH:MM:SS"。
- `llmPending` 的判定是 `llmPrompt !== null && llmText === null && llmError === null`，不要用文本是否为空判断。
- `Timeline` 有 `maxEvents` 上限，超出后从头丢弃并累计 `dropped`；`setMaxEvents()` 会立即裁剪。

## 5. tick 流程（不能随意换序）

`World.tick(n)` 每轮先 `elapsed += 1`，然后对每个 Body 调用 `Body.tick()`。`Body.tick()` 的顺序是：

1. `dayTick += 1`；到 `DAY_TICKS` 调用 `DayReset()`：扣减 `oneDayNutrition`（不低于 0）、`day += 1`、`dayTick = 0`，并记录 `day` 事件。
2. `_recoverIntestineDefense()`：按 `DefenseRecoverDays` 恢复肠防御。
3. `_decaySaturation()`：按 `HungerFactor` 与衰减标定参数降低饱和度。
4. `_autoSelectFood()`：按饥饿/正餐阈值设置或完成 `autoEatTarget`，从已开启自动选择的消耗物中随机补足到目标饱腹度。详见第 5.1 节。
5. `_tickHydration()`：06:00–22:00 的四个 4 小时窗口各定时补一份「白开水」，受总开关和白开水自身自动选择开关控制。详见第 5.1 节。
6. `_tickConsume()`：只处理 `diningTable` 队首；按 `TakeInterval` 吃一口，把克隆推入 `stomach`，吃完则出队并记录 `eat` 事件。
7. `_tickDigest()`：只处理 `stomach` 队首；`digest()` 完成时出队并把 token 放入大肠（通常使用 `unshift`）。
8. `_enterocinesia()`：大肠内每个 StoolToken 各 `tick()` 一次。
9. `_largeIntestineTrim()`：按布里斯托等级**整合**固体（同级合并后按目标质量切块，既合并小碎片也拆分大块）、把气体移到后面并合并，达到 `MinGasRelief` 可能自动排气。
10. `_checkManure()`：处理"在厕所内排便/排尿/离开"或"肠外失禁/如厕反射"；离开厕所或失禁时追加相应时间并重排事件时间。
11. 若 `toilet !== null`，最后 `toilet.tick()` 更新马桶臭味等。

相关事实：

- 自动入厕要求触发相应反射、`autoGotoToilet` 为真且厕所可用（存在且未锁定）。进入/离开厕所都记录 `kind: 'toilet'` 的事件；入厕事件 `data.phase = 'enter'`，离厕事件 `data.phase = 'leave'`。
- 如厕本身仍在瞬间完成，但离厕时 `_applyToiletVisitTiming()` 会按 `constants.ts` 的常量重写本次访问的事件 `tick`，再调用 `world.advanceClockSilently()` 让 `elapsed` 和所有身体时钟（`day`/`dayTick`）一起跳到新时刻；跳过的时间不执行消化、饥饿等普通 tick 副作用，但每跨过一个午夜会调用 `DayReset()` 做营养结算并记录 `day` 事件，随后按 `tick` 稳定排序时间线（使 `day` 事件落在本次访问内正确的时刻）。时间预算：进入厕所到首次排泄（`defecate`/`flatulence`/`urinate`/`overflow`）前加 60；此后每个 `defecate`/`flatulence` 事件按它的 `data.defecateTicks` 推迟后续事件；每个 `flush` 事件前加 120、后加 30；`leave` 时刻包含以上全部。没有 `flush` 事件（如关闭自动冲水）时不加冲水的 120/30。失禁的 600 tick 跳表同样触发跨日结算。
- 上次排便：`Body.lastDefecationTick` 保存最近一次固体排便事件（含失禁）的绝对事件 tick，随快照持久化；旧快照缺失时从当前时间线最后一个 `defecate` 事件回填。`emit()` 记录固体排便时更新，如厕访问则在 `_applyToiletVisitTiming()` 重排后写成最终事件 tick。`getTicksSinceLastDefecation()` 返回当前绝对 tick 减该值（无记录为 `null`）。`EAgentstatus()`、`buildRoleStateReport()` 和 WebUI 实时状态显示“距上次排便”；排便反射触发的“前往厕所”事件、大便/尿失禁顶层 `incontinence` 事件的文本和 `data.sinceLastDefecationTicks` 也带当时距上次排便的时长（无记录时“尚无排便记录”）。叙事侧：`toiletVisitPrompt()`（离开厕所）显式加“截至离开厕所时，距上次排便：…”，`genericPrompt()` 对缺少该字样的旧“前往厕所（排便反射）”事件按历史 `defecate` 事件补算，大便/尿失禁的专用提示模板也必须接收并输出 `sinceLastDefecationText`；测试要守住这三条路径。
- `incontinent()`（大便）和 `incontinentUrine()`（尿）在记录完本次失禁事件及其 token 事件后，各调用一次 `world.advanceClockSilently(INCONTINENCE_TIME_TICKS)`（600 tick）；每次失禁只加一次 600，不按 token 重复。`deflate(incontinent)` 目前没有自动调用方，不追加时间。
- `autoFlushToilet`（设置 `body.autoFlushToilet`，默认 `true`）开启时，`_checkManure()` 在角色决定离开厕所、记录 `leave` 之前调用 `_autoFlushToilet()`：有内容就 `toilet.flush(true)`，成功事件带 `data.auto = true`；停水或被锁定则记录 `kind: 'flush'` 的失败事件（`data.failed = true`、`data.reason`、`data.auto = true`）并保留内容，然后照常离开。马桶为空时不产生空冲水。该字段需出现在 `BodyData`、`toJSON()`、`fromJSON()` 与设置 schema 中；旧快照缺失时按 `true` 处理。
- 在厕所内达到反射阈值会排便/排尿，直到两者都不再需要才离开；在厕所外先检查失禁阈值，再检查自动如厕反射。
- `Duplication` 在多个环节（消化产 stool、产气、尿量等）生效；不要只在一处应用。`vitaminD` 过量会改变便量/含水率/布里斯托等级；看 `Consumable.digest()` 和 `Body.getVitaminDExcessRatio()`。
- 部分副作用（产气、排便、失禁）会写时间线并改变马桶；这些是模拟的一部分，不只是展示。

## 5.1 自动选食与自定义消耗物

- **叙事措辞**：事件文本、`buildRoleStateReport()`、`EAgentstatus()`、`EPresetList()`、`TIMELINE_KIND_LABELS` 中，选食/补水/冲水一律用中性动作词（`选择「…」`、`进餐：…`、`冲水：…`、`冲水失败：…`、`选食`），不要再写“自动选择/自动冲水/自动进餐”，否则叙事模型会把角色行为理解成系统任务。`genericPrompt()` 展示 `autoEat` 类型时用“选食”，不直接暴露原始 kind。设置 schema 里的开关标签属于配置说明，可保留“自动”。
- 总开关是 `world.settings.autoEatEnabled`（设置 ID `world.autoEatEnabled`，默认 `true`）。关闭时 `_autoSelectFood()` 会把 `autoEatTarget` 清为 `null` 并直接返回；各消耗物的 `autoSelect` / `autoSelectPresets` 状态保留。重新开启后不会沿用旧目标，只在当前再次满足饥饿/正餐条件时触发。持久化 `WorldData.settings` 时别漏掉它，旧快照缺失时使用默认 `true`。
- 饥饿规则：`body.saturation < 20` 时开始一次自动进餐，保存 `autoEatTarget = 30`；之后每个 tick 检查，直到实际饱腹度 `>= 30` 才清空目标（不能在 20–29 之间因衰减反复触发）。
- 正餐规则：在游戏内 `dayTick` 恰为 `MEAL_TICKS`（07:30 / 12:30 / 18:30，即 27000 / 45000 / 66600）且当前 `saturation < 90` 时，将目标设为 90（即使不饿）。使用 `body.dayTick`，不是宿主现实时间。
- 触发后按剩余餐桌食物的预计饱腹增量（`_projectedSaturation()`）补货：预计值仍低于目标就随机选一个已开启自动选择的候选，克隆一份加入餐桌，并记录 `autoEat` 事件；一旦预计足够就等待正常 `_tickConsume` 完成，实际达到目标后清除 `autoEatTarget`。若没有候选或全部候选都没有饱腹增量，不补货，目标保持到下次有可用候选。
- 默认开启的是普通日常内置食物（17 种）；创造模式的极端预设（推荐一日膳食、超级碳水大炸弹、核能鱼肝油、轰炸大炸鸡、聚能大蛋白糕、白开水(大容量)、超级膳食纤维补剂）与开塞露、乳果糖、蒙脱石散默认关闭。开关可逐个切换（含自定义食物），通过 `setConsumableAutoSelect()` / `set_auto_select` 操作完成。
- 饱腹衰减与自动选食目标仍按 `Body.saturation` 的 20/30/90 阈值工作；每份食物的饱腹已整体除以 10，因此同样目标会需要更多份，进餐次数随之增加。
- 自定义消耗物由 `saveCustomConsumable()` / `deleteCustomConsumable()`（操作 `save_custom_consumable` / `delete_custom_consumable`）管理。输入含 `displayName`、`nutrition`（6 项）、可选 `defaultSlice`/`takeInterval`/`digestElapse`/`gasPoss`/`gasVol`/`urineRatio`/`autoSelect`，编辑时用 `originalName`；**没有 `bristol` 配置项**（旧客户端传入也会被忽略）。内置预设工厂的 `bristolStoolScale` 覆盖也已移除。名称与内置预设同用唯一命名空间，修改不会影响已经进入餐桌或消化道的克隆。
- `getPresetSummaries(world)` 已合并内置与自定义条目，并带 `source: 'builtin' | 'custom'` 与有效的 `autoSelect`，供 UI 展示。`EPresetList(world)` 同样包含自定义条目。
- 新事件 kind `autoEat` 已在 `TIMELINE_KIND_LABELS` 中注册。不要因自动选食改变 `autoSelect` 以外的原有消化/进食规则或 `Body.tick()` 的既有顺序。
- 定时补水（`_tickHydration()`）：常量 `AUTO_DRINK_START_TICK=6:00`、`AUTO_DRINK_END_TICK=22:00`、`AUTO_DRINK_INTERVAL_TICKS=4h`、`AUTO_DRINK_SLOTS=4`。每个窗口第一次运行时，若 `world.settings.autoEatEnabled` 且 `world.autoSelectPresets.has('白开水')`，用 `world.rng.random()` 在该窗口当前 tick 到窗口末尾之间抽一个目标 `dayTick`；到达后向 `diningTable` 加入一份「白开水」（500mL）并记录 `autoEat` 事件（`data.reason='hydration'`、`name='白开水'`、`source='builtin'`、`slot`、`scheduledTick`）。`Body.waterPlan` 的 `null`=未计划、数字=目标 `dayTick`、`-1`=本槽已处理；计划按 `waterPlanDay` 归属当天并随快照持久化。窗口开始时任一开关关闭就不抽计划；若关闭时目标时刻已过则该槽记为已处理跳过，重新开启后不追溯补喝。`DayReset()` 清空计划。补水计划独立于饥饿/正餐的 `autoEatTarget`，不会修改它。

## 6. 时间线与惰性叙事

### 事件记录

任何业务代码都用 `body.recordEvent(kind, text, data)`（其内部调用 `world.recordEvent`）。`kind` 是给代码和 UI 分组用的稳定标识；`text` 是给人和旧版 user 提示词看的可读记录；`data` 应保留可重建提示词/供 UI 使用的结构化信息。新事件 kind 要：

- 在 `status.ts` 的 `TIMELINE_KIND_LABELS` 中补中文标签（否则 UI 会退回显示原 kind）；
- 如果它需要专用叙事模板，更新 `narration.ts` / `prompts.ts`；
- 考虑 `World` 重置和 `fromJSON` 后的状态是否仍然自洽；
- 添加至少一个测试。

### 叙事请求状态机

1. 事件创建时 `llmPrompt/llmText/llmError` 全是 `null`，不会调用模型。
2. 宿主显式调用 `world.requestNarrationForEvent(bodyId, eventId)`。该函数验证身体和事件，拒绝已有 pending 的事件；用**请求当下**的 body 名字、描述和 `world.settings.narrationSystemPrompt` 计算 system，用 `buildNarrationUserPrompt()` 计算 user prompt，把事件置为 pending 并把 `NarrationRequest` 推入私有队列。
3. 宿主调用 `takeNarrationRequests()` 取走队列（取走即清空）。core 不负责调用 LLM、重试、并发控制或超时。
4. 宿主成功后调用 `world.completeNarration(bodyId, eventId, text)`：写入 `event.llmText`，清空 `llmError`，更新 `body.lastMessage`。失败时调用 `world.failNarration(bodyId, eventId, error)`。
5. 生成中再次请求同一事件会被拒绝。对已有文本的事件再次请求会清空旧文本/错误并重新变为 pending。
6. `world.failAllPendingNarrations(reason)` 用于重置/清空当前队列；`world.failInterruptedNarrations()` 在 `fromJSON` 后把遗留 pending 标为中断错误。`reset()` 会清空队列并把 `nextEventId` 保留下来，避免旧请求误配对新事件。

### 提示词构造

- `prompts.ts` 中 `DEFAULT_NARRATION_SYSTEM_PROMPT` 是默认 system，占位符只有 `{{name}}` 和 `{{description}}`；`renderNarrationSystemPrompt()` 做简单替换。
- `urinate`、`flatulence`、`defecate`、`incontinence` 有专用 user prompt 构造器；其他事件通常走 `genericPrompt`。
- 对 `toilet` 的离开事件，`narration.ts` 会向前找到同一趟如厕的 `enter`（依据 `data.phase` 或文本前缀"前往厕所"），把从进入直到离开的全部事件按时间顺序灌入同一段提示词。不能退化成只给离开事件本身。
- user prompt 是内部构造的，不是设置项；只有 system 可在设置中编辑。默认 system 已明确把体积、浓度、百分比等标记为模拟内部数据，要求用自然语言表达程度，不要逐项报数。
- 叙事不要放进 `Body.tick()` 或 `_checkManure()` 的自动路径。新增"要求生成"的入口时，要经过 `requestNarrationForEvent`，而不是直接改事件或调用宿主模型。

## 7. 设置、摘要与创造模式

### 设置

- `SETTINGS_GROUPS` 是设置项的单一元数据源（5 组：`world`、`nutrition`、`body`、`toilet`、`narration`）。字段 ID 形如 `world.tps`、`body.UrinaryBladderReflact`、`toilet.locked`、`world.narrationSystemPrompt`。
- `applySettingsPatch(world, bodyId, patch)` 先校验所有键和值，**任何一项有错就整体拒绝**；全部通过后才写入。未知键也是错误。数值检查有限性、整数、min/max，字符串检查长度。新设置项必须同时在 `WorldSettings`/`Body`/`Toilet` 的真实属性与 schema 中都有落点。
- 应用补丁后会把 `world.settings.TimelineMaxEvents` 同步到所有身体的 timeline（会立即裁剪）。如果新设置影响其他对象，需要在这里或在宿主层明确同步。
- `getSettingsValues()` 返回扁平 `id -> value` 映射；页面和 API 依赖它。`wide`/`advanced`/`unit` 等是显示提示，不改变校验语义。
- 叙事模型选择、页面标题等属于 DSH 适配器自己的 `adapterSchema/adapterValues`，不要混进 core 的 `SETTINGS_GROUPS`。

### 摘要

- `getBodySummary(world, bodyId)` 是只读展示模型：身体指标、餐桌/胃/大肠队列（含 `key`）、厕所摘要、时间线计数等。UI 用它渲染，不要为 UI 直接读取私有实现细节。
- 队列项的 `key` 是稳定的内容元组（由 `summary.ts` 中 `diningTableItemKey`/`stomachItemKey`/`largeIntestineTokenKey` 计算，不是下标）。创造模式删除时会用 key 验证"读到的还是同一项"，避免队列变化后误删。改 key 计算方式会破坏前端防误删逻辑。
- `PresetSummary` 也由 `summary.ts` 生成；预设在 `presets.ts` 中注册后应自动出现在列表里，但测试中的预设数量等断言也要更新。
- `status.ts` 是给 Agent/文本命令的长文本渲染，`summary.ts` 是给 UI 的结构化数据；不要用一个的格式去改另一个。
- `toilet.overflow` 是无界历史数组，`EToiletstatus` 必须只输出汇总量（各类数量/总量 + 最近 3 项），不要遍历并调用 `EStoolTokenstatus` 展开每项细节；否则一次 `status` 工具输出可达数万字符，挤爆模型上下文。

### 创造模式

- `applyCreative(world, bodyId, request)` 绕过正常饮食/反射限制，但仍有参数校验；`ECreativeStatus()` 是文本状态。request 支持 `set` 指标、`add` 餐桌/胃预设、`addToken` 大肠 token、`remove`、`clear`；具体字段看 `creative.ts` 和测试。
- 可写指标映射：`saturation`、`bladderCapacity`（实际字段 `UrinaryBladderReflact`）、`antiBowelSyndrome`、`intestineDefense`（`IntestineDefense`）、`toiletHealth`（`toilet.health`），以及六项营养素 `carbohydrate`、`protein`、`fat`、`vitaminD`、`hydrogenoxide`、`fiber`（写入 `body.nutrition` 的同名字段，非负，上限 1e15）。WebUI 创造页、工具 schema 与 `ECreativeStatus()` 都要能读取/显示/修改这些值。**只有创造模式的 `addToken` 直接添加固体 StoolToken 时仍允许手填 `bristol`（1–7）**；食物/自定义食物上的布里斯托一律按营养计算。
- 删除/清空要带当前摘要里的 key 或校验预期内容；不要退化成仅按数组下标删除。

## 8. 默认人设、预设与新增数据

- 新世界/重置后的默认身体使用 `defaults.ts` 的 `DEFAULT_NAME`（"缄钥铃"）与 `DEFAULT_DESCRIPTION`。`createBody()`/`ensureBody()` 的缺省参数即这两个常量；不要自己再写 `'N'` 或空字符串作为默认值。
- 旧快照里只有 `name === 'N'` 且描述为空（旧默认）才会被 `upgradeLegacyDefaults()` 升级；自定义名字/描述一律保留。旧版默认叙事提示词也只在完全等于 `LEGACY_NARRATION_SYSTEM_PROMPT` 时升级。该函数是幂等的，当前由 DSH 适配器加载存档后调用；新适配器可按同样方式调用，但不要放进 `World.fromJSON()`。
- `PRESET_FACTORIES` 的键是**显示名**，`createPreset(name, count, settings)` 每次返回新实例；`ConsumableRegistry` 保存的是模板，`cloneAll()` 才把模板副本放上餐桌。不要把同一可变对象同时放进注册表与身体。
- 新增/修改预设数值时先确认 `previewStool()` 只做无随机、无维 D 修正的简化预览；真实消化路径在 `Consumable.digest()`。
- 新增药类子类时不要忘记 `kind`、`toJSON()`、`consumableFromJSON()`；旧存档可能没有新字段，反序列化要提供安全默认值。

## 9. 快照与兼容性

- `World.toJSON()` 生成 `WorldData`：`version`、`settings`、`bodies`、`registry`、`rngState`、`elapsed`、`nextEventId`、`autoSelectPresets`、`customConsumables`。`World.fromJSON()` 重建同样的世界与 RNG 状态，应能继续产生相同轨迹；缺少新字段的旧快照会得到默认自动选择集合与空自定义目录。
- 当前 `SNAPSHOT_VERSION = 1`。修改持久字段时按顺序处理：类型/默认值 → `toJSON` → `fromJSON` → 构造/克隆/辅助函数 → 测试（包含旧快照缺失字段）。若做不兼容变更，需同时设计版本升级并更新版本检查；不要在 `fromJSON` 里悄悄改变普通往返数据。
- `Body.fromJSON()` 会恢复队列、厕所 `eventSink`、时间线、设置数值；`Toilet.fromJSON()` 恢复 stock/overflow 及可空数组；`Timeline.fromJSON()` 恢复 dropped 与 maxEvents。新增字段如果漏了任一处，快照测试或长期运行会出问题。
- `Rng` 只需提供 `random()`；测试可注入固定 RNG。`SeededRng` 的状态参与快照，新增随机消耗点会改变回放，需有意识地更新测试预期。
- 当前本仓库中会调用 core 的地方：DSH 适配器负责 `loadOrCreateToken`、`world.json` 的读写和每 5 秒保存、tick 定时器、叙事模型调用、设置页路由；这些不要挪进 core。

## 10. 公开操作入口

`runOperation(world, bodyId, operation, params)` 是给适配器的统一入口，操作名以 `OPERATION_NAMES` 为准：

`status`、`timeline`、`presets`、`registry`、`toilet`、`toilet_available`、`flush`、`unblock`、`eat`、`append_registry`、`preview_stool`、`world_settings`、`ticker`、`creative`、`save_custom_consumable`、`delete_custom_consumable`、`set_auto_select`。

- `runOperation` 会把业务异常转换成 `{ ok: false, text }`，调用方不需要靠 try/catch 判断常见失败；成功返回 `{ ok: true, text, data? }`。
- `commands.ts` 里的 `E...`/`EatPreset` 是具体操作文本；`operations.ts` 是这些操作的分派和参数归一化。新增操作时同步更新 `OPERATION_NAMES`、`runOperation` 的 switch、必要的命令文本和适配器工具枚举/文档；否则 DSH 工具不会暴露它。
- `World.requestNarrationForEvent` 目前是核心 API，不是 `OPERATION_NAMES` 里的操作；DSH 设置服务用单独的 `narrate` action 调用它。不要误以为已有工具枚举包含它。
- `runOperation` 和 `applyCreative` 不负责调用 `world.tick()`，也不负责保存；这些由宿主编排。

## 11. 构建与测试

以下命令都从仓库根目录执行（`D:\SuperManure`）：

```bash
# 完整构建：core -> settings-server -> DSH 插件 -> OpenCode 插件
node scripts/build.mjs

# 完整构建并跑全部测试
node scripts/test.mjs
```

单独检查 core 时：

```bash
node node_modules/typescript/bin/tsc -p packages/core/tsconfig.json
node --test packages/core/dist/test/*.test.js
```

如果使用 pnpm，`pnpm run build:core`、`pnpm test` 等价于对应的根脚本。当前仓库在 Windows 上验证。

测试在编译后的 `packages/core/dist/test/*.test.js` 中运行；当前 `core.test.ts` 覆盖营养素/消化标定、StoolToken 合并、厕所堵塞与溢出、每日结算、反射与失禁、时间线裁剪、惰性叙事、快照确定性、设置校验、摘要、创造模式、自定义消耗物、自动选食规则和操作入口。改动涉及数值或序列化时，至少跑完整个 `node scripts/test.mjs`，不要只看自己新增的单个断言。

## 12. 常见改动清单

### 新增设置项

1. 在对应状态对象（`WorldSettings` / `Body` / `Toilet`）加字段并给默认值。
2. 在 `schema.ts` 的 `SETTINGS_GROUPS` 加字段（正确 target/path/type/min/max）。
3. 如需持久化，更新快照类型、`toJSON()`、`fromJSON()`。
4. 如果影响其他对象，考虑在 `applySettingsPatch()` 或宿主层同步。
5. 更新设置测试和 README/本指南相关部分。

### 新增事件或叙事素材

1. 在真正发生动作的领域方法中调用 `body.recordEvent(kind, text, data)`，不要在展示层伪造事件。
2. 更新 `TIMELINE_KIND_LABELS`，必要时更新 `status.ts` 的事件展示。
3. 在 `narration.ts` 增加数据提取/专用提示词，在 `prompts.ts` 增加对应模板；保留 `genericPrompt` 作为未知事件兜底。
4. 测试原事件未被误改、请求后 prompt 正确、离开厕所汇总不被破坏。

### 修改默认人设或提示词

- 人设改 `defaults.ts`；旧默认兼容检查也在这里，别破坏 `upgradeLegacyDefaults()` 的"只升级未改动旧默认"语义。
- 默认 system 改 `prompts.ts` 的 `DEFAULT_NARRATION_SYSTEM_PROMPT`；如果要让旧版默认自动升级，需要保留旧常量并在升级函数里比较。user 提示词模板改 `narration.ts`/`prompts.ts` 的构造器。

### 修改自定义消耗物或自动选食

1. 字段校验与模板构造在 `catalog.ts`；改输入字段时同步 WebUI 表单、DSH/OpenCode 工具 schema 和 README。
2. 阈值/餐次常量在 `constants.ts`；改它们会改变模拟行为，更新 `core.test.ts` 中的饥饿/正餐测试。
3. 自动选择发生在新事件 `autoEat`；维护好 `Body._autoSelectFood()`、`autoEatTarget` 的持久化和 `buildRoleStateReport()` 的展示。
4. `getPresetSummaries()` 的 `source`/`autoSelect` 字段被 WebUI 使用，不要只改内置或自定义其中一边。

### 改动前最后检查

- 是否把宿主逻辑误放进了 core？
- 是否改了 `Body.tick()` 的顺序、RNG 消耗或数值公式从而影响标定？
- 新字段是否在 `toJSON()`、`fromJSON()`、clone 和测试里出现？
- `node scripts/test.mjs` 是否完整通过？工作区是否有意外改动？
