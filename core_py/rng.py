"""Deterministic PRNG ported bit-for-bit from ``rng.ts`` (mulberry32)."""

from __future__ import annotations

import math
import random as _random
from typing import Protocol

_MASK = 0xFFFFFFFF


class Rng(Protocol):
    def random(self) -> float:  # pragma: no cover - protocol
        ...


class SeededRng:
    """Small deterministic PRNG (mulberry32); state fits in a snapshot."""

    def __init__(self, seed: int | None = None) -> None:
        initial = math.floor(_random.random() * 0xFFFFFFFF) if seed is None else seed
        self.state = (int(initial) & _MASK) or 1

    def random(self) -> float:
        self.state = (self.state + 0x6D2B79F5) & _MASK
        t = self.state
        t = ((t ^ (t >> 15)) * (t | 1)) & _MASK
        t = (t ^ ((t + (((t ^ (t >> 7)) * (t | 61)) & _MASK)) & _MASK)) & _MASK
        return ((t ^ (t >> 14)) & _MASK) / 4294967296

    def snapshot(self) -> int:
        return self.state

    @staticmethod
    def from_state(state: int) -> "SeededRng":
        rng = SeededRng(1)
        rng.state = (int(state) & _MASK) or 1
        return rng
