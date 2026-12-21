export const DAY_TICKS = 86400;

export const SNAPSHOT_VERSION = 1;

/** Seconds after midnight for the three automatic meal opportunities. */
export const MEAL_TICKS = [7 * 3600 + 30 * 60, 12 * 3600 + 30 * 60, 18 * 3600 + 30 * 60] as const;

export const AUTO_EAT_HUNGER_THRESHOLD = 20;
export const AUTO_EAT_HUNGER_TARGET = 30;
export const AUTO_EAT_MEAL_TARGET = 90;
