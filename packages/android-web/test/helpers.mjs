import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const pkgDir = path.resolve(here, '..');
export const workspaceDir = path.resolve(pkgDir, '../..');

export function readDist(relative) {
  return fs.readFileSync(path.join(pkgDir, relative), 'utf8');
}

export function okEnvelope(data) {
  return JSON.stringify({ ok: true, data });
}

export function createMemoryHost() {
  const kv = new Map();
  const secrets = new Map();
  const logs = [];
  let narrationRequested = 0;
  const host = {
    getKV: (argsJson) => {
      const { key } = JSON.parse(argsJson);
      return okEnvelope(kv.has(key) ? kv.get(key) : null);
    },
    setKV: (argsJson) => {
      const { key, value } = JSON.parse(argsJson);
      kv.set(key, value);
      return okEnvelope(true);
    },
    getSecret: (argsJson) => {
      const { key } = JSON.parse(argsJson);
      return okEnvelope(secrets.has(key) ? secrets.get(key) : null);
    },
    setSecret: (argsJson) => {
      const { key, value } = JSON.parse(argsJson);
      secrets.set(key, value);
      return okEnvelope(true);
    },
    narrationRequested: () => {
      narrationRequested += 1;
      return okEnvelope(true);
    },
    log: (argsJson) => {
      logs.push(JSON.parse(argsJson));
      return okEnvelope(true);
    },
  };
  return { host, kv, secrets, logs, get narrationRequested() { return narrationRequested; } };
}

export function loadEngine(memoryHost = createMemoryHost()) {
  const ctx = vm.createContext({
    __host: memoryHost.host,
    console,
    URL,
    URLSearchParams,
  });
  vm.runInContext(readDist('dist-engine/engine.js'), ctx, { filename: 'engine.js' });
  return { api: ctx.__supermanure, host: memoryHost, ctx };
}

export function createMemoryStorage(initial = new Map()) {
  return {
    store: initial,
    getItem(key) { return initial.has(key) ? initial.get(key) : null; },
    setItem(key, value) { initial.set(key, value); },
  };
}

export function loadWeb(options = {}) {
  const storage = options.storage ?? createMemoryStorage();
  const calls = [];
  const nativeFetch = options.nativeFetch ?? (async (input, init) => {
    calls.push({ input, init });
    return new Response('{"ok":true,"native":true}', {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
  const ctx = vm.createContext({
    console,
    URL,
    URLSearchParams,
    Response,
    Request,
    Headers,
    TextEncoder,
    TextDecoder,
    location: { href: 'https://appassets.androidplatform.net/', origin: 'https://appassets.androidplatform.net' },
    localStorage: storage,
    document: {},
    ...(options.bridge ? { SuperManureBridge: options.bridge } : {}),
  });
  ctx.window = ctx;
  ctx.fetch = nativeFetch;
  vm.runInContext(readDist('dist-web/web.js'), ctx, { filename: 'web.js' });
  return { ctx, fetch: ctx.fetch, storage, calls, bridge: options.bridge };
}

export function apiResponse(response) {
  return { status: response.status, body: JSON.parse(response.body) };
}

export function envelope(text) {
  return JSON.parse(text);
}
