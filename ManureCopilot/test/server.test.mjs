import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRuntime, createCopilotServer } from '../dist/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const settingsUiDir = path.resolve(here, '../../packages/settings-server/ui');
const silent = { info() {}, warn() {}, error() {} };

function makeEnv(label, endpoint = 'http://127.0.0.1:1/v1/chat/completions') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `copilot-${label}-`));
  const uiDir = path.join(dir, 'ui');
  fs.mkdirSync(uiDir, { recursive: true });
  fs.writeFileSync(path.join(uiDir, 'index.html'), '<!doctype html><title>copilot</title>');
  const configFile = path.join(dir, 'config.json');
  fs.writeFileSync(configFile, JSON.stringify({
    providers: [{
      id: 'test',
      name: 'Test Provider',
      endpoint,
      apiKey: 'secret-should-not-leak-1234',
      models: [{ id: 'test-model' }],
    }],
    active: { provider: 'test', model: 'test-model' },
    maxTokens: 64,
  }), 'utf8');
  return { dir, uiDir, configFile, dataDir: path.join(dir, 'data') };
}

async function shutdown(server, runtime) {
  if (server) await server.close();
  if (runtime) await runtime.stop();
}

async function waitFor(check, timeout = 3000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('等待条件超时');
}

test('bootstrap/health, settings link and token auth', async (t) => {
  const env = makeEnv('bootstrap');
  const runtime = createRuntime({
    dataDir: env.dataDir,
    configFile: env.configFile,
    settingsPort: 0,
    host: '127.0.0.1',
    settingsUiDir,
    logger: silent,
  });
  const server = await createCopilotServer({
    host: '127.0.0.1', port: 0, uiDir: env.uiDir, runtime, logger: silent,
  });
  t.after(() => shutdown(server, runtime));

  const health = await fetch(`http://127.0.0.1:${server.port}/copilot/health`).then((r) => r.json());
  assert.equal(health.ok, true);
  assert.equal(typeof health.elapsed, 'number');

  const bootstrap = await fetch(`http://127.0.0.1:${server.port}/copilot/bootstrap`).then((r) => r.json());
  assert.equal(typeof bootstrap.status.paused, 'boolean');
  assert.equal(typeof bootstrap.status.elapsed, 'number');
  assert.match(bootstrap.settingsLinkUrl, /[?&]token=/);

  const settingsPort = new URL(bootstrap.settingsLinkUrl).port;
  const base = `http://127.0.0.1:${settingsPort}`;
  const unauthPage = await fetch(`${base}/`);
  assert.equal(unauthPage.status, 401);
  const unauthApi = await fetch(`${base}/api/status`);
  assert.equal(unauthApi.status, 401);
  assert.equal((await unauthApi.json()).ok, false);

  const redirected = await fetch(bootstrap.settingsLinkUrl, { redirect: 'manual' });
  assert.equal(redirected.status, 302);
  const cookie = (redirected.headers.get('set-cookie') ?? '').split(';')[0];
  assert.match(cookie, /^supermanure_settings_token=/);
  const page = await fetch(`${base}/`, { headers: { cookie } });
  assert.equal(page.status, 200);

  const boot = await fetch(`${base}/api/bootstrap`, { headers: { cookie } }).then((r) => r.json());
  assert.equal(boot.status.paused, false);
  assert.equal(boot.adapterSchema[0].id, 'copilot-narration');
  assert.equal(boot.adapterValues['copilot.provider'], 'test');
  assert.equal(boot.adapterValues['copilot.model'], 'test-model');
  assert.ok(!JSON.stringify(boot).includes('secret-should-not-leak-1234'), 'bootstrap 不得泄露密钥');
});

test('world.json saves and restores across runtime instances', async (t) => {
  const env = makeEnv('save');
  const first = createRuntime({
    dataDir: env.dataDir, configFile: env.configFile, settingsPort: 0,
    host: '127.0.0.1', settingsUiDir, logger: silent,
  });
  t.after(() => first.stop());
  first.world.tick(12);
  first.saveNow();
  const saved = JSON.parse(fs.readFileSync(path.join(env.dataDir, 'world.json'), 'utf8'));
  assert.equal(saved.elapsed, 12);
  await first.stop();

  const second = createRuntime({
    dataDir: env.dataDir, configFile: env.configFile, settingsPort: 0,
    host: '127.0.0.1', settingsUiDir, logger: silent,
  });
  t.after(() => second.stop());
  assert.equal(second.world.elapsed, 12);
});

test('started runtime flushes dirty world to disk every 5 seconds', async (t) => {
  const env = makeEnv('autosave');
  const runtime = createRuntime({
    dataDir: env.dataDir, configFile: env.configFile, settingsPort: 0,
    host: '127.0.0.1', settingsUiDir, logger: silent,
  });
  t.after(() => runtime.stop());
  runtime.start();
  const file = path.join(env.dataDir, 'world.json');
  const before = fs.statSync(file).mtimeMs;
  runtime.world.tick(1);
  await waitFor(() => fs.statSync(file).mtimeMs > before, 6500);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.ok(saved.elapsed >= 1, '5 秒后应已落盘推进后的世界');
});

test('copilot server falls back to the next free port', async (t) => {
  const blocker = net.createServer();
  await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
  const busyPort = blocker.address().port;
  t.after(() => new Promise((resolve) => blocker.close(resolve)));
  const env = makeEnv('port');
  const runtime = createRuntime({
    dataDir: env.dataDir, configFile: env.configFile, settingsPort: 0,
    host: '127.0.0.1', settingsUiDir, logger: silent,
  });
  const server = await createCopilotServer({
    host: '127.0.0.1', port: busyPort, uiDir: env.uiDir, runtime, logger: silent,
  });
  t.after(() => shutdown(server, runtime));
  assert.ok(server.port > busyPort, `期望端口顺延，实际 ${server.port} / ${busyPort}`);
  const res = await fetch(`http://127.0.0.1:${server.port}/`);
  assert.equal(res.status, 200);
});

test('narration generated by the runtime is written back to llmText and saved', async (t) => {
  const upstream = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '叙事' } }] })}\n\n`);
    setTimeout(() => {
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '完成' } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
      res.end('data: [DONE]\n\n');
    }, 5);
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const upstreamPort = upstream.address().port;
  t.after(() => {
    upstream.closeAllConnections?.();
    return new Promise((resolve) => upstream.close(resolve));
  });

  const env = makeEnv('narrate', `http://127.0.0.1:${upstreamPort}/v1/chat/completions`);
  const runtime = createRuntime({
    dataDir: env.dataDir, configFile: env.configFile, settingsPort: 0,
    host: '127.0.0.1', settingsUiDir, logger: silent,
  });
  t.after(() => runtime.stop());
  const body = runtime.world.bodies.get('default');
  const event = body.timeline.record(1, 1, 'text', '测试事件');
  const result = await runtime.backend.action('narrate', { eventId: 1 });
  assert.equal(result.ok, true);
  await waitFor(() => event.llmText !== null);
  assert.equal(event.llmText, '叙事完成');
  runtime.saveNow();
  const saved = JSON.parse(fs.readFileSync(path.join(env.dataDir, 'world.json'), 'utf8'));
  assert.match(JSON.stringify(saved), /叙事完成/);
});
