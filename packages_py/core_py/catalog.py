"""Consumable catalog: custom foods, auto-select toggles (mirrors ``catalog.ts``)."""

from __future__ import annotations

import json
import math
import re
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Mapping

from .consumables import Consumable
from .nutrition import Nutrition
from .presets import PRESET_FACTORIES
from .util import is_finite_number, js_round, js_trunc

if TYPE_CHECKING:  # pragma: no cover
    from .settings import WorldSettings
    from .world import World

ConsumableSource = str  # 'builtin' | 'custom'

MAX_NAME_LENGTH = 80
MAX_NUTRIENT_VALUE = 1_000_000_000
MAX_TICKS = 1_000_000_000

_CONTROL_CHARS = re.compile(r"[\u0000-\u001f\u007f]")


@dataclass
class AutoSelectCandidate:
    source: ConsumableSource
    name: str
    item: Consumable


@dataclass
class CatalogMutationResult:
    ok: bool
    text: str
    data: Any = None

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {"ok": self.ok, "text": self.text}
        if self.data is not None:
            out["data"] = self.data
        return out


def _as_record(value: Any, label: str) -> dict[str, Any]:
    if value is None or not isinstance(value, dict):
        raise ValueError(f"{label}必须是对象")
    return value


def _as_number(value: Any, label: str) -> float:
    if isinstance(value, bool):
        number = math.nan
    elif isinstance(value, (int, float)):
        number = float(value)
    elif isinstance(value, str) and value.strip() != "":
        try:
            number = float(value)
        except ValueError:
            number = math.nan
    else:
        number = math.nan
    if not math.isfinite(number):
        raise ValueError(f"{label}必须是有限数字")
    return number


def _number_in_range(value: Any, label: str, minimum: float, maximum: float) -> float:
    number = _as_number(value, label)
    if number < minimum or number > maximum:
        raise ValueError(f"{label}必须在 {minimum}–{maximum} 之间")
    return number


def _integer_in_range(value: Any, label: str, minimum: int, maximum: int) -> int:
    number = _as_number(value, label)
    if not float(number).is_integer() or number < minimum or number > maximum:
        raise ValueError(f"{label}必须是 {minimum}–{maximum} 的整数")
    return int(number)


def _read_number(
    record: Mapping[str, Any],
    key: str,
    label: str,
    minimum: float,
    maximum: float,
    fallback: float | None = None,
) -> float:
    if record.get(key) is None and fallback is not None:
        return fallback
    return _number_in_range(record.get(key), label, minimum, maximum)


def _read_integer(
    record: Mapping[str, Any],
    key: str,
    label: str,
    minimum: int,
    maximum: int,
    fallback: int,
) -> int:
    if record.get(key) is None:
        return fallback
    return _integer_in_range(record.get(key), label, minimum, maximum)


def _read_boolean(record: Mapping[str, Any], key: str, fallback: bool) -> bool:
    if record.get(key) is None:
        return fallback
    value = record[key]
    if not isinstance(value, bool):
        raise ValueError("autoSelect 必须是 true 或 false")
    return value


def _validate_name(value: Any) -> str:
    if not isinstance(value, str):
        raise ValueError("名称必须是字符串")
    name = value.strip()
    if len(name) == 0:
        raise ValueError("名称不能为空")
    if len(name) > MAX_NAME_LENGTH:
        raise ValueError(f"名称不能超过 {MAX_NAME_LENGTH} 个字符")
    if _CONTROL_CHARS.search(name):
        raise ValueError("名称不能包含控制字符")
    return name


def is_builtin_preset_name(name: Any) -> bool:
    return isinstance(name, str) and name in PRESET_FACTORIES


def default_auto_select_preset_names() -> list[str]:
    """Built-in presets whose factory defaults to participating in auto selection."""
    from .settings import create_default_world_settings

    defaults = create_default_world_settings()
    names: list[str] = []
    for name, factory in PRESET_FACTORIES.items():
        if factory(defaults).autoSelect:
            names.append(name)
    return names


def get_custom_consumable(world: "World", name: str) -> Consumable | None:
    for item in world.customConsumables:
        if item.displayName == name:
            return item
    return None


def create_consumables_for_world(
    world: "World",
    name: str,
    count: float = 1,
    settings: "WorldSettings | None" = None,
) -> list[Consumable]:
    """Resolve a built-in or custom template into fresh consumables. Built-ins
    always win on a name clash."""
    active = world.settings if settings is None else settings
    quantity = max(0, js_trunc(count)) if is_finite_number(count) else 0
    out: list[Consumable] = []
    if is_builtin_preset_name(name):
        factory = PRESET_FACTORIES[name]
        for _ in range(quantity):
            out.append(factory(active))
        return out
    custom = get_custom_consumable(world, name)
    if custom is None:
        raise ValueError(f"未知预设或自定义消耗物 {json.dumps(name, ensure_ascii=False)}")
    for _ in range(quantity):
        out.append(custom.clone())
    return out


def auto_select_candidates(world: "World") -> list[AutoSelectCandidate]:
    """Fresh candidate templates for one automatic selection pass."""
    out: list[AutoSelectCandidate] = []
    for name in world.autoSelectPresets:
        if not is_builtin_preset_name(name):
            continue
        item = PRESET_FACTORIES[name](world.settings)
        out.append(AutoSelectCandidate(source="builtin", name=name, item=item))
    for custom in world.customConsumables:
        if not custom.autoSelect:
            continue
        out.append(
            AutoSelectCandidate(
                source="custom", name=custom.displayName, item=custom.clone()
            )
        )
    return out


def _invalid(error: BaseException) -> CatalogMutationResult:
    return CatalogMutationResult(False, str(error))


def _read_nutrition(value: Any) -> dict[str, float]:
    record = _as_record(value, "nutrition ")
    fields = (
        ("carbohydrate", "碳水化合物"),
        ("protein", "蛋白质"),
        ("fat", "脂肪"),
        ("vitaminD", "维生素D"),
        ("hydrogenoxide", "水"),
        ("fiber", "膳食纤维"),
    )
    out: dict[str, float] = {}
    for field_name, label in fields:
        if record.get(field_name) is None:
            raise ValueError(f"缺少营养字段：{label}（{field_name}）")
        out[field_name] = _number_in_range(
            record[field_name], label, 0, MAX_NUTRIENT_VALUE
        )
    return out


def save_custom_consumable(world: "World", raw_input: Any) -> CatalogMutationResult:
    """Create or replace a custom food. Pass ``originalName`` to edit an
    existing custom item; built-in names are reserved."""
    try:
        input_record = _as_record(raw_input, "custom")
        name = _validate_name(input_record.get("displayName"))
        original = (
            ""
            if input_record.get("originalName") is None
            else _validate_name(input_record.get("originalName"))
        )
        existing_index = (
            -1
            if original == ""
            else next(
                (
                    index
                    for index, item in enumerate(world.customConsumables)
                    if item.displayName == original
                ),
                -1,
            )
        )
        if original != "" and existing_index < 0:
            return CatalogMutationResult(False, f"找不到要修改的自定义消耗物：{original}")
        if is_builtin_preset_name(name):
            return CatalogMutationResult(False, f"名称与内置预设冲突：{name}")
        if any(
            item.displayName == name
            for index, item in enumerate(world.customConsumables)
            if index != existing_index
        ):
            return CatalogMutationResult(False, f"已存在同名自定义消耗物：{name}")

        nutrition = _read_nutrition(input_record.get("nutrition"))
        default_slice = _read_integer(input_record, "defaultSlice", "每份口数", 1, 10000, 20)
        take_interval = _read_integer(
            input_record, "takeInterval", "每口间隔", 1, MAX_TICKS, 12
        )
        digest_elapse = _read_integer(
            input_record, "digestElapse", "每口消化耗时", 1, MAX_TICKS, 30
        )
        bristol = _read_number(input_record, "bristol", "布里斯托等级", 1, 7, 5.7)
        gas_poss = _read_number(input_record, "gasPoss", "产气概率", 0, 100, 25)
        gas_vol = _read_number(
            input_record, "gasVol", "产气量", 0, MAX_NUTRIENT_VALUE, 200
        )
        urine_ratio = _read_number(
            input_record, "urineRatio", "尿液比例", 0, MAX_NUTRIENT_VALUE, 0.25
        )
        auto_select = _read_boolean(input_record, "autoSelect", True)

        item = Consumable(name, Nutrition(nutrition))
        item.DefaultSlice = default_slice
        item.slice = default_slice
        item.TakeInterval = take_interval
        item.DigestElapse = digest_elapse
        item.GasPoss = gas_poss
        item.GasVol = gas_vol
        item.bristolStoolScale = js_round(bristol * 100)
        item.UrineRatio = urine_ratio
        item.urination = nutrition["hydrogenoxide"] * urine_ratio
        item.autoSelect = auto_select

        if existing_index >= 0:
            world.customConsumables[existing_index] = item
        else:
            world.customConsumables.append(item)
        return CatalogMutationResult(
            True,
            f"{'已更新' if existing_index >= 0 else '已添加'}自定义消耗物「{name}」。",
            {"name": name, "source": "custom", "created": existing_index < 0},
        )
    except Exception as error:  # noqa: BLE001 - mirrors the TS catch-all
        return _invalid(error)


def delete_custom_consumable(world: "World", raw_name: Any) -> CatalogMutationResult:
    try:
        name = _validate_name(raw_name)
        index = next(
            (
                index
                for index, item in enumerate(world.customConsumables)
                if item.displayName == name
            ),
            -1,
        )
        if index < 0:
            return CatalogMutationResult(False, f"找不到自定义消耗物：{name}")
        del world.customConsumables[index]
        return CatalogMutationResult(True, f"已删除自定义消耗物「{name}」。", {"name": name})
    except Exception as error:  # noqa: BLE001
        return _invalid(error)


def set_consumable_auto_select(
    world: "World",
    raw_name: Any,
    raw_enabled: Any,
) -> CatalogMutationResult:
    """Toggle auto-selection for either a built-in preset or a custom consumable."""
    try:
        name = _validate_name(raw_name)
        if not isinstance(raw_enabled, bool):
            raise ValueError("enabled 必须是 true 或 false")
        if is_builtin_preset_name(name):
            if raw_enabled:
                world.autoSelectPresets[name] = None
            else:
                world.autoSelectPresets.pop(name, None)
            return CatalogMutationResult(
                True,
                f"已{'允许' if raw_enabled else '禁止'}自动选择「{name}」。",
                {"name": name, "source": "builtin", "autoSelect": raw_enabled},
            )
        custom = get_custom_consumable(world, name)
        if custom is None:
            return CatalogMutationResult(False, f"未知消耗物：{name}")
        custom.autoSelect = raw_enabled
        return CatalogMutationResult(
            True,
            f"已{'允许' if raw_enabled else '禁止'}自动选择「{name}」。",
            {"name": name, "source": "custom", "autoSelect": raw_enabled},
        )
    except Exception as error:  # noqa: BLE001
        return _invalid(error)


# TS-name aliases
isBuiltinPresetName = is_builtin_preset_name
defaultAutoSelectPresetNames = default_auto_select_preset_names
getCustomConsumable = get_custom_consumable
createConsumablesForWorld = create_consumables_for_world
autoSelectCandidates = auto_select_candidates
saveCustomConsumable = save_custom_consumable
deleteCustomConsumable = delete_custom_consumable
setConsumableAutoSelect = set_consumable_auto_select
