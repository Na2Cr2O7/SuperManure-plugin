import fs from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { loadConfig, updateConfigFields } from './config.js';
import { runAgent } from './agent.js';
import { getSelectedModel, listModels } from './models.js';
import type { ChatMessage } from './chat-client.js';
import type { CopilotRuntime } from './runtime.js';

export interface CopilotServerOptions {
  host: string;
  port: number;
  uiDir: string;
  runtime: CopilotRuntime;
  maxPortTries?: number;
  logger?: Pick<Console, 'info' | 'warn' | 'error'>;
}

export interface CopilotServerHandle {
  url: string;
  port: number;
  close(): Promise<void>;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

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

function sendText(res: ServerResponse, status: number, body: string, contentType: string): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  res.writeHead(status, { 'Content-Type': contentType, 'Cache-Control': 'no-store' });
  res.end(body);
}

function serveStatic(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  uiDir: string,
): void {
  if (req.method !== 'GET') {
    sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    return;
  }
  const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\//, '');
  const file = path.resolve(uiDir, relative);
  const root = path.resolve(uiDir);
  if (file !== root && !file.startsWith(`${root}${path.sep}`)) {
    sendText(res, 404, 'Not found', 'text/plain; charset=utf-8');
    return;
  }
  try {
    const data = fs.readFileSync(file);
    const type = MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    res.end(data);
  } catch {
    sendText(res, 404, 'Not found', 'text/plain; charset=utf-8');
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function readJsonBody(req: IncomingMessage, maxBytes: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    size += buffer.length;
    if (size > maxBytes) throw new HttpError(413, '请求体过大');
    chunks.push(buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (text.trim() === '') return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new HttpError(400, '请求体不是合法 JSON');
  }
}

function normalizeChatMessages(raw: unknown): ChatMessage[] {
  if (!Array.isArray(raw)) throw new HttpError(400, 'messages 必须是数组');
  const roles = new Set(['system', 'user', 'assistant', 'tool']);
  const out: ChatMessage[] = [];
  for (const item of raw) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      throw new HttpError(400, 'messages 项必须是对象');
    }
    const message = item as Record<string, unknown>;
    const role = typeof message.role === 'string' ? message.role : '';
    if (!roles.has(role)) throw new HttpError(400, `不支持的 message.role：${role}`);
    if (role === 'system') continue;
    if (typeof message.content !== 'string' && !Array.isArray(message.content)) {
      throw new HttpError(400, 'message.content 必须是字符串或内容数组');
    }
    out.push({
      role: role as ChatMessage['role'],
      content: message.content as ChatMessage['content'],
      ...(typeof message.tool_call_id === 'string' ? { tool_call_id: message.tool_call_id } : {}),
      ...(Array.isArray(message.tool_calls) ? { tool_calls: message.tool_calls as ChatMessage['tool_calls'] } : {}),
    });
  }
  return out;
}

function listenOnce(server: http.Server, port: number, host: string): Promise<number> {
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

export async function createCopilotServer(
  options: CopilotServerOptions,
): Promise<CopilotServerHandle> {
  const logger = options.logger ?? console;
  const uiDir = options.uiDir;
  if (!fs.existsSync(path.join(uiDir, 'index.html'))) {
    throw new Error(`Copilot 页面资源缺失：${path.join(uiDir, 'index.html')}；请先构建 UI。`);
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? options.host}`);
      const pathname = url.pathname;
      if (pathname === '/copilot/bootstrap') {
        if (req.method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed' });
          return;
        }
        const handle = await options.runtime.ensureSettingsServer();
        sendJson(res, 200, {
          status: {
            elapsed: options.runtime.world.elapsed,
            paused: options.runtime.isPaused(),
          },
          settingsLinkUrl: handle.linkUrl,
        });
        return;
      }
      if (pathname === '/copilot/health') {
        if (req.method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed' });
          return;
        }
        sendJson(res, 200, { ok: true, elapsed: options.runtime.world.elapsed });
        return;
      }
      if (pathname === '/api/chat') {
        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed' });
          return;
        }
        const loaded = loadConfig(options.runtime.configFile);
        const maxBytes = loaded.ok && loaded.config ? loaded.config.maxBodyBytes : 20 * 1024 * 1024;
        const body = await readJsonBody(req, maxBytes);
        if (body === null || typeof body !== 'object' || Array.isArray(body)) {
          throw new HttpError(400, '请求体必须是 JSON 对象');
        }
        const messages = normalizeChatMessages((body as Record<string, unknown>).messages);
        const abort = new AbortController();
        let closed = false;
        req.on('close', () => {
          closed = true;
          if (!res.writableEnded) abort.abort();
        });
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        res.flushHeaders?.();
        try {
          for await (const event of runAgent({
            configFile: options.runtime.configFile,
            messages,
            runtime: options.runtime,
            signal: abort.signal,
          })) {
            if (closed || res.writableEnded) break;
            res.write(`data: ${JSON.stringify(event)}\n\n`);
          }
          if (!closed && !res.writableEnded) res.write('data: [DONE]\n\n');
        } catch (error) {
          if (!closed && !res.writableEnded) {
            res.write(`data: ${JSON.stringify({ type: 'error', message: messageOf(error) })}\n\n`);
            res.write('data: [DONE]\n\n');
          }
        } finally {
          if (!res.writableEnded) res.end();
        }
        return;
      }
      if (pathname === '/api/models') {
        if (req.method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed' });
          return;
        }
        const loaded = loadConfig(options.runtime.configFile);
        if (!loaded.ok || !loaded.config) {
          sendJson(res, 400, { models: [], selected: '', error: loaded.error });
          return;
        }
        try {
          const models = await listModels(loaded.config);
          sendJson(res, 200, { models, selected: getSelectedModel(loaded.config) });
        } catch (error) {
          sendJson(res, 200, { models: [], selected: getSelectedModel(loaded.config), error: messageOf(error) });
        }
        return;
      }
      if (pathname === '/api/config') {
        if (req.method !== 'PATCH') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed' });
          return;
        }
        const body = await readJsonBody(req, 64 * 1024);
        if (body === null || typeof body !== 'object' || Array.isArray(body)) {
          throw new HttpError(400, '请求体必须是 JSON 对象');
        }
        const patch = body as Record<string, unknown>;
        const keys = Object.keys(patch);
        if (keys.length === 0 || keys.some((key) => key !== 'model')) {
          throw new HttpError(400, '只允许修改 model 字段');
        }
        if (typeof patch.model !== 'string' || patch.model.trim() === '') {
          throw new HttpError(400, 'model 必须是非空字符串');
        }
        const result = updateConfigFields(options.runtime.configFile, { model: patch.model.trim() });
        if (!result.ok) throw new HttpError(400, result.error ?? '保存配置失败');
        sendJson(res, 200, { ok: true, model: result.config?.model });
        return;
      }
      if (pathname.startsWith('/copilot/')) {
        sendJson(res, 404, { ok: false, error: 'Not found' });
        return;
      }
      if (pathname === '/' || pathname.startsWith('/assets/')) {
        serveStatic(req, res, pathname, uiDir);
        return;
      }
      sendText(res, 404, 'Not found', 'text/plain; charset=utf-8');
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500;
      if (status === 500) logger.warn(`[copilot] request failed: ${messageOf(error)}`);
      sendJson(res, status, { ok: false, error: messageOf(error) });
    }
  });

  const maxPortTries = options.maxPortTries ?? 20;
  const candidates = options.port === 0
    ? [0]
    : Array.from({ length: maxPortTries + 1 }, (_, index) => options.port + index);
  let actualPort = options.port;
  let lastError: unknown = null;
  for (const candidate of candidates) {
    try {
      actualPort = await listenOnce(server, candidate, options.host);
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

  const url = `http://${options.host}:${actualPort}/`;
  logger.info(`[copilot] web UI: ${url}`);
  return {
    url,
    port: actualPort,
    async close() {
      (server as http.Server & { closeAllConnections?: () => void }).closeAllConnections?.();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}
