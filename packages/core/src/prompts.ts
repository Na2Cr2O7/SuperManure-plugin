/**
 * Narration prompt templates.
 *
 * These are intentionally kept in one module: the prototype prompts are
 * placeholders and will be rewritten after the simulation itself is stable.
 * Every template is deterministic except for the numbers supplied by callers.
 */

export function narrationSystem(name: string, description: string): string {
  return `为成员${name}:${description}，以第二人称生成文字`;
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
    + `布里斯托分类${(args.bristolStoolScale / 100).toFixed(2)}，`
    + `含水率${args.fluidP.toFixed(1)}%，粪臭素浓度${args.skatole.toFixed(2)}，`
    + `已在大肠停留${args.elapsed}tick。${args.timeText ?? ''}`
    + `当前在厕所:${args.inToilet}。是否失禁:${args.incontinent}。`
    + '正常一次排便质量约 200~500g。'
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
}): string {
  return (
    `${args.name}发生尿失禁，排出 ${args.volume.toFixed(1)}mL 尿液。`
    + `是否处于厕所:${args.inToilet}。`
  );
}
