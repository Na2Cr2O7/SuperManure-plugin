import { Deque } from './util.js';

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
      this.fluidP = Math.max(
        0.0,
        this.fluidP - StoolToken.DEHYDRATION_RATE * (100.0 / resistance),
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
    const perGram = 10 * Math.pow(700 / this.bristolStoolScale, 0.2);
    return Math.ceil(this.mess * perGram);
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
