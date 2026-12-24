import {
  AUTO_EAT_HUNGER_THRESHOLD,
  AUTO_EAT_MEAL_TARGET,
  DAY_TICKS,
} from './constants.js';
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
import { fixed, formatElapsed, formatHMS } from './util.js';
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
  autoEatTarget: number | null;
  inToilet: boolean;
  autoFlushToilet: boolean;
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
  largeIntestine: LargeIntestineSummaryItem[];
  antiBowelSyndrome: number;
  intestineDefense: number;
  defenseRecoverDays: number;
  vitaminDExcessRatio: number;
  lastDefecationTick: number | null;
  sinceLastDefecationTicks: number | null;
  DefaultManureFactor: number;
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
    gasCount: number;
    solidMass: number;
    gasVolume: number;
    urineVolume: number;
    maxStockStool: number;
    overflowCount: number;
  } | null;
}

/** One full serving waiting on (or currently leaving) the dining table. */
export interface DiningTableSummaryItem {
  key: string;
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
  key: string;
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

/** One stool or gas token currently held by the large intestine. */
export interface LargeIntestineSummaryItem {
  index: number;
  key: string;
  isGas: boolean;
  mess: number;
  vol: number;
  bristolStoolScale: number;
  fluidP: number;
  skatole: number;
  elapsed: number;
  dehydrationResistance: number;
}

/**
 * Stable keys let the creative UI delete the item the user actually saw,
 * without treating quickly changing clocks or digest progress as identity.
 */
export function diningTableItemKey(item: Consumable): string {
  return JSON.stringify([
    'dining',
    item.kind,
    item.displayName,
    item.DefaultSlice,
    item.TakeInterval,
    item.DigestElapse,
  ]);
}

export function stomachItemKey(item: Consumable): string {
  return JSON.stringify([
    'stomach',
    item.kind,
    item.displayName,
    item.DefaultSlice,
    item.slice,
    item.DigestElapse,
  ]);
}

export function largeIntestineTokenKey(token: StoolToken): string {
  return JSON.stringify([
    'large',
    token.isGas,
    token.mess,
    token.vol,
    token.bristolStoolScale,
    token.dehydrationResistance,
  ]);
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
      key: diningTableItemKey(item),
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
      key: stomachItemKey(item),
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
  const largeIntestine = body.largeIntestine.toArray().map((token, index): LargeIntestineSummaryItem => ({
    index,
    key: largeIntestineTokenKey(token),
    isGas: token.isGas,
    mess: token.mess,
    vol: token.vol,
    bristolStoolScale: token.bristolStoolScale,
    fluidP: token.fluidP,
    skatole: token.skatole,
    elapsed: token.elapsed,
    dehydrationResistance: token.dehydrationResistance,
  }));
  const toilet = body.toilet;
  let toiletSummary: BodySummary['toilet'] = null;
  if (toilet) {
    let solidMass = 0;
    let gasVolumeInToilet = 0;
    let gasCountInToilet = 0;
    let urineVolume = 0;
    for (const item of toilet.stock) {
      if (item instanceof StoolToken) {
        if (item.isGas) {
          gasVolumeInToilet += item.vol;
          gasCountInToilet += 1;
        }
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
      stockCount: toilet.storedItemCount(),
      gasCount: gasCountInToilet,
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
    autoEatTarget: body.autoEatTarget,
    inToilet: body.inToilet,
    autoFlushToilet: body.autoFlushToilet,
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
    largeIntestine,
    antiBowelSyndrome: body.antiBowelSyndrome,
    intestineDefense: body.IntestineDefense,
    defenseRecoverDays: body.DefenseRecoverDays,
    vitaminDExcessRatio: body.getVitaminDExcessRatio(),
    lastDefecationTick: body.lastDefecationTick,
    sinceLastDefecationTicks: body.getTicksSinceLastDefecation(),
    DefaultManureFactor: body.DefaultManureFactor,
    timelineCount: body.timeline.length,
    lastMessage: body.lastMessage,
    lastGenerationError: body.lastGenerationError,
    toilet: toiletSummary,
  };
}

export interface PresetSummary {
  name: string;
  displayName: string;
  source: 'builtin' | 'custom';
  autoSelect: boolean;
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
      source: 'builtin',
      autoSelect: world.autoSelectPresets.has(name),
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
  for (const custom of world.customConsumables) {
    const item = custom.clone();
    const token = previewStool(item, world.settings);
    out.push({
      name: item.displayName,
      displayName: item.displayName,
      source: 'custom',
      autoSelect: item.autoSelect,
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
      effect: null,
    });
  }
  return out;
}

/**
 * Compact, self-contained role state intended for host context injection at
 * the start of a conversation turn. It is not a narration prompt and does not
 * mutate the world.
 */
export function buildRoleStateReport(world: World, bodyId = 'default'): string {
  const summary = getBodySummary(world, bodyId);
  const hunger = summary.saturation < AUTO_EAT_HUNGER_THRESHOLD ? '（饥饿）' : '';
  const autoEat = !world.settings.autoEatEnabled
    ? '总开关关闭'
    : (summary.autoEatTarget === null
      ? '未触发'
      : `目标 ≥${summary.autoEatTarget}（${summary.autoEatTarget >= AUTO_EAT_MEAL_TARGET ? '正餐' : '饥饿'}）`);
  const toilet = summary.toilet
    ? `厕所健康 ${fixed(summary.toilet.health, 1)}/100，臭味 ${fixed(summary.toilet.stink, 1)}/100`
      + `${summary.toilet.locked ? '，已锁定' : ''}${summary.toilet.canFlush ? '' : '，停水'}`
    : '无厕所';
  const eating = summary.currentEating
    ? `，正在吃 ${summary.currentEating}`
    : '';
  const sinceLastDefecation = summary.sinceLastDefecationTicks === null
    ? '尚无排便记录'
    : formatElapsed(summary.sinceLastDefecationTicks);
  return [
    `角色：${summary.name}`,
    `时间：第 ${summary.day + 1} 天 ${formatHMS(summary.dayTick)}｜饱腹度 ${fixed(summary.saturation, 1)}/100${hunger}｜进餐：${autoEat}`,
    `消化：餐桌待食 ${summary.diningCount} 份${eating}；胃内 ${summary.stomachCount} 口｜${summary.inToilet ? '在厕所' : '不在厕所'}｜冲水：${summary.autoFlushToilet ? '开' : '关'}`,
    `排泄：膀胱 ${fixed(summary.urination, 1)}/${fixed(summary.urinaryBladderReflact, 1)} mL；大肠固体 ${fixed(summary.solidMass, 1)}/${fixed(summary.defecationReflact, 1)} g；距上次排便：${sinceLastDefecation}；${toilet}`,
    `身体：抗肠易激 ${fixed(summary.antiBowelSyndrome, 1)}/100，肠防御 ${fixed(summary.intestineDefense, 2)}`,
  ].join('\n');
}
