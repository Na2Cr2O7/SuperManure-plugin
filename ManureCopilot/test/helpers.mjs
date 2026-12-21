import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SETTINGS_UI_DIR = path.resolve(here, '../../packages/settings-server/ui');
export const SILENT = { info() {}, warn() {}, error() {} };

export function providerConfig(endpoint, overrides = {}) {
  return {
    id: 'test',
    name: 'Test Provider',
    endpoint,
    apiKey: 'secret-should-not-leak-1234',
    models: [{ id: 'test-model' }],
    ...overrides,
  };
}

export function makeEnv(label, endpoint = 'http://127.0.0.1:1/v1/chat/completions', configOverrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `copilot-${label}-`));
  const uiDir = path.join(dir, 'ui');
  fs.mkdirSync(uiDir, { recursive: true });
  fs.writeFileSync(path.join(uiDir, 'index.html'), '<!doctype html><title>copilot</title>');
  const configFile = path.join(dir, 'config.json');
  fs.writeFileSync(configFile, JSON.stringify({
    providers: [providerConfig(endpoint)],
    active: { provider: 'test', model: 'test-model' },
    maxTokens: 64,
    ...configOverrides,
  }, null, 2), 'utf8');
  return { dir, uiDir, configFile, dataDir: path.join(dir, 'data') };
}

export function patchConfig(file, patch) {
  const current = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...current, ...patch }, null, 2), 'utf8');
}

export async function startStub(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    endpoint: `${base}/v1/chat/completions`,
    modelsEndpoint: `${base}/v1/models`,
    async close() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

export function readBody(req) {
  return new Promise((resolve, reject) => {
    let text = '';
    req.on('data', (chunk) => { text += chunk.toString('utf8'); });
    req.on('end', () => {
      try {
        resolve(text.trim() === '' ? {} : JSON.parse(text));
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject);
  });
}

export function writeSse(res, lines, finish = 'stop') {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const line of lines) res.write(line);
  res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: finish }] })}\n\n`);
  res.end('data: [DONE]\n\n');
}

export function deltaLine(delta) {
  return `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`;
}

export function toolCallLine(index, { id, name, arguments: args = '' }) {
  return deltaLine({
    tool_calls: [{
      index,
      ...(id !== undefined ? { id } : {}),
      function: { ...(name !== undefined ? { name } : {}), arguments: args },
    }],
  });
}

export async function collectSse(response) {
  const text = await response.text();
  const events = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) continue;
    const payload = trimmed.slice(5).trim();
    if (payload === '[DONE]') continue;
    if (payload !== '') events.push(JSON.parse(payload));
  }
  return events;
}
