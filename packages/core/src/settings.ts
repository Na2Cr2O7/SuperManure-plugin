import { Nutrition } from './nutrition.js';

export type NarrationMode = 'off' | 'important' | 'all';

export interface WorldSettings {
  tps: number;
  Duplication: number;
  oneDayNutrition: Nutrition;
  MaxStoolTokensPerSplit: number;
  TimelineMaxEvents: number;
  narrationMode: NarrationMode;
  /** Important-only narration is limited to one request per this many world ticks. */
  narrationThrottleTicks: number;
}

export function createDefaultWorldSettings(): WorldSettings {
  return {
    tps: 20,
    Duplication: 1,
    oneDayNutrition: new Nutrition(),
    MaxStoolTokensPerSplit: 2000,
    TimelineMaxEvents: 1000,
    narrationMode: 'off',
    narrationThrottleTicks: 1200,
  };
}
