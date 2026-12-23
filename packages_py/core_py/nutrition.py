"""Nutrition model (mirrors ``nutrition.ts``)."""

from __future__ import annotations

import math
from typing import Any, Mapping

from .util import js_num, js_round, round_to

NUTRITION_FIELDS = (
    "carbohydrate",
    "protein",
    "fat",
    "vitaminD",
    "hydrogenoxide",
    "fiber",
)


class Nutrition:
    """Nutrition content of one serving / daily need.

    Constructor accepts a partial mapping and/or keyword overrides, e.g.
    ``Nutrition({"fiber": 6})`` or ``Nutrition(carbohydrate=56, protein=5)``.
    Missing fields fall back to the prototype defaults.
    """

    def __init__(
        self,
        init: Mapping[str, Any] | None = None,
        **overrides: Any,
    ) -> None:
        data: dict[str, Any] = {}
        if init is not None:
            data.update(init)
        data.update(overrides)

        def pick(key: str, default: float) -> float:
            value = data.get(key)
            return default if value is None else value

        self.carbohydrate = pick("carbohydrate", 293)
        self.protein = pick("protein", 55)
        self.fat = pick("fat", 40)
        self.vitaminD = pick("vitaminD", 10)
        self.hydrogenoxide = pick("hydrogenoxide", 1650)
        self.fiber = pick("fiber", 30)

    @staticmethod
    def zero() -> "Nutrition":
        return Nutrition(
            {
                "carbohydrate": 0,
                "protein": 0,
                "fat": 0,
                "vitaminD": 0,
                "hydrogenoxide": 0,
                "fiber": 0,
            }
        )

    @staticmethod
    def from_data(data: Mapping[str, Any] | "Nutrition" | None) -> "Nutrition":
        if isinstance(data, Nutrition):
            return data.clone()
        return Nutrition(data)

    # TS name alias
    from_json = from_data

    def clone(self) -> "Nutrition":
        return Nutrition(self.to_json())

    def to_json(self) -> dict[str, float]:
        return {
            "carbohydrate": self.carbohydrate,
            "protein": self.protein,
            "fat": self.fat,
            "vitaminD": self.vitaminD,
            "hydrogenoxide": self.hydrogenoxide,
            "fiber": self.fiber,
        }

    toJSON = to_json

    def to_string(self) -> str:
        return (
            f"[糖类:{js_num(self.carbohydrate)}g,脂肪:{js_num(self.fat)}g,"
            f"蛋白质:{js_num(self.protein)}g,维生素D:{js_num(self.vitaminD)}μg,"
            f"水:{js_num(self.hydrogenoxide)}ml,膳食纤维:{js_num(self.fiber)}g]"
        )

    def __str__(self) -> str:
        return self.to_string()

    def stool_mess_factor(self) -> float:
        """Estimated solid stool factor for one whole serving; 1 unit = 50 g wet stool."""
        factor = (
            self.fiber * 0.08
            + self.carbohydrate * 0.0016
            + self.protein * 0.0008
            + self.fat * 0.0006
        )
        return round_to(max(0, factor), 4)

    def saturation_factor(self) -> float:
        """Estimated satiety for one whole serving (1 kcal ≈ 0.04 satiety)."""
        kcal = self.carbohydrate * 4 + self.protein * 4 + self.fat * 9 + self.fiber * 2
        return kcal * 0.04


def estimate_bristol_stool_scale(nutrition: Any) -> float:
    """Heuristic Bristol estimate (internal ×100 scale) for one serving.

    Water and fiber soften stool when fiber has enough water/fat to bind it;
    excess unsupported fiber forms hard pellets, while high fat/protein pushes
    toward harder types. Carbs have only a small effect here because most of
    their contribution already shows up in stool mass (stoolMessFactor).
    Vitamin D is deliberately not included: its excess adjustment stays in
    Consumable.digest().
    """
    water = max(0, nutrition.hydrogenoxide)
    fiber = max(0, nutrition.fiber)
    fat = max(0, nutrition.fat)
    protein = max(0, nutrition.protein)
    carbohydrate = max(0, nutrition.carbohydrate)

    score = 4.2
    score += 0.65 * math.tanh(water / 300)
    supported_fiber = 3 + water / 50 + fat * 0.25
    score += 0.45 * math.tanh(fiber / 5)
    score -= 0.12 * max(0, fiber - supported_fiber)
    score += 0.0007 * min(carbohydrate, 300)
    score -= 0.012 * protein + 0.018 * fat
    return js_round(min(7, max(1, score)) * 100)
