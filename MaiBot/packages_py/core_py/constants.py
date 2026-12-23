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

#: Scheduled hydration: one 500 mL "白开水" serving in each 4h window.
AUTO_DRINK_START_TICK = 6 * 3600
AUTO_DRINK_END_TICK = 22 * 3600
AUTO_DRINK_INTERVAL_TICKS = 4 * 3600
AUTO_DRINK_SLOTS = 4

#: Toilet-visit time additions, in world ticks (1 tick = 1 game second).
TOILET_FIRST_EXCRETION_TICKS = 60
TOILET_PRE_FLUSH_TICKS = 120
TOILET_POST_FLUSH_TICKS = 30
#: Additional time consumed after an incontinence episode.
INCONTINENCE_TIME_TICKS = 600
