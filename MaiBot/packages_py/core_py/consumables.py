"""Consumables, medicine subclasses and registry (mirrors ``consumables.ts``)."""

from __future__ import annotations

import math
from typing import TYPE_CHECKING, Any, Mapping

from .nutrition import Nutrition, estimate_bristol_stool_scale
from .stool import StoolToken, bristol_water_percent

if TYPE_CHECKING:  # pragma: no cover
    from .body import Body

ConsumableKind = str  # 'consumable' | 'glycerin' | 'lactulose' | 'montmorillonite'


def _coalesce(value: Any, fallback: Any) -> Any:
    return fallback if value is None else value


class Consumable:
    kind: ConsumableKind = "consumable"

    def __init__(
        self,
        display_name: str = "",
        nutrition: Nutrition | None = None,
        urination: float | None = None,
    ) -> None:
        self.kind = "consumable"
        self.nutrition = Nutrition() if nutrition is None else nutrition
        self.prevTick = 0
        self.displayName = display_name
        self.slice = 20
        self.DefaultSlice = 20
        self.tick = 0
        self.DigestElapse = 30
        self.TakeInterval = 12
        self.DefectateMess = 50 * self.nutrition.stool_mess_factor()
        self.GasPoss = 25.0
        self.GasVol = 200.0
        self.UrineRatio = 0.25
        self.urination = (
            self.nutrition.hydrogenoxide * self.UrineRatio if urination is None else urination
        )
        self.lastBiteTaken = False
        self.saturation = self.nutrition.saturation_factor()
        #: Whether automatic hunger/meal selection may choose this consumable.
        self.autoSelect = True

    @property
    def bristolStoolScale(self) -> float:
        """Computed from nutrition; never restored from a snapshot or set by config."""
        return estimate_bristol_stool_scale(self.nutrition)

    def take(self, agent: "Body") -> bool:
        self.tick += 1
        self.lastBiteTaken = False
        if self.tick - self.prevTick < self.TakeInterval:
            return False
        self.prevTick = self.tick
        self.slice -= 1
        self.lastBiteTaken = True
        div = self.DefaultSlice
        agent.saturation += self.saturation / div
        agent.nutrition.carbohydrate += self.nutrition.carbohydrate / div
        agent.nutrition.protein += self.nutrition.protein / div
        agent.nutrition.fat += self.nutrition.fat / div
        agent.nutrition.vitaminD += self.nutrition.vitaminD / div
        agent.nutrition.hydrogenoxide += self.nutrition.hydrogenoxide / div
        agent.nutrition.fiber += self.nutrition.fiber / div
        return self.slice <= 0

    def digest(self, agent: "Body") -> bool:
        self.tick += 1
        if self.tick - self.prevTick < self.DigestElapse:
            return False

        div = self.DefaultSlice
        settings = agent.world.settings
        stool_token = StoolToken()
        mess = (self.DefectateMess / div) * agent.DefaultManureFactor * settings.Duplication
        bristol = self.bristolStoolScale
        stool_token.fluidP = bristol_water_percent(bristol)
        vitamin_d_excess = agent.get_vitamin_d_excess_ratio()
        if vitamin_d_excess > 0:
            if agent.DefaultManureFactor >= 1.0:
                mess *= 1.0 + 0.5 * vitamin_d_excess
                stool_token.fluidP = min(95.0, stool_token.fluidP + 20.0 * vitamin_d_excess)
                bristol = min(700, int(math.floor(bristol + 130.0 * vitamin_d_excess + 0.5)))
            else:
                mess *= max(0.0, 1.0 - 0.5 * vitamin_d_excess)
                stool_token.fluidP = max(40.0, stool_token.fluidP - 20.0 * vitamin_d_excess)
                bristol = max(100, int(math.floor(bristol - 300.0 * vitamin_d_excess + 0.5)))
        stool_token.mess = mess
        stool_token.vol = 0.0
        stool_token.dehydrationResistance = agent.get_stool_dehydration_resistance()
        stool_token.isGas = False
        stool_token.bristolStoolScale = bristol
        if mess > 0:
            agent.largeIntestine.unshift(stool_token)

        if agent.world.rng.random() * 100.0 < self.GasPoss:
            gas_token = StoolToken()
            gas_token.isGas = True
            gas_token.mess = 0.0
            gas_token.vol = self.GasVol / div * settings.Duplication
            gas_token.dehydrationResistance = agent.get_stool_dehydration_resistance()
            if gas_token.vol > 0:
                agent.largeIntestine.unshift(gas_token)

        agent.urination += self.urination / div * settings.Duplication
        return True

    def clone(self) -> "Consumable":
        return consumable_from_json(self.to_json())

    def to_json(self) -> dict[str, Any]:
        out: dict[str, Any] = {
            "kind": self.kind,
            "displayName": self.displayName,
            "nutrition": self.nutrition.to_json(),
            "prevTick": self.prevTick,
            "slice": self.slice,
            "DefaultSlice": self.DefaultSlice,
            "tick": self.tick,
            "DigestElapse": self.DigestElapse,
            "TakeInterval": self.TakeInterval,
            "DefectateMess": self.DefectateMess,
            "GasPoss": self.GasPoss,
            "GasVol": self.GasVol,
            "bristolStoolScale": self.bristolStoolScale,
            "UrineRatio": self.UrineRatio,
            "urination": self.urination,
            "lastBiteTaken": self.lastBiteTaken,
            "saturation": self.saturation,
            "autoSelect": self.autoSelect,
        }
        damage = getattr(self, "DamageValue", None)
        if damage is not None:
            out["DamageValue"] = damage
        heal = getattr(self, "HealValue", None)
        if heal is not None:
            out["HealValue"] = heal
        return out

    toJSON = to_json


def consumable_from_json(raw: Mapping[str, Any] | None) -> Consumable:
    raw = raw or {}
    kind = raw.get("kind") if raw.get("kind") is not None else "consumable"
    item: Consumable
    if kind == "glycerin":
        item = GlycerinSuppository()
    elif kind == "lactulose":
        item = Lactulose()
    elif kind == "montmorillonite":
        item = Montmorillonite()
    else:
        name = raw.get("displayName") or ""
        raw_nutrition = raw.get("nutrition")
        item = Consumable(name, Nutrition(None if raw_nutrition is None else raw_nutrition))

    if raw.get("displayName") is not None:
        item.displayName = raw["displayName"]
    if raw.get("nutrition") is not None:
        item.nutrition = Nutrition(raw["nutrition"])

    item.prevTick = _coalesce(raw.get("prevTick"), item.prevTick)
    item.slice = _coalesce(raw.get("slice"), item.slice)
    item.DefaultSlice = _coalesce(raw.get("DefaultSlice"), item.DefaultSlice)
    item.tick = _coalesce(raw.get("tick"), item.tick)
    item.DigestElapse = _coalesce(raw.get("DigestElapse"), item.DigestElapse)
    item.TakeInterval = _coalesce(raw.get("TakeInterval"), item.TakeInterval)
    item.DefectateMess = _coalesce(raw.get("DefectateMess"), item.DefectateMess)
    item.GasPoss = _coalesce(raw.get("GasPoss"), item.GasPoss)
    item.GasVol = _coalesce(raw.get("GasVol"), item.GasVol)
    item.UrineRatio = _coalesce(raw.get("UrineRatio"), item.UrineRatio)
    item.urination = _coalesce(raw.get("urination"), item.urination)
    item.lastBiteTaken = _coalesce(raw.get("lastBiteTaken"), item.lastBiteTaken)
    # Satiety is derived from nutrition; old snapshots keep their stale value
    # only as inert JSON and are re-evaluated with the current factor.
    item.saturation = item.nutrition.saturation_factor()
    item.autoSelect = _coalesce(raw.get("autoSelect"), item.autoSelect)
    if raw.get("DamageValue") is not None:
        item.DamageValue = raw["DamageValue"]  # type: ignore[attr-defined]
    if raw.get("HealValue") is not None:
        item.HealValue = raw["HealValue"]  # type: ignore[attr-defined]
    return item


class GlycerinSuppository(Consumable):
    def __init__(self) -> None:
        nutrition = Nutrition(
            {
                "carbohydrate": 0,
                "protein": 0,
                "fat": 0,
                "vitaminD": 0,
                "hydrogenoxide": 0,
                "fiber": 0,
            }
        )
        super().__init__("开塞露", nutrition)
        self.kind = "glycerin"
        self.autoSelect = False
        self.DamageValue = 120
        self.slice = 1
        self.DefaultSlice = 1
        self.DigestElapse = 600

    def digest(self, agent: "Body") -> bool:
        self.tick += 1
        if self.tick - self.prevTick < self.DigestElapse:
            return False
        agent.damage(self.DamageValue, self.displayName)
        return True


class Lactulose(Consumable):
    def __init__(self) -> None:
        nutrition = Nutrition(
            {
                "carbohydrate": 2,
                "protein": 0,
                "fat": 0,
                "vitaminD": 0,
                "hydrogenoxide": 0,
                "fiber": 0,
            }
        )
        super().__init__("乳果糖", nutrition)
        self.kind = "lactulose"
        self.autoSelect = False
        self.DamageValue = 30
        self.slice = 30
        self.DefaultSlice = 30
        self.DigestElapse = 1200

    def digest(self, agent: "Body") -> bool:
        self.tick += 1
        if self.tick - self.prevTick < self.DigestElapse:
            return False
        if self.slice <= 0:
            agent.damage(self.DamageValue, self.displayName)
        return True


class Montmorillonite(Consumable):
    def __init__(self) -> None:
        nutrition = Nutrition(
            {
                "carbohydrate": 0,
                "protein": 0,
                "fat": 0,
                "vitaminD": 0,
                "hydrogenoxide": 0,
                "fiber": 0,
            }
        )
        super().__init__("蒙脱石散", nutrition)
        self.kind = "montmorillonite"
        self.autoSelect = False
        self.HealValue = 120
        self.slice = 1
        self.DefaultSlice = 1
        self.DigestElapse = 600

    def digest(self, agent: "Body") -> bool:
        self.tick += 1
        if self.tick - self.prevTick < self.DigestElapse:
            return False
        agent.heal(self.HealValue, self.displayName)
        return True


class ConsumableRegistry:
    """Per-world registry. Entries are templates; dining-table appends clone them."""

    def __init__(self) -> None:
        self.items: list[Consumable] = []

    def register(self, item: Consumable) -> None:
        if item not in self.items:
            self.items.append(item)

    def list(self) -> list[Consumable]:
        return self.items

    def clone_all(self) -> list[Consumable]:
        return [item.clone() for item in self.items]
