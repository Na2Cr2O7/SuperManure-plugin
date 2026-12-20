import { timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import type { SettingsBackend, TimelineQuery } from './types.js';

export interface SettingsServerOptions {
  backend: SettingsBackend;
  token: string;
  host?: string;
  port?: number;
  maxPortTries?: number;
  uiDir?: string;
  logger?: Pick<Console, 'info' | 'warn' | 'error'>;
}

export interface SettingsServerHandle {
  url: string;
  linkUrl: string;
  port: number;
  token: string;
  close(): Promise<void>;
}

interface UiAssets {
  html: string;
  js: string;
  css: string;
  sevenCss: string;
}

const COOKIE_NAME = 'supermanure_settings_token';
const MAX_BODY_BYTES = 1024 * 1024;

export function defaultUiDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, '../../ui'),
    path.resolve(here, '../ui'),
    path.resolve(here, 'ui'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'index.html'))) return candidate;
  }
  return candidates[0]!;
}

function loadUi(uiDir: string): UiAssets {
  const read = (name: string): string => {
    const file = path.join(uiDir, name);
    if (!fs.existsSync(file)) throw new Error(`设置页面资源缺失：${file}`);
    return fs.readFileSync(file, 'utf8');
  };
  return {
    html: read('index.html'),
    js: read('app.js'),
    css: read('style.css'),
    sevenCss: read('7.css'),
  };
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (key) out[key] = decodeURIComponent(value);
  }
  return out;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(body));
}

function sendText(
  res: ServerResponse,
  status: number,
  body: string,
  contentType = 'text/plain; charset=utf-8',
): void {
  res.writeHead(status, {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new Error('请求体过大');
    chunks.push(buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (text.trim() === '') return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error('请求体不是合法 JSON');
  }
}

function listenOnce(
  server: http.Server,
  port: number,
  host: string,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (error: NodeJS.ErrnoException) => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.off('error', onError);
      const address = server.address() as AddressInfo | null;
      resolve(address?.port ?? port);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

export async function createSettingsServer(
  options: SettingsServerOptions,
): Promise<SettingsServerHandle> {
  if (!options.token || options.token.length < 16) {
    throw new Error('设置服务器需要至少 16 字符的 token');
  }
  const host = options.host ?? '127.0.0.1';
  const requestedPort = options.port ?? 38471;
  const maxPortTries = options.maxPortTries ?? 20;
  const logger = options.logger ?? console;
  const uiDir = options.uiDir ?? defaultUiDir();
  const assets = loadUi(uiDir);
  let actualPort = requestedPort;

  const allowedOrigins = new Set<string>([
    `http://127.0.0.1:${actualPort}`,
    `http://localhost:${actualPort}`,
  ]);

  const server = http.createServer(async (req, res) => {
    try {
      const method = req.method ?? 'GET';
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? host}`);
      const pathname = url.pathname;
      const cookies = parseCookies(req.headers.cookie);
      const cookieToken = cookies[COOKIE_NAME];
      const authHeader = req.headers.authorization ?? '';
      const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
      const queryToken = url.searchParams.get('token') ?? '';
      const cookieOk = cookieToken !== undefined && safeEqual(cookieToken, options.token);
      const queryOk = queryToken !== '' && safeEqual(queryToken, options.token);
      const bearerOk = bearer !== '' && safeEqual(bearer, options.token);
      const authed = cookieOk || queryOk || bearerOk;

      if (!authed) {
        if (pathname.startsWith('/api/')) {
          sendJson(res, 401, { ok: false, error: '未授权：请从插件中的链接打开设置页' });
        } else {
          sendText(
            res,
            401,
            '未授权。请从 DSH 插件设置中的链接打开超级肥料插件设置页（或在其他框架中通过适配器生成的链接打开）。',
          );
        }
        return;
      }

      if (
        method === 'GET'
        && (pathname === '/' || pathname === '/index.html')
        && queryOk
      ) {
        res.writeHead(302, {
          Location: '/',
          'Set-Cookie': `${COOKIE_NAME}=${encodeURIComponent(options.token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000`,
          'Cache-Control': 'no-store',
        });
        res.end();
        return;
      }

      if (method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
        sendText(res, 200, assets.html, 'text/html; charset=utf-8');
        return;
      }
      if (method === 'GET' && pathname === '/app.js') {
        sendText(res, 200, assets.js, 'text/javascript; charset=utf-8');
        return;
      }
      if (method === 'GET' && pathname === '/style.css') {
        sendText(res, 200, assets.css, 'text/css; charset=utf-8');
        return;
      }
      if (method === 'GET' && pathname === '/7.css') {
        sendText(res, 200, assets.sevenCss, 'text/css; charset=utf-8');
        return;
      }

      if (pathname === '/api/bootstrap') {
        if (method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed' });
          return;
        }
        sendJson(res, 200, await options.backend.getBootstrap());
        return;
      }
      if (pathname === '/api/status') {
        if (method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed' });
          return;
        }
        sendJson(res, 200, await options.backend.getStatus());
        return;
      }
      if (pathname === '/api/timeline') {
        if (method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed' });
          return;
        }
        const query: TimelineQuery = {};
        const limitParam = url.searchParams.get('limit');
        if (limitParam !== null) {
          const limit = Number(limitParam);
          if (Number.isFinite(limit)) query.limit = limit;
        }
        const offsetParam = url.searchParams.get('offset');
        if (offsetParam !== null) {
          const offset = Number(offsetParam);
          if (Number.isFinite(offset)) query.offset = offset;
        }
        const kind = url.searchParams.get('kind');
        if (kind !== null && kind !== '') query.kind = kind;
        const includeRaw = url.searchParams.get('includeLLM');
        if (includeRaw !== null) {
          query.includeLLM = !(includeRaw === '0' || includeRaw === 'false');
        }
        sendJson(res, 200, await options.backend.getTimeline(query));
        return;
      }
      if (pathname === '/api/settings') {
        if (method !== 'PATCH') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed' });
          return;
        }
        if (!checkMutation(req, res, allowedOrigins)) return;
        const body = await readJsonBody(req);
        if (
          body === null
          || typeof body !== 'object'
          || Array.isArray(body)
          || typeof (body as { patch?: unknown }).patch !== 'object'
          || (body as { patch?: unknown }).patch === null
          || Array.isArray((body as { patch?: unknown }).patch)
        ) {
          sendJson(res, 400, {
            ok: false,
            error: '请求体应为 { patch: { ... } }',
          });
          return;
        }
        const result = await options.backend.updateSettings(
          (body as { patch: Record<string, unknown> }).patch,
        );
        sendJson(res, result.ok ? 200 : 400, result);
        return;
      }
      if (pathname === '/api/action') {
        if (method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed' });
          return;
        }
        if (!checkMutation(req, res, allowedOrigins)) return;
        const body = await readJsonBody(req);
        if (
          body === null
          || typeof body !== 'object'
          || Array.isArray(body)
          || typeof (body as { action?: unknown }).action !== 'string'
        ) {
          sendJson(res, 400, { ok: false, error: '请求体应为 { action: string, ... }' });
          return;
        }
        const action = (body as { action: string }).action;
        const args = { ...(body as Record<string, unknown>) };
        delete args.action;
        const result = await options.backend.action(action, args);
        sendJson(res, result.ok ? 200 : 400, result);
        return;
      }
      if (pathname.startsWith('/api/')) {
        sendJson(res, 404, { ok: false, error: 'Not found' });
        return;
      }
      sendText(res, 404, 'Not found');
    } catch (error) {
      logger.warn(`[supermanure-settings] ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
      if (!res.headersSent) {
        sendJson(res, 500, {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        });
      } else {
        res.end();
      }
    }
  });

  let lastError: unknown = null;
  const candidates = requestedPort === 0
    ? [0]
    : Array.from({ length: maxPortTries + 1 }, (_, i) => requestedPort + i);
  for (const candidate of candidates) {
    try {
      actualPort = await listenOnce(server, candidate, host);
      lastError = null;
      break;
    } catch (error) {
      lastError = error;
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EADDRINUSE' || code === 'EACCES') continue;
      throw error;
    }
  }
  if (lastError) throw lastError;

  allowedOrigins.clear();
  allowedOrigins.add(`http://127.0.0.1:${actualPort}`);
  allowedOrigins.add(`http://localhost:${actualPort}`);
  if (actualPort === 80) {
    allowedOrigins.add('http://127.0.0.1');
    allowedOrigins.add('http://localhost');
  }

  const url = `http://${host}:${actualPort}/`;
  const linkUrl = `${url}?token=${encodeURIComponent(options.token)}`;
  logger.info(`[supermanure-settings] ${url}`);

  return {
    url,
    linkUrl,
    port: actualPort,
    token: options.token,
    async close() {
      (server as http.Server & { closeAllConnections?: () => void }).closeAllConnections?.();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}

function checkMutation(
  req: IncomingMessage,
  res: ServerResponse,
  allowedOrigins: Set<string>,
): boolean {
  const marker = req.headers['x-supermanure-request'];
  if (marker !== '1') {
    sendJson(res, 400, { ok: false, error: '缺少 X-Supermanure-Request 请求头' });
    return false;
  }
  const origin = req.headers.origin;
  if (origin && !allowedOrigins.has(origin)) {
    sendJson(res, 403, { ok: false, error: 'Origin 不被允许' });
    return false;
  }
  return true;
}
