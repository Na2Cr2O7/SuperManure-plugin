import type { Body } from './body.js';
import { DAY_TICKS } from './constants.js';
import { createConsumablesForWorld } from './catalog.js';
import { StoolToken } from './stool.js';
import {
  diningTableItemKey,
  getBodySummary,
  largeIntestineTokenKey,
  stomachItemKey,
} from './summary.js';
import { fixed } from './util.js';
import type { World } from './world.js';

export interface CreativeResult {
  ok: boolean;
  text: string;
  data?: unknown;
}

const STAT_SPECS = [
  { key: 'saturation', label: '饱和度', min: 0, max: 1_000_000_000, digits: 1 },
  { key: 'bladderCapacity', label: '膀胱容量（尿意阈值）', min: 1, max: 1_000_000_000, digits: 1 },
  { key: 'antiBowelSyndrome', label: '抗肠易激', min: 0, max: 100, digits: 1 },
  { key: 'intestineDefense', label: '肠防御', min: 0, max: 1_000_000_000, digits: 2 },
  { key: 'toiletHealth', label: '厕所健康', min: 0, max: 100, digits: 1 },
  { key: 'carbohydrate', label: '碳水化合物', min: 0, max: 1_000_000_000_000_000, digits: 1 },
  { key: 'protein', label: '蛋白质', min: 0, max: 1_000_000_000_000_000, digits: 1 },
  { key: 'fat', label: '脂肪', min: 0, max: 1_000_000_000_000_000, digits: 1 },
  { key: 'vitaminD', label: '维生素D', min: 0, max: 1_000_000_000_000_000, digits: 1 },
  { key: 'hydrogenoxide', label: '水', min: 0, max: 1_000_000_000_000_000, digits: 1 },
  { key: 'fiber', label: '膳食纤维', min: 0, max: 1_000_000_000_000_000, digits: 1 },
] as const;

export type CreativeStatKey = typeof STAT_SPECS[number]['key'];

const NUTRIENT_KEYS = [
  'carbohydrate',
  'protein',
  'fat',
  'vitaminD',
  'hydrogenoxide',
  'fiber',
] as const;

const STAT_UNITS: Partial<Record<CreativeStatKey, string>> = {
  bladderCapacity: ' mL',
  toiletHealth: '/100',
  carbohydrate: ' g',
  protein: ' g',
  fat: ' g',
  vitaminD: ' μg',
  hydrogenoxide: ' mL',
  fiber: ' g',
};

export type CreativeTarget = 'diningTable' | 'stomach' | 'largeIntestine';

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function asNumber(value: unknown, label: string): number {
  const number = typeof value === 'number'
    ? value
    : (typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN);
  if (!Number.isFinite(number)) throw new Error(`${label} 必须是有限数字`);
  return number;
}

function asInteger(value: unknown, label: string, min: number, max: number): number {
  const number = asNumber(value, label);
  if (!Number.isInteger(number) || number < min || number > max) {
    throw new Error(`${label} 必须是 ${min}–${max} 的整数`);
  }
  return number;
}

function optionalNumber(
  record: Record<string, unknown>,
  key: string,
  label: string,
  fallback: number,
  min: number,
  max: number,
): number {
  if (record[key] === undefined || record[key] === null) return fallback;
  const number = asNumber(record[key], label);
  if (number < min || number > max) throw new Error(`${label} 必须在 ${min}–${max} 之间`);
  return number;
}

function requireTarget(value: unknown, allowed: readonly string[]): string {
  if (typeof value !== 'string' || !allowed.includes(value)) {
    throw new Error(`target 必须是以下之一：${allowed.join(' / ')}`);
  }
  return value;
}

function formatNumber(value: number, digits = 1): string {
  return fixed(value, digits);
}

function creativeStatus(world: World, body: Body): string {
  const summary = getBodySummary(world, body.id);
  const toilet = summary.toilet;
  const lines = [
    `【创造模式】${body.name}`,
    `饱和度：${formatNumber(summary.saturation)}`,
    `膀胱容量（尿意阈值）：${formatNumber(summary.urinaryBladderReflact)} mL`,
    `抗肠易激：${formatNumber(summary.antiBowelSyndrome)}/100`,
    `肠防御：${formatNumber(summary.intestineDefense, 2)}`,
    `营养素：碳水化合物 ${formatNumber(summary.nutrition.carbohydrate)}g，`
      + `蛋白质 ${formatNumber(summary.nutrition.protein)}g，`
      + `脂肪 ${formatNumber(summary.nutrition.fat)}g，`
      + `维生素D ${formatNumber(summary.nutrition.vitaminD)}μg，`
      + `水 ${formatNumber(summary.nutrition.hydrogenoxide)}mL，`
      + `膳食纤维 ${formatNumber(summary.nutrition.fiber)}g`,
    toilet
      ? `厕所健康：${formatNumber(toilet.health)}/100，${toilet.locked ? '已锁定' : '未锁定'}`
      : '厕所健康：无厕所',
    `餐桌（${summary.diningTable.length} 份）：`,
  ];
  if (summary.diningTable.length === 0) lines.push('  （空）');
  summary.diningTable.forEach((item, index) => {
    const eaten = item.defaultSlice - item.slice;
    lines.push(
      `  [${index}] ${item.displayName}：已吃 ${eaten}/${item.defaultSlice} 口，${item.active ? '正在吃' : '排队中'}`
        + `${item.active && item.nextBiteIn !== null ? `，下一口约 ${item.nextBiteIn} tick 后` : ''}`,
    );
  });
  lines.push(`胃（${summary.stomach.length} 口待消化）：`);
  if (summary.stomach.length === 0) lines.push('  （空）');
  summary.stomach.forEach((item, index) => {
    lines.push(
      `  [${index}] ${item.displayName}：第 ${item.bite}/${item.defaultSlice} 口，`
        + `${formatNumber(item.digestProgress)}%${item.active ? '，消化中' : '，等待消化'}`,
    );
  });
  lines.push(`大肠（${summary.largeIntestine.length} 个 token）：`);
  if (summary.largeIntestine.length === 0) lines.push('  （空）');
  summary.largeIntestine.forEach((token, index) => {
    lines.push(token.isGas
      ? `  [${index}] 气体：${formatNumber(token.vol)} mL，粪臭素 ${formatNumber(token.skatole)}`
      : `  [${index}] 固体：${formatNumber(token.mess)} g，布里斯托 ${formatNumber(token.bristolStoolScale / 100, 2)} 级，`
        + `含水 ${formatNumber(token.fluidP)}%，粪臭素 ${formatNumber(token.skatole)}`);
  });
  return lines.join('\n');
}

export function ECreativeStatus(world: World, bodyId = 'default'): string {
  const body = world.bodies.get(bodyId);
  if (!body) throw new Error(`身体不存在：${bodyId}`);
  return creativeStatus(world, body);
}

/**
 * Creative-mode edits bypass the normal simulation economy. Every request is
 * validated first; a failed request leaves the world untouched.
 */
export function applyCreative(world: World, bodyId: string, input: unknown): CreativeResult {
  try {
    const body = world.bodies.get(bodyId);
    if (!body) throw new Error(`身体不存在：${bodyId}`);
    const request = asRecord(input);
    if (!request) throw new Error('请求必须是对象');
    const type = typeof request.type === 'string' ? request.type : '';

    if (type === 'set') {
      const values = asRecord(request.values);
      if (!values) throw new Error('set 需要 values 对象');
      const entries = Object.entries(values);
      if (entries.length === 0) throw new Error('至少提供一个要修改的数值');
      const next: Partial<Record<CreativeStatKey, number>> = {};
      for (const [key, rawValue] of entries) {
        const spec = STAT_SPECS.find((item) => item.key === key);
        if (!spec) throw new Error(`未知数值项：${key}`);
        const value = asNumber(rawValue, spec.label);
        if (value < spec.min || value > spec.max) {
          throw new Error(`${spec.label} 必须在 ${spec.min}–${spec.max} 之间`);
        }
        next[spec.key] = value;
      }
      if (next.toiletHealth !== undefined && !body.toilet) {
        throw new Error('当前身体没有厕所，无法设置厕所健康');
      }
      if (next.saturation !== undefined) body.saturation = next.saturation;
      if (next.bladderCapacity !== undefined) body.UrinaryBladderReflact = next.bladderCapacity;
      if (next.antiBowelSyndrome !== undefined) body.antiBowelSyndrome = next.antiBowelSyndrome;
      if (next.intestineDefense !== undefined) {
        body.IntestineDefense = next.intestineDefense;
        // Start natural recovery from this edit instead of charging it for
        // all the time since the previous defense change.
        body.lastDefenseChangeTick = body.day * DAY_TICKS + body.dayTick;
      }
      if (next.toiletHealth !== undefined && body.toilet) body.toilet.health = next.toiletHealth;
      for (const key of NUTRIENT_KEYS) {
        const value = next[key];
        if (value !== undefined) body.nutrition[key] = value;
      }
      const parts = STAT_SPECS
        .filter((spec) => next[spec.key] !== undefined)
        .map((spec) => `${spec.label}=${formatNumber(next[spec.key]!, spec.digits)}`
          + (STAT_UNITS[spec.key] ?? ''));
      return {
        ok: true,
        text: `已修改身体数值：${parts.join('，')}。`,
        data: { applied: Object.keys(next) },
      };
    }

    if (type === 'add') {
      const target = requireTarget(request.target, ['diningTable', 'stomach']);
      if (typeof request.preset !== 'string' || request.preset.trim() === '') {
        throw new Error('add 需要 preset');
      }
      const count = request.count === undefined
        ? 1
        : asInteger(request.count, 'count', 1, 1000);
      const preset = request.preset.trim();
      const items = createConsumablesForWorld(world, preset, count);
      if (target === 'diningTable') {
        body.addConsumablesToDiningTable(items);
        return {
          ok: true,
          text: `已向餐桌加入 ${count} 份「${preset}」。`,
          data: { target, count, preset },
        };
      }
      for (let index = 0; index < items.length; index += 1) {
        const bite = items[index]!;
        bite.slice = Math.max(0, bite.DefaultSlice - 1 - index);
        body.stomach.push(bite);
      }
      return {
        ok: true,
        text: `已向胃加入 ${count} 口「${preset}」。`,
        data: { target, count, preset },
      };
    }

    if (type === 'addToken') {
      if (request.kind === 'solid') {
        const mass = asNumber(request.mass, '质量');
        if (mass <= 0 || mass > 1_000_000_000) throw new Error('质量必须大于 0');
        const bristol = optionalNumber(request, 'bristol', '布里斯托等级', 4.2, 1, 7);
        const fluidP = optionalNumber(request, 'fluidP', '含水率', 70, 0, 100);
        const skatole = optionalNumber(request, 'skatole', '粪臭素', 0, 0, 100);
        const token = new StoolToken({
          isGas: false,
          mess: mass,
          vol: 0,
          bristolStoolScale: Math.round(bristol * 100),
          fluidP,
          skatole,
          dehydrationResistance: 100,
        });
        body.largeIntestine.unshift(token);
        return {
          ok: true,
          text: `已向大肠加入固体 token：${formatNumber(mass)} g，布里斯托 ${formatNumber(bristol, 2)} 级，含水 ${formatNumber(fluidP)}%，粪臭素 ${formatNumber(skatole)}。`,
          data: { kind: 'solid' },
        };
      }
      if (request.kind === 'gas') {
        const volume = asNumber(request.volume, '体积');
        if (volume <= 0 || volume > 1_000_000_000) throw new Error('体积必须大于 0');
        const skatole = optionalNumber(request, 'skatole', '粪臭素', 0, 0, 100);
        const token = new StoolToken({
          isGas: true,
          mess: 0,
          vol: volume,
          skatole,
          fluidP: 70,
          bristolStoolScale: 420,
          dehydrationResistance: 100,
        });
        body.largeIntestine.unshift(token);
        return {
          ok: true,
          text: `已向大肠加入气体 token：${formatNumber(volume)} mL，粪臭素 ${formatNumber(skatole)}。`,
          data: { kind: 'gas' },
        };
      }
      throw new Error('addToken 的 kind 必须是 solid 或 gas');
    }

    if (type === 'remove' || type === 'clear') {
      const target = requireTarget(request.target, ['diningTable', 'stomach', 'largeIntestine']);
      if (type === 'clear') {
        let count = 0;
        if (target === 'diningTable') {
          count = body.diningTable.length;
          body.diningTable.clear();
        } else if (target === 'stomach') {
          count = body.stomach.length;
          body.stomach.clear();
        } else {
          count = body.largeIntestine.length;
          body.largeIntestine.clear();
        }
        const labels: Record<string, string> = {
          diningTable: '餐桌', stomach: '胃', largeIntestine: '大肠',
        };
        return {
          ok: true,
          text: `已清空${labels[target]}（原有 ${count} 项）。`,
          data: { target, count },
        };
      }
      const index = asInteger(request.index, 'index', 0, 999_999_999);
      const expected = typeof request.expected === 'string' ? request.expected : null;
      if (target === 'diningTable') {
        const item = body.diningTable.at(index);
        if (!item) throw new Error('餐桌的该项已不存在，请刷新后重试');
        if (expected !== null && diningTableItemKey(item) !== expected) {
          throw new Error('餐桌内容已变化，请刷新后重试');
        }
        const label = item.displayName;
        body.diningTable.replaceAll(body.diningTable.toArray().filter((_, i) => i !== index));
        return {
          ok: true,
          text: `已删除餐桌第 ${index + 1} 项「${label}」。`,
          data: { target, index },
        };
      }
      if (target === 'stomach') {
        const item = body.stomach.at(index);
        if (!item) throw new Error('胃内的该项已不存在，请刷新后重试');
        if (expected !== null && stomachItemKey(item) !== expected) {
          throw new Error('胃内容已变化，请刷新后重试');
        }
        const label = item.displayName;
        body.stomach.replaceAll(body.stomach.toArray().filter((_, i) => i !== index));
        return {
          ok: true,
          text: `已删除胃内第 ${index + 1} 项「${label}」。`,
          data: { target, index },
        };
      }
      const token = body.largeIntestine.at(index);
      if (!token) throw new Error('大肠的该项已不存在，请刷新后重试');
      if (expected !== null && largeIntestineTokenKey(token) !== expected) {
        throw new Error('大肠内容已变化，请刷新后重试');
      }
      const label = token.isGas ? '气体 token' : '固体 token';
      body.largeIntestine.replaceAll(body.largeIntestine.toArray().filter((_, i) => i !== index));
      return {
        ok: true,
        text: `已删除大肠第 ${index + 1} 项（${label}）。`,
        data: { target, index },
      };
    }

    throw new Error(`未知创造模式操作：${type || '（空）'}`);
  } catch (error) {
    return { ok: false, text: `创造模式失败：${messageOf(error)}` };
  }
}
