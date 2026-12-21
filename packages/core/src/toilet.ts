import { Deque, fixed } from './util.js';
import { StoolToken, mergeStoolTokens } from './stool.js';

export type ToiletEventSink = (
  kind: string,
  text: string,
  data: Record<string, unknown>,
) => unknown;

export interface FlushResult {
  urine: number;
  gasVolume: number;
  gasCount: number;
  solidMass: number;
  solidCount: number;
  bristol: number;
  healthBefore: number;
  healthAfter: number;
  healthLoss: number;
  clogged: boolean;
  overflow: StoolToken | null;
}

export interface ToiletData {
  locked: boolean;
  DefaultCloggedFactor: number;
  health: number;
  stock: (import('./stool.js').StoolTokenData | number)[];
  MaxStockStool: number;
  overflow: (import('./stool.js').StoolTokenData | number)[];
  CanFlush: boolean;
  stink: number;
  StinkSkatoleCeiling: number;
  StinkGrowthRate: number;
  StinkMax: number;
  StinkRefOdor: number;
  StinkProductionRate: number;
  StinkLoadCap: number;
  StinkDissipateRate: number;
  StinkUrineSkatole: number;
}

export class Toilet {
  locked = false;
  DefaultCloggedFactor = 1;
  health = 100.0;
  stock: Deque<StoolToken | number> = new Deque();
  MaxStockStool = 4000;
  overflow: (StoolToken | number)[] = [];
  CanFlush = true;
  stink = 0.0;

  StinkSkatoleCeiling = 400.0;
  StinkGrowthRate = 0.001;
  StinkMax = 100.0;
  StinkRefOdor = 20000.0;
  StinkProductionRate = 0.0001;
  StinkLoadCap = 4.0;
  StinkDissipateRate = 0.0002;
  StinkUrineSkatole = 20.0;

  /** Set by the owning body; never serialized. */
  eventSink: ToiletEventSink | null = null;

  reportEvent(kind: string, text: string, data: Record<string, unknown> = {}): unknown {
    return this.eventSink ? this.eventSink(kind, text, data) : undefined;
  }

  toJSON(): ToiletData {
    return {
      locked: this.locked,
      DefaultCloggedFactor: this.DefaultCloggedFactor,
      health: this.health,
      stock: this.stock.toArray().map((item) => item instanceof StoolToken ? item.toJSON() : item),
      MaxStockStool: this.MaxStockStool,
      overflow: this.overflow.map((item) => item instanceof StoolToken ? item.toJSON() : item),
      CanFlush: this.CanFlush,
      stink: this.stink,
      StinkSkatoleCeiling: this.StinkSkatoleCeiling,
      StinkGrowthRate: this.StinkGrowthRate,
      StinkMax: this.StinkMax,
      StinkRefOdor: this.StinkRefOdor,
      StinkProductionRate: this.StinkProductionRate,
      StinkLoadCap: this.StinkLoadCap,
      StinkDissipateRate: this.StinkDissipateRate,
      StinkUrineSkatole: this.StinkUrineSkatole,
    };
  }

  static fromJSON(raw: Partial<ToiletData> | undefined): Toilet {
    const toilet = new Toilet();
    if (!raw) return toilet;
    toilet.locked = raw.locked ?? toilet.locked;
    toilet.DefaultCloggedFactor = raw.DefaultCloggedFactor ?? toilet.DefaultCloggedFactor;
    toilet.health = raw.health ?? toilet.health;
    toilet.MaxStockStool = raw.MaxStockStool ?? toilet.MaxStockStool;
    toilet.CanFlush = raw.CanFlush ?? toilet.CanFlush;
    toilet.stink = raw.stink ?? toilet.stink;
    toilet.StinkSkatoleCeiling = raw.StinkSkatoleCeiling ?? toilet.StinkSkatoleCeiling;
    toilet.StinkGrowthRate = raw.StinkGrowthRate ?? toilet.StinkGrowthRate;
    toilet.StinkMax = raw.StinkMax ?? toilet.StinkMax;
    toilet.StinkRefOdor = raw.StinkRefOdor ?? toilet.StinkRefOdor;
    toilet.StinkProductionRate = raw.StinkProductionRate ?? toilet.StinkProductionRate;
    toilet.StinkLoadCap = raw.StinkLoadCap ?? toilet.StinkLoadCap;
    toilet.StinkDissipateRate = raw.StinkDissipateRate ?? toilet.StinkDissipateRate;
    toilet.StinkUrineSkatole = raw.StinkUrineSkatole ?? toilet.StinkUrineSkatole;
    toilet.stock = new Deque();
    for (const item of raw.stock ?? []) {
      toilet.stock.push(typeof item === 'number' ? item : StoolToken.from(item));
    }
    toilet.overflow = (raw.overflow ?? []).map(
      (item) => typeof item === 'number' ? item : StoolToken.from(item),
    );
    return toilet;
  }

  addToStock(load: StoolToken | number): void {
    if (typeof load === 'number') {
      const volume = load;
      let currentUrine = 0;
      for (const item of this.stock) {
        if (typeof item === 'number') currentUrine += item;
      }
      const capacity = this.MaxStockStool;
      if (currentUrine + volume > capacity) {
        const overflowVolume = currentUrine + volume - capacity;
        const keep = volume - overflowVolume;
        if (keep > 0) this.stock.push(keep);
        this.overflow.push(overflowVolume);
        this.reportEvent(
          'overflow',
          `马桶尿液溢出：本次 ${fixed(volume, 1)}mL，桶内保留 ${fixed(keep, 1)}mL，`
            + `溢出 ${fixed(overflowVolume, 1)}mL（容量 ${capacity.toFixed(0)}mL）`,
          {
            material: 'urine',
            volume,
            kept: keep,
            overflow: overflowVolume,
            capacity,
          },
        );
        return;
      }
      this.stock.push(volume);
      return;
    }

    if (load.isGas) {
      // Gas is not stored volume: it never counts against MaxStockStool. Keep
      // the token only so it can still contribute to odor and flush reporting.
      this.stock.push(load);
      return;
    }
    let currentMass = 0;
    for (const item of this.stock) {
      if (item instanceof StoolToken && !item.isGas) currentMass += item.mess;
    }
    if (currentMass + load.mess > this.MaxStockStool) {
      this.overflow.push(load);
      this.reportEvent(
        'overflow',
        `马桶固体溢出：${fixed(load.mess, 1)}g 粪便（布里斯托 `
          + `${(load.bristolStoolScale / 100).toFixed(2)} 级）落到地面，`
          + `桶内已有 ${fixed(currentMass, 1)}g（容量 ${this.MaxStockStool}g）`,
        {
          material: 'solid',
          mess: load.mess,
          currentMass,
          bristolStoolScale: load.bristolStoolScale,
          capacity: this.MaxStockStool,
        },
      );
      return;
    }
    this.stock.push(load);
  }

  /** Flushable stored contents that occupy capacity; gas is excluded. */
  storedItemCount(): number {
    let count = 0;
    for (const item of this.stock) {
      if (!(item instanceof StoolToken && item.isGas)) count += 1;
    }
    return count;
  }

  flush(auto = false): FlushResult | null {
    if (this.locked || !this.CanFlush) return null;

    let urine = 0;
    const gases: StoolToken[] = [];
    const solids: StoolToken[] = [];
    for (const item of this.stock) {
      if (item instanceof StoolToken) {
        if (item.isGas) gases.push(item);
        else solids.push(item);
      } else if (typeof item === 'number') {
        urine += item;
      }
    }

    const mergedSolid = mergeStoolTokens(solids);
    const gasVolume = gases.reduce((sum, token) => sum + token.vol, 0);
    const mass = mergedSolid ? mergedSolid.mess : 0;
    const bristol = mergedSolid ? mergedSolid.bristolStoolScale : 0;
    const healthBefore = this.health;
    let healthLoss = 0;
    if (mergedSolid && mass > 0 && bristol < 650) {
      const risk = Math.min(1.0, (650 - bristol) / 350.0);
      const factor = Math.max(0.0, this.DefaultCloggedFactor);
      healthLoss = 100.0 * (mass / 4000.0) * risk * factor;
    }

    this.health = Math.max(0.0, this.health - healthLoss);
    const clogged = this.health <= 0;
    let overflowed: StoolToken | null = null;
    if (clogged) {
      for (const item of this.stock) {
        if (item instanceof StoolToken && !item.isGas) {
          overflowed = item;
          this.overflow.push(item);
          break;
        }
      }
      this.locked = true;
    }
    this.stock.clear();

    const result: FlushResult = {
      urine,
      gasVolume,
      gasCount: gases.length,
      solidMass: mass,
      solidCount: solids.length,
      bristol,
      healthBefore,
      healthAfter: this.health,
      healthLoss,
      clogged,
      overflow: overflowed,
    };

    const parts: string[] = [];
    if (result.urine > 0) parts.push(`尿液 ${fixed(result.urine, 1)}mL`);
    if (result.gasCount > 0) {
      parts.push(`气体 ${fixed(result.gasVolume, 1)}mL（${result.gasCount} 个）`);
    }
    if (result.solidCount > 0) {
      parts.push(
        `粪便 ${fixed(result.solidMass, 1)}g（${result.solidCount} 份，平均布里斯托 `
          + `${(result.bristol / 100).toFixed(2)} 级）`,
      );
    }
    if (parts.length === 0) parts.push('桶内空');
    const lossText = result.healthLoss > 0
      ? `（消耗 ${fixed(result.healthLoss, 1)}）`
      : '（未消耗）';
    this.reportEvent(
      'flush',
      `${auto ? '自动冲水' : '冲水'}：冲走${parts.join('、')}；健康值 ${fixed(result.healthBefore, 1)} → `
        + `${fixed(result.healthAfter, 1)}${lossText}`,
      {
        auto,
        urine: result.urine,
        gasVolume: result.gasVolume,
        gasCount: result.gasCount,
        solidMass: result.solidMass,
        solidCount: result.solidCount,
        bristol: result.bristol,
        healthBefore: result.healthBefore,
        healthAfter: result.healthAfter,
        healthLoss: result.healthLoss,
        clogged: result.clogged,
      },
    );
    if (result.clogged) {
      const overflowText = result.overflow
        ? `，一份粪便 ${fixed(result.overflow.mess, 1)}g 落到地面（已记入 overflow）`
        : '';
      this.reportEvent(
        'clog',
        `厕所堵塞：健康值归零，已上锁，需 unBlock() 疏通${overflowText}`,
        {
          auto,
          health: result.healthAfter,
          overflowMass: result.overflow ? result.overflow.mess : 0,
        },
      );
    }
    return result;
  }

  odorLoad(): number {
    let load = 0;
    for (const item of this.stock) {
      if (item instanceof StoolToken) {
        const weight = item.isGas ? item.vol : item.mess;
        load += weight * Math.max(0, item.skatole);
      } else if (typeof item === 'number') {
        load += item * this.StinkUrineSkatole;
      }
    }
    return load;
  }

  tick(): void {
    for (const item of this.stock) {
      if (item instanceof StoolToken && item.skatole < this.StinkSkatoleCeiling) {
        item.skatole += (this.StinkSkatoleCeiling - item.skatole) * this.StinkGrowthRate;
      }
    }
    const load = this.odorLoad() / Math.max(1.0, this.StinkRefOdor);
    if (load > 0) {
      this.stink += this.StinkMax * Math.min(load, this.StinkLoadCap) * this.StinkProductionRate;
    }
    this.stink = Math.max(0, Math.min(this.StinkMax, this.stink - this.stink * this.StinkDissipateRate));
  }

  unBlock(): void {
    const before = this.health;
    const wasLocked = this.locked;
    this.health = 90;
    this.locked = false;
    this.reportEvent(
      'unblock',
      `疏通厕所：健康值 ${fixed(before, 1)} → 90.0，解除堵塞`,
      { healthBefore: before, healthAfter: this.health, wasLocked },
    );
  }
}
