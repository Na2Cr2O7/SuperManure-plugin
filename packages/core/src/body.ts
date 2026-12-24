import {
  AUTO_EAT_HUNGER_TARGET,
  AUTO_EAT_HUNGER_THRESHOLD,
  AUTO_EAT_MEAL_TARGET,
  AUTO_DRINK_END_TICK,
  AUTO_DRINK_INTERVAL_TICKS,
  AUTO_DRINK_SLOTS,
  AUTO_DRINK_START_TICK,
  DAY_TICKS,
  INCONTINENCE_TIME_TICKS,
  MEAL_TICKS,
  TOILET_FIRST_EXCRETION_TICKS,
  TOILET_POST_FLUSH_TICKS,
  TOILET_PRE_FLUSH_TICKS,
} from './constants.js';
import { autoSelectCandidates, createConsumablesForWorld } from './catalog.js';
import {
  Consumable,
  consumableFromJSON,
  type ConsumableJSON,
} from './consumables.js';
import { Nutrition, type NutritionData } from './nutrition.js';
import {
  bristolStoolGrade,
  formatStoolEmission,
  mergeStoolTokens,
  StoolToken,
  type StoolTokenData,
} from './stool.js';
import { Timeline, TimelineEvent, type TimelineEventJSON } from './timeline.js';
import { Toilet, type ToiletData } from './toilet.js';
import { Deque, fixed, formatElapsed, pct } from './util.js';
import type { World } from './world.js';

const MANURE_DEHYDRATION_FACTOR_MIN = 0.01;
const MANURE_DEHYDRATION_FACTOR_MAX = 100;

export interface BodyData {
  id: string;
  name: string;
  description: string;
  nutrition: NutritionData;
  toilet: ToiletData | null;
  inToilet: boolean;
  stomach: ConsumableJSON[];
  largeIntestine: StoolTokenData[];
  antiBowelSyndrome: number;
  IntestineDefense: number;
  DefenseRecoverDays: number;
  lastDefenseChangeTick: number;
  DefaultManureFactor: number;
  diningTable: ConsumableJSON[];
  urination: number;
  lastTrimmed: number;
  trimTick: number;
  /** Flush once when this character finishes a toilet visit. */
  autoFlushToilet: boolean;
  autoGotoToilet: boolean;
  /** Persistent target of the current auto-selection episode: 30 for hunger, 90 for a meal, or null. */
  autoEatTarget: number | null;
  /** Day owning the hydration plan and one planned dayTick per 4h window (null pending, -1 handled). */
  waterPlanDay: number;
  waterPlan: (number | null)[];
  MinGasRelief: number;
  DefualtTrimTime: number;
  UrinaryBladderReflact: number;
  IncontinenceUrinary: number;
  DefecationReflact: number;
  IncontinenceDefecation: number;
  day: number;
  dayTick: number;
  /** Absolute tick of the most recent faecal emission (including incontinence). */
  lastDefecationTick: number | null;
  lastMessage: string;
  lastGenerationError: string | null;
  timeline: {
    events: TimelineEventJSON[];
    maxEvents: number;
    dropped: number;
  };
  Menu: ConsumableJSON[];
  saturation: number;
  HungerFactor: number;
  ExSaturationDecayRefFactor: number;
  ExSaturationDecayRefTicks: number;
  ExSaturationDecayRefFrom: number;
  ExSaturationDecayRefTo: number;
}

export class Body {
  readonly world: World;
  id: string;
  name: string;
  description = '';

  nutrition: Nutrition = Nutrition.zero();
  toilet: Toilet | null = new Toilet();
  inToilet = false;

  stomach: Deque<Consumable> = new Deque();
  largeIntestine: Deque<StoolToken> = new Deque();

  antiBowelSyndrome = 100.0;
  IntestineDefense = 0.0;
  DefenseRecoverDays = 40;
  lastDefenseChangeTick = 0;
  DefaultManureFactor = 1.0;

  diningTable: Deque<Consumable> = new Deque();
  urination = 50.0;
  lastTrimmed = 0;
  trimTick = 0;
  autoFlushToilet = true;
  autoGotoToilet = true;
  autoEatTarget: number | null = null;
  waterPlanDay = -1;
  waterPlan: (number | null)[] = Array.from({ length: AUTO_DRINK_SLOTS }, () => null);
  MinGasRelief = 80.0;
  DefualtTrimTime = 1200;
  UrinaryBladderReflact = 500.0;
  IncontinenceUrinary = 800.0;
  DefecationReflact = 300.0;
  IncontinenceDefecation = 800.0;

  day = 0;
  dayTick = 0;
  lastDefecationTick: number | null = null;
  lastMessage = '';
  lastGenerationError: string | null = null;
  timeline: Timeline;
  Menu: Consumable[] = [];

  saturation = 90;
  HungerFactor = 2.0;
  ExSaturationDecayRefFactor = 2.0;
  ExSaturationDecayRefTicks = 4 * 3600;
  ExSaturationDecayRefFrom = 80.0;
  ExSaturationDecayRefTo = 18.0;

  constructor(world: World, id = 'default', name = 'default', description = '') {
    this.world = world;
    this.id = id;
    this.name = name;
    this.description = description;
    this.timeline = new Timeline(world.settings.TimelineMaxEvents);
    this.attachToilet();
  }

  private attachToilet(): void {
    if (this.toilet) {
      this.toilet.eventSink = (kind, text, data) => this.recordEvent(kind, text, data);
    }
  }

  recordEvent(kind: string, text: string, data: Record<string, unknown> = {}): TimelineEvent {
    return this.world.recordEvent(this, kind, text, data);
  }

  _absoluteTick(): number {
    return this.day * DAY_TICKS + this.dayTick;
  }

  getTicksSinceLastDefecation(): number | null {
    if (this.lastDefecationTick === null) return null;
    return Math.max(0, this._absoluteTick() - this.lastDefecationTick);
  }

  /**
   * Advance only the clock. Day boundaries still run DayReset (nutrition
   * settlement and a day event), but no other per-tick effect is simulated.
   */
  advanceClockSilently(ticks: number): void {
    let remaining = Math.max(0, Math.trunc(ticks));
    if (remaining === 0) return;
    let crossedDay = false;
    while (remaining > 0) {
      const untilMidnight = Math.max(0, DAY_TICKS - this.dayTick);
      if (remaining < untilMidnight) {
        this.dayTick += remaining;
        remaining = 0;
      } else {
        remaining -= untilMidnight;
        this.dayTick = DAY_TICKS;
        this.DayReset();
        crossedDay = true;
      }
    }
    if (crossedDay) {
      // Day events are recorded after the already-retimed leave/incontinence
      // events. Keep the timeline chronologically ordered by derived tick.
      this.timeline.events.sort((left, right) => left.tick - right.tick);
    }
  }

  addConsumablesToDiningTable(consumables: Consumable | Consumable[]): void {
    const list = Array.isArray(consumables) ? consumables : [consumables];
    for (const item of list) this.diningTable.push(item);
  }

  addConsumablesToMenu(consumables: Consumable | Consumable[]): void {
    const list = Array.isArray(consumables) ? consumables : [consumables];
    for (const item of list) this.Menu.push(item);
  }

  DayReset(): void {
    const need = this.world.settings.oneDayNutrition;
    const fields = ['carbohydrate', 'protein', 'fat', 'vitaminD', 'hydrogenoxide', 'fiber'] as const;
    for (const field of fields) {
      const current = this.nutrition[field];
      this.nutrition[field] = Math.max(0, current - need[field]);
    }
    this.day += 1;
    this.dayTick = 0;
    this.waterPlanDay = this.day;
    this.waterPlan = Array.from({ length: AUTO_DRINK_SLOTS }, () => null);
    this.recordEvent('day', `进入第 ${this.day + 1} 天，前一日营养已结算`);
  }

  private _tickConsume(): void {
    if (this.diningTable.length === 0) return;
    const current = this.diningTable.front()!;
    const finished = current.take(this);
    if (current.lastBiteTaken) {
      if (current.slice === current.DefaultSlice - 1 && current.DefaultSlice > 1) {
        this.recordEvent(
          'eat',
          `开始吃${current.displayName}（共 ${current.DefaultSlice} 口）`,
          { displayName: current.displayName, phase: 'start', slice: current.DefaultSlice },
        );
      }
      this.stomach.push(current.clone());
    }
    if (finished) {
      this.recordEvent(
        'eat',
        `吃完了${current.displayName}（共 ${current.DefaultSlice} 口）`,
        { displayName: current.displayName, phase: 'finish', slice: current.DefaultSlice },
      );
      this.diningTable.shift();
    }
  }

  private _tickDigest(): void {
    if (this.stomach.length === 0) return;
    const current = this.stomach.front()!;
    if (current.digest(this)) this.stomach.shift();
  }

  private _decaySaturation(): void {
    if (
      this.HungerFactor <= 0
      || this.ExSaturationDecayRefTicks <= 0
      || this.saturation <= 0
      || this.ExSaturationDecayRefFrom <= 0
      || this.ExSaturationDecayRefTo <= 0
    ) return;
    const ratio = this.ExSaturationDecayRefTo / this.ExSaturationDecayRefFrom;
    const keep = Math.pow(
      ratio,
      this.HungerFactor / (this.ExSaturationDecayRefFactor * this.ExSaturationDecayRefTicks),
    );
    this.saturation = Math.max(0, this.saturation * keep);
  }

  /** Saturation already reached plus everything the remaining dining-table bites will add. */
  private _projectedSaturation(): number {
    let total = this.saturation;
    for (const item of this.diningTable) {
      const divisor = item.DefaultSlice > 0 ? item.DefaultSlice : 1;
      const remaining = Math.max(0, Math.min(item.slice, item.DefaultSlice));
      total += Math.max(0, item.saturation) * remaining / divisor;
    }
    return total;
  }

  /**
   * Automatic food selection. A hunger episode starts below 20 and remains
   * active until saturation reaches 30; the three meal times start a 90-target
   * episode even without hunger. Only enabled catalog items are eligible.
   */
  private _autoSelectFood(): void {
    if (!this.world.settings.autoEatEnabled) {
      this.autoEatTarget = null;
      return;
    }
    if (this.autoEatTarget !== null && this.saturation >= this.autoEatTarget) {
      this.autoEatTarget = null;
    }
    const isMealTick = (MEAL_TICKS as readonly number[]).includes(this.dayTick);
    if (isMealTick && this.saturation < AUTO_EAT_MEAL_TARGET) {
      this.autoEatTarget = AUTO_EAT_MEAL_TARGET;
    } else if (this.autoEatTarget === null && this.saturation < AUTO_EAT_HUNGER_THRESHOLD) {
      this.autoEatTarget = AUTO_EAT_HUNGER_TARGET;
    }
    const target = this.autoEatTarget;
    if (target === null) return;

    let projected = this._projectedSaturation();
    if (projected >= target) return;
    const candidates = autoSelectCandidates(this.world);
    if (candidates.length === 0) return;
    // Water and medicine can be enabled, but at least one enabled item must be
    // able to move saturation or the target could never be reached.
    if (!candidates.some((candidate) => candidate.item.saturation > 0)) return;

    let added = 0;
    while (projected < target && added < 1000) {
      const index = Math.min(
        candidates.length - 1,
        Math.floor(this.world.rng.random() * candidates.length),
      );
      const candidate = candidates[index]!;
      const item = candidate.item.clone();
      this.diningTable.push(item);
      projected += Math.max(0, item.saturation);
      added += 1;
      this.recordEvent(
        'autoEat',
        `选择「${candidate.name}」（${target >= AUTO_EAT_MEAL_TARGET ? '正餐' : '饥饿'}，目标饱腹 ≥${target}）`,
        {
          name: candidate.name,
          source: candidate.source,
          target,
          reason: target >= AUTO_EAT_MEAL_TARGET ? 'meal' : 'hunger',
        },
      );
    }
  }

  /**
   * Four random-time servings of 白开水 per day: one inside each four-hour
   * window from 06:00 to 22:00. Both the world auto-eat switch and the
   * 白开水 item's own auto-select toggle gate planning and serving.
   */
  private _tickHydration(): void {
    if (this.dayTick < AUTO_DRINK_START_TICK || this.dayTick >= AUTO_DRINK_END_TICK) return;
    const slot = Math.floor(
      (this.dayTick - AUTO_DRINK_START_TICK) / AUTO_DRINK_INTERVAL_TICKS,
    );
    if (slot < 0 || slot >= AUTO_DRINK_SLOTS) return;
    if (this.waterPlanDay !== this.day) {
      this.waterPlanDay = this.day;
      this.waterPlan = Array.from({ length: AUTO_DRINK_SLOTS }, () => null);
    }
    const enabled = this.world.settings.autoEatEnabled
      && this.world.autoSelectPresets.has('白开水');
    let planned = this.waterPlan[slot];
    if (planned === null || planned === undefined) {
      if (!enabled) return;
      const start = AUTO_DRINK_START_TICK + slot * AUTO_DRINK_INTERVAL_TICKS;
      const end = Math.min(AUTO_DRINK_END_TICK, start + AUTO_DRINK_INTERVAL_TICKS);
      const from = Math.max(this.dayTick, start);
      const span = Math.max(1, end - from);
      planned = from + Math.min(span - 1, Math.floor(this.world.rng.random() * span));
      this.waterPlan[slot] = planned;
    }
    if (typeof planned !== 'number' || planned < 0 || this.dayTick < planned) return;
    this.waterPlan[slot] = -1;
    if (!enabled) return;
    const water = createConsumablesForWorld(this.world, '白开水', 1)[0];
    if (!water) return;
    this.diningTable.push(water);
    this.recordEvent('autoEat', '选择「白开水」', {
      name: '白开水',
      source: 'builtin',
      reason: 'hydration',
      slot,
      scheduledTick: planned,
    });
  }

  private _recoverIntestineDefense(): void {
    if (this.DefenseRecoverDays <= 0) return;
    const now = this._absoluteTick();
    if (this.IntestineDefense <= 0) {
      this.lastDefenseChangeTick = now;
      return;
    }
    const interval = this.DefenseRecoverDays * DAY_TICKS;
    const elapsed = now - this.lastDefenseChangeTick;
    if (elapsed < interval) return;
    const steps = Math.floor(elapsed / interval);
    const before = this.IntestineDefense;
    this.IntestineDefense = Math.max(0, this.IntestineDefense - steps);
    this.lastDefenseChangeTick += steps * interval;
    if (this.IntestineDefense <= 0) this.lastDefenseChangeTick = now;
    if (this.IntestineDefense !== before) {
      this.recordEvent(
        'effect',
        `肠防御自然恢复：${before.toFixed(2)} → ${this.IntestineDefense.toFixed(2)}`
          + `（经过 ${steps} 个恢复周期）`,
        {
          action: 'defenseRecover',
          before,
          after: this.IntestineDefense,
          cycles: steps,
        },
      );
    }
  }

  tick(): void {
    this.dayTick += 1;
    if (this.dayTick >= DAY_TICKS) this.DayReset();
    this._recoverIntestineDefense();
    this._decaySaturation();
    this._autoSelectFood();
    this._tickHydration();
    this._tickConsume();
    this._tickDigest();
    this._enterocinesia();
    this._largeIntestineTrim();
    this._checkManure();
    if (this.toilet !== null) this.toilet.tick();
  }

  private _enterocinesia(): void {
    const resistance = this.getStoolDehydrationResistance();
    for (const stool of this.largeIntestine) {
      if (!stool.isGas) stool.dehydrationResistance = resistance;
      stool.tick();
    }
  }

  getStoolDehydrationResistance(): number {
    const base = Math.min(1000.0, 10000.0 / Math.max(1.0, this.antiBowelSyndrome));
    const factor = Number.isFinite(this.DefaultManureFactor)
      ? Math.max(
        MANURE_DEHYDRATION_FACTOR_MIN,
        Math.min(MANURE_DEHYDRATION_FACTOR_MAX, this.DefaultManureFactor),
      )
      : 1.0;
    // Low manure factor = constipation tendency: retain less water, so speed
    // up loss proportionally (capped at 100x). High factor slows loss (0.01x).
    return base * factor;
  }

  getVitaminDExcessRatio(): number {
    const threshold = this.world.settings.vitaminDExcessThreshold;
    if (!(threshold > 0)) return 0;
    const excess = this.nutrition.vitaminD - threshold;
    return Math.max(0.0, Math.min(90.0, excess / threshold));
  }

  damage(value: number, source = ''): void {
    if (value <= 0) return;
    const beforeAbs = this.antiBowelSyndrome;
    const beforeDefense = this.IntestineDefense;
    const effective = value * 100.0 / (100.0 + this.IntestineDefense);
    this.IntestineDefense += 20.0 / value;
    this.lastDefenseChangeTick = this._absoluteTick();
    this.antiBowelSyndrome = Math.max(0.0, this.antiBowelSyndrome - effective);

    const resistance = this.getStoolDehydrationResistance();
    for (const stool of this.largeIntestine) {
      if (!stool.isGas) stool.dehydrationResistance = resistance;
    }

    if (this.antiBowelSyndrome < 20.0) {
      const influx = this.antiBowelSyndrome < 10.0 ? 30.0 : 15.0;
      for (const stool of this.largeIntestine) {
        if (!stool.isGas) {
          stool.fluidP = Math.min(95.0, stool.fluidP + influx);
          if (this.antiBowelSyndrome < 10.0) {
            stool.bristolStoolScale = Math.max(stool.bristolStoolScale, 700);
          }
        }
      }
    }

    this.recordEvent(
      'effect',
      `${source ? `${source}起效：` : ''}damage(${value}) 实际 -${effective.toFixed(2)}，`
        + `抗肠易激 ${beforeAbs.toFixed(1)} → ${this.antiBowelSyndrome.toFixed(1)}，`
        + `肠防御 ${beforeDefense.toFixed(2)} → ${this.IntestineDefense.toFixed(2)}`,
      {
        action: 'damage',
        source,
        value,
        effective,
        antiBowelSyndromeBefore: beforeAbs,
        antiBowelSyndromeAfter: this.antiBowelSyndrome,
        intestineDefenseBefore: beforeDefense,
        intestineDefenseAfter: this.IntestineDefense,
      },
    );
  }

  heal(value: number, source = ''): void {
    if (value <= 0) return;
    const beforeAbs = this.antiBowelSyndrome;
    const beforeDefense = this.IntestineDefense;
    const effective = value * 100.0 / (100.0 + this.IntestineDefense);
    this.antiBowelSyndrome = Math.min(100.0, this.antiBowelSyndrome + effective);
    const resistance = this.getStoolDehydrationResistance();
    for (const stool of this.largeIntestine) {
      if (!stool.isGas) stool.dehydrationResistance = resistance;
    }
    this.recordEvent(
      'effect',
      `${source ? `${source}起效：` : ''}heal(${value}) 实际 +${effective.toFixed(2)}，`
        + `抗肠易激 ${beforeAbs.toFixed(1)} → ${this.antiBowelSyndrome.toFixed(1)}`
        + `（肠防御 ${this.IntestineDefense.toFixed(2)} 不变）`,
      {
        action: 'heal',
        source,
        value,
        effective,
        antiBowelSyndromeBefore: beforeAbs,
        antiBowelSyndromeAfter: this.antiBowelSyndrome,
        intestineDefenseBefore: beforeDefense,
        intestineDefenseAfter: this.IntestineDefense,
      },
    );
  }

  static getStoolTokenSplitMess(bristolStoolScale: number): number {
    // Target chunk mass decreases geometrically with Bristol grade:
    // grade 1 (100) -> 1000g, grade 7 (700) -> 20g.
    const grade = Math.max(1, Math.min(7, bristolStoolScale / 100));
    return 1000 * Math.pow(20 / 1000, (grade - 1) / 6);
  }

  private _largeIntestineTrim(): void {
    this.trimTick += 1;
    if (this.trimTick - this.lastTrimmed < this.DefualtTrimTime) return;
    this.lastTrimmed = this.trimTick;

    const tokens = this.largeIntestine.toArray();
    for (let pass = 0; pass < tokens.length; pass += 1) {
      let swapped = false;
      for (let i = 0; i < tokens.length - 1; i += 1) {
        const left = tokens[i]!;
        const right = tokens[i + 1]!;
        if (left.isGas && !right.isGas) {
          tokens[i] = right;
          tokens[i + 1] = left;
          swapped = true;
        }
      }
      if (!swapped) break;
    }

    // Consolidate solid tokens of each nearest Bristol grade into chunks of
    // the grade-dependent target mass. This both merges small pieces and
    // splits large ones, instead of only splitting.
    const solidsByGrade = new Map<number, StoolToken[]>();
    for (const token of tokens) {
      if (token.isGas) continue;
      const grade = bristolStoolGrade(token.bristolStoolScale);
      const bucket = solidsByGrade.get(grade);
      if (bucket) bucket.push(token);
      else solidsByGrade.set(grade, [token]);
    }

    const next: StoolToken[] = [];
    for (const bucket of solidsByGrade.values()) {
      const merged = mergeStoolTokens(bucket)!;
      const targetMess = Body.getStoolTokenSplitMess(merged.bristolStoolScale);
      let totalMess = merged.mess;
      let count = 0;
      while (
        totalMess - targetMess > 1e-9
        && count < this.world.settings.MaxStoolTokensPerSplit
      ) {
        const piece = merged.clone();
        piece.mess = targetMess;
        next.push(piece);
        totalMess -= targetMess;
        count += 1;
      }
      merged.mess = totalMess;
      next.push(merged);
    }
    for (const token of tokens) {
      if (token.isGas) next.push(token);
    }
    this.largeIntestine.replaceAll(next);

    const gasToken = new StoolToken();
    gasToken.isGas = true;
    gasToken.mess = 0.0;
    gasToken.vol = 0.0;
    let weightedSkatole = 0.0;
    let weightedFluidP = 0.0;
    const initialLength = this.largeIntestine.length;
    for (let i = 0; i < initialLength; i += 1) {
      const last = this.largeIntestine.back();
      if (!last || !last.isGas) break;
      const gas = this.largeIntestine.pop()!;
      gasToken.vol += gas.vol;
      gasToken.elapsed = Math.max(gasToken.elapsed, gas.elapsed);
      weightedSkatole += gas.skatole * gas.vol;
      weightedFluidP += gas.fluidP * gas.vol;
    }
    if (gasToken.vol > 0) {
      gasToken.skatole = weightedSkatole / gasToken.vol;
      gasToken.fluidP = weightedFluidP / gasToken.vol;
      this.largeIntestine.push(gasToken);
      if (gasToken.vol >= this.MinGasRelief) this.emitGas();
    }
  }

  removeToilet(): void {
    if (this.toilet !== null) this.toilet.eventSink = null;
    this.toilet = null;
    this.inToilet = false;
  }

  _hasUsableToilet(): boolean {
    return this.toilet !== null && !this.toilet.locked;
  }

  solidMass(): number {
    let total = 0;
    for (const token of this.largeIntestine) {
      if (!token.isGas) total += token.mess;
    }
    return total;
  }

  urinate(): void {
    if (this.urination <= 0) return;
    const volume = this.urination;
    this.urination = 0.0;
    const inToilet = this.inToilet && this.toilet !== null;
    if (inToilet) this.toilet!.addToStock(volume);
    this.recordEvent(
      'urinate',
      `排尿 ${fixed(volume, 1)}mL${inToilet ? '（在厕所，记入马桶）' : ''}`,
      { volume, inToilet },
    );
  }

  deflate(incontinent = false): void {
    this.emitGas(incontinent);
  }

  emitGas(incontinent = false): void {
    const last = this.largeIntestine.back();
    if (!last || !last.isGas) return;
    const gas = this.largeIntestine.pop()!;
    this.recordEvent(
      'flatulence',
      `放屁 ${fixed(gas.vol, 1)}mL（粪臭素 ${fixed(gas.skatole, 2)}）`
        + `${incontinent ? '（失禁）' : ''}`,
      { volume: gas.vol, skatole: gas.skatole, incontinent, inToilet: this.inToilet },
    );
  }

  defecate(): void {
    if (this.largeIntestine.length === 0) return;
    while (this.largeIntestine.length > 0) {
      const stool = this.largeIntestine.pop()!;
      if (this.inToilet && this.toilet !== null) this.toilet.addToStock(stool);
      this.emit(stool, stool.defecateTicks(), false);
    }
  }

  private _checkManure(): void {
    const solidMass = this.solidMass();

    if (this.inToilet) {
      if (solidMass >= this.DefecationReflact) this.defecate();
      if (this.urination >= this.UrinaryBladderReflact) this.urinate();
      const stillNeedDefecate = this.solidMass() >= this.DefecationReflact;
      const stillNeedUrinate = this.urination >= this.UrinaryBladderReflact;
      if (!stillNeedDefecate && !stillNeedUrinate) {
        this._autoFlushToilet();
        this.inToilet = false;
        const leave = this.recordEvent('toilet', '离开厕所', { phase: 'leave' });
        this._applyToiletVisitTiming(leave);
      }
      return;
    }

    if (solidMass > this.IncontinenceDefecation) {
      this.incontinent();
      return;
    }
    if (this.urination > this.IncontinenceUrinary) {
      this.incontinentUrine();
      return;
    }

    const needDefecate = solidMass >= this.DefecationReflact;
    const needUrinate = this.urination >= this.UrinaryBladderReflact;
    if (!needDefecate && !needUrinate) return;
    if (this.autoGotoToilet && this._hasUsableToilet()) {
      this.inToilet = true;
      const reasons: string[] = [];
      if (needDefecate) reasons.push('排便反射');
      if (needUrinate) reasons.push('排尿反射');
      const enterData: Record<string, unknown> = { reasons, phase: 'enter' };
      let sinceText = '';
      if (needDefecate) {
        const since = this.getTicksSinceLastDefecation();
        enterData.sinceLastDefecationTicks = since;
        sinceText = since === null ? '，尚无排便记录' : `，距上次排便 ${formatElapsed(since)}`;
      }
      this.recordEvent(
        'toilet',
        `前往厕所（${reasons.join('/')}${sinceText}）`,
        enterData,
      );
    }
  }

  /**
   * Flush after a visit when the body option is enabled. If water is off or
   * the toilet is locked, record a failed automatic-flush event and keep the
   * contents for a later manual/automatic attempt.
   */
  private _autoFlushToilet(): void {
    if (!this.autoFlushToilet) return;
    const toilet = this.toilet;
    if (toilet === null || toilet.stock.length === 0) return;
    if (toilet.locked) {
      toilet.reportEvent(
        'flush',
        `冲水失败：厕所已堵塞（健康值 ${fixed(toilet.health, 1)}/100），需先疏通`,
        { failed: true, reason: 'locked', health: toilet.health, auto: true },
      );
      return;
    }
    if (!toilet.CanFlush) {
      toilet.reportEvent(
        'flush',
        `冲水失败：厕所停水中，桶内 ${toilet.storedItemCount()} 件内容物滞留，`
          + `臭味 ${fixed(toilet.stink, 1)}/100`,
        {
          failed: true,
          reason: 'noWater',
          stockCount: toilet.storedItemCount(),
          stink: toilet.stink,
          auto: true,
        },
      );
      return;
    }
    if (toilet.flush(true) === null) {
      toilet.reportEvent(
        'flush',
        '冲水失败：厕所状态异常',
        { failed: true, reason: 'unknown', auto: true },
      );
    }
  }

  /**
   * A toilet visit is simulated in one instant. Once it is over, rewrite the
   * visit's event ticks as if the individual actions had taken real time and
   * jump the world/body clocks forward once by the missing amount.
   *
   * Time budget: 60 ticks from entering to the first excretion, each
   * defecate/flatulence event's stored defecateTicks after that, 120 ticks
   * immediately before each flush, and 30 ticks immediately after it.
   */
  private _applyToiletVisitTiming(leave: TimelineEvent): void {
    const events = this.timeline.events;
    const leaveIndex = events.indexOf(leave);
    if (leaveIndex < 0) return;
    let enterIndex = -1;
    for (let index = leaveIndex - 1; index >= 0; index -= 1) {
      const event = events[index]!;
      if (event.kind === 'toilet' && (event.data.phase === 'enter' || event.text.startsWith('前往厕所'))) {
        enterIndex = index;
        break;
      }
      if (event.kind === 'toilet' && (event.data.phase === 'leave' || event.text.startsWith('离开厕所'))) {
        break;
      }
    }
    if (enterIndex < 0) return;

    const isExcretion = (event: TimelineEvent): boolean => (
      event.kind === 'defecate'
      || event.kind === 'flatulence'
      || event.kind === 'urinate'
      || event.kind === 'overflow'
    );
    let cursor = events[enterIndex]!.tick;
    let firstExcretionSeen = false;
    for (let index = enterIndex + 1; index <= leaveIndex; index += 1) {
      const event = events[index]!;
      if (event.kind === 'flush') {
        cursor += TOILET_PRE_FLUSH_TICKS;
        event.tick = cursor;
        cursor += TOILET_POST_FLUSH_TICKS;
        continue;
      }
      if (index === leaveIndex) {
        // Never move the leaving event backwards; unusual short visits keep
        // the already elapsed world ticks as the minimum.
        event.tick = Math.max(cursor, this._absoluteTick());
        cursor = event.tick;
        break;
      }
      if (!firstExcretionSeen && isExcretion(event)) {
        cursor += TOILET_FIRST_EXCRETION_TICKS;
        firstExcretionSeen = true;
      }
      event.tick = cursor;
      if (event.kind === 'defecate') this.lastDefecationTick = event.tick;
      if (event.kind === 'defecate' || event.kind === 'flatulence') {
        const raw = event.data.defecateTicks;
        if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
          cursor += Math.trunc(raw);
        }
      }
    }

    const delta = cursor - this._absoluteTick();
    if (delta > 0) this.world.advanceClockSilently(delta);
  }

  emit(stool: StoolToken, defecateTicks = 0, incontinent = false): void {
    const summary = formatStoolEmission(stool, defecateTicks, incontinent);
    const kind = stool.isGas ? 'flatulence' : 'defecate';
    const event = this.recordEvent(kind, summary, {
      isGas: stool.isGas,
      mess: stool.mess,
      vol: stool.vol,
      bristolStoolScale: stool.bristolStoolScale,
      fluidP: stool.fluidP,
      skatole: stool.skatole,
      elapsed: stool.elapsed,
      defecateTicks,
      incontinent,
      inToilet: this.inToilet,
    });
    if (!stool.isGas) this.lastDefecationTick = event.tick;
  }

  static _mergeTokens(tokens: StoolToken[]): StoolToken {
    if (tokens.length === 0) throw new Error('cannot merge an empty token list');
    const merged = new StoolToken();
    const isGas = tokens[0]!.isGas;
    merged.isGas = isGas;
    merged.mess = tokens.reduce((sum, token) => sum + token.mess, 0);
    merged.vol = tokens.reduce((sum, token) => sum + token.vol, 0);
    merged.elapsed = Math.max(...tokens.map((token) => token.elapsed));
    merged.dehydrationResistance = tokens[0]!.dehydrationResistance;
    const weightTotal = isGas ? merged.vol : merged.mess;
    if (weightTotal > 0) {
      const weights = tokens.map((token) => isGas ? token.vol : token.mess);
      merged.fluidP = tokens.reduce((sum, token, i) => sum + token.fluidP * weights[i]!, 0) / weightTotal;
      merged.skatole = tokens.reduce((sum, token, i) => sum + token.skatole * weights[i]!, 0) / weightTotal;
      if (!isGas) {
        merged.bristolStoolScale = Math.round(
          tokens.reduce((sum, token, i) => sum + token.bristolStoolScale * weights[i]!, 0) / weightTotal,
        );
      }
    }
    return merged;
  }

  incontinent(): void {
    if (this.largeIntestine.length === 0) return;
    const count = this.largeIntestine.length;
    const solidMass = this.solidMass();
    let gasVolume = 0;
    for (const token of this.largeIntestine) if (token.isGas) gasVolume += token.vol;
    const sinceLastDefecation = this.getTicksSinceLastDefecation();
    const sinceText = sinceLastDefecation === null
      ? '，尚无排便记录'
      : `，距上次排便 ${formatElapsed(sinceLastDefecation)}`;
    this.recordEvent(
      'incontinence',
      `大便失禁：排出 ${count} 个内容物（固体 ${fixed(solidMass, 1)}g，气体 ${fixed(gasVolume, 1)}mL）${sinceText}`,
      {
        count,
        solidMass,
        gasVolume,
        inToilet: this.inToilet,
        sinceLastDefecationTicks: sinceLastDefecation,
      },
    );
    while (this.largeIntestine.length > 0) {
      const stool = this.largeIntestine.pop()!;
      this.emit(stool, stool.defecateTicks(), true);
    }
    this.world.advanceClockSilently(INCONTINENCE_TIME_TICKS);
  }

  incontinentUrine(): void {
    const volume = this.urination;
    this.urination = 0.0;
    const sinceLastDefecation = this.getTicksSinceLastDefecation();
    const sinceText = sinceLastDefecation === null
      ? '，尚无排便记录'
      : `，距上次排便 ${formatElapsed(sinceLastDefecation)}`;
    this.recordEvent(
      'incontinence',
      `尿失禁：排出 ${fixed(volume, 1)}mL 尿液${sinceText}`,
      {
        volume,
        inToilet: this.inToilet,
        sinceLastDefecationTicks: sinceLastDefecation,
      },
    );
    this.world.advanceClockSilently(INCONTINENCE_TIME_TICKS);
  }

  toJSON(): BodyData {
    return {
      id: this.id,
      name: this.name,
      description: this.description,
      nutrition: this.nutrition.toJSON(),
      toilet: this.toilet ? this.toilet.toJSON() : null,
      inToilet: this.inToilet,
      stomach: this.stomach.toArray().map((item) => item.toJSON()),
      largeIntestine: this.largeIntestine.toArray().map((token) => token.toJSON()),
      antiBowelSyndrome: this.antiBowelSyndrome,
      IntestineDefense: this.IntestineDefense,
      DefenseRecoverDays: this.DefenseRecoverDays,
      lastDefenseChangeTick: this.lastDefenseChangeTick,
      DefaultManureFactor: this.DefaultManureFactor,
      diningTable: this.diningTable.toArray().map((item) => item.toJSON()),
      urination: this.urination,
      lastTrimmed: this.lastTrimmed,
      trimTick: this.trimTick,
      autoFlushToilet: this.autoFlushToilet,
      autoGotoToilet: this.autoGotoToilet,
      autoEatTarget: this.autoEatTarget,
      waterPlanDay: this.waterPlanDay,
      waterPlan: [...this.waterPlan],
      MinGasRelief: this.MinGasRelief,
      DefualtTrimTime: this.DefualtTrimTime,
      UrinaryBladderReflact: this.UrinaryBladderReflact,
      IncontinenceUrinary: this.IncontinenceUrinary,
      DefecationReflact: this.DefecationReflact,
      IncontinenceDefecation: this.IncontinenceDefecation,
      day: this.day,
      dayTick: this.dayTick,
      lastDefecationTick: this.lastDefecationTick,
      lastMessage: this.lastMessage,
      lastGenerationError: this.lastGenerationError,
      timeline: this.timeline.toJSON(),
      Menu: this.Menu.map((item) => item.toJSON()),
      saturation: this.saturation,
      HungerFactor: this.HungerFactor,
      ExSaturationDecayRefFactor: this.ExSaturationDecayRefFactor,
      ExSaturationDecayRefTicks: this.ExSaturationDecayRefTicks,
      ExSaturationDecayRefFrom: this.ExSaturationDecayRefFrom,
      ExSaturationDecayRefTo: this.ExSaturationDecayRefTo,
    };
  }

  static fromJSON(world: World, raw: Partial<BodyData>): Body {
    const body = new Body(
      world,
      raw.id ?? 'default',
      raw.name ?? 'default',
      raw.description ?? '',
    );
    if (raw.nutrition) body.nutrition = Nutrition.from(raw.nutrition);
    if (raw.toilet === undefined) {
      body.toilet = new Toilet();
    } else {
      body.toilet = raw.toilet === null ? null : Toilet.fromJSON(raw.toilet);
    }
    body.attachToilet();
    body.inToilet = raw.inToilet ?? body.inToilet;
    body.stomach = new Deque();
    for (const item of raw.stomach ?? []) body.stomach.push(consumableFromJSON(item));
    body.largeIntestine = new Deque();
    for (const item of raw.largeIntestine ?? []) body.largeIntestine.push(new StoolToken(item));
    body.antiBowelSyndrome = raw.antiBowelSyndrome ?? body.antiBowelSyndrome;
    body.IntestineDefense = raw.IntestineDefense ?? body.IntestineDefense;
    body.DefenseRecoverDays = raw.DefenseRecoverDays ?? body.DefenseRecoverDays;
    body.lastDefenseChangeTick = raw.lastDefenseChangeTick ?? body.lastDefenseChangeTick;
    body.DefaultManureFactor = raw.DefaultManureFactor ?? body.DefaultManureFactor;
    body.diningTable = new Deque();
    for (const item of raw.diningTable ?? []) body.diningTable.push(consumableFromJSON(item));
    body.urination = raw.urination ?? body.urination;
    body.lastTrimmed = raw.lastTrimmed ?? body.lastTrimmed;
    body.trimTick = raw.trimTick ?? body.trimTick;
    body.autoFlushToilet = raw.autoFlushToilet ?? body.autoFlushToilet;
    body.autoGotoToilet = raw.autoGotoToilet ?? body.autoGotoToilet;
    body.autoEatTarget = typeof raw.autoEatTarget === 'number' && Number.isFinite(raw.autoEatTarget)
      ? raw.autoEatTarget
      : null;
    body.waterPlanDay = typeof raw.waterPlanDay === 'number' && Number.isFinite(raw.waterPlanDay)
      ? raw.waterPlanDay
      : -1;
    body.waterPlan = Array.from({ length: AUTO_DRINK_SLOTS }, (_, index) => {
      const value = Array.isArray(raw.waterPlan) ? raw.waterPlan[index] : null;
      return typeof value === 'number' && Number.isFinite(value) ? value : null;
    });
    body.MinGasRelief = raw.MinGasRelief ?? body.MinGasRelief;
    body.DefualtTrimTime = raw.DefualtTrimTime ?? body.DefualtTrimTime;
    body.UrinaryBladderReflact = raw.UrinaryBladderReflact ?? body.UrinaryBladderReflact;
    body.IncontinenceUrinary = raw.IncontinenceUrinary ?? body.IncontinenceUrinary;
    body.DefecationReflact = raw.DefecationReflact ?? body.DefecationReflact;
    body.IncontinenceDefecation = raw.IncontinenceDefecation ?? body.IncontinenceDefecation;
    body.day = raw.day ?? body.day;
    body.dayTick = raw.dayTick ?? body.dayTick;
    body.lastMessage = raw.lastMessage ?? body.lastMessage;
    body.lastGenerationError = raw.lastGenerationError ?? body.lastGenerationError;
    body.timeline = Timeline.fromJSON(raw.timeline);
    if (typeof raw.lastDefecationTick === 'number' && Number.isFinite(raw.lastDefecationTick)) {
      body.lastDefecationTick = raw.lastDefecationTick;
    } else if (raw.lastDefecationTick === null) {
      body.lastDefecationTick = null;
    } else {
      let last: number | null = null;
      for (const event of body.timeline.events) {
        if (event.kind === 'defecate') last = event.tick;
      }
      body.lastDefecationTick = last;
    }
    body.Menu = (raw.Menu ?? []).map((item) => consumableFromJSON(item));
    body.saturation = raw.saturation ?? body.saturation;
    body.HungerFactor = raw.HungerFactor ?? body.HungerFactor;
    body.ExSaturationDecayRefFactor = raw.ExSaturationDecayRefFactor ?? body.ExSaturationDecayRefFactor;
    body.ExSaturationDecayRefTicks = raw.ExSaturationDecayRefTicks ?? body.ExSaturationDecayRefTicks;
    body.ExSaturationDecayRefFrom = raw.ExSaturationDecayRefFrom ?? body.ExSaturationDecayRefFrom;
    body.ExSaturationDecayRefTo = raw.ExSaturationDecayRefTo ?? body.ExSaturationDecayRefTo;
    return body;
  }
}
