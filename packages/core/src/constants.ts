export const DAY_TICKS = 86400;

export const SNAPSHOT_VERSION = 1;

/** Seconds after midnight for the three automatic meal opportunities. */
export const MEAL_TICKS = [7 * 3600 + 30 * 60, 12 * 3600 + 30 * 60, 18 * 3600 + 30 * 60] as const;

export const AUTO_EAT_HUNGER_THRESHOLD = 20;
export const AUTO_EAT_HUNGER_TARGET = 30;
export const AUTO_EAT_MEAL_TARGET = 90;

/** Scheduled hydration: one 500 mL "白开水" serving in each 4h window. */
export const AUTO_DRINK_START_TICK = 6 * 3600;
export const AUTO_DRINK_END_TICK = 22 * 3600;
export const AUTO_DRINK_INTERVAL_TICKS = 4 * 3600;
export const AUTO_DRINK_SLOTS = 4;

/** Toilet-visit time additions, in world ticks (1 tick = 1 game second). */
export const TOILET_FIRST_EXCRETION_TICKS = 60;
export const TOILET_PRE_FLUSH_TICKS = 120;
export const TOILET_POST_FLUSH_TICKS = 30;
/** Additional time consumed after an incontinence episode. */
export const INCONTINENCE_TIME_TICKS = 600;
