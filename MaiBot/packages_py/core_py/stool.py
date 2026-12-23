"""Stool/gas token model (mirrors ``stool.ts``)."""

from __future__ import annotations

import math
from typing import Any, Iterable, Mapping

from .util import Deque, fixed, format_duration, is_finite_number


def _pick(data: Mapping[str, Any], key: str, default: Any) -> Any:
    value = data.get(key)
    return default if value is None else value


BRISTOL_DESCRIPTIONS = (
    "",
    "一颗颗硬球，像坚果，难以排出",
    "香肠状，但表面凹凸不平，由硬块组成",
    "香肠状，表面有裂纹",
    "表面光滑、柔软的香蕉状",
    "柔软的半固体小块，边缘较清晰",
    "蓬松的糊状，边缘不规则，无固定外形",
    "水样，完全液体，不含固态物",
)


def bristol_stool_grade(bristol_stool_scale: float) -> int:
    """Nearest Bristol grade (1–7) for the internal ×100 scale."""
    value = bristol_stool_scale if is_finite_number(bristol_stool_scale) else 420
    return min(7, max(1, int(math.floor(value / 100 + 0.5))))


def describe_bristol_stool_scale(bristol_stool_scale: float) -> str:
    """Short explanation for narration/status, carrying both grade and texture."""
    grade = bristol_stool_grade(bristol_stool_scale)
    exact = (
        is_finite_number(bristol_stool_scale)
        and abs(bristol_stool_scale - grade * 100) < 0.000001
    )
    return f"{'' if exact else '接近 '}{grade} 型：{BRISTOL_DESCRIPTIONS[grade]}"


def bristol_water_percent(bristol_stool_scale: float) -> float:
    """Typical faecal water percentage for an internal Bristol score:
    type 1 ~55%, type 4 ~75%, type 7 ~92%, interpolated linearly."""
    value = bristol_stool_scale if is_finite_number(bristol_stool_scale) else 420
    scale = max(100, min(700, value))
    if scale <= 400:
        return 55 + (scale - 100) * (20 / 300)
    return 75 + (scale - 400) * (17 / 300)


def bristol_stool_scale_from_water_percent(fluid_p: float) -> float:
    """Inverse of bristol_water_percent: water percentage to Bristol ×100."""
    value = fluid_p if is_finite_number(fluid_p) else 75
    water = max(55, min(92, value))
    if water <= 75:
        return 100 + (water - 55) * (300 / 20)
    return 400 + (water - 75) * (300 / 17)


def format_stool_emission(
    stool: "StoolToken",
    defecate_ticks: float = 0,
    incontinent: bool = False,
) -> str:
    """Human-readable summary for one excretion event, shared by events and prompts."""
    if stool.isGas:
        summary = f"放屁 {fixed(stool.vol, 1)}mL（粪臭素 {fixed(stool.skatole, 2)}）"
    else:
        summary = (
            f"排出大便 {fixed(stool.mess, 1)}g（布里斯托 "
            f"{fixed(stool.bristolStoolScale / 100, 2)} 级，"
            f"{describe_bristol_stool_scale(stool.bristolStoolScale)}，"
            f"含水率 {fixed(stool.fluidP, 1)}%，粪臭素 {fixed(stool.skatole, 2)}）"
        )
    if defecate_ticks > 0:
        summary += f"，预计用时约{format_duration(defecate_ticks)}"
    if incontinent:
        summary += "（失禁）"
    return summary


def _estimate_defecation_ticks2(internal_bristol_scale: float) -> float:
    # (100, 1), (300, 10)
    return (700 - 9 * internal_bristol_scale) / (-200)


def estimate_defecation_ticks(
    x: float,
    y: float,
    a: float = 0.5,
    k: float = 0.2,
    lam: float = 50,
) -> float:
    """Estimated solid defecation time in ticks. ``x`` is stool mass in grams
    and ``y`` is the internal Bristol scale (100–700)."""
    u = max(0, min(1, (x - 450) / 50))
    v = max(0, min(1, (y - 100) / 600))
    return (
        250
        + 6950 * (1 - math.pow(v, a)) * math.exp(-k * u)
        + lam * v * (u - 1)
    ) / _estimate_defecation_ticks2(y)


class StoolToken:
    """One solid stool piece or gas pocket inside the large intestine/toilet."""

    #: Intestinal skatole ceiling (relative value).
    MAX_SKATOLE = 100.0
    SKATOLE_RATE = 0.002
    #: Fraction of fluid lost per tick at resistance 100.
    #: 0.0003/tick ≈ 25.9% per game day at 70% moisture.
    DEHYDRATION_RATE = 0.0003

    fluidP: float
    mess: float
    vol: float
    isGas: bool
    elapsed: int
    modified: int
    bristolStoolScale: float
    skatole: float
    dehydrationResistance: float

    def __init__(
        self,
        init: Mapping[str, Any] | None = None,
        **overrides: Any,
    ) -> None:
        data: dict[str, Any] = {}
        if init is not None:
            data.update(init)
        data.update(overrides)
        self.fluidP = _pick(data, "fluidP", 70.0)
        self.mess = _pick(data, "mess", 0.1)
        self.vol = _pick(data, "vol", 200.0)
        self.isGas = bool(_pick(data, "isGas", False))
        self.elapsed = _pick(data, "elapsed", 0)
        self.modified = _pick(data, "modified", 0)
        self.bristolStoolScale = _pick(data, "bristolStoolScale", 420)
        self.skatole = _pick(data, "skatole", 0.0)
        self.dehydrationResistance = _pick(data, "dehydrationResistance", 100.0)

    @staticmethod
    def from_data(data: Mapping[str, Any] | "StoolToken") -> "StoolToken":
        if isinstance(data, StoolToken):
            return data.clone()
        return StoolToken(data)

    from_json = from_data

    def clone(self) -> "StoolToken":
        return StoolToken(self.to_json())

    def to_json(self) -> dict[str, Any]:
        return {
            "fluidP": self.fluidP,
            "mess": self.mess,
            "vol": self.vol,
            "isGas": self.isGas,
            "elapsed": self.elapsed,
            "modified": self.modified,
            "bristolStoolScale": self.bristolStoolScale,
            "skatole": self.skatole,
            "dehydrationResistance": self.dehydrationResistance,
        }

    toJSON = to_json

    def tick(self) -> None:
        self.elapsed += 1
        self.modified += 1
        if not self.isGas:
            resistance = max(1.0, self.dehydrationResistance)
            before_fluid_p = self.fluidP
            next_fluid_p = max(
                0.0,
                before_fluid_p - StoolToken.DEHYDRATION_RATE * (100.0 / resistance),
            )
            # Dehydration hardens the stool gradually. Adding the inverse-map
            # delta preserves the initial offset from digest/medicine, so there
            # is no jump on the first large-intestine tick.
            bristol_delta = (
                bristol_stool_scale_from_water_percent(next_fluid_p)
                - bristol_stool_scale_from_water_percent(before_fluid_p)
            )
            self.fluidP = next_fluid_p
            self.bristolStoolScale = max(
                100,
                min(700, self.bristolStoolScale + bristol_delta),
            )
        moisture = max(0.0, 1.0 - abs(self.fluidP - 60.0) / 60.0)
        target = StoolToken.MAX_SKATOLE * moisture
        self.skatole += (target - self.skatole) * StoolToken.SKATOLE_RATE

    def modify(self, next_token: "StoolToken") -> None:
        self.modified = 0
        self.fluidP = next_token.fluidP
        self.mess = next_token.mess
        self.vol = next_token.vol
        self.isGas = next_token.isGas
        self.elapsed = next_token.elapsed
        self.bristolStoolScale = next_token.bristolStoolScale
        self.skatole = next_token.skatole
        self.dehydrationResistance = next_token.dehydrationResistance

    def merge(self, other: "StoolToken") -> "StoolToken":
        """Merge two tokens of the same phase; neither original token is modified."""
        if self.isGas != other.isGas:
            raise ValueError("不能把气体 token 与固体 token 相加")
        merged = StoolToken()
        merged.isGas = self.isGas
        merged.mess = self.mess + other.mess
        merged.vol = self.vol + other.vol
        merged.elapsed = max(self.elapsed, other.elapsed)
        merged.modified = 0
        merged.dehydrationResistance = self.dehydrationResistance

        weight_self = self.vol if self.isGas else self.mess
        weight_other = other.vol if self.isGas else other.mess
        weight_total = weight_self + weight_other
        if weight_total > 0:
            merged.fluidP = (self.fluidP * weight_self + other.fluidP * weight_other) / weight_total
            merged.skatole = (
                self.skatole * weight_self + other.skatole * weight_other
            ) / weight_total
            if not self.isGas:
                merged.bristolStoolScale = int(
                    math.floor(
                        (
                            self.bristolStoolScale * weight_self
                            + other.bristolStoolScale * weight_other
                        )
                        / weight_total
                        + 0.5
                    )
                )
        return merged

    def defecate_ticks(self) -> int:
        if self.isGas:
            return int(math.ceil(self.vol / 200))
        return int(math.ceil(estimate_defecation_ticks(self.mess, self.bristolStoolScale)))


def merge_stool_tokens(tokens: Iterable[StoolToken]) -> StoolToken | None:
    merged: StoolToken | None = None
    for token in tokens:
        merged = token.clone() if merged is None else merged.merge(token)
    return merged


def token_deque_to_array(items: Deque[StoolToken]) -> list[dict[str, Any]]:
    return [token.to_json() for token in items]


def token_deque_from_array(
    items: Iterable[Mapping[str, Any]] | None,
) -> Deque[StoolToken]:
    deque: Deque[StoolToken] = Deque()
    for item in items or []:
        deque.push(StoolToken.from_data(item))
    return deque
