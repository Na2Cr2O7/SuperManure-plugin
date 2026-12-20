import { DAY_TICKS } from './constants.js';
import {
  Consumable,
  consumableFromJSON,
  type ConsumableJSON,
} from './consumables.js';
import { Nutrition, type NutritionData } from './nutrition.js';
import {
  gasNarrationPrompt,
  narrationSystem,
  stoolNarrationPrompt,
  urinateNarrationPrompt,
  urinaryIncontinenceNarrationPrompt,
} from './prompts.js';
import { StoolToken, type StoolTokenData } from './stool.js';
import { Timeline, TimelineEvent, type TimelineEventJSON } from './timeline.js';
import { Toilet, type ToiletData } from './toilet.js';
import { Deque, fixed, formatHMS, pct } from './util.js';
import type { World } from './world.js';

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
  autoGotoToilet: boolean;
  MinGasRelief: number;
  DefualtTrimTime: number;
  UrinaryBladderReflact: number;
  IncontinenceUrinary: number;
  DefecationReflact: number;
  IncontinenceDefecation: number;
  day: number;
  dayTick: number;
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
  autoGotoToilet = true;
  MinGasRelief = 80.0;
  DefualtTrimTime = 1200;
  UrinaryBladderReflact = 500.0;
  IncontinenceUrinary = 800.0;
  DefecationReflact = 300.0;
  IncontinenceDefecation = 800.0;

  day = 0;
  dayTick = 0;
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

  _generateText(
    prompt: string,
    system: string,
    event: TimelineEvent | null = null,
    options: { kind?: string; text?: string; data?: Record<string, unknown> } = {},
  ): TimelineEvent {
    const target = event ?? this.recordEvent(
      options.kind ?? 'text',
      options.text ?? prompt,
      options.data ?? {},
    );
    this.world.requestNarration(this, target, prompt, system);
    return target;
  }

  _absoluteTick(): number {
    return this.day * DAY_TICKS + this.dayTick;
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
    this._tickConsume();
    this._tickDigest();
    this._enterocinesia();
    this._largeIntestineTrim();
    this._checkManure();
    if (this.toilet !== null) this.toilet.tick();
  }

  private _enterocinesia(): void {
    for (const stool of this.largeIntestine) stool.tick();
  }

  getStoolDehydrationResistance(): number {
    return Math.min(1000.0, 10000.0 / Math.max(1.0, this.antiBowelSyndrome));
  }

  getVitaminDExcessRatio(): number {
    const need = this.world.settings.oneDayNutrition.vitaminD;
    if (need <= 0) return 0;
    const excess = this.nutrition.vitaminD - need;
    return Math.max(0.0, Math.min(90.0, excess / need));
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
    if (bristolStoolScale <= 300) return Number.POSITIVE_INFINITY;
    if (bristolStoolScale <= 600) {
      const value = Math.abs(20 - bristolStoolScale / 60 - (bristolStoolScale ** 2) / 18000);
      return Math.max(1.0, value);
    }
    if (bristolStoolScale <= 700) {
      const value = Math.abs(10 - 0.02 * bristolStoolScale - 0.0007 * bristolStoolScale);
      return Math.max(1.0, value);
    }
    return 1.0;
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

    const next: StoolToken[] = [];
    for (const token of tokens) {
      if (token.isGas) {
        next.push(token);
        continue;
      }
      const splitMess = Body.getStoolTokenSplitMess(token.bristolStoolScale);
      let totalMess = token.mess;
      let count = 0;
      while (
        totalMess - splitMess > 0
        && count < this.world.settings.MaxStoolTokensPerSplit
      ) {
        const piece = token.clone();
        piece.mess = splitMess;
        next.push(piece);
        totalMess -= splitMess;
        count += 1;
      }
      token.mess = totalMess;
      next.push(token);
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
    const event = this.recordEvent(
      'urinate',
      `排尿 ${fixed(volume, 1)}mL${inToilet ? '（在厕所，记入马桶）' : ''}`,
      { volume, inToilet },
    );
    this._generateText(
      urinateNarrationPrompt({ name: this.name, volume, inToilet: this.inToilet }),
      narrationSystem(this.name, this.description),
      event,
    );
  }

  deflate(incontinent = false): void {
    this.emitGas(incontinent);
  }

  emitGas(incontinent = false): void {
    const last = this.largeIntestine.back();
    if (!last || !last.isGas) return;
    const gas = this.largeIntestine.pop()!;
    const event = this.recordEvent(
      'flatulence',
      `放屁 ${fixed(gas.vol, 1)}mL（粪臭素 ${fixed(gas.skatole, 2)}）`
        + `${incontinent ? '（失禁）' : ''}`,
      { volume: gas.vol, skatole: gas.skatole, incontinent },
    );
    this._generateText(
      gasNarrationPrompt({
        name: this.name,
        volume: gas.vol,
        skatole: gas.skatole,
        inToilet: this.inToilet,
        incontinent,
        timeText: '',
      }),
      narrationSystem(this.name, this.description),
      event,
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
        this.inToilet = false;
        this.recordEvent('toilet', '离开厕所');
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
      this.recordEvent('toilet', `前往厕所（${reasons.join('/')}）`, { reasons });
    }
  }

  emit(stool: StoolToken, defecateTicks = 0, incontinent = false): void {
    const timeText = defecateTicks > 0
      ? `本次排出预计用时${defecateTicks}tick（${formatHMS(defecateTicks)}）。`
      : '';
    let summary: string;
    let kind: string;
    let prompt: string;
    if (stool.isGas) {
      summary = `放屁 ${fixed(stool.vol, 1)}mL（粪臭素 ${fixed(stool.skatole, 2)}）`;
      kind = 'flatulence';
      prompt = gasNarrationPrompt({
        name: this.name,
        volume: stool.vol,
        skatole: stool.skatole,
        inToilet: this.inToilet,
        incontinent,
        timeText,
      });
    } else {
      summary = `排出大便 ${fixed(stool.mess, 1)}g（布里斯托 ${fixed(stool.bristolStoolScale / 100, 2)} 级，`
        + `含水率 ${fixed(stool.fluidP, 1)}%，粪臭素 ${fixed(stool.skatole, 2)}）`;
      kind = 'defecate';
      prompt = stoolNarrationPrompt({
        name: this.name,
        mess: stool.mess,
        bristolStoolScale: stool.bristolStoolScale,
        fluidP: stool.fluidP,
        skatole: stool.skatole,
        elapsed: stool.elapsed,
        inToilet: this.inToilet,
        incontinent,
        timeText,
      });
    }
    if (defecateTicks > 0) summary += `，预计用时 ${defecateTicks} tick`;
    if (incontinent) summary += '（失禁）';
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
    });
    this._generateText(prompt, narrationSystem(this.name, this.description), event);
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
    this.recordEvent(
      'incontinence',
      `大便失禁：排出 ${count} 个内容物（固体 ${fixed(solidMass, 1)}g，气体 ${fixed(gasVolume, 1)}mL）`,
      { count, solidMass, gasVolume },
    );
    while (this.largeIntestine.length > 0) {
      const stool = this.largeIntestine.pop()!;
      this.emit(stool, stool.defecateTicks(), true);
    }
  }

  incontinentUrine(): void {
    const volume = this.urination;
    this.urination = 0.0;
    const event = this.recordEvent(
      'incontinence',
      `尿失禁：排出 ${fixed(volume, 1)}mL 尿液`,
      { volume },
    );
    this._generateText(
      urinaryIncontinenceNarrationPrompt({ name: this.name, volume, inToilet: this.inToilet }),
      narrationSystem(this.name, this.description),
      event,
    );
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
      autoGotoToilet: this.autoGotoToilet,
      MinGasRelief: this.MinGasRelief,
      DefualtTrimTime: this.DefualtTrimTime,
      UrinaryBladderReflact: this.UrinaryBladderReflact,
      IncontinenceUrinary: this.IncontinenceUrinary,
      DefecationReflact: this.DefecationReflact,
      IncontinenceDefecation: this.IncontinenceDefecation,
      day: this.day,
      dayTick: this.dayTick,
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
    body.autoGotoToilet = raw.autoGotoToilet ?? body.autoGotoToilet;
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
