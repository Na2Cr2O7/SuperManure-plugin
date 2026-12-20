import { DAY_TICKS } from './constants.js';
import type { Body } from './body.js';
import {
  Consumable,
  GlycerinSuppository,
  Lactulose,
  Montmorillonite,
} from './consumables.js';
import {
  PRESET_FACTORIES,
  previewStool,
} from './presets.js';
import { StoolToken } from './stool.js';
import type { World } from './world.js';

export interface BodySummary {
  id: string;
  name: string;
  description: string;
  day: number;
  dayTick: number;
  worldTick: number;
  tps: number;
  nutrition: Record<string, number>;
  oneDayNutrition: Record<string, number>;
  saturation: number;
  inToilet: boolean;
  urination: number;
  urinaryBladderReflact: number;
  incontinenceUrinary: number;
  solidMass: number;
  defecationReflact: number;
  incontinenceDefecation: number;
  solidTokenCount: number;
  gasTokenCount: number;
  gasVolume: number;
  stomachCount: number;
  diningCount: number;
  currentEating: string | null;
  diningTable: DiningTableSummaryItem[];
  stomach: StomachSummaryItem[];
  antiBowelSyndrome: number;
  intestineDefense: number;
  defenseRecoverDays: number;
  vitaminDExcessRatio: number;
  DefaultManureFactor: number;
  narrationMode: string;
  timelineCount: number;
  lastMessage: string;
  lastGenerationError: string | null;
  toilet: {
    health: number;
    locked: boolean;
    canFlush: boolean;
    cloggedFactor: number;
    stink: number;
    stinkMax: number;
    stockCount: number;
    solidMass: number;
    gasVolume: number;
    urineVolume: number;
    maxStockStool: number;
    overflowCount: number;
  } | null;
}

/** One full serving waiting on (or currently leaving) the dining table. */
export interface DiningTableSummaryItem {
  displayName: string;
  kind: string;
  /** Remaining bites in this serving. */
  slice: number;
  defaultSlice: number;
  takeInterval: number;
  digestElapse: number;
  active: boolean;
  /** Ticks until the active item's next bite; null for queued items. */
  nextBiteIn: number | null;
}

/** One bite waiting in (or currently moving through) the stomach. */
export interface StomachSummaryItem {
  displayName: string;
  kind: string;
  /** 1-based bite number within its source serving. */
  bite: number;
  defaultSlice: number;
  digestElapse: number;
  digestSpent: number;
  digestProgress: number;
  /** Ticks left for the active bite; null while it is queued behind another. */
  digestRemainingTicks: number | null;
  active: boolean;
}

export function getBodySummary(world: World, bodyId = 'default'): BodySummary {
  const body = world.bodies.get(bodyId);
  if (!body) throw new Error(`身体不存在：${bodyId}`);
  const solidTokens = body.largeIntestine.filter((token) => !token.isGas);
  const gasTokens = body.largeIntestine.filter((token) => token.isGas);
  let gasVolume = 0;
  for (const token of gasTokens) gasVolume += token.vol;
  const eating = body.diningTable.front();
  const diningTable = body.diningTable.toArray().map((item, index): DiningTableSummaryItem => {
    const active = index === 0;
    return {
      displayName: item.displayName,
      kind: item.kind,
      slice: item.slice,
      defaultSlice: item.DefaultSlice,
      takeInterval: item.TakeInterval,
      digestElapse: item.DigestElapse,
      active,
      nextBiteIn: active ? Math.max(0, item.prevTick + item.TakeInterval - item.tick) : null,
    };
  });
  const stomach = body.stomach.toArray().map((item, index): StomachSummaryItem => {
    const active = index === 0;
    const spent = Math.max(0, item.tick - item.prevTick);
    const elapsed = Math.max(1, item.DigestElapse);
    return {
      displayName: item.displayName,
      kind: item.kind,
      bite: Math.max(1, item.DefaultSlice - item.slice),
      defaultSlice: item.DefaultSlice,
      digestElapse: item.DigestElapse,
      digestSpent: spent,
      digestProgress: Math.max(0, Math.min(100, (spent / elapsed) * 100)),
      digestRemainingTicks: active ? Math.max(0, item.DigestElapse - spent) : null,
      active,
    };
  });
  const toilet = body.toilet;
  let toiletSummary: BodySummary['toilet'] = null;
  if (toilet) {
    let solidMass = 0;
    let gasVolumeInToilet = 0;
    let urineVolume = 0;
    for (const item of toilet.stock) {
      if (item instanceof StoolToken) {
        if (item.isGas) gasVolumeInToilet += item.vol;
        else solidMass += item.mess;
      } else if (typeof item === 'number') {
        urineVolume += item;
      }
    }
    toiletSummary = {
      health: toilet.health,
      locked: toilet.locked,
      canFlush: toilet.CanFlush,
      cloggedFactor: toilet.DefaultCloggedFactor,
      stink: toilet.stink,
      stinkMax: toilet.StinkMax,
      stockCount: toilet.stock.length,
      solidMass,
      gasVolume: gasVolumeInToilet,
      urineVolume,
      maxStockStool: toilet.MaxStockStool,
      overflowCount: toilet.overflow.length,
    };
  }
  return {
    id: body.id,
    name: body.name,
    description: body.description,
    day: body.day,
    dayTick: body.dayTick,
    worldTick: world.elapsed,
    tps: world.settings.tps,
    nutrition: { ...body.nutrition.toJSON() },
    oneDayNutrition: { ...world.settings.oneDayNutrition.toJSON() },
    saturation: body.saturation,
    inToilet: body.inToilet,
    urination: body.urination,
    urinaryBladderReflact: body.UrinaryBladderReflact,
    incontinenceUrinary: body.IncontinenceUrinary,
    solidMass: body.solidMass(),
    defecationReflact: body.DefecationReflact,
    incontinenceDefecation: body.IncontinenceDefecation,
    solidTokenCount: solidTokens.length,
    gasTokenCount: gasTokens.length,
    gasVolume,
    stomachCount: body.stomach.length,
    diningCount: body.diningTable.length,
    currentEating: eating
      ? `${eating.displayName}（剩余 ${eating.slice}/${eating.DefaultSlice} 口）`
      : null,
    diningTable,
    stomach,
    antiBowelSyndrome: body.antiBowelSyndrome,
    intestineDefense: body.IntestineDefense,
    defenseRecoverDays: body.DefenseRecoverDays,
    vitaminDExcessRatio: body.getVitaminDExcessRatio(),
    DefaultManureFactor: body.DefaultManureFactor,
    narrationMode: world.settings.narrationMode,
    timelineCount: body.timeline.length,
    lastMessage: body.lastMessage,
    lastGenerationError: body.lastGenerationError,
    toilet: toiletSummary,
  };
}

export interface PresetSummary {
  name: string;
  displayName: string;
  kind: 'consumable' | 'glycerin' | 'lactulose' | 'montmorillonite';
  nutrition: Record<string, number>;
  nutritionText: string;
  saturation: number;
  solidMass: number;
  bristolStoolScale: number;
  gasPoss: number;
  gasVolume: number;
  urine: number;
  slice: number;
  takeInterval: number;
  digestElapse: number;
  effect: string | null;
}

export function getPresetSummaries(world: World): PresetSummary[] {
  const out: PresetSummary[] = [];
  const dup = world.settings.Duplication;
  for (const [name, factory] of Object.entries(PRESET_FACTORIES)) {
    const item: Consumable = factory(world.settings);
    const token = previewStool(item, world.settings);
    let effect: string | null = null;
    if (item instanceof GlycerinSuppository) effect = `damage(${item.DamageValue})`;
    else if (item instanceof Lactulose) effect = `最后一口 damage(${item.DamageValue})`;
    else if (item instanceof Montmorillonite) effect = `heal(${item.HealValue})`;
    out.push({
      name,
      displayName: item.displayName,
      kind: item.kind,
      nutrition: { ...item.nutrition.toJSON() },
      nutritionText: item.nutrition.toString(),
      saturation: item.saturation,
      solidMass: token.mess,
      bristolStoolScale: item.bristolStoolScale,
      gasPoss: item.GasPoss,
      gasVolume: item.GasVol * dup,
      urine: item.urination * dup,
      slice: item.DefaultSlice,
      takeInterval: item.TakeInterval,
      digestElapse: item.DigestElapse,
      effect,
    });
  }
  return out;
}
