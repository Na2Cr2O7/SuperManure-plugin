/**
 * Platform-neutral storage abstraction shared by the browser/WebView bundle
 * and the headless engine bundle.
 *
 * Browser (stage 1): localStorage with a `supermanure.` prefix.
 * Engine (stage 2): synchronous `__host` functions injected by the JNI layer.
 */

export const KV_PREFIX = 'supermanure.';
export const MODEL_SECRET_KEY = 'supermanure.android.model.v1';

export interface HostBridge {
  getKV?: (argsJson: string) => string;
  setKV?: (argsJson: string) => string;
  getSecret?: (argsJson: string) => string;
  setSecret?: (argsJson: string) => string;
  narrationRequested?: (argsJson: string) => string;
  log?: (argsJson: string) => string;
}

export interface HostEnvelope {
  ok: boolean;
  data?: unknown;
  error?: string;
  code?: string;
}

/** Replaced at build time: `true` for the engine bundle, `false` for the web bundle. */
declare const __SUPERMANURE_ENGINE__: boolean;

export function host(): HostBridge | undefined {
  return (globalThis as { __host?: HostBridge }).__host;
}

export function callHost(name: keyof HostBridge, args: Record<string, unknown>): unknown {
  const bridge = host();
  const fn = bridge?.[name];
  if (typeof fn !== 'function') {
    throw new Error(`宿主未提供 ${name} 接口`);
  }
  let parsed: HostEnvelope;
  try {
    const raw = fn(JSON.stringify(args));
    parsed = typeof raw === 'string' ? JSON.parse(raw) as HostEnvelope : raw as HostEnvelope;
  } catch (error) {
    throw new Error(`宿主 ${name} 调用失败：${error instanceof Error ? error.message : String(error)}`);
  }
  if (!parsed || parsed.ok !== true) {
    throw new Error(parsed?.error || `宿主 ${name} 调用失败`);
  }
  return parsed.data;
}

export function getKV(key: string): string | null {
  if (typeof __SUPERMANURE_ENGINE__ !== 'undefined' && __SUPERMANURE_ENGINE__) return callHost('getKV', { key }) as string | null;
  const bridge = host();
  if (bridge && typeof bridge.getKV === 'function') {
    return callHost('getKV', { key }) as string | null;
  }
  try {
    return (globalThis as { localStorage?: Storage }).localStorage?.getItem(`${KV_PREFIX}${key}`) ?? null;
  } catch {
    return null;
  }
}

export function setKV(key: string, value: string): void {
  if (typeof __SUPERMANURE_ENGINE__ !== 'undefined' && __SUPERMANURE_ENGINE__) {
    callHost('setKV', { key, value });
    return;
  }
  const bridge = host();
  if (bridge && typeof bridge.setKV === 'function') {
    callHost('setKV', { key, value });
    return;
  }
  try {
    (globalThis as { localStorage?: Storage }).localStorage?.setItem(`${KV_PREFIX}${key}`, value);
  } catch {
    // Ignore private-mode storage failures.
  }
}

export function getSecret(key: string): string | null {
  if (typeof __SUPERMANURE_ENGINE__ !== 'undefined' && __SUPERMANURE_ENGINE__) return callHost('getSecret', { key }) as string | null;
  const bridge = host();
  if (bridge && typeof bridge.getSecret === 'function') {
    return callHost('getSecret', { key }) as string | null;
  }
  try {
    return (globalThis as { localStorage?: Storage }).localStorage?.getItem(MODEL_SECRET_KEY) ?? null;
  } catch {
    return null;
  }
}

export function setSecret(key: string, value: string): void {
  if (typeof __SUPERMANURE_ENGINE__ !== 'undefined' && __SUPERMANURE_ENGINE__) {
    callHost('setSecret', { key, value });
    return;
  }
  const bridge = host();
  if (bridge && typeof bridge.setSecret === 'function') {
    callHost('setSecret', { key, value });
    return;
  }
  try {
    (globalThis as { localStorage?: Storage }).localStorage?.setItem(MODEL_SECRET_KEY, value);
  } catch {
    // Ignore private-mode storage failures.
  }
}

export function hostLog(level: string, message: string): void {
  try {
    if (host() && typeof host()?.log === 'function') {
      callHost('log', { level, message });
      return;
    }
    if (typeof __SUPERMANURE_ENGINE__ !== 'undefined' && __SUPERMANURE_ENGINE__) return;
    const consoleLike = (globalThis as { console?: Partial<Console> }).console;
    if (level === 'error') consoleLike?.error?.(message);
    else if (level === 'warn') consoleLike?.warn?.(message);
    else consoleLike?.info?.(message);
  } catch {
    // Logging must never break the engine.
  }
}
