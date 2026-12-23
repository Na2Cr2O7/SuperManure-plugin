import {
  estimateBristolStoolScale,
  Nutrition,
  type NutritionData,
} from './nutrition.js';
import { bristolWaterPercent, StoolToken } from './stool.js';
import type { Body } from './body.js';

export type ConsumableKind = 'consumable' | 'glycerin' | 'lactulose' | 'montmorillonite';

export interface ConsumableJSON {
  kind: ConsumableKind;
  displayName: string;
  nutrition: NutritionData;
  prevTick: number;
  slice: number;
  DefaultSlice: number;
  tick: number;
  DigestElapse: number;
  TakeInterval: number;
  DefectateMess: number;
  GasPoss: number;
  GasVol: number;
  bristolStoolScale: number;
  UrineRatio: number;
  urination: number;
  lastBiteTaken: boolean;
  saturation: number;
  /** Whether automatic hunger/meal selection may choose this consumable. */
  autoSelect: boolean;
  DamageValue?: number;
  HealValue?: number;
}

export class Consumable {
  kind: ConsumableKind = 'consumable';
  nutrition: Nutrition;
  prevTick = 0;
  displayName: string;
  slice = 20;
  DefaultSlice = 20;
  tick = 0;
  DigestElapse = 30;
  TakeInterval = 12;
  DefectateMess: number;
  GasPoss = 25.0;
  GasVol = 200.0;
  UrineRatio = 0.25;
  urination: number;
  lastBiteTaken = false;
  saturation: number;
  autoSelect = true;

  /** Computed from nutrition; never restored from a snapshot or set by config. */
  get bristolStoolScale(): number {
    return estimateBristolStoolScale(this.nutrition);
  }

  constructor(
    displayName = '',
    nutrition: Nutrition | null = null,
    urination: number | null = null,
  ) {
    this.nutrition = nutrition ?? new Nutrition();
    this.displayName = displayName;
    this.DefectateMess = 50 * this.nutrition.stoolMessFactor();
    this.urination = urination === null
      ? this.nutrition.hydrogenoxide * this.UrineRatio
      : urination;
    this.saturation = this.nutrition.saturationFactor();
  }

  take(agent: Body): boolean {
    this.tick += 1;
    this.lastBiteTaken = false;
    if (this.tick - this.prevTick < this.TakeInterval) return false;
    this.prevTick = this.tick;
    this.slice -= 1;
    this.lastBiteTaken = true;
    const div = this.DefaultSlice;
    agent.saturation += this.saturation / div;
    agent.nutrition.carbohydrate += this.nutrition.carbohydrate / div;
    agent.nutrition.protein += this.nutrition.protein / div;
    agent.nutrition.fat += this.nutrition.fat / div;
    agent.nutrition.vitaminD += this.nutrition.vitaminD / div;
    agent.nutrition.hydrogenoxide += this.nutrition.hydrogenoxide / div;
    agent.nutrition.fiber += this.nutrition.fiber / div;
    return this.slice <= 0;
  }

  digest(agent: Body): boolean {
    this.tick += 1;
    if (this.tick - this.prevTick < this.DigestElapse) return false;

    const div = this.DefaultSlice;
    const settings = agent.world.settings;
    const stoolToken = new StoolToken();
    let mess = (this.DefectateMess / div)
      * agent.DefaultManureFactor
      * settings.Duplication;
    let bristol = this.bristolStoolScale;
    stoolToken.fluidP = bristolWaterPercent(bristol);
    const vitaminDExcess = agent.getVitaminDExcessRatio();
    if (vitaminDExcess > 0) {
      if (agent.DefaultManureFactor >= 1.0) {
        mess *= 1.0 + 0.5 * vitaminDExcess;
        stoolToken.fluidP = Math.min(95.0, stoolToken.fluidP + 20.0 * vitaminDExcess);
        bristol = Math.min(700, Math.round(bristol + 130.0 * vitaminDExcess));
      } else {
        mess *= Math.max(0.0, 1.0 - 0.5 * vitaminDExcess);
        stoolToken.fluidP = Math.max(40.0, stoolToken.fluidP - 20.0 * vitaminDExcess);
        bristol = Math.max(100, Math.round(bristol - 300.0 * vitaminDExcess));
      }
    }
    stoolToken.mess = mess;
    stoolToken.vol = 0.0;
    stoolToken.dehydrationResistance = agent.getStoolDehydrationResistance();
    stoolToken.isGas = false;
    stoolToken.bristolStoolScale = bristol;
    if (mess > 0) agent.largeIntestine.unshift(stoolToken);

    if (agent.world.rng.random() * 100.0 < this.GasPoss) {
      const gasToken = new StoolToken();
      gasToken.isGas = true;
      gasToken.mess = 0.0;
      gasToken.vol = this.GasVol / div * settings.Duplication;
      gasToken.dehydrationResistance = agent.getStoolDehydrationResistance();
      if (gasToken.vol > 0) agent.largeIntestine.unshift(gasToken);
    }

    agent.urination += this.urination / div * settings.Duplication;
    return true;
  }

  clone(): Consumable {
    return consumableFromJSON(this.toJSON());
  }

  toJSON(): ConsumableJSON {
    const out: ConsumableJSON = {
      kind: this.kind,
      displayName: this.displayName,
      nutrition: this.nutrition.toJSON(),
      prevTick: this.prevTick,
      slice: this.slice,
      DefaultSlice: this.DefaultSlice,
      tick: this.tick,
      DigestElapse: this.DigestElapse,
      TakeInterval: this.TakeInterval,
      DefectateMess: this.DefectateMess,
      GasPoss: this.GasPoss,
      GasVol: this.GasVol,
      bristolStoolScale: this.bristolStoolScale,
      UrineRatio: this.UrineRatio,
      urination: this.urination,
      lastBiteTaken: this.lastBiteTaken,
      saturation: this.saturation,
      autoSelect: this.autoSelect,
    };
    const extra = this as unknown as { DamageValue?: number; HealValue?: number };
    if (extra.DamageValue !== undefined) out.DamageValue = extra.DamageValue;
    if (extra.HealValue !== undefined) out.HealValue = extra.HealValue;
    return out;
  }
}

export function consumableFromJSON(raw: Partial<ConsumableJSON>): Consumable {
  const kind = raw.kind ?? 'consumable';
  let item: Consumable;
  if (kind === 'glycerin') item = new GlycerinSuppository();
  else if (kind === 'lactulose') item = new Lactulose();
  else if (kind === 'montmorillonite') item = new Montmorillonite();
  else item = new Consumable(raw.displayName ?? '', Nutrition.from(raw.nutrition ?? new Nutrition().toJSON()));

  if (raw.displayName !== undefined) item.displayName = raw.displayName;
  if (raw.nutrition) item.nutrition = Nutrition.from(raw.nutrition);
  item.prevTick = raw.prevTick ?? item.prevTick;
  item.slice = raw.slice ?? item.slice;
  item.DefaultSlice = raw.DefaultSlice ?? item.DefaultSlice;
  item.tick = raw.tick ?? item.tick;
  item.DigestElapse = raw.DigestElapse ?? item.DigestElapse;
  item.TakeInterval = raw.TakeInterval ?? item.TakeInterval;
  item.DefectateMess = raw.DefectateMess ?? item.DefectateMess;
  item.GasPoss = raw.GasPoss ?? item.GasPoss;
  item.GasVol = raw.GasVol ?? item.GasVol;
  item.UrineRatio = raw.UrineRatio ?? item.UrineRatio;
  item.urination = raw.urination ?? item.urination;
  item.lastBiteTaken = raw.lastBiteTaken ?? item.lastBiteTaken;
  // Satiety is derived from nutrition; old snapshots keep their stale value
  // only as inert JSON and are re-evaluated with the current factor.
  item.saturation = item.nutrition.saturationFactor();
  item.autoSelect = raw.autoSelect ?? item.autoSelect;
  if (raw.DamageValue !== undefined) {
    (item as unknown as { DamageValue: number }).DamageValue = raw.DamageValue;
  }
  if (raw.HealValue !== undefined) {
    (item as unknown as { HealValue: number }).HealValue = raw.HealValue;
  }
  return item;
}

export class GlycerinSuppository extends Consumable {
  override kind: ConsumableKind = 'glycerin';
  DamageValue = 120;

  constructor() {
    const nutrition = new Nutrition({
      carbohydrate: 0, protein: 0, fat: 0, vitaminD: 0, hydrogenoxide: 0, fiber: 0,
    });
    super('开塞露', nutrition);
    this.autoSelect = false;
    this.slice = 1;
    this.DefaultSlice = 1;
    this.DigestElapse = 600;
  }

  override digest(agent: Body): boolean {
    this.tick += 1;
    if (this.tick - this.prevTick < this.DigestElapse) return false;
    agent.damage(this.DamageValue, this.displayName);
    return true;
  }
}

export class Lactulose extends Consumable {
  override kind: ConsumableKind = 'lactulose';
  DamageValue = 30;

  constructor() {
    const nutrition = new Nutrition({
      carbohydrate: 2, protein: 0, fat: 0, vitaminD: 0, hydrogenoxide: 0, fiber: 0,
    });
    super('乳果糖', nutrition);
    this.autoSelect = false;
    this.slice = 30;
    this.DefaultSlice = 30;
    this.DigestElapse = 1200;
  }

  override digest(agent: Body): boolean {
    this.tick += 1;
    if (this.tick - this.prevTick < this.DigestElapse) return false;
    if (this.slice <= 0) agent.damage(this.DamageValue, this.displayName);
    return true;
  }
}

export class Montmorillonite extends Consumable {
  override kind: ConsumableKind = 'montmorillonite';
  HealValue = 120;

  constructor() {
    const nutrition = new Nutrition({
      carbohydrate: 0, protein: 0, fat: 0, vitaminD: 0, hydrogenoxide: 0, fiber: 0,
    });
    super('蒙脱石散', nutrition);
    this.autoSelect = false;
    this.slice = 1;
    this.DefaultSlice = 1;
    this.DigestElapse = 600;
  }

  override digest(agent: Body): boolean {
    this.tick += 1;
    if (this.tick - this.prevTick < this.DigestElapse) return false;
    agent.heal(this.HealValue, this.displayName);
    return true;
  }
}

/** Per-world registry. Entries are templates; dining-table appends clone them. */
export class ConsumableRegistry {
  items: Consumable[] = [];

  register(item: Consumable): void {
    if (!this.items.includes(item)) this.items.push(item);
  }

  list(): Consumable[] {
    return this.items;
  }

  cloneAll(): Consumable[] {
    return this.items.map((item) => item.clone());
  }
}
