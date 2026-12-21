"""Shared constants (mirrors ``packages/core/src/constants.ts``)."""

DAY_TICKS = 86400

SNAPSHOT_VERSION = 1

#: Seconds after midnight for the three automatic meal opportunities.
MEAL_TICKS = (
    7 * 3600 + 30 * 60,
    12 * 3600 + 30 * 60,
    18 * 3600 + 30 * 60,
)

AUTO_EAT_HUNGER_THRESHOLD = 20
AUTO_EAT_HUNGER_TARGET = 30
AUTO_EAT_MEAL_TARGET = 90
