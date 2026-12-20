export interface Rng {
  random(): number;
}

/** Small deterministic PRNG (mulberry32), state fits in a persisted snapshot. */
export class SeededRng implements Rng {
  private state: number;

  constructor(seed?: number) {
    const initial = seed === undefined
      ? Math.floor(Math.random() * 0xffffffff)
      : seed;
    this.state = (initial >>> 0) || 1;
  }

  random(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  snapshot(): number {
    return this.state;
  }

  static fromState(state: number): SeededRng {
    const rng = new SeededRng(1);
    rng.state = (state >>> 0) || 1;
    return rng;
  }
}
