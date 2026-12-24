/** Generic FIFO deque backed by an array with a moving head. */
export class Deque<T> implements Iterable<T> {
  private items: T[] = [];
  private head = 0;

  get length(): number {
    return this.items.length - this.head;
  }

  push(value: T): void {
    this.items.push(value);
  }

  pop(): T | undefined {
    if (this.length === 0) return undefined;
    const value = this.items.pop() as T;
    if (this.items.length === this.head) {
      this.items = [];
      this.head = 0;
    }
    return value;
  }

  unshift(value: T): void {
    if (this.head > 0) {
      this.head -= 1;
      this.items[this.head] = value;
    } else {
      this.items.unshift(value);
    }
  }

  shift(): T | undefined {
    if (this.length === 0) return undefined;
    const value = this.items[this.head] as T;
    this.items[this.head] = undefined as unknown as T;
    this.head += 1;
    if (this.head >= this.items.length) {
      this.items = [];
      this.head = 0;
    } else if (this.head > 1024 && this.head * 2 > this.items.length) {
      this.items = this.items.slice(this.head);
      this.head = 0;
    }
    return value;
  }

  at(index: number): T | undefined {
    const i = this.head + index;
    return i >= 0 && i < this.items.length ? this.items[i] : undefined;
  }

  set(index: number, value: T): void {
    const i = this.head + index;
    if (i >= 0 && i < this.items.length) this.items[i] = value;
  }

  front(): T | undefined {
    return this.length > 0 ? this.items[this.head] : undefined;
  }

  back(): T | undefined {
    return this.length > 0 ? this.items[this.items.length - 1] : undefined;
  }

  toArray(): T[] {
    return this.items.slice(this.head);
  }

  replaceAll(values: Iterable<T>): void {
    this.items = Array.from(values);
    this.head = 0;
  }

  clear(): void {
    this.items = [];
    this.head = 0;
  }

  find(predicate: (value: T, index: number) => boolean): T | undefined {
    let i = 0;
    for (const value of this) {
      if (predicate(value, i)) return value;
      i += 1;
    }
    return undefined;
  }

  filter(predicate: (value: T, index: number) => boolean): T[] {
    const out: T[] = [];
    let i = 0;
    for (const value of this) {
      if (predicate(value, i)) out.push(value);
      i += 1;
    }
    return out;
  }

  some(predicate: (value: T, index: number) => boolean): boolean {
    let i = 0;
    for (const value of this) {
      if (predicate(value, i)) return true;
      i += 1;
    }
    return false;
  }

  *[Symbol.iterator](): Iterator<T> {
    for (let i = this.head; i < this.items.length; i += 1) {
      yield this.items[i] as T;
    }
  }
}

export function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function fixed(value: number, digits: number): string {
  return value.toFixed(digits);
}

export function pct(value: number, limit: number): number {
  return limit > 0 ? (value / limit) * 100 : 0;
}

export function formatHMS(seconds: number): string {
  const total = Math.max(0, Math.trunc(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/** Readable Chinese span, e.g. 3650 seconds -> "1小时50秒". */
export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.trunc(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const parts: string[] = [];
  if (hours > 0) parts.push(`${hours}小时`);
  if (minutes > 0) parts.push(`${minutes}分钟`);
  if (secs > 0 || parts.length === 0) parts.push(`${secs}秒`);
  return parts.join('');
}

/** Readable elapsed span including days, e.g. 90061 -> "1天1小时1分钟1秒". */
export function formatElapsed(seconds: number): string {
  const total = Math.max(0, Math.trunc(seconds));
  const days = Math.floor(total / 86400);
  if (days <= 0) return formatDuration(total);
  const rest = total % 86400;
  const hours = Math.floor(rest / 3600);
  const minutes = Math.floor((rest % 3600) / 60);
  const secs = rest % 60;
  const parts = [`${days}天`];
  if (hours > 0) parts.push(`${hours}小时`);
  if (minutes > 0) parts.push(`${minutes}分钟`);
  if (secs > 0) parts.push(`${secs}秒`);
  return parts.join('');
}

export type PathTarget = Record<string, unknown>;

export function getByPath(target: unknown, path: string): unknown {
  let cursor: unknown = target;
  for (const part of path.split('.')) {
    if (cursor === null || cursor === undefined || typeof cursor !== 'object') return undefined;
    cursor = (cursor as Record<string, unknown>)[part];
  }
  return cursor;
}

export function setByPath(target: unknown, path: string, value: unknown): void {
  const parts = path.split('.');
  let cursor = target as Record<string, unknown>;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const part = parts[i] as string;
    const next = cursor[part];
    if (next === null || typeof next !== 'object') {
      throw new Error(`Cannot set ${path}: ${parts.slice(0, i + 1).join('.')} is not an object`);
    }
    cursor = next as Record<string, unknown>;
  }
  cursor[parts[parts.length - 1] as string] = value;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
