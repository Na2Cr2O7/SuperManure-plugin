import type { Body } from './body.js';
import { createConsumablesForWorld } from './catalog.js';
import type { World } from './world.js';
import { EToiletstatus } from './status.js';
import { fixed } from './util.js';

export function EToiletAvailable(body: Body): string {
  if (body.toilet === null) return '厕所不存在';
  return (
    `厕所上锁:${body.toilet.locked},堵塞${body.toilet.health <= 0},`
    + `可冲水:${body.toilet.CanFlush}`
  );
}

export function EAppendToDiningTable(world: World, body: Body): string {
  const items = world.registry.cloneAll();
  body.addConsumablesToDiningTable(items);
  if (items.length > 0) {
    body.recordEvent(
      'command',
      `指令：向餐桌加入 ${items.length} 份注册消耗物`,
      { count: items.length },
    );
    return `已向餐桌加入 ${items.length} 份注册消耗物。`;
  }
  return '注册表为空，未向餐桌加入任何消耗物。';
}

export function EgetRegistry(world: World): string {
  const items = world.registry.list();
  if (items.length === 0) return '注册表为空。';
  return `注册消耗物（${items.length} 种）：${items.map((item) => item.displayName || '（未命名）').join('、')}`;
}

export function Eflush(body: Body): string {
  const toilet = body.toilet;
  if (toilet === null) return '厕所：无（已移除），无法冲水。';

  if (toilet.locked) {
    toilet.reportEvent(
      'flush',
      `冲水失败：厕所已堵塞（健康值 ${fixed(toilet.health, 1)}/100），需先 unBlock() 疏通`,
      { failed: true, reason: 'locked', health: toilet.health },
    );
    return [
      `冲厕所失败：厕所已堵塞（健康值 ${fixed(toilet.health, 1)}/100），需先用 unBlock() 疏通；`
        + `桶内仍有 ${toilet.storedItemCount()} 件内容物。`,
      EToiletstatus(toilet),
    ].join('\n');
  }

  if (!toilet.CanFlush) {
      toilet.reportEvent(
        'flush',
        `冲水失败：厕所停水中（CanFlush=False），桶内 ${toilet.storedItemCount()} 件内容物滞留，`
        + `臭味 ${fixed(toilet.stink, 1)}/100`,
      {
        failed: true,
        reason: 'noWater',
        stockCount: toilet.storedItemCount(),
        stink: toilet.stink,
      },
    );
    return [
      `冲厕所失败：厕所停水中（CanFlush=False），无法冲水；`
        + `桶内仍有 ${toilet.storedItemCount()} 件内容物，臭味 ${fixed(toilet.stink, 1)}/100，`
        + '只能等水阀恢复或等待溢出。',
      EToiletstatus(toilet),
    ].join('\n');
  }

  const result = toilet.flush();
  if (result === null) {
    return ['冲厕所失败：厕所状态异常。', EToiletstatus(toilet)].join('\n');
  }

  const lines = ['冲厕所完成：'];
  if (result.urine > 0) lines.push(`- 冲入尿液 ${fixed(result.urine, 1)}mL`);
  if (result.gasCount > 0) {
    lines.push(`- 冲入气体 ${fixed(result.gasVolume, 1)}mL（${result.gasCount} 个 token）`);
  }
  if (result.solidCount > 0) {
    lines.push(
      `- 冲入粪便 ${fixed(result.solidMass, 1)}g（${result.solidCount} 个 token），`
        + `平均布里斯托分级 ${fixed(result.bristol / 100, 2)}`,
    );
  }
  if (result.urine <= 0 && result.gasCount <= 0 && result.solidCount <= 0) {
    lines.push('- 桶内没有内容物');
  }

  if (result.healthLoss > 0) {
    lines.push(
      `- 健康值 ${fixed(result.healthBefore, 1)} → ${fixed(result.healthAfter, 1)}`
        + `（消耗 ${fixed(result.healthLoss, 1)}）`,
    );
  } else if (result.solidCount > 0) {
    lines.push(
      `- 健康值 ${fixed(result.healthBefore, 1)} → ${fixed(result.healthAfter, 1)}`
        + '（布里斯托分级 >= 6.50，未消耗健康值）',
    );
  } else {
    lines.push(
      `- 健康值 ${fixed(result.healthBefore, 1)} → ${fixed(result.healthAfter, 1)}（未消耗健康值）`,
    );
  }

  if (result.clogged) {
    lines.push('- 结果：厕所已堵塞（健康值归零），需先用 unBlock() 疏通。');
  } else {
    lines.push(`- 结果：厕所可用，剩余健康值 ${fixed(result.healthAfter, 1)}/100。`);
  }
  if (result.overflow !== null) {
    lines.push(
      `- 堵塞溢出：一份粪便 ${fixed(result.overflow.mess, 1)}g 落到地面（已记入 overflow）`,
    );
  }
  lines.push(EToiletstatus(toilet));
  return lines.join('\n');
}

export function EUnblock(body: Body): string {
  if (body.toilet === null) return '厕所不存在，无法疏通。';
  body.toilet.unBlock();
  return ['已疏通厕所。', EToiletstatus(body.toilet)].join('\n');
}

export function EatPreset(
  world: World,
  body: Body,
  name: string,
  count = 1,
): string {
  if (!Number.isFinite(count) || count < 1) {
    throw new Error('数量必须是大于 0 的数字');
  }
  const actual = Math.max(1, Math.trunc(count));
  if (actual > 10000) throw new Error('单次加入的数量不能超过 10000');
  const items = createConsumablesForWorld(world, name, actual);
  body.addConsumablesToDiningTable(items);
  body.recordEvent('command', `指令：向餐桌加入 ${actual} 份 ${name}`, {
    displayName: name,
    count: actual,
  });
  return `已向餐桌加入 ${actual} 份「${name}」。`;
}

/** The prototype leaves menu selection framework-specific; use EatPreset instead. */
export function EMenuSelect(): string {
  return 'EMenuSelect 因框架而异：请使用 eat 操作并传入预设名。';
}
