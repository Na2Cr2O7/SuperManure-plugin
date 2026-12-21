import { Nutrition } from './nutrition.js';
import { DEFAULT_NARRATION_SYSTEM_PROMPT } from './prompts.js';

export interface WorldSettings {
  tps: number;
  /** Master switch for automatic hunger/meal food selection. */
  autoEatEnabled: boolean;
  Duplication: number;
  oneDayNutrition: Nutrition;
  MaxStoolTokensPerSplit: number;
  TimelineMaxEvents: number;
  /** System prompt for on-demand narration; {{name}} and {{description}} are placeholders. */
  narrationSystemPrompt: string;
}

export function createDefaultWorldSettings(): WorldSettings {
  return {
    tps: 20,
    autoEatEnabled: true,
    Duplication: 1,
    oneDayNutrition: new Nutrition(),
    MaxStoolTokensPerSplit: 2000,
    TimelineMaxEvents: 1000,
    narrationSystemPrompt: DEFAULT_NARRATION_SYSTEM_PROMPT,
  };
}
