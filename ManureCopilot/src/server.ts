import fs from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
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
      logger.warn(`[copilot] request failed: ${error instanceof Error ? error.message : String(error)}`);
      sendJson(res, 500, {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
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
