import { getByPath, isPlainObject, setByPath } from './util.js';
import type { World } from './world.js';
import type { Body } from './body.js';

export type SettingsTarget = 'world' | 'body' | 'toilet';
export type SettingsFieldType = 'number' | 'boolean' | 'enum' | 'string';

export interface SettingsFieldDef {
  id: string;
  target: SettingsTarget;
  path: string;
  label: string;
  description?: string;
  type: SettingsFieldType;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  integer?: boolean;
  minLength?: number;
  maxLength?: number;
  options?: readonly { value: string; label: string }[];
  advanced?: boolean;
  /** Long-form field that should span the whole form grid. */
  wide?: boolean;
}

export interface SettingsGroupDef {
  id: string;
  title: string;
  description?: string;
  fields: readonly SettingsFieldDef[];
}

function field(
  target: SettingsTarget,
  path: string,
  label: string,
  type: SettingsFieldType,
  extra: Partial<Omit<SettingsFieldDef, 'id' | 'target' | 'path' | 'label' | 'type'>> = {},
): SettingsFieldDef {
  return { id: `${target}.${path}`, target, path, label, type, ...extra };
}

const number = (
  target: SettingsTarget,
  path: string,
  label: string,
  extra: Partial<Omit<SettingsFieldDef, 'id' | 'target' | 'path' | 'label' | 'type'>> = {},
): SettingsFieldDef => field(target, path, label, 'number', extra);

const bool = (
  target: SettingsTarget,
  path: string,
  label: string,
  extra: Partial<Omit<SettingsFieldDef, 'id' | 'target' | 'path' | 'label' | 'type'>> = {},
): SettingsFieldDef => field(target, path, label, 'boolean', extra);

export const SETTINGS_GROUPS: readonly SettingsGroupDef[] = [
  {
    id: 'world',
    title: '世界与时间',
    description: '全局运行参数。修改 TPS 会立即调整推进频率。',
    fields: [
      number('world', 'tps', '每秒 tick 数（TPS）', { min: 1, max: 3000, step: 1, unit: 'tick/s' }),
      bool('world', 'autoEatEnabled', '自动选择食物（总开关）', {
        description: '关闭后不会因饥饿或三餐自动选择食物；每个消耗物自己的“允许自动选择”开关仍保留。',
      }),
      number('world', 'Duplication', '排出物倍率', { min: 0, max: 1000, step: 0.1 }),
      number('world', 'MaxStoolTokensPerSplit', '单次拆分 token 上限', {
        min: 1, max: 100000, step: 1, integer: true,
      }),
      number('world', 'TimelineMaxEvents', '时间线保留条数', {
        min: 0, max: 100000, step: 1, integer: true, description: '0 表示不限制；超出后滚动丢弃最早事件。',
      }),
    ],
  },
  {
    id: 'nutrition',
    title: '每日推荐营养',
    description: '每日结算时从这里扣减。',
    fields: [
      number('world', 'oneDayNutrition.carbohydrate', '碳水化合物', { min: 0, step: 1, unit: 'g' }),
      number('world', 'oneDayNutrition.protein', '蛋白质', { min: 0, step: 1, unit: 'g' }),
      number('world', 'oneDayNutrition.fat', '脂肪', { min: 0, step: 1, unit: 'g' }),
      number('world', 'oneDayNutrition.vitaminD', '维生素D', { min: 0, step: 1, unit: 'μg' }),
      number('world', 'vitaminDExcessThreshold', '维生素D过量阈值', {
        min: 1, max: 1_000_000_000, step: 1, unit: 'μg',
        description: '累计维生素D超过此值后触发过量效应；默认 1250μg。过量比例以该阈值为分母，最高按 90 倍计。',
      }),
      number('world', 'oneDayNutrition.hydrogenoxide', '水', { min: 0, step: 10, unit: 'mL' }),
      number('world', 'oneDayNutrition.fiber', '膳食纤维', { min: 0, step: 1, unit: 'g' }),
    ],
  },
  {
    id: 'body',
    title: '身体与反射阈值',
    fields: [
      field('body', 'name', '名字', 'string', { minLength: 1, maxLength: 80 }),
      field('body', 'description', '人设描述', 'string', { maxLength: 500 }),
      number('body', 'UrinaryBladderReflact', '尿意阈值', { min: 1, step: 10, unit: 'mL' }),
      number('body', 'IncontinenceUrinary', '尿失禁阈值', { min: 1, step: 10, unit: 'mL' }),
      number('body', 'DefecationReflact', '便意阈值', { min: 1, step: 10, unit: 'g' }),
      number('body', 'IncontinenceDefecation', '大便失禁阈值', { min: 1, step: 10, unit: 'g' }),
      bool('body', 'autoGotoToilet', '自动前往厕所'),
      bool('body', 'autoFlushToilet', '离开厕所后自动冲水', {
        description: '开启后，角色每次结束如厕（离开厕所）会自动冲水一次；停水、堵塞或锁定时会失败并记录原因。关闭后只能手动冲水。',
      }),
      number('body', 'MinGasRelief', '自动排气阈值', { min: 0, step: 10, unit: 'mL' }),
      number('body', 'DefualtTrimTime', '大肠整理间隔', { min: 1, step: 100, unit: 'tick' }),
      number('body', 'DefaultManureFactor', '个体化排便系数', {
        min: 0, max: 1000, step: 0.05,
        description: '低于 1 时粪便更少、更硬，大肠失水也会更快（最低按 0.01 计，最多约 100 倍）；高于 1 时失水更慢（最高按 100 计，约 0.01 倍）。',
      }),
      number('body', 'HungerFactor', '饥饿速度', { min: 0, max: 100, step: 0.1 }),
      number('body', 'DefenseRecoverDays', '肠防御恢复周期', {
        min: 0, max: 10000, step: 1, integer: true, unit: '天',
      }),
      number('body', 'ExSaturationDecayRefFactor', '衰减标定参照饥饿速度', {
        min: 0.0001, step: 0.1, advanced: true,
      }),
      number('body', 'ExSaturationDecayRefTicks', '衰减标定持续 tick', {
        min: 1, step: 60, integer: true, advanced: true,
      }),
      number('body', 'ExSaturationDecayRefFrom', '衰减标定起始饱和度', {
        min: 0.0001, step: 1, advanced: true,
      }),
      number('body', 'ExSaturationDecayRefTo', '衰减标定结束饱和度', {
        min: 0.0001, step: 1, advanced: true,
      }),
    ],
  },
  {
    id: 'toilet',
    title: '厕所',
    fields: [
      number('toilet', 'MaxStockStool', '容量基准', {
        min: 0, step: 100, unit: 'g / mL',
        description: '固体按 g、尿液按 mL 分别检查容量；气体不计入厕所容量，只影响臭味与冲水展示。',
      }),
      bool('toilet', 'CanFlush', '水阀可用（允许冲水）'),
      bool('toilet', 'locked', '锁定厕所（拒绝冲水）', {
        description: '手动上锁或解锁。健康值归零时会自动上锁；解除锁定不会自动恢复健康值，堵塞后建议使用“疏通厕所”。',
      }),
      number('toilet', 'DefaultCloggedFactor', '堵塞倍率', { min: 0, max: 1000, step: 0.1 }),
      number('toilet', 'StinkSkatoleCeiling', '马桶内粪臭素上限', { min: 0, step: 10, advanced: true }),
      number('toilet', 'StinkGrowthRate', '粪臭素增长速率', {
        min: 0, max: 1, step: 0.0001, advanced: true,
      }),
      number('toilet', 'StinkMax', '臭味强度上限', { min: 1, step: 1, advanced: true }),
      number('toilet', 'StinkRefOdor', '参考臭味负载', { min: 1, step: 100, advanced: true }),
      number('toilet', 'StinkProductionRate', '臭味产生速率', {
        min: 0, max: 1, step: 0.00001, advanced: true,
      }),
      number('toilet', 'StinkLoadCap', '臭味负载封顶', { min: 0, step: 0.1, advanced: true }),
      number('toilet', 'StinkDissipateRate', '臭味消散速率', {
        min: 0, max: 1, step: 0.00001, advanced: true,
      }),
      number('toilet', 'StinkUrineSkatole', '尿液等效粪臭素', { min: 0, step: 1, advanced: true }),
    ],
  },
  {
    id: 'narration',
    title: '叙事文本',
    description: '惰性生成：不会自动为事件写叙事，只有在时间线中点击“生成叙事”时才调用模型。这里编辑的是 system 提示词（user 提示词由事件数据自动构造）；支持 {{name}} 与 {{description}} 占位符。DSH 适配器可在下方“叙事模型”中选择模型，默认跟随 DSH 默认模型。',
    fields: [
      field('world', 'narrationSystemPrompt', '叙事系统提示词（system）', 'string', {
        maxLength: 20000,
        wide: true,
        description: '支持占位符 {{name}} 和 {{description}}。修改只影响之后请求的叙事生成，不会改写已有时间线文本。',
      }),
    ],
  },
];

export function allSettingsFields(): SettingsFieldDef[] {
  const out: SettingsFieldDef[] = [];
  for (const group of SETTINGS_GROUPS) out.push(...group.fields);
  return out;
}

function targetObject(world: World, body: Body, target: SettingsTarget, field: SettingsFieldDef): unknown {
  if (target === 'world') return world.settings;
  if (target === 'body') return body;
  if (body.toilet === null) {
    throw new Error(`设置项 ${field.id} 需要厕所，但当前身体没有厕所`);
  }
  return body.toilet;
}

export function getSettingsValues(
  world: World,
  bodyId = 'default',
): Record<string, unknown> {
  const body = world.bodies.get(bodyId);
  const values: Record<string, unknown> = {};
  for (const item of allSettingsFields()) {
    if (!body && item.target !== 'world') {
      values[item.id] = null;
      continue;
    }
    try {
      const target = targetObject(world, body!, item.target, item);
      const value = getByPath(target, item.path);
      values[item.id] = value === undefined ? null : value;
    } catch {
      values[item.id] = null;
    }
  }
  return values;
}

export interface SettingsValidationError {
  field: string;
  message: string;
}

function validateField(item: SettingsFieldDef, value: unknown): string | null {
  if (item.type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return '必须是有限数字';
    }
    if (item.integer && !Number.isInteger(value)) return '必须是整数';
    if (item.min !== undefined && value < item.min) return `不能小于 ${item.min}`;
    if (item.max !== undefined && value > item.max) return `不能大于 ${item.max}`;
    return null;
  }
  if (item.type === 'boolean') {
    return typeof value === 'boolean' ? null : '必须是 true 或 false';
  }
  if (item.type === 'enum') {
    if (typeof value !== 'string') return '必须是枚举字符串';
    return item.options?.some((option) => option.value === value)
      ? null
      : `必须是以下之一：${item.options?.map((option) => option.value).join(' / ')}`;
  }
  if (item.type === 'string') {
    if (typeof value !== 'string') return '必须是字符串';
    if (item.minLength !== undefined && value.length < item.minLength) {
      return `长度不能小于 ${item.minLength}`;
    }
    if (item.maxLength !== undefined && value.length > item.maxLength) {
      return `长度不能大于 ${item.maxLength}`;
    }
    return null;
  }
  return '未知字段类型';
}

export interface ApplySettingsResult {
  ok: boolean;
  applied: string[];
  errors: SettingsValidationError[];
  values: Record<string, unknown>;
}

export function applySettingsPatch(
  world: World,
  bodyId: string,
  patch: Record<string, unknown>,
): ApplySettingsResult {
  const errors: SettingsValidationError[] = [];
  const byId = new Map(allSettingsFields().map((item) => [item.id, item]));
  if (!isPlainObject(patch)) {
    return {
      ok: false,
      applied: [],
      errors: [{ field: '*', message: 'patch 必须是对象' }],
      values: getSettingsValues(world, bodyId),
    };
  }
  for (const [key, value] of Object.entries(patch)) {
    const item = byId.get(key);
    if (!item) {
      errors.push({ field: key, message: '未知设置项' });
      continue;
    }
    const problem = validateField(item, value);
    if (problem) errors.push({ field: key, message: problem });
  }
  const body = world.bodies.get(bodyId);
  if (!body) {
    errors.push({ field: '*', message: `身体不存在：${bodyId}` });
  }
  if (errors.length > 0) {
    return {
      ok: false,
      applied: [],
      errors,
      values: getSettingsValues(world, bodyId),
    };
  }

  const applied: string[] = [];
  for (const [key, value] of Object.entries(patch)) {
    const item = byId.get(key)!;
    const target = targetObject(world, body!, item.target, item);
    setByPath(target, item.path, value);
    applied.push(key);
  }
  for (const eachBody of world.bodies.values()) {
    eachBody.timeline.setMaxEvents(world.settings.TimelineMaxEvents);
  }
  return {
    ok: true,
    applied,
    errors: [],
    values: getSettingsValues(world, bodyId),
  };
}
