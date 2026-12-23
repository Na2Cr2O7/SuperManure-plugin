"""Toilet model (mirrors ``toilet.ts``)."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Callable, Mapping

from .stool import StoolToken, merge_stool_tokens
from .util import Deque, fixed, is_number

ToiletEventSink = Callable[[str, str, dict[str, Any]], Any]


@dataclass
class FlushResult:
    urine: float
    gasVolume: float
    gasCount: int
    solidMass: float
    solidCount: int
    bristol: float
    healthBefore: float
    healthAfter: float
    healthLoss: float
    clogged: bool
    overflow: StoolToken | None

    def to_dict(self) -> dict[str, Any]:
        return {
            "urine": self.urine,
            "gasVolume": self.gasVolume,
            "gasCount": self.gasCount,
            "solidMass": self.solidMass,
            "solidCount": self.solidCount,
            "bristol": self.bristol,
            "healthBefore": self.healthBefore,
            "healthAfter": self.healthAfter,
            "healthLoss": self.healthLoss,
            "clogged": self.clogged,
            "overflow": self.overflow.to_json() if self.overflow is not None else None,
        }


class Toilet:
    def __init__(self) -> None:
        self.locked = False
        self.DefaultCloggedFactor = 1
        self.health = 100.0
        self.stock: Deque[StoolToken | float] = Deque()
        self.MaxStockStool = 4000
        self.overflow: list[StoolToken | float] = []
        self.CanFlush = True
        self.stink = 0.0

        self.StinkSkatoleCeiling = 400.0
        self.StinkGrowthRate = 0.001
        self.StinkMax = 100.0
        self.StinkRefOdor = 20000.0
        self.StinkProductionRate = 0.0001
        self.StinkLoadCap = 4.0
        self.StinkDissipateRate = 0.0002
        self.StinkUrineSkatole = 20.0

        #: Set by the owning body; never serialized.
        self.eventSink: ToiletEventSink | None = None

    def report_event(self, kind: str, text: str, data: dict[str, Any] | None = None) -> Any:
        if self.eventSink is None:
            return None
        return self.eventSink(kind, text, {} if data is None else data)

    def to_json(self) -> dict[str, Any]:
        return {
            "locked": self.locked,
            "DefaultCloggedFactor": self.DefaultCloggedFactor,
            "health": self.health,
            "stock": [
                item.to_json() if isinstance(item, StoolToken) else item for item in self.stock
            ],
            "MaxStockStool": self.MaxStockStool,
            "overflow": [
                item.to_json() if isinstance(item, StoolToken) else item
                for item in self.overflow
            ],
            "CanFlush": self.CanFlush,
            "stink": self.stink,
            "StinkSkatoleCeiling": self.StinkSkatoleCeiling,
            "StinkGrowthRate": self.StinkGrowthRate,
            "StinkMax": self.StinkMax,
            "StinkRefOdor": self.StinkRefOdor,
            "StinkProductionRate": self.StinkProductionRate,
            "StinkLoadCap": self.StinkLoadCap,
            "StinkDissipateRate": self.StinkDissipateRate,
            "StinkUrineSkatole": self.StinkUrineSkatole,
        }

    toJSON = to_json

    @staticmethod
    def from_json(raw: Mapping[str, Any] | None) -> "Toilet":
        toilet = Toilet()
        if not raw:
            return toilet

        def pick(key: str, default: Any) -> Any:
            value = raw.get(key)
            return default if value is None else value

        toilet.locked = bool(pick("locked", toilet.locked))
        toilet.DefaultCloggedFactor = pick("DefaultCloggedFactor", toilet.DefaultCloggedFactor)
        toilet.health = pick("health", toilet.health)
        toilet.MaxStockStool = pick("MaxStockStool", toilet.MaxStockStool)
        toilet.CanFlush = bool(pick("CanFlush", toilet.CanFlush))
        toilet.stink = pick("stink", toilet.stink)
        toilet.StinkSkatoleCeiling = pick("StinkSkatoleCeiling", toilet.StinkSkatoleCeiling)
        toilet.StinkGrowthRate = pick("StinkGrowthRate", toilet.StinkGrowthRate)
        toilet.StinkMax = pick("StinkMax", toilet.StinkMax)
        toilet.StinkRefOdor = pick("StinkRefOdor", toilet.StinkRefOdor)
        toilet.StinkProductionRate = pick("StinkProductionRate", toilet.StinkProductionRate)
        toilet.StinkLoadCap = pick("StinkLoadCap", toilet.StinkLoadCap)
        toilet.StinkDissipateRate = pick("StinkDissipateRate", toilet.StinkDissipateRate)
        toilet.StinkUrineSkatole = pick("StinkUrineSkatole", toilet.StinkUrineSkatole)
        toilet.stock = Deque()
        for item in raw.get("stock") or []:
            toilet.stock.push(item if is_number(item) else StoolToken.from_data(item))
        toilet.overflow = [
            item if is_number(item) else StoolToken.from_data(item)
            for item in (raw.get("overflow") or [])
        ]
        return toilet

    fromJSON = from_json

    def add_to_stock(self, load: StoolToken | float) -> None:
        if is_number(load):
            volume = load
            current_urine = 0.0
            for item in self.stock:
                if is_number(item):
                    current_urine += item
            capacity = self.MaxStockStool
            if current_urine + volume > capacity:
                overflow_volume = current_urine + volume - capacity
                keep = volume - overflow_volume
                if keep > 0:
                    self.stock.push(keep)
                self.overflow.append(overflow_volume)
                self.report_event(
                    "overflow",
                    f"马桶尿液溢出：本次 {fixed(volume, 1)}mL，桶内保留 {fixed(keep, 1)}mL，"
                    f"溢出 {fixed(overflow_volume, 1)}mL（容量 {fixed(capacity, 0)}mL）",
                    {
                        "material": "urine",
                        "volume": volume,
                        "kept": keep,
                        "overflow": overflow_volume,
                        "capacity": capacity,
                    },
                )
                return
            self.stock.push(volume)
            return

        if load.isGas:
            # Gas is not stored volume: it never counts against MaxStockStool. Keep
            # the token only so it can still contribute to odor and flush reporting.
            self.stock.push(load)
            return
        current_mass = 0.0
        for item in self.stock:
            if isinstance(item, StoolToken) and not item.isGas:
                current_mass += item.mess
        if current_mass + load.mess > self.MaxStockStool:
            self.overflow.append(load)
            self.report_event(
                "overflow",
                f"马桶固体溢出：{fixed(load.mess, 1)}g 粪便（布里斯托 "
                f"{fixed(load.bristolStoolScale / 100, 2)} 级）落到地面，"
                f"桶内已有 {fixed(current_mass, 1)}g（容量 {self.MaxStockStool}g）",
                {
                    "material": "solid",
                    "mess": load.mess,
                    "currentMass": current_mass,
                    "bristolStoolScale": load.bristolStoolScale,
                    "capacity": self.MaxStockStool,
                },
            )
            return
        self.stock.push(load)

    def stored_item_count(self) -> int:
        """Flushable stored contents that occupy capacity; gas is excluded."""
        count = 0
        for item in self.stock:
            if not (isinstance(item, StoolToken) and item.isGas):
                count += 1
        return count

    def flush(self, auto: bool = False) -> FlushResult | None:
        if self.locked or not self.CanFlush:
            return None

        urine = 0.0
        gases: list[StoolToken] = []
        solids: list[StoolToken] = []
        for item in self.stock:
            if isinstance(item, StoolToken):
                if item.isGas:
                    gases.append(item)
                else:
                    solids.append(item)
            elif is_number(item):
                urine += item

        merged_solid = merge_stool_tokens(solids)
        gas_volume = sum(token.vol for token in gases)
        mass = merged_solid.mess if merged_solid is not None else 0
        bristol = merged_solid.bristolStoolScale if merged_solid is not None else 0
        health_before = self.health
        health_loss = 0
        if merged_solid is not None and mass > 0 and bristol < 650:
            risk = min(1.0, (650 - bristol) / 350.0)
            factor = max(0.0, self.DefaultCloggedFactor)
            health_loss = 100.0 * (mass / 4000.0) * risk * factor

        self.health = max(0.0, self.health - health_loss)
        clogged = self.health <= 0
        overflowed: StoolToken | None = None
        if clogged:
            for item in self.stock:
                if isinstance(item, StoolToken) and not item.isGas:
                    overflowed = item
                    self.overflow.append(item)
                    break
            self.locked = True
        self.stock.clear()

        result = FlushResult(
            urine=urine,
            gasVolume=gas_volume,
            gasCount=len(gases),
            solidMass=mass,
            solidCount=len(solids),
            bristol=bristol,
            healthBefore=health_before,
            healthAfter=self.health,
            healthLoss=health_loss,
            clogged=clogged,
            overflow=overflowed,
        )

        parts: list[str] = []
        if result.urine > 0:
            parts.append(f"尿液 {fixed(result.urine, 1)}mL")
        if result.gasCount > 0:
            parts.append(f"气体 {fixed(result.gasVolume, 1)}mL（{result.gasCount} 个）")
        if result.solidCount > 0:
            parts.append(
                f"粪便 {fixed(result.solidMass, 1)}g（{result.solidCount} 份，平均布里斯托 "
                f"{fixed(result.bristol / 100, 2)} 级）"
            )
        if not parts:
            parts.append("桶内空")
        loss_text = (
            f"（消耗 {fixed(result.healthLoss, 1)}）" if result.healthLoss > 0 else "（未消耗）"
        )
        self.report_event(
            "flush",
            f"{'自动冲水' if auto else '冲水'}：冲走{'、'.join(parts)}；健康值 {fixed(result.healthBefore, 1)} → "
            f"{fixed(result.healthAfter, 1)}{loss_text}",
            {
                "auto": auto,
                "urine": result.urine,
                "gasVolume": result.gasVolume,
                "gasCount": result.gasCount,
                "solidMass": result.solidMass,
                "solidCount": result.solidCount,
                "bristol": result.bristol,
                "healthBefore": result.healthBefore,
                "healthAfter": result.healthAfter,
                "healthLoss": result.healthLoss,
                "clogged": result.clogged,
            },
        )
        if result.clogged:
            overflow_text = (
                f"，一份粪便 {fixed(result.overflow.mess, 1)}g 落到地面（已记入 overflow）"
                if result.overflow is not None
                else ""
            )
            self.report_event(
                "clog",
                f"厕所堵塞：健康值归零，已上锁，需 unBlock() 疏通{overflow_text}",
                {
                    "auto": auto,
                    "health": result.healthAfter,
                    "overflowMass": result.overflow.mess if result.overflow is not None else 0,
                },
            )
        return result

    def odor_load(self) -> float:
        load = 0.0
        for item in self.stock:
            if isinstance(item, StoolToken):
                weight = item.vol if item.isGas else item.mess
                load += weight * max(0, item.skatole)
            elif is_number(item):
                load += item * self.StinkUrineSkatole
        return load

    def tick(self) -> None:
        for item in self.stock:
            if isinstance(item, StoolToken) and item.skatole < self.StinkSkatoleCeiling:
                item.skatole += (self.StinkSkatoleCeiling - item.skatole) * self.StinkGrowthRate
        load = self.odor_load() / max(1.0, self.StinkRefOdor)
        if load > 0:
            self.stink += (
                self.StinkMax * min(load, self.StinkLoadCap) * self.StinkProductionRate
            )
        self.stink = max(0.0, min(self.StinkMax, self.stink - self.stink * self.StinkDissipateRate))

    def un_block(self) -> None:
        before = self.health
        was_locked = self.locked
        self.health = 90
        self.locked = False
        self.report_event(
            "unblock",
            f"疏通厕所：健康值 {fixed(before, 1)} → 90.0，解除堵塞",
            {"healthBefore": before, "healthAfter": self.health, "wasLocked": was_locked},
        )

    unBlock = un_block
