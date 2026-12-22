"""Creative mode: bypass normal rules with validation (mirrors ``creative.ts``)."""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from .catalog import create_consumables_for_world
from .constants import DAY_TICKS
from .stool import StoolToken
from .summary import (
    dining_table_item_key,
    get_body_summary,
    large_intestine_token_key,
    stomach_item_key,
)
from .util import fixed, is_finite_number, js_num, js_round

if TYPE_CHECKING:  # pragma: no cover
    from .body import Body
    from .world import World


@dataclass
class CreativeResult:
    ok: bool
    text: str
    data: Any = None

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {"ok": self.ok, "text": self.text}
        if self.data is not None:
            out["data"] = self.data
        return out


STAT_SPECS = (
    {"key": "saturation", "label": "饱和度", "min": 0, "max": 1_000_000_000, "digits": 1},
    {
        "key": "bladderCapacity",
        "label": "膀胱容量（尿意阈值）",
        "min": 1,
        "max": 1_000_000_000,
        "digits": 1,
    },
    {"key": "antiBowelSyndrome", "label": "抗肠易激", "min": 0, "max": 100, "digits": 1},
    {
        "key": "intestineDefense",
        "label": "肠防御",
        "min": 0,
        "max": 1_000_000_000,
        "digits": 2,
    },
    {"key": "toiletHealth", "label": "厕所健康", "min": 0, "max": 100, "digits": 1},
    {
        "key": "carbohydrate",
        "label": "碳水化合物",
        "min": 0,
        "max": 1_000_000_000_000_000,
        "digits": 1,
    },
    {
        "key": "protein",
        "label": "蛋白质",
        "min": 0,
        "max": 1_000_000_000_000_000,
        "digits": 1,
    },
    {
        "key": "fat",
        "label": "脂肪",
        "min": 0,
        "max": 1_000_000_000_000_000,
        "digits": 1,
    },
    {
        "key": "vitaminD",
        "label": "维生素D",
        "min": 0,
        "max": 1_000_000_000_000_000,
        "digits": 1,
    },
    {
        "key": "hydrogenoxide",
        "label": "水",
        "min": 0,
        "max": 1_000_000_000_000_000,
        "digits": 1,
    },
    {
        "key": "fiber",
        "label": "膳食纤维",
        "min": 0,
        "max": 1_000_000_000_000_000,
        "digits": 1,
    },
)

NUTRIENT_KEYS = (
    "carbohydrate",
    "protein",
    "fat",
    "vitaminD",
    "hydrogenoxide",
    "fiber",
)

STAT_UNITS = {
    "bladderCapacity": " mL",
    "toiletHealth": "/100",
    "carbohydrate": " g",
    "protein": " g",
    "fat": " g",
    "vitaminD": " μg",
    "hydrogenoxide": " mL",
    "fiber": " g",
}


def _message_of(error: BaseException) -> str:
    return str(error)


def _as_record(value: Any) -> dict[str, Any] | None:
    return value if isinstance(value, dict) else None


def _as_number(value: Any, label: str) -> float:
    if is_finite_number(value):
        return value
    if isinstance(value, str) and value.strip() != "":
        try:
            parsed = float(value)
        except ValueError:
            parsed = float("nan")
        if is_finite_number(parsed):
            return int(parsed) if parsed.is_integer() else parsed
    raise ValueError(f"{label} 必须是有限数字")


def _as_integer(value: Any, label: str, minimum: int, maximum: int) -> int:
    number = _as_number(value, label)
    if not float(number).is_integer() or number < minimum or number > maximum:
        raise ValueError(f"{label} 必须是 {minimum}–{maximum} 的整数")
    return int(number)


def _optional_number(
    record: dict[str, Any],
    key: str,
    label: str,
    fallback: float,
    minimum: float,
    maximum: float,
) -> float:
    if record.get(key) is None:
        return fallback
    number = _as_number(record.get(key), label)
    if number < minimum or number > maximum:
        raise ValueError(f"{label} 必须在 {minimum}–{maximum} 之间")
    return number


def _require_target(value: Any, allowed: tuple[str, ...]) -> str:
    if not isinstance(value, str) or value not in allowed:
        raise ValueError(f"target 必须是以下之一：{' / '.join(allowed)}")
    return value


def _format_number(value: float, digits: int = 1) -> str:
    return fixed(value, digits)


def _creative_status(world: "World", body: "Body") -> str:
    summary = get_body_summary(world, body.id)
    toilet = summary["toilet"]
    lines = [
        f"【创造模式】{body.name}",
        f"饱和度：{_format_number(summary['saturation'])}",
        f"膀胱容量（尿意阈值）：{_format_number(summary['urinaryBladderReflact'])} mL",
        f"抗肠易激：{_format_number(summary['antiBowelSyndrome'])}/100",
        f"肠防御：{_format_number(summary['intestineDefense'], 2)}",
        (
            f"营养素：碳水化合物 {_format_number(summary['nutrition']['carbohydrate'])}g，"
            f"蛋白质 {_format_number(summary['nutrition']['protein'])}g，"
            f"脂肪 {_format_number(summary['nutrition']['fat'])}g，"
            f"维生素D {_format_number(summary['nutrition']['vitaminD'])}μg，"
            f"水 {_format_number(summary['nutrition']['hydrogenoxide'])}mL，"
            f"膳食纤维 {_format_number(summary['nutrition']['fiber'])}g"
        ),
        (
            f"厕所健康：{_format_number(toilet['health'])}/100，"
            f"{'已锁定' if toilet['locked'] else '未锁定'}"
            if toilet is not None
            else "厕所健康：无厕所"
        ),
        f"餐桌（{len(summary['diningTable'])} 份）：",
    ]
    if not summary["diningTable"]:
        lines.append("  （空）")
    for index, item in enumerate(summary["diningTable"]):
        eaten = item["defaultSlice"] - item["slice"]
        active_text = "正在吃" if item["active"] else "排队中"
        tail = ""
        if item["active"] and item["nextBiteIn"] is not None:
            tail = f"，下一口约 {js_num(item['nextBiteIn'])} tick 后"
        lines.append(
            f"  [{index}] {item['displayName']}：已吃 {js_num(eaten)}/{js_num(item['defaultSlice'])} 口，"
            f"{active_text}{tail}"
        )
    lines.append(f"胃（{len(summary['stomach'])} 口待消化）：")
    if not summary["stomach"]:
        lines.append("  （空）")
    for index, item in enumerate(summary["stomach"]):
        state_text = "，消化中" if item["active"] else "，等待消化"
        lines.append(
            f"  [{index}] {item['displayName']}：第 {js_num(item['bite'])}/"
            f"{js_num(item['defaultSlice'])} 口，{_format_number(item['digestProgress'])}%"
            f"{state_text}"
        )
    lines.append(f"大肠（{len(summary['largeIntestine'])} 个 token）：")
    if not summary["largeIntestine"]:
        lines.append("  （空）")
    for index, token in enumerate(summary["largeIntestine"]):
        if token["isGas"]:
            lines.append(
                f"  [{index}] 气体：{_format_number(token['vol'])} mL，"
                f"粪臭素 {_format_number(token['skatole'])}"
            )
        else:
            lines.append(
                f"  [{index}] 固体：{_format_number(token['mess'])} g，"
                f"布里斯托 {_format_number(token['bristolStoolScale'] / 100, 2)} 级，"
                f"含水 {_format_number(token['fluidP'])}%，"
                f"粪臭素 {_format_number(token['skatole'])}"
            )
    return "\n".join(lines)


def e_creative_status(world: "World", body_id: str = "default") -> str:
    body = world.bodies.get(body_id)
    if body is None:
        raise ValueError(f"身体不存在：{body_id}")
    return _creative_status(world, body)


def apply_creative(world: "World", body_id: str, input_value: Any) -> CreativeResult:
    """Creative-mode edits bypass the normal simulation economy. Every request is
    validated first; a failed request leaves the world untouched."""
    try:
        body = world.bodies.get(body_id)
        if body is None:
            raise ValueError(f"身体不存在：{body_id}")
        request = _as_record(input_value)
        if request is None:
            raise ValueError("请求必须是对象")
        request_type = request.get("type") if isinstance(request.get("type"), str) else ""

        if request_type == "set":
            values = _as_record(request.get("values"))
            if values is None:
                raise ValueError("set 需要 values 对象")
            entries = list(values.items())
            if not entries:
                raise ValueError("至少提供一个要修改的数值")
            next_values: dict[str, Any] = {}
            for key, raw_value in entries:
                spec = next((item for item in STAT_SPECS if item["key"] == key), None)
                if spec is None:
                    raise ValueError(f"未知数值项：{key}")
                value = _as_number(raw_value, spec["label"])
                if value < spec["min"] or value > spec["max"]:
                    raise ValueError(f"{spec['label']} 必须在 {spec['min']}–{spec['max']} 之间")
                next_values[spec["key"]] = value
            if "toiletHealth" in next_values and body.toilet is None:
                raise ValueError("当前身体没有厕所，无法设置厕所健康")
            if "saturation" in next_values:
                body.saturation = next_values["saturation"]
            if "bladderCapacity" in next_values:
                body.UrinaryBladderReflact = next_values["bladderCapacity"]
            if "antiBowelSyndrome" in next_values:
                body.antiBowelSyndrome = next_values["antiBowelSyndrome"]
            if "intestineDefense" in next_values:
                body.IntestineDefense = next_values["intestineDefense"]
                # Start natural recovery from this edit instead of charging it for
                # all the time since the previous defense change.
                body.lastDefenseChangeTick = body.day * DAY_TICKS + body.dayTick
            if "toiletHealth" in next_values and body.toilet is not None:
                body.toilet.health = next_values["toiletHealth"]
            for key in NUTRIENT_KEYS:
                if key in next_values:
                    setattr(body.nutrition, key, next_values[key])
            parts: list[str] = []
            for spec in STAT_SPECS:
                if spec["key"] not in next_values:
                    continue
                suffix = STAT_UNITS.get(spec["key"], "")
                parts.append(
                    f"{spec['label']}={_format_number(next_values[spec['key']], spec['digits'])}"
                    f"{suffix}"
                )
            return CreativeResult(
                True,
                f"已修改身体数值：{'，'.join(parts)}。",
                {"applied": list(next_values.keys())},
            )

        if request_type == "add":
            target = _require_target(request.get("target"), ("diningTable", "stomach"))
            preset_raw = request.get("preset")
            if not isinstance(preset_raw, str) or preset_raw.strip() == "":
                raise ValueError("add 需要 preset")
            count = (
                1
                if "count" not in request
                else _as_integer(request["count"], "count", 1, 1000)
            )
            preset = preset_raw.strip()
            items = create_consumables_for_world(world, preset, count)
            if target == "diningTable":
                body.add_consumables_to_dining_table(items)
                return CreativeResult(
                    True,
                    f"已向餐桌加入 {count} 份「{preset}」。",
                    {"target": target, "count": count, "preset": preset},
                )
            for index, bite in enumerate(items):
                bite.slice = max(0, bite.DefaultSlice - 1 - index)
                body.stomach.push(bite)
            return CreativeResult(
                True,
                f"已向胃加入 {count} 口「{preset}」。",
                {"target": target, "count": count, "preset": preset},
            )

        if request_type == "addToken":
            if request.get("kind") == "solid":
                mass = _as_number(request.get("mass"), "质量")
                if mass <= 0 or mass > 1_000_000_000:
                    raise ValueError("质量必须大于 0")
                bristol = _optional_number(request, "bristol", "布里斯托等级", 4.2, 1, 7)
                fluid_p = _optional_number(request, "fluidP", "含水率", 70, 0, 100)
                skatole = _optional_number(request, "skatole", "粪臭素", 0, 0, 100)
                token = StoolToken(
                    isGas=False,
                    mess=mass,
                    vol=0,
                    bristolStoolScale=js_round(bristol * 100),
                    fluidP=fluid_p,
                    skatole=skatole,
                    dehydrationResistance=100,
                )
                body.largeIntestine.unshift(token)
                return CreativeResult(
                    True,
                    f"已向大肠加入固体 token：{_format_number(mass)} g，"
                    f"布里斯托 {_format_number(bristol, 2)} 级，"
                    f"含水 {_format_number(fluid_p)}%，"
                    f"粪臭素 {_format_number(skatole)}。",
                    {"kind": "solid"},
                )
            if request.get("kind") == "gas":
                volume = _as_number(request.get("volume"), "体积")
                if volume <= 0 or volume > 1_000_000_000:
                    raise ValueError("体积必须大于 0")
                skatole = _optional_number(request, "skatole", "粪臭素", 0, 0, 100)
                token = StoolToken(
                    isGas=True,
                    mess=0,
                    vol=volume,
                    skatole=skatole,
                    fluidP=70,
                    bristolStoolScale=420,
                    dehydrationResistance=100,
                )
                body.largeIntestine.unshift(token)
                return CreativeResult(
                    True,
                    f"已向大肠加入气体 token：{_format_number(volume)} mL，"
                    f"粪臭素 {_format_number(skatole)}。",
                    {"kind": "gas"},
                )
            raise ValueError("addToken 的 kind 必须是 solid 或 gas")

        if request_type in ("remove", "clear"):
            target = _require_target(
                request.get("target"), ("diningTable", "stomach", "largeIntestine")
            )
            if request_type == "clear":
                if target == "diningTable":
                    count = len(body.diningTable)
                    body.diningTable.clear()
                elif target == "stomach":
                    count = len(body.stomach)
                    body.stomach.clear()
                else:
                    count = len(body.largeIntestine)
                    body.largeIntestine.clear()
                labels = {"diningTable": "餐桌", "stomach": "胃", "largeIntestine": "大肠"}
                return CreativeResult(
                    True,
                    f"已清空{labels[target]}（原有 {count} 项）。",
                    {"target": target, "count": count},
                )
            index = _as_integer(request.get("index"), "index", 0, 999_999_999)
            expected = request.get("expected") if isinstance(request.get("expected"), str) else None
            if target == "diningTable":
                item = body.diningTable.at(index)
                if item is None:
                    raise ValueError("餐桌的该项已不存在，请刷新后重试")
                if expected is not None and dining_table_item_key(item) != expected:
                    raise ValueError("餐桌内容已变化，请刷新后重试")
                label = item.displayName
                body.diningTable.replace_all(
                    [value for i, value in enumerate(body.diningTable.to_array()) if i != index]
                )
                return CreativeResult(
                    True,
                    f"已删除餐桌第 {index + 1} 项「{label}」。",
                    {"target": target, "index": index},
                )
            if target == "stomach":
                item = body.stomach.at(index)
                if item is None:
                    raise ValueError("胃内的该项已不存在，请刷新后重试")
                if expected is not None and stomach_item_key(item) != expected:
                    raise ValueError("胃内容已变化，请刷新后重试")
                label = item.displayName
                body.stomach.replace_all(
                    [value for i, value in enumerate(body.stomach.to_array()) if i != index]
                )
                return CreativeResult(
                    True,
                    f"已删除胃内第 {index + 1} 项「{label}」。",
                    {"target": target, "index": index},
                )
            token = body.largeIntestine.at(index)
            if token is None:
                raise ValueError("大肠的该项已不存在，请刷新后重试")
            if expected is not None and large_intestine_token_key(token) != expected:
                raise ValueError("大肠内容已变化，请刷新后重试")
            label = "气体 token" if token.isGas else "固体 token"
            body.largeIntestine.replace_all(
                [value for i, value in enumerate(body.largeIntestine.to_array()) if i != index]
            )
            return CreativeResult(
                True,
                f"已删除大肠第 {index + 1} 项（{label}）。",
                {"target": target, "index": index},
            )

        raise ValueError(f"未知创造模式操作：{request_type or '（空）'}")
    except Exception as error:  # noqa: BLE001 - mirrors the TS catch-all
        return CreativeResult(False, f"创造模式失败：{_message_of(error)}")


# TS-name aliases
applyCreative = apply_creative
ECreativeStatus = e_creative_status
