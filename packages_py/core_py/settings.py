"""World settings container (mirrors ``settings.ts``)."""

from __future__ import annotations

from .nutrition import Nutrition
from .prompts import DEFAULT_NARRATION_SYSTEM_PROMPT


class WorldSettings:
    tps: float = 20
    autoEatEnabled: bool = True
    Duplication: float = 1
    oneDayNutrition: Nutrition
    vitaminDExcessThreshold: float = 1250
    MaxStoolTokensPerSplit: int = 2000
    TimelineMaxEvents: int = 1000
    narrationSystemPrompt: str = DEFAULT_NARRATION_SYSTEM_PROMPT

    def __init__(
        self,
        tps: float | None = None,
        autoEatEnabled: bool | None = None,
        Duplication: float | None = None,
        oneDayNutrition: Nutrition | dict | None = None,
        vitaminDExcessThreshold: float | None = None,
        MaxStoolTokensPerSplit: int | None = None,
        TimelineMaxEvents: int | None = None,
        narrationSystemPrompt: str | None = None,
    ) -> None:
        self.tps = 20 if tps is None else tps
        self.autoEatEnabled = True if autoEatEnabled is None else autoEatEnabled
        self.Duplication = 1 if Duplication is None else Duplication
        self.oneDayNutrition = (
            Nutrition() if oneDayNutrition is None else Nutrition.from_data(oneDayNutrition)
        )
        self.vitaminDExcessThreshold = (
            1250 if vitaminDExcessThreshold is None else vitaminDExcessThreshold
        )
        self.MaxStoolTokensPerSplit = (
            2000 if MaxStoolTokensPerSplit is None else MaxStoolTokensPerSplit
        )
        self.TimelineMaxEvents = 1000 if TimelineMaxEvents is None else TimelineMaxEvents
        self.narrationSystemPrompt = (
            DEFAULT_NARRATION_SYSTEM_PROMPT
            if narrationSystemPrompt is None
            else narrationSystemPrompt
        )

    def to_json(self) -> dict:
        return {
            "tps": self.tps,
            "autoEatEnabled": self.autoEatEnabled,
            "Duplication": self.Duplication,
            "oneDayNutrition": self.oneDayNutrition.to_json(),
            "vitaminDExcessThreshold": self.vitaminDExcessThreshold,
            "MaxStoolTokensPerSplit": self.MaxStoolTokensPerSplit,
            "TimelineMaxEvents": self.TimelineMaxEvents,
            "narrationSystemPrompt": self.narrationSystemPrompt,
        }


def create_default_world_settings() -> WorldSettings:
    return WorldSettings()
