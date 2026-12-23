import { createApiRouter, parseQuery } from './api-router.js';
import { createRuntime, BODY_ID } from './runtime.js';
import { callHost, hostLog } from './storage.js';

export const CONTRACT_VERSION = 1;

export interface Envelope {
  ok: boolean;
  data?: unknown;
  error?: string;
  code?: string;
}

export interface EngineGlobal {
  contractVersion: number;
  handleApi(method: string, pathAndQuery: string, bodyText: string): string;
  tickNow(): number;
  takeNarrationJob(): string;
  completeNarration(eventId: number, text: string): string;
  failNarration(eventId: number, errorMessage: string): string;
}

function ok(data: unknown): string {
  return JSON.stringify({ ok: true, data } satisfies Envelope);
}

function err(message: string, code: string): string {
  return JSON.stringify({ ok: false, error: message, code } satisfies Envelope);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function splitPathAndQuery(pathAndQuery: string): { pathname: string; query: Record<string, string> } {
  const raw = pathAndQuery || '/';
  const index = raw.indexOf('?');
  const pathname = index < 0 ? raw : raw.slice(0, index);
  const query = index >= 0 ? parseQuery(raw.slice(index + 1)) : {};
  return { pathname, query };
}

export function bootEngine(): EngineGlobal {
  const runtime = createRuntime({
    onNarrationRequested: () => {
      callHost('narrationRequested', {});
    },
  });
  // Ensure a default body exists on a fresh world before the first tick.
  runtime.world.ensureBody(BODY_ID);
  const router = createApiRouter(runtime);

  const api: EngineGlobal = {
    contractVersion: CONTRACT_VERSION,

    handleApi(method: string, pathAndQuery: string, bodyText: string): string {
      try {
        const { pathname, query } = splitPathAndQuery(pathAndQuery);
        const result = router({ method: method || 'GET', pathname, query, bodyText: bodyText ?? '' });
        return ok({ status: result.status, body: result.body });
      } catch (error) {
        return err(messageOf(error), 'engine_error');
      }
    },

    tickNow(): number {
      try {
        return runtime.tickNow();
      } catch (error) {
        hostLog('error', `[supermanure] tickNow failed: ${messageOf(error)}`);
        return -1;
      }
    },

    takeNarrationJob(): string {
      try {
        return ok(runtime.takeNarrationJob());
      } catch (error) {
        return err(messageOf(error), 'engine_error');
      }
    },

    completeNarration(eventId: number, text: string): string {
      try {
        return ok(runtime.completeNarration(Number(eventId), String(text ?? '')));
      } catch (error) {
        return err(messageOf(error), 'engine_error');
      }
    },

    failNarration(eventId: number, errorMessage: string): string {
      try {
        runtime.failNarration(Number(eventId), String(errorMessage ?? ''));
        return ok(true);
      } catch (error) {
        return err(messageOf(error), 'engine_error');
      }
    },
  };

  (globalThis as { __supermanure?: EngineGlobal }).__supermanure = api;
  return api;
}

bootEngine();
