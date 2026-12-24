import type { Body } from './body.js';
import {
  fecalIncontinenceNarrationPrompt,
  gasNarrationPrompt,
  stoolNarrationPrompt,
  urinateNarrationPrompt,
  urinaryIncontinenceNarrationPrompt,
} from './prompts.js';
import {
  formatStoolEmission,
  StoolToken,
} from './stool.js';
import type { TimelineEvent } from './timeline.js';
import { formatDuration, formatElapsed } from './util.js';

type TimelineData = Record<string, unknown>;

function readNumber(data: TimelineData, key: string): number | null {
  const value = data[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function isToiletEnter(event: TimelineEvent): boolean {
  return event.kind === 'toilet'
    && (event.data.phase === 'enter' || event.text.startsWith('前往厕所'));
}

function isToiletLeave(event: TimelineEvent): boolean {
  return event.kind === 'toilet'
    && (event.data.phase === 'leave' || event.text.startsWith('离开厕所'));
}

/** Old snapshots did not store `inToilet` on every event; infer it when absent. */
function inToiletAt(body: Body, eventIndex: number, data: TimelineData): boolean {
  if (typeof data.inToilet === 'boolean') return data.inToilet;
  for (let index = eventIndex - 1; index >= 0; index -= 1) {
    const earlier = body.timeline.events[index]!;
    if (earlier.kind !== 'toilet') continue;
    if (isToiletEnter(earlier)) return true;
    if (isToiletLeave(earlier)) return false;
  }
  return false;
}

function timeTextFromTicks(ticks: number | null): string {
  if (ticks === null || ticks <= 0) return '';
  return `本次排出预计用时约${formatDuration(ticks)}。`;
}

/** Rebuild a readable excretion line from structured data, including old events. */
function visitEventText(item: TimelineEvent): string {
  if (item.kind !== 'defecate') return narrationEventText(item);
  const data = item.data ?? {};
  const mess = readNumber(data, 'mess');
  const bristol = readNumber(data, 'bristolStoolScale');
  if (mess === null || bristol === null) return narrationEventText(item);
  const stool = new StoolToken({
    mess,
    vol: 0,
    isGas: false,
    fluidP: readNumber(data, 'fluidP') ?? 0,
    skatole: readNumber(data, 'skatole') ?? 0,
    bristolStoolScale: bristol,
    elapsed: readNumber(data, 'elapsed') ?? 0,
  });
  return formatStoolEmission(
    stool,
    readNumber(data, 'defecateTicks') ?? 0,
    data.incontinent === true,
  );
}

function elapsedSinceLastDefecationAt(body: Body, eventIndex: number): number | null {
  if (eventIndex < 0) return body.getTicksSinceLastDefecation();
  const event = body.timeline.events[eventIndex]!;
  const data = event.data ?? {};
  if (Object.prototype.hasOwnProperty.call(data, 'sinceLastDefecationTicks')) {
    const raw = data.sinceLastDefecationTicks;
    if (raw === null) return null;
    if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  }
  let lastDefecationTick: number | null = null;
  for (let index = 0; index <= eventIndex; index += 1) {
    const item = body.timeline.events[index]!;
    if (item.kind === 'defecate') lastDefecationTick = item.tick;
  }
  if (
    lastDefecationTick === null
    && body.lastDefecationTick !== null
    && body.lastDefecationTick <= event.tick
  ) {
    lastDefecationTick = body.lastDefecationTick;
  }
  return lastDefecationTick === null
    ? null
    : Math.max(0, event.tick - lastDefecationTick);
}

/**
 * The leave-toilet event carries no bodily detail of its own. Collect the whole
 * visit (from the preceding toilet-enter event through this leave event) so the
 * eventual narrative contains every action taken while in the toilet.
 */
function toiletVisitPrompt(body: Body, eventIndex: number): string | null {
  let startIndex = -1;
  for (let index = eventIndex - 1; index >= 0; index -= 1) {
    const earlier = body.timeline.events[index]!;
    if (isToiletEnter(earlier)) {
      startIndex = index;
      break;
    }
    if (isToiletLeave(earlier)) break;
  }
  if (startIndex < 0) return null;
  const visit = body.timeline.events.slice(startIndex, eventIndex + 1);
  const actions = visit.map((item) => `- [${item.timestamp}] ${visitEventText(item)}`).join('\n');
  const since = elapsedSinceLastDefecationAt(body, eventIndex);
  const sinceLine = since === null
    ? '截至离开厕所时，尚无排便记录。\n'
    : `截至离开厕所时，距上次排便：${formatElapsed(since)}。\n`;
  return (
    '你正在结束这次如厕，马上离开厕所。请把这次如厕期间发生的所有动作都纳入同一段叙事，'
    + '按时间顺序连贯描述，不要遗漏，也不要写成逐条清单。'
    + '事件记录中对布里斯托分级的说明请转化为形状、软硬等自然描述，预计用时请用自然语言表达，'
    + '不要照抄 tick 或精确数字：\n'
    + sinceLine
    + actions
  );
}

/** Historical events may still contain the old “自动…” wording. */
function narrationEventText(event: TimelineEvent): string {
  if (event.kind === 'autoEat') return event.text.replace(/^自动选择/, '选择');
  if (event.kind === 'flush') return event.text.replace(/^自动冲水/, '冲水');
  return event.text;
}

function genericPrompt(body: Body, event: TimelineEvent, eventIndex = -1): string {
  const kindLabel = event.kind === 'autoEat' ? '选食' : (event.kind || '事件');
  const lines = [
    `请根据下面这条事件，为${body.name}写一段简短的叙事文本。`,
    `时间：${event.timestamp}`,
    `类型：${kindLabel}`,
    `事件：${narrationEventText(event)}`,
    '只描述这条事件，不要补充没有发生的内容。',
  ];
  if (
    event.kind === 'toilet'
    && event.data.phase === 'enter'
    && Array.isArray(event.data.reasons)
    && event.data.reasons.includes('排便反射')
    && !event.text.includes('距上次排便')
    && !event.text.includes('尚无排便记录')
  ) {
    const since = elapsedSinceLastDefecationAt(body, eventIndex);
    lines.splice(
      lines.length - 1,
      0,
      since === null
        ? '距上次排便：尚无排便记录。'
        : `距上次排便：${formatElapsed(since)}。`,
    );
  }
  return lines.join('\n');
}

/**
 * Build the user prompt lazily from the stored event and its surrounding
 * timeline. The editable system prompt is rendered separately by the host.
 */
export function buildNarrationUserPrompt(body: Body, event: TimelineEvent): string {
  const events = body.timeline.events;
  const eventIndex = events.indexOf(event);
  const data = event.data ?? {};
  const inToilet = eventIndex >= 0 ? inToiletAt(body, eventIndex, data) : data.inToilet === true;

  if (event.kind === 'urinate') {
    const volume = readNumber(data, 'volume');
    if (volume !== null) {
      return urinateNarrationPrompt({ name: body.name, volume, inToilet });
    }
  }

  if (event.kind === 'flatulence') {
    const volume = readNumber(data, 'volume') ?? readNumber(data, 'vol');
    if (volume !== null) {
      return gasNarrationPrompt({
        name: body.name,
        volume,
        skatole: readNumber(data, 'skatole') ?? 0,
        inToilet,
        incontinent: data.incontinent === true,
        timeText: timeTextFromTicks(readNumber(data, 'defecateTicks')),
      });
    }
  }

  if (event.kind === 'defecate') {
    const mess = readNumber(data, 'mess');
    if (mess !== null) {
      return stoolNarrationPrompt({
        name: body.name,
        mess,
        bristolStoolScale: readNumber(data, 'bristolStoolScale') ?? 0,
        fluidP: readNumber(data, 'fluidP') ?? 0,
        skatole: readNumber(data, 'skatole') ?? 0,
        elapsed: readNumber(data, 'elapsed') ?? 0,
        inToilet,
        incontinent: data.incontinent === true,
        timeText: timeTextFromTicks(readNumber(data, 'defecateTicks')),
      });
    }
  }

  if (event.kind === 'incontinence') {
    const since = elapsedSinceLastDefecationAt(body, eventIndex);
    const sinceText = since === null ? '尚无排便记录' : formatElapsed(since);
    const volume = readNumber(data, 'volume');
    if (volume !== null) {
      return urinaryIncontinenceNarrationPrompt({
        name: body.name,
        volume,
        inToilet,
        sinceLastDefecationText: sinceText,
      });
    }
    const solidMass = readNumber(data, 'solidMass');
    if (solidMass !== null) {
      return fecalIncontinenceNarrationPrompt({
        name: body.name,
        count: readNumber(data, 'count') ?? 0,
        solidMass,
        gasVolume: readNumber(data, 'gasVolume') ?? 0,
        inToilet,
        sinceLastDefecationText: sinceText,
      });
    }
  }

  if (eventIndex >= 0 && isToiletLeave(event)) {
    const visitPrompt = toiletVisitPrompt(body, eventIndex);
    if (visitPrompt) return visitPrompt;
  }

  return genericPrompt(body, event, eventIndex);
}
