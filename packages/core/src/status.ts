import { DAY_TICKS } from './constants.js';
import type { Body } from './body.js';
import {
  Consumable,
  GlycerinSuppository,
  Lactulose,
  Montmorillonite,
} from './consumables.js';
import { Nutrition } from './nutrition.js';
import {
  PRESET_FACTORIES,
  previewStool,
} from './presets.js';
import type { WorldSettings } from './settings.js';
import { StoolToken } from './stool.js';
import type { TimelineEvent } from './timeline.js';
import { Toilet } from './toilet.js';
import { fixed, formatElapsed, formatHMS, pct } from './util.js';
import type { World } from './world.js';

export function ENutritionstatus(
  nutrition: Nutrition,
  recommended: Nutrition = new Nutrition(),
): string {
  const fields: readonly [string, keyof Nutrition, string][] = [
    ['碳水化合物', 'carbohydrate', 'g'],
    ['蛋白质', 'protein', 'g'],
    ['脂肪', 'fat', 'g'],
    ['维生素D', 'vitaminD', 'μg'],
    ['水', 'hydrogenoxide', 'mL'],
    ['膳食纤维', 'fiber', 'g'],
  ];
  const lines = ['今日营养摄入（已摄入/推荐量/达成率）：'];
  for (const [label, field, unit] of fields) {
    const got = nutrition[field] as number;
    const req = recommended[field] as number;
    lines.push(
      `  - ${label}: ${fixed(got, 1)}/${fixed(req, 1)}${unit} (${pct(got, req).toFixed(1)}%)`,
    );
  }
  return lines.join('\n');
}

export function EWorldSettingstatus(world: World): string {
  const tps = world.settings.tps;
  const dayRealSeconds = tps > 0 ? DAY_TICKS / tps : 0;
  const n = world.settings.oneDayNutrition;
  return [
    'WorldSetting：',
    `- tps ${tps}，一天 ${DAY_TICKS} tick（${fixed(DAY_TICKS / 3600, 1)} 游戏小时，`
      + `${tps} tps 下实时约 ${fixed(dayRealSeconds, 1)}s）`,
    `- Duplication ${world.settings.Duplication}，单 token 拆分上限 ${world.settings.MaxStoolTokensPerSplit}`,
    `- 每日推荐：碳水化合物 ${fixed(n.carbohydrate, 1)}g，蛋白质 ${fixed(n.protein, 1)}g，`
      + `脂肪 ${fixed(n.fat, 1)}g，维生素D ${fixed(n.vitaminD, 1)}μg，`
      + `水 ${fixed(n.hydrogenoxide, 1)}mL，膳食纤维 ${fixed(n.fiber, 1)}g`,
    `- 叙事文本：惰性生成（点击时间线事件请求模型）；system 提示词 ${world.settings.narrationSystemPrompt.length} 字符`,
  ].join('\n');
}

export function ETickerstatus(world: World): string {
  return [
    `世界时钟：已推进 ${world.elapsed} tick（${formatHMS(world.elapsed)}）`,
    `- tps ${world.settings.tps}，身体 ${world.bodies.size} 个`,
  ].join('\n');
}

function stinkDescription(stink: number): string {
  if (stink >= 80) return '臭气熏天';
  if (stink >= 50) return '明显发臭';
  if (stink >= 20) return '有异味';
  if (stink > 0) return '微弱异味';
  return '无味';
}

export function EStoolTokenstatus(token: StoolToken): string {
  const kind = token.isGas ? '气体' : '固体';
  const moisture = Math.max(0.0, 1.0 - Math.abs(token.fluidP - 60.0) / 60.0);
  const targetSkatole = StoolToken.MAX_SKATOLE * moisture;
  let skatoleLine = `- 粪臭素 ${fixed(token.skatole, 2)}/${StoolToken.MAX_SKATOLE.toFixed(0)}`
    + `（当前目标 ${fixed(targetSkatole, 1)}）`;
  if (token.skatole > StoolToken.MAX_SKATOLE) {
    skatoleLine += `（超出肠内上限，正在马桶中继续腐败，可至 ${new Toilet().StinkSkatoleCeiling.toFixed(0)}）`;
  }
  return [
    `StoolToken（${kind}）：`,
    `- 质量 ${fixed(token.mess, 2)}g，体积 ${fixed(token.vol, 1)}mL，含水率 ${fixed(token.fluidP, 1)}%`,
    `${skatoleLine}，布里斯托 ${fixed(token.bristolStoolScale / 100, 2)} 级`,
    `- 已停留 ${token.elapsed} tick（${formatHMS(token.elapsed)}），modified ${token.modified}，`
      + `失水阻力 ${fixed(token.dehydrationResistance, 1)}`,
  ].join('\n');
}

function summarizeOverflow(toilet: Toilet): string {
  if (toilet.overflow.length === 0) return '';
  let solidCount = 0;
  let solidMass = 0;
  let gasCount = 0;
  let gasVolume = 0;
  let urineCount = 0;
  let urineVolume = 0;
  for (const item of toilet.overflow) {
    if (item instanceof StoolToken) {
      if (item.isGas) {
        gasCount += 1;
        gasVolume += item.vol;
      } else {
        solidCount += 1;
        solidMass += item.mess;
      }
    } else {
      urineCount += 1;
      urineVolume += item;
    }
  }
  const recent = toilet.overflow.slice(-3).map((item) => {
    if (item instanceof StoolToken) {
      return item.isGas
        ? `气体 ${fixed(item.vol, 1)}mL`
        : `固体 ${fixed(item.mess, 1)}g（${(item.bristolStoolScale / 100).toFixed(2)} 级）`;
    }
    return `尿液 ${fixed(item, 1)}mL`;
  }).join('、');
  return `溢出：共 ${toilet.overflow.length} 项（固体 ${solidCount} 个 / ${fixed(solidMass, 1)}g，`
    + `尿液 ${urineCount} 次 / ${fixed(urineVolume, 1)}mL，`
    + `气体 ${gasCount} 个 / ${fixed(gasVolume, 1)}mL）；`
    + `最近 ${Math.min(3, toilet.overflow.length)} 项：${recent}`;
}

export function EToiletstatus(toilet: Toilet | null): string {
  if (toilet === null) return '厕所：无（已移除）';
  const state = toilet.locked ? '已堵塞' : '可用';
  const stock = toilet.stock.toArray();
  const solidMass = stock.reduce<number>(
    (sum, item) => sum + (item instanceof StoolToken && !item.isGas ? item.mess : 0),
    0,
  );
  const gasVolume = stock.reduce<number>(
    (sum, item) => sum + (item instanceof StoolToken && item.isGas ? item.vol : 0),
    0,
  );
  const urineVolume = stock.reduce<number>(
    (sum, item) => sum + (typeof item === 'number' ? item : 0),
    0,
  );
  const gasCount = stock.reduce<number>(
    (sum, item) => sum + (item instanceof StoolToken && item.isGas ? 1 : 0),
    0,
  );
  const overflowStr = summarizeOverflow(toilet);
  return (
    `厕所：${state}，健康值 ${fixed(toilet.health, 1)}/100，堵塞因子 ${toilet.DefaultCloggedFactor}，`
    + `水阀${toilet.CanFlush ? '可用' : '关闭（停水中）'}，`
    + `臭味 ${fixed(toilet.stink, 1)}/${toilet.StinkMax.toFixed(0)}（${stinkDescription(toilet.stink)}），`
    + `储存内容 ${toilet.storedItemCount()} 件（固体 ${fixed(solidMass, 1)}g / 尿液 ${fixed(urineVolume, 1)}mL），`
    + `气体 ${gasCount} 个 / ${fixed(gasVolume, 1)}mL（不计入厕所容量），`
    + `${overflowStr}`
  );
}

export function EGlycerinSuppositorystatus(item: GlycerinSuppository): string {
  return [
    `消耗品：${item.displayName || '开塞露'}（GlycerinSuppository）：`,
    `- 剩余 ${item.slice}/${item.DefaultSlice} 口，每口间隔 ${item.TakeInterval} tick，`
      + `起效时间 ${item.DigestElapse} tick（${formatHMS(item.DigestElapse)}）`,
    `- 效果：起效后 damage(${item.DamageValue})（降低抗肠易激值，受肠防御削弱）`,
  ].join('\n');
}

export function ELactuloseStatus(item: Lactulose): string {
  const totalTicks = item.DefaultSlice * item.DigestElapse;
  return [
    `消耗品：${item.displayName || '乳果糖'}（Lactulose）：`,
    `- 剩余 ${item.slice}/${item.DefaultSlice} 口，每口间隔 ${item.TakeInterval} tick，`
      + `每份起效时间 ${item.DigestElapse} tick（${formatHMS(item.DigestElapse)}），`
      + `整份约 ${totalTicks} tick（${formatHMS(totalTicks)}）`,
    `- 效果：最后一口消化完成后 damage(${item.DamageValue})（降低抗肠易激值，受肠防御削弱）`,
  ].join('\n');
}

export function EMontmorillonitestatus(item: Montmorillonite): string {
  return [
    `消耗品：${item.displayName || '蒙脱石散'}（Montmorillonite）：`,
    `- 剩余 ${item.slice}/${item.DefaultSlice} 口，每口间隔 ${item.TakeInterval} tick，`
      + `起效时间 ${item.DigestElapse} tick（${formatHMS(item.DigestElapse)}）`,
    `- 效果：起效后 heal(${item.HealValue})（提高抗肠易激值，上限 100，受肠防御削弱）`,
  ].join('\n');
}

export function EConsumablestatus(
  consumable: Consumable,
  settings?: WorldSettings,
): string {
  if (consumable instanceof GlycerinSuppository) return EGlycerinSuppositorystatus(consumable);
  if (consumable instanceof Lactulose) return ELactuloseStatus(consumable);
  if (consumable instanceof Montmorillonite) return EMontmorillonitestatus(consumable);
  const n = consumable.nutrition;
  const digestTotal = consumable.DefaultSlice * consumable.DigestElapse;
  const dup = settings?.Duplication ?? 1;
  return [
    `消耗品：${consumable.displayName || '（未命名）'}（Consumable）：`,
    `- 剩余 ${consumable.slice}/${consumable.DefaultSlice} 口，每口间隔 ${consumable.TakeInterval} tick，`
      + `整份消化约 ${digestTotal} tick（${formatHMS(digestTotal)}）`,
    `- 营养：碳水化合物 ${fixed(n.carbohydrate, 1)}g，蛋白质 ${fixed(n.protein, 1)}g，`
      + `脂肪 ${fixed(n.fat, 1)}g，维生素D ${fixed(n.vitaminD, 1)}μg，`
      + `水 ${fixed(n.hydrogenoxide, 1)}mL，膳食纤维 ${fixed(n.fiber, 1)}g`,
    `- 排便量 ${fixed(consumable.DefectateMess * dup, 1)}g（基础 ${fixed(consumable.DefectateMess, 1)}g × Duplication），`
      + `布里斯托 ${fixed(consumable.bristolStoolScale / 100, 2)} 级，`
      + `产气概率 ${fixed(consumable.GasPoss, 1)}%/份，满产气体 ${fixed(consumable.GasVol * dup, 1)}mL，`
      + `预期尿量 ${fixed(consumable.urination * dup, 1)}mL（含水×${fixed(consumable.UrineRatio, 2)} × Duplication）`,
  ].join('\n');
}

export function EAgentstatus(world: World, body: Body): string {
  const dayTick = Math.max(0, Math.min(body.dayTick, DAY_TICKS));
  const hour = Math.floor(dayTick / 3600);
  const minute = Math.floor((dayTick % 3600) / 60);
  const second = dayTick % 60;
  const remain = Math.max(0, DAY_TICKS - dayTick);
  const remainHour = Math.floor(remain / 3600);
  const remainMinute = Math.floor((remain % 3600) / 60);
  const remainSecond = remain % 60;

  const diningCount = body.diningTable.length;
  const stomachCount = body.stomach.length;
  let digestProgress = 0;
  if (body.stomach.length > 0) {
    const current = body.stomach.front()!;
    const spent = Math.max(0, current.tick - current.prevTick);
    digestProgress = Math.min(100, pct(spent, current.DigestElapse));
  }
  let eatingText = '无';
  if (body.diningTable.length > 0) {
    const eating = body.diningTable.front()!;
    eatingText = `${eating.displayName}（本份剩余 ${eating.slice}/${eating.DefaultSlice} 口）`;
  }

  const solidTokens = body.largeIntestine.filter((token) => !token.isGas);
  const gasTokens = body.largeIntestine.filter((token) => token.isGas);
  const solidMass = body.solidMass();
  const gasVolume = gasTokens.reduce((sum, token) => sum + token.vol, 0);
  let avgFluid = 0;
  let avgSkatole = 0;
  let avgBristol = 0;
  if (solidTokens.length > 0 && solidMass > 0) {
    avgFluid = solidTokens.reduce((sum, token) => sum + token.fluidP * token.mess, 0) / solidMass;
    avgSkatole = solidTokens.reduce((sum, token) => sum + token.skatole * token.mess, 0) / solidMass;
    avgBristol = solidTokens.reduce((sum, token) => sum + token.bristolStoolScale * token.mess, 0) / solidMass;
  }
  let gasSkatole = 0;
  if (gasTokens.length > 0 && gasVolume > 0) {
    gasSkatole = gasTokens.reduce((sum, token) => sum + token.skatole * token.vol, 0) / gasVolume;
  }

  let saturationText: string;
  if (body.saturation >= 90 && body.saturation < 100) saturationText = '饱腹';
  else if (body.saturation < 90) saturationText = `${Math.floor(body.saturation / 10)}分饱`;
  else saturationText = `吃撑了(正常状态的${body.saturation}%)`;

  const vitaminDRatio = body.getVitaminDExcessRatio();
  const vitaminDLine = vitaminDRatio > 0
    ? `维生素D过量：${(vitaminDRatio * 100).toFixed(0)}%`
      + `（${body.DefaultManureFactor >= 1.0 ? '腹泻倾向' : '便秘倾向'}）`
    : '维生素D过量：无';
  const sinceLastDefecation = body.getTicksSinceLastDefecation();
  const lastDefecationLine = `距上次排便：${sinceLastDefecation === null
    ? '尚无排便记录'
    : formatElapsed(sinceLastDefecation)}`;

  const lines = [
    `【${body.name}】${body.description}`,
    `时间：第 ${body.day + 1} 天 ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}`
      + `（本日剩余 ${String(remainHour).padStart(2, '0')}:${String(remainMinute).padStart(2, '0')}:${String(remainSecond).padStart(2, '0')}）`,
    ENutritionstatus(body.nutrition, world.settings.oneDayNutrition),
    `消化：餐桌待食 ${diningCount} 份，当前进食 ${eatingText}；`
      + `胃内待消化 ${stomachCount} 份，当前份进度 ${fixed(digestProgress, 1)}%`,
    `大肠：固体 ${fixed(solidMass, 1)}g / 便意阈值 ${fixed(body.DefecationReflact, 1)}g `
      + `(${pct(solidMass, body.DefecationReflact).toFixed(1)}%)，`
      + `失禁阈值 ${fixed(body.IncontinenceDefecation, 1)}g；`
      + `token ${solidTokens.length} 个，气体 ${fixed(gasVolume, 1)}mL（${gasTokens.length} 个 token）`,
    `  - 平均含水率 ${fixed(avgFluid, 1)}%，平均粪臭素 ${fixed(avgSkatole, 1)}，`
      + `平均布里斯托 ${fixed(avgBristol / 100, 2)} 级；气体粪臭素 ${fixed(gasSkatole, 1)}`,
    `  - 距便意还差 ${fixed(Math.max(0, body.DefecationReflact - solidMass), 1)}g，`
      + `距大便失禁还差 ${fixed(Math.max(0, body.IncontinenceDefecation - solidMass), 1)}g`,
    `膀胱：${fixed(body.urination, 1)}mL / 尿意阈值 ${fixed(body.UrinaryBladderReflact, 1)}mL `
      + `(${pct(body.urination, body.UrinaryBladderReflact).toFixed(1)}%)，`
      + `失禁阈值 ${fixed(body.IncontinenceUrinary, 1)}mL，`
      + `距尿意还差 ${fixed(Math.max(0, body.UrinaryBladderReflact - body.urination), 1)}mL`,
    `抗肠易激：${fixed(body.antiBowelSyndrome, 1)}/100，肠防御：${fixed(body.IntestineDefense, 2)}`
      + `（每 ${body.DefenseRecoverDays} 天恢复 1），`
      + `失水阻力：${fixed(body.getStoolDehydrationResistance(), 1)}`,
    `位置：${body.inToilet ? '在厕所' : '不在厕所'}`,
    lastDefecationLine,
    `冲水：${body.autoFlushToilet ? '离开厕所后开启' : '关闭'}`,
    `饱腹：${saturationText}`,
    vitaminDLine,
    `菜单：${body.Menu.length > 0 ? body.Menu.map((item) => item.displayName).join('、') : '空'}`,
    EToiletstatus(body.toilet),
  ];
  return lines.join('\n');
}

export const TIMELINE_KIND_LABELS: Record<string, string> = {
  eat: '进食',
  defecate: '排便',
  flatulence: '排气',
  urinate: '排尿',
  incontinence: '失禁',
  toilet: '如厕',
  effect: '效果',
  day: '新的一天',
  command: '指令',
  text: '文本',
  flush: '冲水',
  clog: '堵塞',
  overflow: '溢出',
  unblock: '疏通',
  autoEat: '选食',
};

function timelineLLMLines(event: TimelineEvent, indent: string): string[] {
  if (event.llmText) return [`${indent}LLM：${event.llmText}`];
  if (event.llmError) return [`${indent}（LLM 生成失败：${event.llmError}）`];
  if (event.llmPrompt !== null) return [`${indent}（LLM 生成中…）`];
  return [];
}

export interface TimelineDisplayOptions {
  limit?: number | null;
  kind?: string | null;
  includeLLM?: boolean;
  offset?: number;
  groupConsecutive?: boolean;
}

export function ETimeline(body: Body, options: TimelineDisplayOptions = {}): string {
  const timeline = body.timeline;
  const allCount = timeline.length;
  const limit = options.limit === undefined ? 20 : options.limit;
  const take = limit === null || limit <= 0 ? null : limit;
  const events = timeline.recent({
    limit: take,
    kind: options.kind ?? null,
    offset: options.offset ?? 0,
  });
  const includeLLM = options.includeLLM ?? true;
  const groupConsecutive = options.groupConsecutive ?? true;
  const kind = options.kind ?? null;
  const offset = options.offset ?? 0;
  const scope = kind ? `，按 kind=${kind} 过滤` : '';

  const groups: TimelineEvent[][] = [];
  for (const event of events) {
    const lastGroup = groups[groups.length - 1];
    if (
      groupConsecutive
      && lastGroup
      && lastGroup[0]!.tick === event.tick
      && lastGroup[0]!.kind === event.kind
    ) {
      lastGroup.push(event);
    } else {
      groups.push([event]);
    }
  }

  let header = `【${body.name}】时间线：共 ${allCount} 条事件${scope}`;
  if (timeline.dropped) header += `（已滚动丢弃最早 ${timeline.dropped} 条）`;
  if (offset > 0) header += `，从最新往前跳过 ${offset} 条`;
  if (events.length > 0) {
    header += `，显示 ${events.length} 条`;
    if (groupConsecutive && groups.length !== events.length) {
      header += `（同 tick 同类合并为 ${groups.length} 组展示）`;
    }
  } else {
    header += '，无匹配事件';
  }
  const lines = [header];
  if (events.length === 0) {
    lines.push('（暂无事件）');
    return lines.join('\n');
  }
  for (const group of groups) {
    const first = group[0]!;
    const label = TIMELINE_KIND_LABELS[first.kind] ?? first.kind;
    if (group.length === 1) {
      lines.push(`- [${first.timestamp}][${label}] ${first.text}`);
      if (includeLLM) lines.push(...timelineLLMLines(first, '    '));
      continue;
    }
    lines.push(`- [${first.timestamp}][${label}] 同一时刻共 ${group.length} 条：`);
    for (const event of group) {
      lines.push(`    · ${event.text}`);
      if (includeLLM) lines.push(...timelineLLMLines(event, '        '));
    }
  }
  return lines.join('\n');
}

export function EPresetList(world: World): string {
  const settings = world.settings;
  const customCount = world.customConsumables.length;
  const lines = [
    `预设消耗物（${Object.keys(PRESET_FACTORIES).length} 种内置 + ${customCount} 种自定义，Duplication=${settings.Duplication}）：`,
  ];
  for (const [name, factory] of Object.entries(PRESET_FACTORIES)) {
    const c = factory(settings);
    let detail: string;
    if (c instanceof GlycerinSuppository) {
      detail = `开塞露 ${c.DefaultSlice} 口，起效 ${c.DigestElapse} tick → damage(${c.DamageValue})`;
    } else if (c instanceof Lactulose) {
      detail = `乳果糖 ${c.DefaultSlice} 口，仅最后一口起效 → damage(${c.DamageValue})`;
    } else if (c instanceof Montmorillonite) {
      detail = `蒙脱石散 ${c.DefaultSlice} 口，起效 ${c.DigestElapse} tick → heal(${c.HealValue})`;
    } else {
      const stool = previewStool(c, settings);
      detail = `${c.nutrition}；饱和度 ${fixed(c.saturation, 1)}；`
        + `固体 ${fixed(stool.mess, 1)}g / 分级 ${(Math.floor(stool.bristolStoolScale / 100)).toFixed(2)}；`
        + `满产气体 ${(c.GasVol * settings.Duplication).toFixed(0)}mL（${c.GasPoss.toFixed(0)}%/份）；`
        + `尿 ${(c.urination * settings.Duplication).toFixed(0)}mL`;
    }
    lines.push(`- ${name}${world.autoSelectPresets.has(name) ? '（选择）' : ''}：${detail}`);
  }
  for (const c of world.customConsumables) {
    const stool = previewStool(c, settings);
    lines.push(
      `- [自定义] ${c.displayName}${c.autoSelect ? '（选择）' : ''}：${c.nutrition}；`
      + `饱和度 ${fixed(c.saturation, 1)}；固体 ${fixed(stool.mess, 1)}g；`
      + `${c.DefaultSlice} 口/份，每口 ${c.TakeInterval} tick，消化 ${c.DigestElapse} tick`,
    );
  }
  return lines.join('\n');
}
