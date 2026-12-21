import fs from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import {
  loadConfig,
  publicConfig,
  updateConfigFields,
  type ConfigPatch,
  type CopilotConfig,
} from './config.js';
import { runAgent } from './agent.js';
import { getSelected, listModels, resolveModel } from './models.js';
import type { ChatMessage } from './chat-client.js';
import { normalizeToChatMessages, toCompletionChunk, toCompletionResponse, type OpenAICompatRequest } from './openai-compat.js';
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

function validateContent(content: unknown): void {
  if (typeof content === 'string') return;
  if (!Array.isArray(content)) throw new HttpError(400, 'message.content 必须是字符串或内容数组');
  for (const part of content) {
    if (part === null || typeof part !== 'object' || Array.isArray(part)) {
      throw new HttpError(400, 'content part 必须是对象');
    }
    const item = part as Record<string, unknown>;
    if (item.type === 'text') {
      if (typeof item.text !== 'string') throw new HttpError(400, 'text part 缺少 text');
    } else if (item.type === 'image_url') {
      const image = item.image_url as { url?: unknown } | undefined;
      const url = typeof image?.url === 'string' ? image.url : '';
      const isDataImage = /^data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=\s]+$/.test(url);
      let isHttpImage = false;
      if (!isDataImage) {
        try {
          const parsed = new URL(url);
          isHttpImage = parsed.protocol === 'http:' || parsed.protocol === 'https:';
        } catch {
          isHttpImage = false;
        }
      }
      if (!isDataImage && !isHttpImage) {
        throw new HttpError(400, 'image_url.url 必须是 data:image/... 或 http(s) URL');
      }
    } else {
      throw new HttpError(400, `不支持的 content part 类型：${String(item.type)}`);
    }
  }
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

function checkExternalAuth(req: IncomingMessage, config: CopilotConfig): void {
  const token = config.serverToken.trim();
  if (token !== '') {
    const header = req.headers.authorization ?? '';
    const provided = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (provided === '' || !safeEqual(provided, token)) {
      throw new HttpError(401, '未授权：需要 Authorization: Bearer <serverToken>');
    }
    return;
  }
  const remote = req.socket.remoteAddress ?? '';
  if (!LOOPBACK.has(remote)) {
    throw new HttpError(403, '未配置 serverToken 时仅允许本机访问对外端口');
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
    validateContent(message.content);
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
    let pathname = '';
    try {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? options.host}`);
      pathname = url.pathname;
      if (pathname === '/copilot/bootstrap') {
        if (req.method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed' });
          return;
        }
        const handle = await options.runtime.ensureSettingsServer();
        const loaded = loadConfig(options.runtime.configFile);
        sendJson(res, 200, {
          status: {
            elapsed: options.runtime.world.elapsed,
            paused: options.runtime.isPaused(),
          },
          settingsLinkUrl: handle.linkUrl,
          config: loaded.ok && loaded.config ? publicConfig(loaded.config) : null,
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
          sendJson(res, 400, { providers: [], selected: null, error: loaded.error });
          return;
        }
        sendJson(res, 200, {
          providers: listModels(loaded.config),
          selected: getSelected(loaded.config),
        });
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
        const allowed = new Set(['provider', 'model', 'maxTokens']);
        const keys = Object.keys(patch);
        if (keys.length === 0 || keys.some((key) => !allowed.has(key))) {
          throw new HttpError(400, '只允许修改 provider、model 或 maxTokens 字段');
        }
        const fields: ConfigPatch = {};
        if (patch.provider !== undefined) {
          if (typeof patch.provider !== 'string' || patch.provider.trim() === '') {
            throw new HttpError(400, 'provider 必须是非空字符串');
          }
          fields.provider = patch.provider.trim();
        }
        if (patch.model !== undefined) {
          if (typeof patch.model !== 'string' || patch.model.trim() === '') {
            throw new HttpError(400, 'model 必须是非空字符串');
          }
          fields.model = patch.model.trim();
        }
        if (patch.maxTokens !== undefined) {
          if (typeof patch.maxTokens !== 'number' || !Number.isInteger(patch.maxTokens)) {
            throw new HttpError(400, 'maxTokens 必须是整数');
          }
          fields.maxTokens = patch.maxTokens;
        }
        const result = updateConfigFields(options.runtime.configFile, fields);
        if (!result.ok) throw new HttpError(400, result.error ?? '保存配置失败');
        sendJson(res, 200, { ok: true, active: result.config?.active, selected: result.config?.active });
        return;
      }
      if (pathname === '/v1/models' || pathname === '/v1/chat/completions') {
        const loaded = loadConfig(options.runtime.configFile);
        if (!loaded.ok || !loaded.config) {
          throw new HttpError(500, loaded.error ?? '配置无效');
        }
        const config = loaded.config;
        checkExternalAuth(req, config);
        if (config.externalMode === 'off') {
          sendJson(res, 503, { error: { message: '对外 Agent 端口已关闭', type: 'service_unavailable' } });
          return;
        }
        if (pathname === '/v1/models') {
          if (req.method !== 'GET') {
            sendJson(res, 405, { error: { message: 'Method not allowed', type: 'invalid_request_error' } });
            return;
          }
          const providers = listModels(config);
          const counts = new Map<string, number>();
          for (const provider of providers) {
            for (const model of provider.models) {
              counts.set(model.id, (counts.get(model.id) ?? 0) + 1);
            }
          }
          const data = providers.flatMap((provider) =>
            provider.models.map((model) => ({
              id: (counts.get(model.id) ?? 0) > 1 ? `${provider.id}/${model.id}` : model.id,
              object: 'model',
              created: 0,
              owned_by: provider.id,
              ...(model.label !== undefined ? { label: model.label } : {}),
              ...(model.vision !== undefined ? { vision: model.vision } : {}),
            })),
          );
          sendJson(res, 200, { object: 'list', data });
          return;
        }
        if (req.method !== 'POST') {
          sendJson(res, 405, { error: { message: 'Method not allowed', type: 'invalid_request_error' } });
          return;
        }
        const body = await readJsonBody(req, config.maxBodyBytes);
        if (body === null || typeof body !== 'object' || Array.isArray(body)) {
          throw new HttpError(400, '请求体必须是 JSON 对象');
        }
        const ext = body as OpenAICompatRequest;
        if (Array.isArray(ext.messages)) {
          for (const message of ext.messages) validateContent(message?.content);
        }
        const messages = normalizeToChatMessages(ext);
        const requestedModel = typeof ext.model === 'string' && ext.model.trim() !== ''
          ? ext.model.trim()
          : undefined;
        let target;
        try {
          target = resolveModel(config, requestedModel);
        } catch (error) {
          throw new HttpError(400, messageOf(error));
        }
        const modelRef = `${target.providerId}/${target.model}`;
        const responseModel = requestedModel ?? target.model;
        const id = `chatcmpl-${randomUUID()}`;
        const agentOptions = {
          configFile: options.runtime.configFile,
          runtime: options.runtime,
          messages,
          allowTools: config.externalMode === 'agent',
          model: modelRef,
          ...(typeof ext.max_tokens === 'number' ? { maxTokens: ext.max_tokens } : {}),
        };
        if (ext.stream === true) {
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
            for await (const event of runAgent({ ...agentOptions, signal: abort.signal })) {
              if (closed || res.writableEnded) break;
              if (event.type === 'text-delta' || event.type === 'tool-call' || event.type === 'finish') {
                res.write(`data: ${toCompletionChunk(event, id, responseModel)}\n\n`);
              }
            }
            if (!closed && !res.writableEnded) res.write('data: [DONE]\n\n');
          } catch (error) {
            if (!closed && !res.writableEnded) {
              res.write(`data: ${JSON.stringify({ error: { message: messageOf(error), type: 'server_error' } })}\n\n`);
              res.write('data: [DONE]\n\n');
            }
          } finally {
            if (!res.writableEnded) res.end();
          }
          return;
        }
        let text = '';
        for await (const event of runAgent(agentOptions)) {
          if (event.type === 'text-delta') text += event.text;
        }
        sendJson(res, 200, toCompletionResponse(text, id, responseModel));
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
      const message = messageOf(error);
      if (status === 500) logger.warn(`[copilot] request failed: ${message}`);
      if (pathname.startsWith('/v1/')) {
        const type = status === 401 ? 'authentication_error'
          : status === 403 ? 'permission_error'
            : status === 400 ? 'invalid_request_error'
              : status === 503 ? 'service_unavailable' : 'server_error';
        sendJson(res, status, { error: { message, type } });
        return;
      }
      sendJson(res, status, { ok: false, error: message });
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
