import type { TimelineQuery } from '@supermanure/settings-server/types';
import { createRuntime, type Runtime } from './runtime.js';
import { hostLog } from './storage.js';

export interface ApiRequest {
  method: string;
  pathname: string;
  query: Record<string, string>;
  bodyText: string;
}

export interface ApiResponse {
  status: number;
  body: unknown;
}

export type ApiRouter = (input: ApiRequest) => ApiResponse;

const MAX_BODY_BYTES = 1024 * 1024;

/** Parse a query string without relying on URL/URLSearchParams (QuickJS-safe). */
export function parseQuery(search: string): Record<string, string> {
  const query: Record<string, string> = {};
  const text = search.startsWith('?') ? search.slice(1) : search;
  if (text === '') return query;
  for (const part of text.split('&')) {
    if (part === '') continue;
    const eq = part.indexOf('=');
    const rawKey = eq < 0 ? part : part.slice(0, eq);
    const rawValue = eq < 0 ? '' : part.slice(eq + 1);
    try {
      const key = decodeURIComponent(rawKey.replace(/\+/g, ' '));
      if (key === '__proto__') continue;
      query[key] = decodeURIComponent(rawValue.replace(/\+/g, ' '));
    } catch {
      if (rawKey !== '__proto__') query[rawKey] = rawValue;
    }
  }
  return query;
}

function utf8Length(text: string): number {
  let size = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    size += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return size;
}

function parseBody(bodyText: string): unknown {
  if (utf8Length(bodyText) > MAX_BODY_BYTES) throw new Error('请求体过大');
  if (bodyText.trim() === '') return {};
  try {
    return JSON.parse(bodyText) as unknown;
  } catch {
    throw new Error('请求体不是合法 JSON');
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function timelineQueryFrom(query: Record<string, string>): TimelineQuery {
  const result: TimelineQuery = {};
  const limitParam = query.limit;
  if (limitParam !== undefined) {
    const limit = Number(limitParam);
    if (Number.isFinite(limit)) result.limit = limit;
  }
  const offsetParam = query.offset;
  if (offsetParam !== undefined) {
    const offset = Number(offsetParam);
    if (Number.isFinite(offset)) result.offset = offset;
  }
  const kind = query.kind;
  if (kind !== undefined && kind !== '') result.kind = kind;
  const includeRaw = query.includeLLM;
  if (includeRaw !== undefined) {
    result.includeLLM = !(includeRaw === '0' || includeRaw === 'false');
  }
  return result;
}

/** Synchronous router matching `packages/settings-server/src/server.ts` for the 5 /api endpoints. */
export function createApiRouter(runtime: Runtime): ApiRouter {
  const backend = runtime.backend;
  return function route(input: ApiRequest): ApiResponse {
    try {
      const method = (input.method || 'GET').toUpperCase();
      const pathname = input.pathname;
      const query = input.query ?? {};
      const bodyText = input.bodyText ?? '';

      if (pathname === '/api/bootstrap') {
        if (method !== 'GET') return { status: 405, body: { ok: false, error: 'Method not allowed' } };
        return { status: 200, body: backend.getBootstrap() };
      }
      if (pathname === '/api/status') {
        if (method !== 'GET') return { status: 405, body: { ok: false, error: 'Method not allowed' } };
        return { status: 200, body: backend.getStatus() };
      }
      if (pathname === '/api/timeline') {
        if (method !== 'GET') return { status: 405, body: { ok: false, error: 'Method not allowed' } };
        return { status: 200, body: backend.getTimeline(timelineQueryFrom(query)) };
      }
      if (pathname === '/api/settings') {
        if (method !== 'PATCH') return { status: 405, body: { ok: false, error: 'Method not allowed' } };
        const body = parseBody(bodyText);
        if (!isRecord(body) || !isRecord(body.patch)) {
          return { status: 400, body: { ok: false, error: '请求体应为 { patch: { ... } }' } };
        }
        const result = backend.updateSettings(body.patch);
        return { status: result.ok ? 200 : 400, body: result };
      }
      if (pathname === '/api/action') {
        if (method !== 'POST') return { status: 405, body: { ok: false, error: 'Method not allowed' } };
        const body = parseBody(bodyText);
        if (!isRecord(body) || typeof body.action !== 'string') {
          return { status: 400, body: { ok: false, error: '请求体应为 { action: string, ... }' } };
        }
        const args = { ...body };
        delete args.action;
        const result = backend.action(body.action, args);
        return { status: result.ok ? 200 : 400, body: result };
      }
      if (pathname.startsWith('/api/')) {
        return { status: 404, body: { ok: false, error: 'Not found' } };
      }
      return { status: 404, body: { ok: false, error: 'Not found' } };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      hostLog('error', `[supermanure-settings] ${message}`);
      return { status: 500, body: { ok: false, error: message } };
    }
  };
}

let singletonRuntime: Runtime | null = null;
let singletonRouter: ApiRouter | null = null;

export function defaultRuntime(): Runtime {
  if (!singletonRuntime) singletonRuntime = createRuntime();
  return singletonRuntime;
}

export function handleApiRequest(input: ApiRequest): ApiResponse {
  if (!singletonRouter) singletonRouter = createApiRouter(defaultRuntime());
  return singletonRouter(input);
}
