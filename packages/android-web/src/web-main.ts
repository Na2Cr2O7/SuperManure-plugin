import { createApiRouter, parseQuery, type ApiRequest, type ApiRouter } from './api-router.js';
import { createBrowserNarrationHandler } from './narration-browser.js';
import { createRuntime, type Runtime } from './runtime.js';
import { callHost, hostLog } from './storage.js';

export interface SuperManureBridge {
  api(method: string, pathAndQuery: string, bodyText: string): string;
  ping?(): string;
}

export interface FetchShimOptions {
  nativeFetch: typeof fetch;
  router: ApiRouter;
  bridge?: SuperManureBridge;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

function isBridge(value: unknown): value is SuperManureBridge {
  return !!value && typeof (value as SuperManureBridge).api === 'function';
}

export function installFetchShim(options: FetchShimOptions): void {
  const { nativeFetch, router, bridge } = options;

  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    let url: URL;
    try {
      const base = globalThis.location?.href ?? 'https://appassets.androidplatform.net/';
      url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, base);
    } catch (error) {
      return nativeFetch(input, init);
    }
    const sameOrigin = globalThis.location?.origin
      ? url.origin === globalThis.location.origin
      : true;
    if (!sameOrigin || !url.pathname.startsWith('/api/')) {
      return nativeFetch(input, init);
    }

    const method = (init?.method
      ?? (typeof Request !== 'undefined' && input instanceof Request ? input.method : 'GET')
    ).toUpperCase();
    const pathAndQuery = url.pathname + url.search;
    let bodyText = '';
    if (typeof init?.body === 'string') {
      bodyText = init.body;
    } else if (init?.body !== undefined && init?.body !== null) {
      bodyText = String(init.body);
    } else if (typeof Request !== 'undefined' && input instanceof Request) {
      bodyText = await input.text();
    }

    if (bridge) {
      try {
        const raw = bridge.api(method, pathAndQuery, bodyText);
        const envelope = typeof raw === 'string' ? JSON.parse(raw) as unknown : raw;
        if (isRecord(envelope) && envelope.ok === true && isRecord(envelope.data)
          && typeof envelope.data.status === 'number') {
          return jsonResponse(envelope.data.status as number, envelope.data.body);
        }
        const error = isRecord(envelope) && typeof envelope.error === 'string'
          ? envelope.error
          : '桥接返回无效信封';
        return jsonResponse(500, { ok: false, error });
      } catch (error) {
        const message = error && typeof error === 'object' && typeof (error as Error).message === 'string'
          ? (error as Error).message
          : String(error);
        return jsonResponse(500, { ok: false, error: message });
      }
    }

    const request: ApiRequest = {
      method,
      pathname: url.pathname,
      query: parseQuery(url.search),
      bodyText,
    };
    const result = router(request);
    return jsonResponse(result.status, result.body);
  };
}

export function bootWeb(): Runtime {
  const nativeFetch = globalThis.fetch.bind(globalThis);
  const bridge = isBridge((globalThis as { SuperManureBridge?: unknown }).SuperManureBridge)
    ? (globalThis as { SuperManureBridge?: unknown }).SuperManureBridge as SuperManureBridge
    : undefined;
  let pump: (() => void) | undefined;
  const runtime = createRuntime({
    onNarrationRequested: () => {
      if (bridge) void callHost('narrationRequested', {});
      else pump?.();
    },
  });
  if (!bridge) pump = createBrowserNarrationHandler(runtime, nativeFetch);
  const router = createApiRouter(runtime);
  installFetchShim({ nativeFetch, router, bridge });
  hostLog('info', '[supermanure] android-web ready');
  return runtime;
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  bootWeb();
}
