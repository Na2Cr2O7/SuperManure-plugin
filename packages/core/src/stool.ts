import { Deque, fixed, formatDuration } from './util.js';

export const BRISTOL_DESCRIPTIONS: readonly string[] = [
  '',
  '一颗颗硬球，像坚果，难以排出',
  '香肠状，但表面凹凸不平，由硬块组成',
  '香肠状，表面有裂纹',
  '表面光滑、柔软的香蕉状',
  '柔软的半固体小块，边缘较清晰',
  '蓬松的糊状，边缘不规则，无固定外形',
  '水样，完全液体，不含固态物',
];

/** Nearest Bristol grade (1–7) for the internal ×100 scale. */
export function bristolStoolGrade(bristolStoolScale: number): number {
  const value = Number.isFinite(bristolStoolScale) ? bristolStoolScale : 420;
  return Math.min(7, Math.max(1, Math.round(value / 100)));
}

/** Short explanation for narration/status, carrying both grade and texture. */
export function describeBristolStoolScale(bristolStoolScale: number): string {
  const grade = bristolStoolGrade(bristolStoolScale);
  const exact = Math.abs(bristolStoolScale - grade * 100) < 0.000001;
  return `${exact ? '' : '接近 '}${grade} 型：${BRISTOL_DESCRIPTIONS[grade]}`;
}

/**
 * Typical faecal water percentage for an internal Bristol score:
 * type 1 ~55%, type 4 ~75%, type 7 ~92%, interpolated linearly.
 */
export function bristolWaterPercent(bristolStoolScale: number): number {
  const value = Number.isFinite(bristolStoolScale) ? bristolStoolScale : 420;
  const scale = Math.max(100, Math.min(700, value));
  if (scale <= 400) return 55 + (scale - 100) * (20 / 300);
  return 75 + (scale - 400) * (17 / 300);
}

/** Inverse of {@link bristolWaterPercent}: water percentage to Bristol ×100. */
export function bristolStoolScaleFromWaterPercent(fluidP: number): number {
  const value = Number.isFinite(fluidP) ? fluidP : 75;
  const water = Math.max(55, Math.min(92, value));
  if (water <= 75) return 100 + (water - 55) * (300 / 20);
  return 400 + (water - 75) * (300 / 17);
}

/** Human-readable summary for one excretion event, shared by events and prompts. */
export function formatStoolEmission(
  stool: StoolToken,
  defecateTicks = 0,
  incontinent = false,
): string {
  let summary: string;
  if (stool.isGas) {
    summary = `放屁 ${fixed(stool.vol, 1)}mL（粪臭素 ${fixed(stool.skatole, 2)}）`;
  } else {
    summary = `排出大便 ${fixed(stool.mess, 1)}g（布里斯托 ${fixed(stool.bristolStoolScale / 100, 2)} 级，`
      + `${describeBristolStoolScale(stool.bristolStoolScale)}，`
      + `含水率 ${fixed(stool.fluidP, 1)}%，粪臭素 ${fixed(stool.skatole, 2)}）`;
  }
  if (defecateTicks > 0) summary += `，预计用时约${formatDuration(defecateTicks)}`;
  if (incontinent) summary += '（失禁）';
  return summary;
}

/**
 * Estimated solid defecation time in ticks. `x` is stool mass in grams and
 * `y` is the internal Bristol scale (100–700).
 */
function estimateDefecationTicks2(internalBristolScale:number):number
{
 // (100,1),(300,10)
  return (700-9*internalBristolScale)/(-200)

  // if(internalBristolScale < 600)
  // {
    
  //   //-9x+200y+700=0 x:internalBristolScale
  //   //700-9x=-200y
  //   return (700-9*internalBristolScale)/(-200)
  // }
  //   return 10;
}
export function estimateDefecationTicks(
  x: number,
  y: number,
  a = 0.5,
  k = 0.2,
  lam = 50,
): number {
  const u = Math.max(0, Math.min(1, (x - 450) / 50));
  const v = Math.max(0, Math.min(1, (y - 100) / 600));
  return (250
    + 6950 * (1 - Math.pow(v, a)) * Math.exp(-k * u)
    + lam * v * (u - 1)) / estimateDefecationTicks2(y);
}

export interface StoolTokenData {
  fluidP: number;
  mess: number;
  vol: number;
  isGas: boolean;
  elapsed: number;
  modified: number;
  bristolStoolScale: number;
  skatole: number;
  dehydrationResistance: number;
}

export class StoolToken {
  /** Intestinal skatole ceiling (relative value). */
  static readonly MAX_SKATOLE = 100.0;
  static readonly SKATOLE_RATE = 0.002;
  /**
   * Fraction of fluid lost per tick at resistance 100.
   * 0.0003/tick ≈ 25.9% per game day at 70% moisture.
   */
  static readonly DEHYDRATION_RATE = 0.0003;

  fluidP: number;
  mess: number;
  vol: number;
  isGas: boolean;
  elapsed: number;
  modified: number;
  bristolStoolScale: number;
  skatole: number;
  dehydrationResistance: number;

  constructor(init: Partial<StoolTokenData> = {}) {
    this.fluidP = init.fluidP ?? 70.0;
    this.mess = init.mess ?? 0.1;
    this.vol = init.vol ?? 200.0;
    this.isGas = init.isGas ?? false;
    this.elapsed = init.elapsed ?? 0;
    this.modified = init.modified ?? 0;
    this.bristolStoolScale = init.bristolStoolScale ?? 420;
    this.skatole = init.skatole ?? 0.0;
    this.dehydrationResistance = init.dehydrationResistance ?? 100.0;
  }

  static from(data: Partial<StoolTokenData>): StoolToken {
    return new StoolToken(data);
  }

  clone(): StoolToken {
    return new StoolToken(this.toJSON());
  }

  toJSON(): StoolTokenData {
    return {
      fluidP: this.fluidP,
      mess: this.mess,
      vol: this.vol,
      isGas: this.isGas,
      elapsed: this.elapsed,
      modified: this.modified,
      bristolStoolScale: this.bristolStoolScale,
      skatole: this.skatole,
      dehydrationResistance: this.dehydrationResistance,
    };
  }

  tick(): void {
    this.elapsed += 1;
    this.modified += 1;
    if (!this.isGas) {
      const resistance = Math.max(1.0, this.dehydrationResistance);
      const beforeFluidP = this.fluidP;
      const nextFluidP = Math.max(
        0.0,
        beforeFluidP - StoolToken.DEHYDRATION_RATE * (100.0 / resistance),
      );
      // Dehydration hardens the stool gradually. Adding the inverse-map delta
      // preserves the initial offset from digest/medicine, so there is no jump
      // on the first large-intestine tick.
      const bristolDelta = bristolStoolScaleFromWaterPercent(nextFluidP)
        - bristolStoolScaleFromWaterPercent(beforeFluidP);
      this.fluidP = nextFluidP;
      this.bristolStoolScale = Math.max(
        100,
        Math.min(700, this.bristolStoolScale + bristolDelta),
      );
    }
    const moisture = Math.max(0.0, 1.0 - Math.abs(this.fluidP - 60.0) / 60.0);
    const target = StoolToken.MAX_SKATOLE * moisture;
    this.skatole += (target - this.skatole) * StoolToken.SKATOLE_RATE;
  }

  modify(next: StoolToken): void {
    this.modified = 0;
    this.fluidP = next.fluidP;
    this.mess = next.mess;
    this.vol = next.vol;
    this.isGas = next.isGas;
    this.elapsed = next.elapsed;
    this.bristolStoolScale = next.bristolStoolScale;
    this.skatole = next.skatole;
    this.dehydrationResistance = next.dehydrationResistance;
  }

  /** Merge two tokens of the same phase; neither original token is modified. */
  merge(other: StoolToken): StoolToken {
    if (this.isGas !== other.isGas) {
      throw new Error('不能把气体 token 与固体 token 相加');
    }
    const merged = new StoolToken();
    merged.isGas = this.isGas;
    merged.mess = this.mess + other.mess;
    merged.vol = this.vol + other.vol;
    merged.elapsed = Math.max(this.elapsed, other.elapsed);
    merged.modified = 0;
    merged.dehydrationResistance = this.dehydrationResistance;

    const weightSelf = this.isGas ? this.vol : this.mess;
    const weightOther = this.isGas ? other.vol : other.mess;
    const weightTotal = weightSelf + weightOther;
    if (weightTotal > 0) {
      merged.fluidP = (this.fluidP * weightSelf + other.fluidP * weightOther) / weightTotal;
      merged.skatole = (this.skatole * weightSelf + other.skatole * weightOther) / weightTotal;
      if (!this.isGas) {
        merged.bristolStoolScale = Math.round(
          (this.bristolStoolScale * weightSelf + other.bristolStoolScale * weightOther)
            / weightTotal,
        );
      }
    }
    return merged;
  }

  defecateTicks(): number {
    if (this.isGas) return Math.ceil(this.vol / 200);
    return Math.ceil(estimateDefecationTicks(this.mess, this.bristolStoolScale));
  }
}

export function mergeStoolTokens(tokens: Iterable<StoolToken>): StoolToken | null {
  let merged: StoolToken | null = null;
  for (const token of tokens) {
    merged = merged === null ? token.clone() : merged.merge(token);
  }
  return merged;
}

export function tokenDequeToArray(items: Deque<StoolToken>): StoolTokenData[] {
  return items.toArray().map((token) => token.toJSON());
}

export function tokenDequeFromArray(items: readonly Partial<StoolTokenData>[]): Deque<StoolToken> {
  const deque = new Deque<StoolToken>();
  for (const item of items) deque.push(StoolToken.from(item));
  return deque;
}
