import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { defaultConfigPath } from './config.js';
import { createRuntime, type LiveRuntime } from './runtime.js';
import { registerTools } from './tools.js';

export interface ServerOptions {
  dataDir: string;
  configFile: string;
  settingsPort: number;
  settingsHost: string;
  uiDir: string;
  transport: 'stdio' | 'http';
  httpPort: number;
  httpHost: string;
}

function argValue(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  if (index < 0) return undefined;
  return args[index + 1];
}

function envNumber(name: string, fallback: number): number {
  const raw = process.env[name];
  if (typeof raw !== 'string' || raw.trim() === '') return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

export function parseOptions(argv = process.argv.slice(2)): ServerOptions {
  const dataDir = process.env.SUPERMANURE_DATA_DIR
    ?? argValue(argv, '--data-dir')
    ?? path.join(os.homedir(), '.supermanure', 'live-mcp');
  const configFile = argValue(argv, '--config') ?? defaultConfigPath();
  const settingsPort = envNumber(
    'SUPERMANURE_SETTINGS_PORT',
    Number(argValue(argv, '--settings-port') ?? 38472),
  );
  const transport = argv.includes('--http') ? 'http' : 'stdio';
  const httpPort = envNumber('SUPERMANURE_MCP_PORT', Number(argValue(argv, '--http-port') ?? 38470));
  const httpHost = argValue(argv, '--http-host') ?? '127.0.0.1';
  const scriptDir = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]):/, '$1:'));
  const uiDir = argValue(argv, '--ui-dir') ?? path.join(scriptDir, 'ui');
  return { dataDir, configFile, settingsPort, settingsHost: '127.0.0.1', uiDir, transport, httpPort, httpHost };
}

function buildServer(runtime: LiveRuntime): McpServer {
  const server = new McpServer(
    { name: 'supermanure-live-mcp', version: '0.1.0' },
    { capabilities: { tools: {}, resources: {} } },
  );
  registerTools(server, runtime);
  return server;
}

async function runStdio(runtime: LiveRuntime): Promise<void> {
  const server = buildServer(runtime);
  await server.connect(new StdioServerTransport());
}

interface HttpSession {
  server: McpServer;
  transport: StreamableHTTPServerTransport;
}

export async function runHttpServer(
  runtime: LiveRuntime,
  options: Pick<ServerOptions, 'httpPort' | 'httpHost'>,
): Promise<http.Server> {
  // Each MCP connection gets its own McpServer instance. An SDK Protocol may
  // only be connected to one transport at a time; reusing one server across
  // sessions makes a client reconnect fail with "Already connected to a
  // transport". All sessions share the same runtime/World, so state stays
  // consistent across reconnects.
  const sessions = new Map<string, HttpSession>();
  const httpServer = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    if (url.pathname !== '/mcp') {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    try {
      if (req.method === 'POST') {
        let bodyText = '';
        for await (const chunk of req) bodyText += chunk.toString('utf8');
        let parsedBody: unknown = undefined;
        if (bodyText.trim() !== '') {
          try {
            parsedBody = JSON.parse(bodyText);
          } catch {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'invalid JSON' }));
            return;
          }
        }
        const existingId = req.headers['mcp-session-id'];
        const sessionId = typeof existingId === 'string' ? existingId : undefined;
        const rpcMethod = (parsedBody as { method?: unknown } | undefined)?.method;
        // An initialize always starts a fresh connection. A reconnect may carry
        // a stale session-id; reusing that transport/server would fail.
        const isInitialize = rpcMethod === 'initialize';
        let session = !isInitialize && sessionId ? sessions.get(sessionId) : undefined;
        if (!session) {
          const transport = new StreamableHTTPServerTransport({
            sessionIdGenerator: () => randomUUID(),
            onsessioninitialized: (id) => {
              sessions.set(id, session!);
            },
          });
          const server = buildServer(runtime);
          session = { server, transport };
          transport.onclose = () => {
            const id = transport.sessionId;
            if (id) sessions.delete(id);
            void server.close().catch(() => undefined);
          };
          await server.connect(transport);
        }
        await session.transport.handleRequest(req, res, parsedBody);
        return;
      }
      if (req.method === 'GET' || req.method === 'DELETE') {
        const sessionId = req.headers['mcp-session-id'];
        const session = typeof sessionId === 'string' ? sessions.get(sessionId) : undefined;
        if (!session) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'session not found' }));
          return;
        }
        await session.transport.handleRequest(req, res);
        return;
      }
      res.writeHead(405, { 'Allow': 'GET, POST, DELETE' });
      res.end();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: message }));
      }
    }
  });
  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(options.httpPort, options.httpHost, resolve);
  });
  return httpServer;
}

export async function main(argv = process.argv.slice(2)): Promise<() => Promise<void>> {
  const options = parseOptions(argv);
  if (!fs.existsSync(options.uiDir)) {
    throw new Error(`设置页资源缺失：${options.uiDir}；请先构建（将 UI 复制到 dist/ui）。`);
  }
  const runtime = createRuntime({
    dataDir: options.dataDir,
    configFile: options.configFile,
    settingsPort: options.settingsPort,
    settingsHost: options.settingsHost,
    uiDir: options.uiDir,
  });
  runtime.arm();
  let httpServer: http.Server | null = null;
  if (options.transport === 'http') {
    httpServer = await runHttpServer(runtime, options);
    console.error(`[live-mcp] MCP HTTP endpoint: http://${options.httpHost}:${options.httpPort}/mcp`);
  } else {
    await runStdio(runtime);
  }
  await runtime.start().catch((error) => {
    console.error(`[live-mcp] settings server failed: ${error instanceof Error ? error.message : String(error)}`);
  });

  let closing = false;
  const shutdown = async (): Promise<void> => {
    if (closing) return;
    closing = true;
    if (httpServer) {
      await new Promise<void>((resolve) => httpServer!.close(() => resolve()));
    }
    await runtime.stop();
  };
  const onSignal = () => {
    void shutdown().finally(() => process.exit(0));
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  return shutdown;
}

const invokedDirectly = process.argv[1]
  && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]):/, '$1:'));
if (invokedDirectly) {
  main().catch((error) => {
    console.error(`[live-mcp] fatal: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
    process.exit(1);
  });
}
