"""Stool/gas token model (mirrors ``stool.ts``)."""

from __future__ import annotations

import math
from typing import Any, Iterable, Mapping

from .util import Deque


def _pick(data: Mapping[str, Any], key: str, default: Any) -> Any:
    value = data.get(key)
    return default if value is None else value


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
            self.fluidP = max(0.0, self.fluidP - StoolToken.DEHYDRATION_RATE * (100.0 / resistance))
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
        per_gram = 10 * (700 / self.bristolStoolScale) ** 0.2
        return int(math.ceil(self.mess * per_gram))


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
