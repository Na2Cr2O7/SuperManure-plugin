"""Structured read-only summaries for UI / tooling (mirrors ``summary.ts``)."""

from __future__ import annotations

import json
import math
from typing import TYPE_CHECKING, Any

from .consumables import (
    Consumable,
    GlycerinSuppository,
    Lactulose,
    Montmorillonite,
)
from .presets import PRESET_FACTORIES, preview_stool
from .stool import StoolToken
from .util import is_number

if TYPE_CHECKING:  # pragma: no cover
    from .body import Body
    from .world import World


def _json_number(value: Any) -> Any:
    """Normalize integral floats so JSON keys match ``JSON.stringify`` output."""
    if isinstance(value, bool):
        return value
    if isinstance(value, float) and math.isfinite(value) and value.is_integer():
        return int(value)
    return value


def _stringify_key(parts: list[Any]) -> str:
    """Compact ``JSON.stringify``-compatible serialization (no ASCII escaping)."""
    return json.dumps(
        [_json_number(part) for part in parts],
        ensure_ascii=False,
        separators=(",", ":"),
    )


def dining_table_item_key(item: Consumable) -> str:
    """Stable keys let the creative UI delete the item the user actually saw,
    without treating quickly changing clocks or digest progress as identity."""
    return _stringify_key(
        [
            "dining",
            item.kind,
            item.displayName,
            item.DefaultSlice,
            item.TakeInterval,
            item.DigestElapse,
        ]
    )


def stomach_item_key(item: Consumable) -> str:
    return _stringify_key(
        [
            "stomach",
            item.kind,
            item.displayName,
            item.DefaultSlice,
            item.slice,
            item.DigestElapse,
        ]
    )


def large_intestine_token_key(token: StoolToken) -> str:
    return _stringify_key(
        [
            "large",
            token.isGas,
            token.mess,
            token.vol,
            token.bristolStoolScale,
            token.dehydrationResistance,
        ]
    )


def get_body_summary(world: "World", body_id: str = "default") -> dict[str, Any]:
    body: "Body | None" = world.bodies.get(body_id)
    if body is None:
        raise ValueError(f"身体不存在：{body_id}")
    solid_tokens = body.largeIntestine.filter(lambda token, _i: not token.isGas)
    gas_tokens = body.largeIntestine.filter(lambda token, _i: token.isGas)
    gas_volume = sum(token.vol for token in gas_tokens)
    eating = body.diningTable.front()
    dining_table = []
    for index, item in enumerate(body.diningTable.to_array()):
        active = index == 0
        dining_table.append(
            {
                "key": dining_table_item_key(item),
                "displayName": item.displayName,
                "kind": item.kind,
                "slice": item.slice,
                "defaultSlice": item.DefaultSlice,
                "takeInterval": item.TakeInterval,
                "digestElapse": item.DigestElapse,
                "active": active,
                "nextBiteIn": (
                    max(0, item.prevTick + item.TakeInterval - item.tick) if active else None
                ),
            }
        )
    stomach = []
    for index, item in enumerate(body.stomach.to_array()):
        active = index == 0
        spent = max(0, item.tick - item.prevTick)
        elapsed = max(1, item.DigestElapse)
        stomach.append(
            {
                "key": stomach_item_key(item),
                "displayName": item.displayName,
                "kind": item.kind,
                "bite": max(1, item.DefaultSlice - item.slice),
                "defaultSlice": item.DefaultSlice,
                "digestElapse": item.DigestElapse,
                "digestSpent": spent,
                "digestProgress": max(0, min(100, (spent / elapsed) * 100)),
                "digestRemainingTicks": (
                    max(0, item.DigestElapse - spent) if active else None
                ),
                "active": active,
            }
        )
    large_intestine = [
        {
            "index": index,
            "key": large_intestine_token_key(token),
            "isGas": token.isGas,
            "mess": token.mess,
            "vol": token.vol,
            "bristolStoolScale": token.bristolStoolScale,
            "fluidP": token.fluidP,
            "skatole": token.skatole,
            "elapsed": token.elapsed,
            "dehydrationResistance": token.dehydrationResistance,
        }
        for index, token in enumerate(body.largeIntestine.to_array())
    ]
    toilet = body.toilet
    toilet_summary: dict[str, Any] | None = None
    if toilet is not None:
        solid_mass = 0.0
        gas_volume_in_toilet = 0.0
        urine_volume = 0.0
        for item in toilet.stock:
            if isinstance(item, StoolToken):
                if item.isGas:
                    gas_volume_in_toilet += item.vol
                else:
                    solid_mass += item.mess
            elif is_number(item):
                urine_volume += item
        toilet_summary = {
            "health": toilet.health,
            "locked": toilet.locked,
            "canFlush": toilet.CanFlush,
            "cloggedFactor": toilet.DefaultCloggedFactor,
            "stink": toilet.stink,
            "stinkMax": toilet.StinkMax,
            "stockCount": len(toilet.stock),
            "solidMass": solid_mass,
            "gasVolume": gas_volume_in_toilet,
            "urineVolume": urine_volume,
            "maxStockStool": toilet.MaxStockStool,
            "overflowCount": len(toilet.overflow),
        }
    return {
        "id": body.id,
        "name": body.name,
        "description": body.description,
        "day": body.day,
        "dayTick": body.dayTick,
        "worldTick": world.elapsed,
        "tps": world.settings.tps,
        "nutrition": dict(body.nutrition.to_json()),
        "oneDayNutrition": dict(world.settings.oneDayNutrition.to_json()),
        "saturation": body.saturation,
        "inToilet": body.inToilet,
        "urination": body.urination,
        "urinaryBladderReflact": body.UrinaryBladderReflact,
        "incontinenceUrinary": body.IncontinenceUrinary,
        "solidMass": body.solid_mass(),
        "defecationReflact": body.DefecationReflact,
        "incontinenceDefecation": body.IncontinenceDefecation,
        "solidTokenCount": len(solid_tokens),
        "gasTokenCount": len(gas_tokens),
        "gasVolume": gas_volume,
        "stomachCount": len(body.stomach),
        "diningCount": len(body.diningTable),
        "currentEating": (
            f"{eating.displayName}（剩余 {eating.slice}/{eating.DefaultSlice} 口）"
            if eating is not None
            else None
        ),
        "diningTable": dining_table,
        "stomach": stomach,
        "largeIntestine": large_intestine,
        "antiBowelSyndrome": body.antiBowelSyndrome,
        "intestineDefense": body.IntestineDefense,
        "defenseRecoverDays": body.DefenseRecoverDays,
        "vitaminDExcessRatio": body.get_vitamin_d_excess_ratio(),
        "DefaultManureFactor": body.DefaultManureFactor,
        "timelineCount": body.timeline.length,
        "lastMessage": body.lastMessage,
        "lastGenerationError": body.lastGenerationError,
        "toilet": toilet_summary,
    }


def get_preset_summaries(world: "World") -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    dup = world.settings.Duplication
    for name, factory in PRESET_FACTORIES.items():
        item: Consumable = factory(world.settings)
        token = preview_stool(item, world.settings)
        effect: str | None = None
        if isinstance(item, GlycerinSuppository):
            effect = f"damage({item.DamageValue})"
        elif isinstance(item, Lactulose):
            effect = f"最后一口 damage({item.DamageValue})"
        elif isinstance(item, Montmorillonite):
            effect = f"heal({item.HealValue})"
        out.append(
            {
                "name": name,
                "displayName": item.displayName,
                "kind": item.kind,
                "nutrition": dict(item.nutrition.to_json()),
                "nutritionText": item.nutrition.to_string(),
                "saturation": item.saturation,
                "solidMass": token.mess,
                "bristolStoolScale": item.bristolStoolScale,
                "gasPoss": item.GasPoss,
                "gasVolume": item.GasVol * dup,
                "urine": item.urination * dup,
                "slice": item.DefaultSlice,
                "takeInterval": item.TakeInterval,
                "digestElapse": item.DigestElapse,
                "effect": effect,
            }
        )
    return out


getBodySummary = get_body_summary
getPresetSummaries = get_preset_summaries
