import { DAY_TICKS } from './constants.js';
import { formatHMS } from './util.js';

export type TimelineData = Record<string, unknown>;

export interface TimelineEventJSON {
  id: number;
  tick: number;
  kind: string;
  text: string;
  data: TimelineData;
  llmPrompt: string | null;
  llmText: string | null;
  llmError: string | null;
}

export class TimelineEvent {
  id: number;
  tick: number;
  kind: string;
  text: string;
  data: TimelineData;
  llmPrompt: string | null;
  llmText: string | null;
  llmError: string | null;

  constructor(init: TimelineEventJSON) {
    this.id = init.id;
    this.tick = init.tick;
    this.kind = init.kind;
    this.text = init.text;
    this.data = init.data ?? {};
    this.llmPrompt = init.llmPrompt ?? null;
    this.llmText = init.llmText ?? null;
    this.llmError = init.llmError ?? null;
  }

  get day(): number {
    return Math.floor(this.tick / DAY_TICKS) + 1;
  }

  get timestamp(): string {
    return `第${this.day}天 ${formatHMS(this.tick % DAY_TICKS)}`;
  }

  get llmPending(): boolean {
    return this.llmPrompt !== null && this.llmText === null && this.llmError === null;
  }

  toDict(): TimelineEventJSON {
    return {
      id: this.id,
      tick: this.tick,
      kind: this.kind,
      text: this.text,
      data: { ...this.data },
      llmPrompt: this.llmPrompt,
      llmText: this.llmText,
      llmError: this.llmError,
    };
  }

  toJSON(): TimelineEventJSON {
    return this.toDict();
  }

  static fromJSON(raw: Partial<TimelineEventJSON>): TimelineEvent {
    return new TimelineEvent({
      id: raw.id ?? 0,
      tick: raw.tick ?? 0,
      kind: raw.kind ?? 'text',
      text: raw.text ?? '',
      data: raw.data ?? {},
      llmPrompt: raw.llmPrompt ?? null,
      llmText: raw.llmText ?? null,
      llmError: raw.llmError ?? null,
    });
  }
}

export class Timeline {
  events: TimelineEvent[] = [];
  maxEvents: number;
  dropped = 0;

  constructor(maxEvents = 1000) {
    this.maxEvents = maxEvents;
  }

  add(event: TimelineEvent): TimelineEvent {
    this.events.push(event);
    this.trim();
    return event;
  }

  private trim(): void {
    if (this.maxEvents > 0 && this.events.length > this.maxEvents) {
      const excess = this.events.length - this.maxEvents;
      this.events.splice(0, excess);
      this.dropped += excess;
    }
  }

  setMaxEvents(maxEvents: number): void {
    this.maxEvents = maxEvents;
    this.trim();
  }

  record(id: number, tick: number, kind: string, text: string, data: TimelineData = {}): TimelineEvent {
    return this.add(new TimelineEvent({
      id, tick, kind, text, data,
      llmPrompt: null, llmText: null, llmError: null,
    }));
  }

  recent(options: {
    limit?: number | null;
    kind?: string | null;
    sinceTick?: number | null;
    offset?: number;
  } = {}): TimelineEvent[] {
    let events = this.events;
    if (options.kind != null) events = events.filter((e) => e.kind === options.kind);
    if (options.sinceTick != null) events = events.filter((e) => e.tick >= options.sinceTick!);
    const offset = options.offset ?? 0;
    if (offset > 0) events = offset < events.length ? events.slice(0, events.length - offset) : [];
    if (options.limit != null) {
      events = options.limit > 0 ? events.slice(-options.limit) : [];
    }
    return [...events];
  }

  clear(): void {
    this.events = [];
  }

  get length(): number {
    return this.events.length;
  }

  at(index: number): TimelineEvent | undefined {
    // Avoid Array.prototype.at (Chrome 92+) for legacy Android WebView 81.
    const i = index < 0 ? this.events.length + index : index;
    return this.events[i];
  }

  [Symbol.iterator](): Iterator<TimelineEvent> {
    return this.events[Symbol.iterator]();
  }

  toJSON(): { events: TimelineEventJSON[]; maxEvents: number; dropped: number } {
    return {
      events: this.events.map((e) => e.toJSON()),
      maxEvents: this.maxEvents,
      dropped: this.dropped,
    };
  }

  static fromJSON(raw: {
    events?: Partial<TimelineEventJSON>[];
    maxEvents?: number;
    dropped?: number;
  } | undefined): Timeline {
    const timeline = new Timeline(raw?.maxEvents ?? 1000);
    timeline.events = (raw?.events ?? []).map((e) => TimelineEvent.fromJSON(e));
    timeline.dropped = raw?.dropped ?? 0;
    return timeline;
  }
}
