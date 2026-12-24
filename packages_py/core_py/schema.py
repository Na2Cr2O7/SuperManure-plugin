"""Settings schema, validation and atomic patch application (mirrors ``schema.ts``)."""

from __future__ import annotations

from dataclasses import dataclass, field as dataclass_field
from typing import TYPE_CHECKING, Any, Mapping

from .util import get_by_path, is_finite_number, is_plain_object, set_by_path

if TYPE_CHECKING:  # pragma: no cover
    from .body import Body
    from .world import World

SettingsTarget = str  # 'world' | 'body' | 'toilet'
SettingsFieldType = str  # 'number' | 'boolean' | 'enum' | 'string'


def field(
    target: SettingsTarget,
    path: str,
    label: str,
    type_: SettingsFieldType,
    **extra: Any,
) -> dict[str, Any]:
    out: dict[str, Any] = {
        "id": f"{target}.{path}",
        "target": target,
        "path": path,
        "label": label,
        "type": type_,
    }
    out.update(extra)
    return out


def _number(
    target: SettingsTarget,
    path: str,
    label: str,
    **extra: Any,
) -> dict[str, Any]:
    return field(target, path, label, "number", **extra)


def _bool(
    target: SettingsTarget,
    path: str,
    label: str,
    **extra: Any,
) -> dict[str, Any]:
    return field(target, path, label, "boolean", **extra)


SETTINGS_GROUPS: list[dict[str, Any]] = [
    {
        "id": "world",
        "title": "世界与时间",
        "description": "全局运行参数。修改 TPS 会立即调整推进频率。",
        "fields": [
            _number("world", "tps", "每秒 tick 数（TPS）", min=1, max=3000, step=1, unit="tick/s"),
            _bool(
                "world",
                "autoEatEnabled",
                "自动选择食物（总开关）",
                description="关闭后不会因饥饿或三餐自动选择食物；每个消耗物自己的“允许自动选择”开关仍保留。",
            ),
            _number("world", "Duplication", "排出物倍率", min=0, max=1000, step=0.1),
            _number(
                "world",
                "MaxStoolTokensPerSplit",
                "单次拆分 token 上限",
                min=1,
                max=100000,
                step=1,
                integer=True,
            ),
            _number(
                "world",
                "TimelineMaxEvents",
                "时间线保留条数",
                min=0,
                max=100000,
                step=1,
                integer=True,
                description="0 表示不限制；超出后滚动丢弃最早事件。",
            ),
        ],
    },
    {
        "id": "nutrition",
        "title": "每日推荐营养",
        "description": "每日结算时从这里扣减。",
        "fields": [
            _number(
                "world", "oneDayNutrition.carbohydrate", "碳水化合物", min=0, step=1, unit="g"
            ),
            _number("world", "oneDayNutrition.protein", "蛋白质", min=0, step=1, unit="g"),
            _number("world", "oneDayNutrition.fat", "脂肪", min=0, step=1, unit="g"),
            _number("world", "oneDayNutrition.vitaminD", "维生素D", min=0, step=1, unit="μg"),
            _number(
                "world",
                "vitaminDExcessThreshold",
                "维生素D过量阈值",
                min=1,
                max=1_000_000_000,
                step=1,
                unit="μg",
                description=(
                    "累计维生素D超过此值后触发过量效应；默认 1250μg。"
                    "过量比例以该阈值为分母，最高按 90 倍计。"
                ),
            ),
            _number("world", "oneDayNutrition.hydrogenoxide", "水", min=0, step=10, unit="mL"),
            _number("world", "oneDayNutrition.fiber", "膳食纤维", min=0, step=1, unit="g"),
        ],
    },
    {
        "id": "body",
        "title": "身体与反射阈值",
        "fields": [
            field("body", "name", "名字", "string", minLength=1, maxLength=80),
            field("body", "description", "人设描述", "string", maxLength=500),
            _number("body", "UrinaryBladderReflact", "尿意阈值", min=1, step=10, unit="mL"),
            _number("body", "IncontinenceUrinary", "尿失禁阈值", min=1, step=10, unit="mL"),
            _number("body", "DefecationReflact", "便意阈值", min=1, step=10, unit="g"),
            _number("body", "IncontinenceDefecation", "大便失禁阈值", min=1, step=10, unit="g"),
            _bool("body", "autoGotoToilet", "自动前往厕所"),
            _bool(
                "body",
                "autoFlushToilet",
                "离开厕所后自动冲水",
                description="开启后，角色每次结束如厕（离开厕所）会自动冲水一次；停水、堵塞或锁定时会失败并记录原因。关闭后只能手动冲水。",
            ),
            _number("body", "MinGasRelief", "自动排气阈值", min=0, step=10, unit="mL"),
            _number("body", "DefualtTrimTime", "大肠整理间隔", min=1, step=100, unit="tick"),
            _number(
                "body",
                "DefaultManureFactor",
                "个体化排便系数",
                min=0,
                max=1000,
                step=0.05,
                description=(
                    "低于 1 时粪便更少、更硬，大肠失水也会更快（最低按 0.01 计，最多约 100 倍）；"
                    "高于 1 时失水更慢（最高按 100 计，约 0.01 倍）。"
                ),
            ),
            _number("body", "HungerFactor", "饥饿速度", min=0, max=100, step=0.1),
            _number(
                "body",
                "DefenseRecoverDays",
                "肠防御恢复周期",
                min=0,
                max=10000,
                step=1,
                integer=True,
                unit="天",
            ),
            _number(
                "body",
                "ExSaturationDecayRefFactor",
                "衰减标定参照饥饿速度",
                min=0.0001,
                step=0.1,
                advanced=True,
            ),
            _number(
                "body",
                "ExSaturationDecayRefTicks",
                "衰减标定持续 tick",
                min=1,
                step=60,
                integer=True,
                advanced=True,
            ),
            _number(
                "body",
                "ExSaturationDecayRefFrom",
                "衰减标定起始饱和度",
                min=0.0001,
                step=1,
                advanced=True,
            ),
            _number(
                "body",
                "ExSaturationDecayRefTo",
                "衰减标定结束饱和度",
                min=0.0001,
                step=1,
                advanced=True,
            ),
        ],
    },
    {
        "id": "toilet",
        "title": "厕所",
        "fields": [
            _number(
                "toilet",
                "MaxStockStool",
                "容量基准",
                min=0,
                step=100,
                unit="g / mL",
                description="固体按 g、尿液按 mL 分别检查容量；气体不计入厕所容量，只影响臭味与冲水展示。",
            ),
            _bool("toilet", "CanFlush", "水阀可用（允许冲水）"),
            _bool(
                "toilet",
                "locked",
                "锁定厕所（拒绝冲水）",
                description="手动上锁或解锁。健康值归零时会自动上锁；解除锁定不会自动恢复健康值，堵塞后建议使用“疏通厕所”。",
            ),
            _number("toilet", "DefaultCloggedFactor", "堵塞倍率", min=0, max=1000, step=0.1),
            _number("toilet", "StinkSkatoleCeiling", "马桶内粪臭素上限", min=0, step=10, advanced=True),
            _number(
                "toilet",
                "StinkGrowthRate",
                "粪臭素增长速率",
                min=0,
                max=1,
                step=0.0001,
                advanced=True,
            ),
            _number("toilet", "StinkMax", "臭味强度上限", min=1, step=1, advanced=True),
            _number("toilet", "StinkRefOdor", "参考臭味负载", min=1, step=100, advanced=True),
            _number(
                "toilet",
                "StinkProductionRate",
                "臭味产生速率",
                min=0,
                max=1,
                step=0.00001,
                advanced=True,
            ),
            _number("toilet", "StinkLoadCap", "臭味负载封顶", min=0, step=0.1, advanced=True),
            _number(
                "toilet",
                "StinkDissipateRate",
                "臭味消散速率",
                min=0,
                max=1,
                step=0.00001,
                advanced=True,
            ),
            _number("toilet", "StinkUrineSkatole", "尿液等效粪臭素", min=0, step=1, advanced=True),
        ],
    },
    {
        "id": "narration",
        "title": "叙事文本",
        "description": "惰性生成：不会自动为事件写叙事，只有在时间线中点击“生成叙事”时才调用模型。这里编辑的是 system 提示词（user 提示词由事件数据自动构造）；支持 {{name}} 与 {{description}} 占位符。DSH 适配器可在下方“叙事模型”中选择模型，默认跟随 DSH 默认模型。",
        "fields": [
            field(
                "world",
                "narrationSystemPrompt",
                "叙事系统提示词（system）",
                "string",
                maxLength=20000,
                wide=True,
                description="支持占位符 {{name}} 和 {{description}}。修改只影响之后请求的叙事生成，不会改写已有时间线文本。",
            ),
        ],
    },
]


def all_settings_fields() -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for group in SETTINGS_GROUPS:
        out.extend(group["fields"])
    return out


def _target_object(
    world: "World",
    body: "Body | None",
    item: Mapping[str, Any],
) -> Any:
    target = item["target"]
    if target == "world":
        return world.settings
    if target == "body":
        return body
    if body is None or body.toilet is None:
        raise ValueError(f"设置项 {item['id']} 需要厕所，但当前身体没有厕所")
    return body.toilet


def get_settings_values(
    world: "World",
    body_id: str = "default",
) -> dict[str, Any]:
    body = world.bodies.get(body_id)
    values: dict[str, Any] = {}
    for item in all_settings_fields():
        if body is None and item["target"] != "world":
            values[item["id"]] = None
            continue
        try:
            target = _target_object(world, body, item)
            value = get_by_path(target, item["path"])
            values[item["id"]] = None if value is None else value
        except Exception:
            values[item["id"]] = None
    return values


@dataclass
class SettingsValidationError:
    field: str
    message: str

    def to_dict(self) -> dict[str, str]:
        return {"field": self.field, "message": self.message}


def _validate_field(item: Mapping[str, Any], value: Any) -> str | None:
    kind = item["type"]
    if kind == "number":
        if not is_finite_number(value):
            return "必须是有限数字"
        if item.get("integer") and not float(value).is_integer():
            return "必须是整数"
        if item.get("min") is not None and value < item["min"]:
            return f"不能小于 {item['min']}"
        if item.get("max") is not None and value > item["max"]:
            return f"不能大于 {item['max']}"
        return None
    if kind == "boolean":
        return None if isinstance(value, bool) else "必须是 true 或 false"
    if kind == "enum":
        if not isinstance(value, str):
            return "必须是枚举字符串"
        options = item.get("options") or []
        if any(option["value"] == value for option in options):
            return None
        return f"必须是以下之一：{' / '.join(option['value'] for option in options)}"
    if kind == "string":
        if not isinstance(value, str):
            return "必须是字符串"
        if item.get("minLength") is not None and len(value) < item["minLength"]:
            return f"长度不能小于 {item['minLength']}"
        if item.get("maxLength") is not None and len(value) > item["maxLength"]:
            return f"长度不能大于 {item['maxLength']}"
        return None
    return "未知字段类型"


@dataclass
class ApplySettingsResult:
    ok: bool
    applied: list[str] = dataclass_field(default_factory=list)
    errors: list[dict[str, str]] = dataclass_field(default_factory=list)
    values: dict[str, Any] = dataclass_field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return {
            "ok": self.ok,
            "applied": self.applied,
            "errors": list(self.errors),
            "values": self.values,
        }


def apply_settings_patch(
    world: "World",
    body_id: str,
    patch: Any,
) -> ApplySettingsResult:
    errors: list[dict[str, str]] = []
    by_id = {item["id"]: item for item in all_settings_fields()}
    if not is_plain_object(patch):
        return ApplySettingsResult(
            ok=False,
            applied=[],
            errors=[{"field": "*", "message": "patch 必须是对象"}],
            values=get_settings_values(world, body_id),
        )
    for key, value in patch.items():
        item = by_id.get(key)
        if item is None:
            errors.append({"field": key, "message": "未知设置项"})
            continue
        problem = _validate_field(item, value)
        if problem is not None:
            errors.append({"field": key, "message": problem})
    body = world.bodies.get(body_id)
    if body is None:
        errors.append({"field": "*", "message": f"身体不存在：{body_id}"})
    if errors:
        return ApplySettingsResult(
            ok=False,
            applied=[],
            errors=errors,
            values=get_settings_values(world, body_id),
        )

    applied: list[str] = []
    for key, value in patch.items():
        item = by_id[key]
        target = _target_object(world, body, item)
        set_by_path(target, item["path"], value)
        applied.append(key)
    for each_body in world.bodies.values():
        each_body.timeline.set_max_events(world.settings.TimelineMaxEvents)
    return ApplySettingsResult(
        ok=True,
        applied=applied,
        errors=[],
        values=get_settings_values(world, body_id),
    )


applySettingsPatch = apply_settings_patch
allSettingsFields = all_settings_fields
getSettingsValues = get_settings_values
