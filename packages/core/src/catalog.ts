import { Consumable, type ConsumableJSON } from './consumables.js';
import { Nutrition, type NutritionData } from './nutrition.js';
import { PRESET_FACTORIES } from './presets.js';
import { createDefaultWorldSettings, type WorldSettings } from './settings.js';
import type { World } from './world.js';

export type ConsumableSource = 'builtin' | 'custom';

export interface AutoSelectCandidate {
  source: ConsumableSource;
  name: string;
  item: Consumable;
}

export interface CatalogMutationResult {
  ok: boolean;
  text: string;
  data?: unknown;
}

type InputRecord = Record<string, unknown>;

const MAX_NAME_LENGTH = 80;
const MAX_NUTRIENT_VALUE = 1_000_000_000;
const MAX_TICKS = 1_000_000_000;

function asRecord(value: unknown, label: string): InputRecord {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label}必须是对象`);
  }
  return value as InputRecord;
}

function asNumber(value: unknown, label: string): number {
  const number = typeof value === 'number'
    ? value
    : (typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN);
  if (!Number.isFinite(number)) throw new Error(`${label}必须是有限数字`);
  return number;
}

function numberInRange(value: unknown, label: string, min: number, max: number): number {
  const number = asNumber(value, label);
  if (number < min || number > max) throw new Error(`${label}必须在 ${min}–${max} 之间`);
  return number;
}

function integerInRange(value: unknown, label: string, min: number, max: number): number {
  const number = asNumber(value, label);
  if (!Number.isInteger(number) || number < min || number > max) {
    throw new Error(`${label}必须是 ${min}–${max} 的整数`);
  }
  return number;
}

function readNumber(
  record: InputRecord,
  key: string,
  label: string,
  min: number,
  max: number,
  fallback?: number,
): number {
  if ((record[key] === undefined || record[key] === null) && fallback !== undefined) {
    return fallback;
  }
  return numberInRange(record[key], label, min, max);
}

function readInteger(
  record: InputRecord,
  key: string,
  label: string,
  min: number,
  max: number,
  fallback: number,
): number {
  if (record[key] === undefined || record[key] === null) return fallback;
  return integerInRange(record[key], label, min, max);
}

function readBoolean(record: InputRecord, key: string, fallback: boolean): boolean {
  if (record[key] === undefined || record[key] === null) return fallback;
  if (typeof record[key] !== 'boolean') throw new Error('autoSelect 必须是 true 或 false');
  return record[key] as boolean;
}

function validateName(value: unknown): string {
  if (typeof value !== 'string') throw new Error('名称必须是字符串');
  const name = value.trim();
  if (name.length === 0) throw new Error('名称不能为空');
  if (name.length > MAX_NAME_LENGTH) throw new Error(`名称不能超过 ${MAX_NAME_LENGTH} 个字符`);
  if (/[\u0000-\u001f\u007f]/.test(name)) throw new Error('名称不能包含控制字符');
  return name;
}

export function isBuiltinPresetName(name: string): boolean {
  return Object.prototype.hasOwnProperty.call(PRESET_FACTORIES, name);
}

/** Built-in presets whose factory defaults to participating in automatic selection. */
export function defaultAutoSelectPresetNames(): string[] {
  const names: string[] = [];
  for (const [name, factory] of Object.entries(PRESET_FACTORIES)) {
    if (factory(createDefaultWorldSettings()).autoSelect) names.push(name);
  }
  return names;
}

export function getCustomConsumable(world: World, name: string): Consumable | undefined {
  return world.customConsumables.find((item) => item.displayName === name);
}

/**
 * Resolve a built-in or custom template into fresh consumables for eating,
 * creative-mode insertion, or preview. Built-ins always win on a name clash.
 */
export function createConsumablesForWorld(
  world: World,
  name: string,
  count = 1,
  settings: WorldSettings = world.settings,
): Consumable[] {
  const quantity = Math.max(0, Math.trunc(count));
  const out: Consumable[] = [];
  if (isBuiltinPresetName(name)) {
    const factory = PRESET_FACTORIES[name]!;
    for (let index = 0; index < quantity; index += 1) out.push(factory(settings));
    return out;
  }
  const custom = getCustomConsumable(world, name);
  if (!custom) {
    throw new Error(`未知预设或自定义消耗物 ${JSON.stringify(name)}`);
  }
  for (let index = 0; index < quantity; index += 1) out.push(custom.clone());
  return out;
}

/** Fresh candidate templates for one automatic selection pass. */
export function autoSelectCandidates(world: World): AutoSelectCandidate[] {
  const out: AutoSelectCandidate[] = [];
  for (const name of world.autoSelectPresets) {
    if (!isBuiltinPresetName(name)) continue;
    const item = PRESET_FACTORIES[name]!(world.settings);
    out.push({ source: 'builtin', name, item });
  }
  for (const custom of world.customConsumables) {
    if (!custom.autoSelect) continue;
    out.push({ source: 'custom', name: custom.displayName, item: custom.clone() });
  }
  return out;
}

function invalid(error: unknown): CatalogMutationResult {
  return { ok: false, text: error instanceof Error ? error.message : String(error) };
}

function readNutrition(value: unknown): NutritionData {
  const record = asRecord(value, 'nutrition ');
  const fields: (keyof NutritionData)[] = [
    'carbohydrate', 'protein', 'fat', 'vitaminD', 'hydrogenoxide', 'fiber',
  ];
  const labels: Record<keyof NutritionData, string> = {
    carbohydrate: '碳水化合物',
    protein: '蛋白质',
    fat: '脂肪',
    vitaminD: '维生素D',
    hydrogenoxide: '水',
    fiber: '膳食纤维',
  };
  const out = {} as NutritionData;
  for (const field of fields) {
    if (record[field] === undefined || record[field] === null) {
      throw new Error(`缺少营养字段：${labels[field]}（${field}）`);
    }
    out[field] = numberInRange(record[field], labels[field], 0, MAX_NUTRIENT_VALUE);
  }
  return out;
}

/**
 * Create or replace a custom food. Pass `originalName` to edit an existing
 * custom item; without it, the name must be unused. Built-in names are reserved.
 */
export function saveCustomConsumable(world: World, rawInput: unknown): CatalogMutationResult {
  try {
    const input = asRecord(rawInput, 'custom');
    const name = validateName(input.displayName);
    const original = input.originalName === undefined || input.originalName === null
      ? ''
      : validateName(input.originalName);
    const existingIndex = original === ''
      ? -1
      : world.customConsumables.findIndex((item) => item.displayName === original);
    if (original !== '' && existingIndex < 0) {
      return { ok: false, text: `找不到要修改的自定义消耗物：${original}` };
    }
    if (isBuiltinPresetName(name)) return { ok: false, text: `名称与内置预设冲突：${name}` };
    if (world.customConsumables.some((item, index) => index !== existingIndex && item.displayName === name)) {
      return { ok: false, text: `已存在同名自定义消耗物：${name}` };
    }

    const nutrition = readNutrition(input.nutrition);
    const defaultSlice = readInteger(input, 'defaultSlice', '每份口数', 1, 10000, 20);
    const takeInterval = readInteger(input, 'takeInterval', '每口间隔', 1, MAX_TICKS, 12);
    const digestElapse = readInteger(input, 'digestElapse', '每口消化耗时', 1, MAX_TICKS, 30);
    const bristol = readNumber(input, 'bristol', '布里斯托等级', 1, 7, 5.7);
    const gasPoss = readNumber(input, 'gasPoss', '产气概率', 0, 100, 25);
    const gasVol = readNumber(input, 'gasVol', '产气量', 0, MAX_NUTRIENT_VALUE, 200);
    const urineRatio = readNumber(input, 'urineRatio', '尿液比例', 0, MAX_NUTRIENT_VALUE, 0.25);
    const autoSelect = readBoolean(input, 'autoSelect', true);

    const item = new Consumable(name, new Nutrition(nutrition));
    item.DefaultSlice = defaultSlice;
    item.slice = defaultSlice;
    item.TakeInterval = takeInterval;
    item.DigestElapse = digestElapse;
    item.GasPoss = gasPoss;
    item.GasVol = gasVol;
    item.bristolStoolScale = Math.round(bristol * 100);
    item.UrineRatio = urineRatio;
    item.urination = nutrition.hydrogenoxide * urineRatio;
    item.autoSelect = autoSelect;

    if (existingIndex >= 0) {
      world.customConsumables[existingIndex] = item;
    } else {
      world.customConsumables.push(item);
    }
    return {
      ok: true,
      text: `${existingIndex >= 0 ? '已更新' : '已添加'}自定义消耗物「${name}」。`,
      data: { name, source: 'custom', created: existingIndex < 0 },
    };
  } catch (error) {
    return invalid(error);
  }
}

export function deleteCustomConsumable(world: World, rawName: unknown): CatalogMutationResult {
  try {
    const name = validateName(rawName);
    const index = world.customConsumables.findIndex((item) => item.displayName === name);
    if (index < 0) return { ok: false, text: `找不到自定义消耗物：${name}` };
    world.customConsumables.splice(index, 1);
    return { ok: true, text: `已删除自定义消耗物「${name}」。`, data: { name } };
  } catch (error) {
    return invalid(error);
  }
}

/** Toggle auto-selection for either a built-in preset or a custom consumable. */
export function setConsumableAutoSelect(
  world: World,
  rawName: unknown,
  rawEnabled: unknown,
): CatalogMutationResult {
  try {
    const name = validateName(rawName);
    if (typeof rawEnabled !== 'boolean') throw new Error('enabled 必须是 true 或 false');
    if (isBuiltinPresetName(name)) {
      if (rawEnabled) world.autoSelectPresets.add(name);
      else world.autoSelectPresets.delete(name);
      return {
        ok: true,
        text: `已${rawEnabled ? '允许' : '禁止'}自动选择「${name}」。`,
        data: { name, source: 'builtin', autoSelect: rawEnabled },
      };
    }
    const custom = getCustomConsumable(world, name);
    if (!custom) return { ok: false, text: `未知消耗物：${name}` };
    custom.autoSelect = rawEnabled;
    return {
      ok: true,
      text: `已${rawEnabled ? '允许' : '禁止'}自动选择「${name}」。`,
      data: { name, source: 'custom', autoSelect: rawEnabled },
    };
  } catch (error) {
    return invalid(error);
  }
}

/** Plain JSON shape persisted by World for custom consumables. */
export type CustomConsumableData = ConsumableJSON;
