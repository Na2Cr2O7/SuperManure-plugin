/**
 * Narration prompt templates.
 *
 * These are intentionally kept in one module: the prototype prompts are
 * placeholders and will be rewritten after the simulation itself is stable.
 * Every template is deterministic except for the numbers supplied by callers.
 */

import { describeBristolStoolScale } from './stool.js';

/**
 * Shipped before narration was told to avoid parroting simulation numbers.
 * Kept only so untouched snapshots can be upgraded when loaded.
 */
export const LEGACY_NARRATION_SYSTEM_PROMPT = [
  '你正在为「超级肥料插件」中的身体「{{name}}」撰写叙事文本。{{description}}',
  '请用第二人称叙述刚刚发生的消化道与排泄事件，语气自然生动；忠实于给出的信息，不编造未发生的行为或数值，不做医疗建议，避免露骨色情。只输出一段叙事正文，不要复述提示词、列点或加标题。',
].join('\n');

/**
 * Editable system prompt for lazy narration. `{{name}}` and `{{description}}`
 * are replaced with the current body's values when a timeline event is
 * requested. User prompts are constructed separately from event data.
 *
 * The event data contains exact simulation values, and models tend to turn
 * that into a data report. Tell the model those are internal facts: describe
 * degree, texture, urgency and smell naturally instead of parroting numbers.
 */
export const DEFAULT_NARRATION_SYSTEM_PROMPT = [
  '你正在为「超级肥料插件」中的身体「{{name}}」撰写叙事文本。{{description}}',
  '请用第二人称叙述刚刚发生的消化道与排泄事件，语气自然生动；忠实于给出的信息，不编造未发生的行为或数值，不做医疗建议，避免露骨色情。不应当随意给出数值：事件记录里的体积、质量、浓度、百分比、评级、耗时都只是模拟内部数据，不要把叙事写成数据报告。请用“一点点”“憋得发胀”“满得快要溢出来”“淡得几乎闻不到／刺鼻得让人皱眉”这类自然说法表现程度，不要逐项抄录事件原文、换算或解释这些数字，也不要添加带单位的数值；只有某个数字本身对情节必不可少时，才用约数带过一次。使用便意代替排便反射，使用尿意代替排尿反射。只输出一段叙事正文，不要复述提示词、列点或加标题。',
].join('\n');

export function renderNarrationSystemPrompt(
  template: string,
  name: string,
  description: string,
): string {
  // Avoid String.prototype.replaceAll (Chrome 85+) for legacy Android WebView 81.
  return template
    .split('{{name}}').join(name)
    .split('{{description}}').join(description);
}

export function gasNarrationPrompt(args: {
  name: string;
  volume: number;
  skatole: number;
  inToilet: boolean;
  incontinent: boolean;
  timeText?: string;
}): string {
  return (
    `${args.name}要放一个屁，体积${args.volume.toFixed(1)}mL，`
    + `粪臭素浓度${args.skatole.toFixed(2)}。${args.timeText ?? ''}`
    + `当前在厕所:${args.inToilet}。是否失禁:${args.incontinent}。`
    + '正常情况下一次放屁体积约 50~100mL。'
  );
}

export function stoolNarrationPrompt(args: {
  name: string;
  mess: number;
  bristolStoolScale: number;
  fluidP: number;
  skatole: number;
  elapsed: number;
  inToilet: boolean;
  incontinent: boolean;
  timeText?: string;
}): string {
  return (
    `${args.name}要排出大便，质量${args.mess.toFixed(1)}g，`
    + `布里斯托分类${(args.bristolStoolScale / 100).toFixed(2)}级（${describeBristolStoolScale(args.bristolStoolScale)}），`
    + `含水率${args.fluidP.toFixed(1)}%，粪臭素浓度${args.skatole.toFixed(2)}，`
    + `已在大肠停留${args.elapsed}tick。${args.timeText ?? ''}`
    + `当前在厕所:${args.inToilet}。是否失禁:${args.incontinent}。`
    + '正常一次排便质量约 200~500g。'
    + '请把布里斯托分类写成质地、形状的自然描述，把预计用时写成自然语言，不要直接报出等级、tick 或单位。'
  );
}

export function urinateNarrationPrompt(args: {
  name: string;
  volume: number;
  inToilet: boolean;
}): string {
  return `${args.name}排尿 ${args.volume.toFixed(1)}mL。当前在厕所:${args.inToilet}。`;
}

export function urinaryIncontinenceNarrationPrompt(args: {
  name: string;
  volume: number;
  inToilet: boolean;
  sinceLastDefecationText?: string;
}): string {
  return (
    `${args.name}发生尿失禁，排出 ${args.volume.toFixed(1)}mL 尿液。`
    + `是否处于厕所:${args.inToilet}。`
    + (args.sinceLastDefecationText
      ? `距上次排便：${args.sinceLastDefecationText}。`
      : '')
  );
}

export function fecalIncontinenceNarrationPrompt(args: {
  name: string;
  count: number;
  solidMass: number;
  gasVolume: number;
  inToilet: boolean;
  sinceLastDefecationText?: string;
}): string {
  return (
    `${args.name}发生大便失禁：排出 ${args.count} 个内容物`
    + `（固体 ${args.solidMass.toFixed(1)}g，气体 ${args.gasVolume.toFixed(1)}mL）。`
    + `是否处于厕所:${args.inToilet}。`
    + (args.sinceLastDefecationText
      ? `距上次排便：${args.sinceLastDefecationText}。`
      : '')
  );
}
