import {
  Consumable,
  ConsumableRegistry,
  GlycerinSuppository,
  Lactulose,
  Montmorillonite,
} from './consumables.js';
import { Nutrition } from './nutrition.js';
import { createDefaultWorldSettings, type WorldSettings } from './settings.js';
import { StoolToken } from './stool.js';

export const BRISTOL_FIRM = 300;
export const BRISTOL_LOOSE = 650;
export const BRISTOL_TOKEN_DEFAULT = 420;

export type PresetFactory = (settings: WorldSettings) => Consumable;

interface MakeOptions {
  DefaultSlice?: number;
  TakeInterval?: number;
  DigestElapse?: number;
  GasPoss?: number;
  GasVol?: number;
  bristolStoolScale?: number;
  UrineRatio?: number;
  urination?: number | null;
  autoSelect?: boolean;
}

function make(
  displayName: string,
  nutrition: Nutrition,
  options: MakeOptions = {},
): Consumable {
  const c = new Consumable(displayName, nutrition, options.urination ?? null);
  c.DefaultSlice = options.DefaultSlice ?? 20;
  c.slice = c.DefaultSlice;
  c.TakeInterval = options.TakeInterval ?? 12;
  c.DigestElapse = options.DigestElapse ?? 30;
  c.GasPoss = options.GasPoss ?? 25.0;
  c.GasVol = options.GasVol ?? 200.0;
  c.bristolStoolScale = options.bristolStoolScale ?? 570;
  c.UrineRatio = options.UrineRatio ?? 0.25;
  c.autoSelect = options.autoSelect ?? true;
  if (options.urination === undefined || options.urination === null) {
    c.urination = nutrition.hydrogenoxide * c.UrineRatio;
  }
  return c;
}

const DEFAULT_SETTINGS = createDefaultWorldSettings();

// ---------------------------------------------------------------- 主食
export function whiteRice(): Consumable {
  return make(
    '白米饭',
    new Nutrition({
      carbohydrate: 56, protein: 5, fat: 0.6, vitaminD: 0, hydrogenoxide: 230, fiber: 0.6,
    }),
    { GasPoss: 10, GasVol: 120 },
  );
}

export function steamedBun(): Consumable {
  return make(
    '馒头',
    new Nutrition({
      carbohydrate: 47, protein: 7, fat: 1, vitaminD: 0, hydrogenoxide: 47, fiber: 1.3,
    }),
    { GasPoss: 12, GasVol: 150 },
  );
}

export function sweetPotato(): Consumable {
  return make(
    '红薯',
    new Nutrition({
      carbohydrate: 41, protein: 2.4, fat: 0.2, vitaminD: 0, hydrogenoxide: 154, fiber: 3,
    }),
    { GasPoss: 50, GasVol: 350, bristolStoolScale: 600 },
  );
}

export function oatmeal(): Consumable {
  return make(
    '燕麦粥',
    new Nutrition({
      carbohydrate: 20, protein: 4, fat: 2, vitaminD: 0, hydrogenoxide: 255, fiber: 3,
    }),
    { TakeInterval: 8, DigestElapse: 20, GasPoss: 30, GasVol: 220 },
  );
}

// ---------------------------------------------------------------- 蛋白
export function egg(): Consumable {
  return make(
    '鸡蛋',
    new Nutrition({
      carbohydrate: 1, protein: 13, fat: 9, vitaminD: 2, hydrogenoxide: 75, fiber: 0,
    }),
    { GasPoss: 8, GasVol: 100, bristolStoolScale: 420 },
  );
}

export function chickenBreast(): Consumable {
  return make(
    '鸡胸肉',
    new Nutrition({
      carbohydrate: 0, protein: 30, fat: 5, vitaminD: 0, hydrogenoxide: 90, fiber: 0,
    }),
    { GasPoss: 8, GasVol: 100, bristolStoolScale: 400 },
  );
}

export function braisedPork(): Consumable {
  return make(
    '红烧肉',
    new Nutrition({
      carbohydrate: 5, protein: 15, fat: 40, vitaminD: 0, hydrogenoxide: 60, fiber: 0,
    }),
    {
      DigestElapse: 45,
      GasPoss: 15,
      GasVol: 180,
      bristolStoolScale: BRISTOL_LOOSE - 30,
    },
  );
}

// ---------------------------------------------------------------- 蔬果
export function cabbage(): Consumable {
  return make(
    '白菜',
    new Nutrition({
      carbohydrate: 6, protein: 3, fat: 0.2, vitaminD: 0, hydrogenoxide: 285, fiber: 3,
    }),
    { TakeInterval: 8, GasPoss: 35, GasVol: 250, bristolStoolScale: 520 },
  );
}

export function apple(): Consumable {
  return make(
    '苹果',
    new Nutrition({
      carbohydrate: 27, protein: 0.5, fat: 0.3, vitaminD: 0, hydrogenoxide: 170, fiber: 4,
    }),
    { GasPoss: 20, GasVol: 180, bristolStoolScale: 550 },
  );
}

export function banana(): Consumable {
  return make(
    '香蕉',
    new Nutrition({
      carbohydrate: 27, protein: 1.3, fat: 0.4, vitaminD: 0, hydrogenoxide: 90, fiber: 3,
    }),
    { GasPoss: 12, GasVol: 120, bristolStoolScale: 350 },
  );
}

export function dragonFruit(): Consumable {
  return make(
    '火龙果',
    new Nutrition({
      carbohydrate: 26, protein: 2, fat: 0.4, vitaminD: 0, hydrogenoxide: 170, fiber: 3.4,
    }),
    { GasPoss: 28, GasVol: 220, bristolStoolScale: BRISTOL_LOOSE },
  );
}

// ---------------------------------------------------------------- 饮品
export function soyMilk(): Consumable {
  return make(
    '豆浆',
    new Nutrition({
      carbohydrate: 6, protein: 9, fat: 5, vitaminD: 0, hydrogenoxide: 290, fiber: 1,
    }),
    {
      TakeInterval: 8,
      DigestElapse: 20,
      GasPoss: 45,
      GasVol: 300,
      bristolStoolScale: 540,
    },
  );
}

export function milk(): Consumable {
  return make(
    '牛奶',
    new Nutrition({
      carbohydrate: 12, protein: 8, fat: 8, vitaminD: 2.5, hydrogenoxide: 220, fiber: 0,
    }),
    {
      TakeInterval: 8,
      DigestElapse: 20,
      GasPoss: 18,
      GasVol: 160,
      bristolStoolScale: 550,
    },
  );
}

export function water(): Consumable {
  return make(
    '白开水',
    new Nutrition({
      carbohydrate: 0, protein: 0, fat: 0, vitaminD: 0, hydrogenoxide: 500, fiber: 0,
    }),
    { DefaultSlice: 10, TakeInterval: 6, DigestElapse: 10, GasPoss: 0, GasVol: 0 },
  );
}

// ---------------------------------------------------------------- 刺激 / 保健
export function spicyStrips(): Consumable {
  return make(
    '辣条',
    new Nutrition({
      carbohydrate: 45, protein: 8, fat: 20, vitaminD: 0, hydrogenoxide: 20, fiber: 3,
    }),
    {
      DigestElapse: 40,
      GasPoss: 35,
      GasVol: 260,
      bristolStoolScale: BRISTOL_LOOSE - 30,
    },
  );
}

export function codLiverOil(): Consumable {
  return make(
    '鱼肝油',
    new Nutrition({
      carbohydrate: 0, protein: 0, fat: 10, vitaminD: 20, hydrogenoxide: 0, fiber: 0,
    }),
    {
      DefaultSlice: 10,
      TakeInterval: 4,
      DigestElapse: 20,
      GasPoss: 0,
      GasVol: 0,
      bristolStoolScale: BRISTOL_TOKEN_DEFAULT,
    },
  );
}

export function fiberSupplement(): Consumable {
  return make(
    '膳食纤维补剂',
    new Nutrition({
      carbohydrate: 1, protein: 0, fat: 0, vitaminD: 0, hydrogenoxide: 2, fiber: 6,
    }),
    { DefaultSlice: 2, TakeInterval: 8, DigestElapse: 25 },
  );
}

// ---------------------------------------------------------------- 创造模式
export function recommendedDaily(settings: WorldSettings = DEFAULT_SETTINGS): Consumable {
  const need = settings.oneDayNutrition;
  return make(
    '推荐一日膳食',
    new Nutrition({
      carbohydrate: need.carbohydrate,
      protein: need.protein,
      fat: need.fat,
      vitaminD: need.vitaminD,
      hydrogenoxide: need.hydrogenoxide,
      fiber: need.fiber,
    }),
    { autoSelect: false },
  );
}

export function maximumCarbohydrate(): Consumable {
  return make(
    '超级碳水大炸弹',
    new Nutrition({
      carbohydrate: 542, protein: 0, fat: 0, vitaminD: 0, hydrogenoxide: 0, fiber: 0,
    }),
    { GasPoss: 10, GasVol: 120, autoSelect: false },
  );
}

export function nuclearCodLiverOil(): Consumable {
  return make(
    '核能鱼肝油',
    new Nutrition({
      carbohydrate: 0, protein: 0, fat: 0, vitaminD: 100, hydrogenoxide: 0, fiber: 0,
    }),
    {
      DefaultSlice: 10,
      TakeInterval: 4,
      DigestElapse: 20,
      GasPoss: 0,
      GasVol: 0,
      bristolStoolScale: BRISTOL_TOKEN_DEFAULT,
      autoSelect: false,
    },
  );
}

export function bombFiredChicken(): Consumable {
  return make(
    '轰炸大炸鸡',
    new Nutrition({
      carbohydrate: 0, protein: 0, fat: 350, vitaminD: 0, hydrogenoxide: 0, fiber: 0,
    }),
    { GasPoss: 8, GasVol: 100, bristolStoolScale: 400, autoSelect: false },
  );
}

export function energeticProtein(): Consumable {
  return make(
    '聚能大蛋白糕',
    new Nutrition({
      carbohydrate: 0, protein: 400, fat: 0, vitaminD: 0, hydrogenoxide: 0, fiber: 0,
    }),
    { GasPoss: 8, GasVol: 100, bristolStoolScale: 400, autoSelect: false },
  );
}

export function bigWater(): Consumable {
  return make(
    '白开水(大容量)',
    new Nutrition({
      carbohydrate: 0, protein: 0, fat: 0, vitaminD: 0, hydrogenoxide: 4000, fiber: 0,
    }),
    { DefaultSlice: 20, TakeInterval: 1, DigestElapse: 10, GasPoss: 0, GasVol: 0, autoSelect: false },
  );
}

export function superFiberSupplement(): Consumable {
  return make(
    '超级膳食纤维补剂',
    new Nutrition({
      carbohydrate: 0, protein: 0, fat: 0, vitaminD: 0, hydrogenoxide: 0, fiber: 700,
    }),
    { autoSelect: false },
  );
}

// Old spellings kept as aliases.
export const maximumCarbonhydrate = maximumCarbohydrate;
export const nuclearcodLiverOil = nuclearCodLiverOil;

// ---------------------------------------------------------------- 药品
export function glycerinSuppository(): Consumable {
  return new GlycerinSuppository();
}

export function lactulose(): Consumable {
  return new Lactulose();
}

export function montmorillonite(): Consumable {
  return new Montmorillonite();
}

// ---------------------------------------------------------------- 目录
export const PRESET_FACTORIES: Record<string, PresetFactory> = {
  [whiteRice().displayName]: whiteRice,
  [steamedBun().displayName]: steamedBun,
  [sweetPotato().displayName]: sweetPotato,
  [oatmeal().displayName]: oatmeal,
  [egg().displayName]: egg,
  [chickenBreast().displayName]: chickenBreast,
  [braisedPork().displayName]: braisedPork,
  [cabbage().displayName]: cabbage,
  [apple().displayName]: apple,
  [banana().displayName]: banana,
  [dragonFruit().displayName]: dragonFruit,
  [soyMilk().displayName]: soyMilk,
  [milk().displayName]: milk,
  [water().displayName]: water,
  [spicyStrips().displayName]: spicyStrips,
  [codLiverOil().displayName]: codLiverOil,
  [fiberSupplement().displayName]: fiberSupplement,
  [recommendedDaily().displayName]: recommendedDaily,
  [maximumCarbohydrate().displayName]: maximumCarbohydrate,
  [nuclearCodLiverOil().displayName]: nuclearCodLiverOil,
  [energeticProtein().displayName]: energeticProtein,
  [bombFiredChicken().displayName]: bombFiredChicken,
  [bigWater().displayName]: bigWater,
  [superFiberSupplement().displayName]: superFiberSupplement,
  [glycerinSuppository().displayName]: glycerinSuppository,
  [lactulose().displayName]: lactulose,
  [montmorillonite().displayName]: montmorillonite,
};

export const PRESETS = PRESET_FACTORIES;

export function presetNames(): string[] {
  return Object.keys(PRESET_FACTORIES);
}

export function createPreset(
  name: string,
  count = 1,
  settings: WorldSettings = DEFAULT_SETTINGS,
): Consumable[] {
  const factory = PRESET_FACTORIES[name];
  if (!factory) {
    throw new Error(`未知预设 ${JSON.stringify(name)}；可选：${presetNames().join('、')}`);
  }
  const n = Math.max(0, Math.trunc(count));
  const out: Consumable[] = [];
  for (let i = 0; i < n; i += 1) out.push(factory(settings));
  return out;
}

export function createPresets(
  count = 1,
  settings: WorldSettings = DEFAULT_SETTINGS,
): Consumable[] {
  const n = Math.max(0, Math.trunc(count));
  const out: Consumable[] = [];
  for (let i = 0; i < n; i += 1) {
    for (const factory of Object.values(PRESET_FACTORIES)) {
      out.push(factory(settings));
    }
  }
  return out;
}

export interface PresetRegistryTarget {
  settings: WorldSettings;
  registry: ConsumableRegistry;
}

export function registerPresets(target: PresetRegistryTarget): Consumable[] {
  const items = createPresets(1, target.settings);
  for (const item of items) target.registry.register(item);
  return items;
}

export function previewStool(consumable: Consumable, settings: WorldSettings = DEFAULT_SETTINGS): StoolToken {
  const token = new StoolToken();
  token.mess = consumable.DefectateMess * settings.Duplication;
  token.vol = 0.0;
  token.bristolStoolScale = consumable.bristolStoolScale;
  return token;
}

export const EpreviewStool = previewStool;
