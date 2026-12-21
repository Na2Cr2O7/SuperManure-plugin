import test from 'node:test';
import assert from 'node:assert/strict';
import { createRuntime, createCopilotServer, clearModelsCache } from '../dist/index.js';
import {
  makeEnv,
  SETTINGS_UI_DIR,
  SILENT,
  startStub,
  readBody,
  writeSse,
  deltaLine,
  toolCallLine,
  collectSse,
} from './helpers.mjs';

test('/api/chat streams tool execution and text end to end', async (t) => {
  let calls = 0;
  const stub = await startStub(async (req, res) => {
    calls += 1;
    await readBody(req);
    if (calls === 1) {
      writeSse(res, [
        toolCallLine(0, {
          id: 'c1',
          name: 'supermanure',
          arguments: '{"action":"eat","preset":"白米饭","count":1}',
        }),
      ], 'tool_calls');
    } else {
      writeSse(res, [deltaLine({ content: '已经帮你吃了一份白米饭。' })]);
    }
  });
  t.after(() => stub.close());
  const env = makeEnv('api-chat', stub.endpoint);
  const runtime = createRuntime({
    dataDir: env.dataDir,
    configFile: env.configFile,
    settingsPort: 0,
    host: '127.0.0.1',
    settingsUiDir: SETTINGS_UI_DIR,
    logger: SILENT,
  });
  const server = await createCopilotServer({
    host: '127.0.0.1', port: 0, uiDir: env.uiDir, runtime, logger: SILENT,
  });
  t.after(async () => { await server.close(); await runtime.stop(); });
  const before = JSON.stringify(runtime.world.toJSON());

  const response = await fetch(`http://127.0.0.1:${server.port}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: '吃一份白米饭' }] }),
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/);
  const events = await collectSse(response);
  assert.ok(events.some((event) => event.type === 'tool-call' && event.name === 'supermanure'));
  assert.ok(events.some((event) => event.type === 'tool-result' && event.ok === true));
  assert.equal(
    events.filter((event) => event.type === 'text-delta').map((event) => event.text).join(''),
    '已经帮你吃了一份白米饭。',
  );
  assert.notEqual(JSON.stringify(runtime.world.toJSON()), before);
});

test('/api/chat can be cancelled by the client', async (t) => {
  const stub = await startStub((req, res) => {
    // Deliberately leave the SSE response open.
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  });
  t.after(() => stub.close());
  const env = makeEnv('api-cancel', stub.endpoint);
  const runtime = createRuntime({
    dataDir: env.dataDir,
    configFile: env.configFile,
    settingsPort: 0,
    host: '127.0.0.1',
    settingsUiDir: SETTINGS_UI_DIR,
    logger: SILENT,
  });
  const server = await createCopilotServer({
    host: '127.0.0.1', port: 0, uiDir: env.uiDir, runtime, logger: SILENT,
  });
  t.after(async () => { await server.close(); await runtime.stop(); });

  const controller = new AbortController();
  const started = Date.now();
  const pending = fetch(`http://127.0.0.1:${server.port}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: '等很久' }] }),
    signal: controller.signal,
  }).then((res) => res.text()).catch((error) => {
    assert.equal(error.name, 'AbortError');
  });
  setTimeout(() => controller.abort(), 60);
  await pending;
  assert.ok(Date.now() - started < 3000, '取消应迅速结束');
});

test('/api/models lists upstream models and PATCH /api/config switches model', async (t) => {
  clearModelsCache();
  let calls = [];
  const stub = await startStub(async (req, res) => {
    const body = await readBody(req);
    calls.push(body);
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'model-a' }, { id: 'model-b' }] }));
      return;
    }
    writeSse(res, [deltaLine({ content: 'ok' })]);
  });
  t.after(() => stub.close());
  const env = makeEnv('api-models', stub.endpoint);
  const runtime = createRuntime({
    dataDir: env.dataDir,
    configFile: env.configFile,
    settingsPort: 0,
    host: '127.0.0.1',
    settingsUiDir: SETTINGS_UI_DIR,
    logger: SILENT,
  });
  const server = await createCopilotServer({
    host: '127.0.0.1', port: 0, uiDir: env.uiDir, runtime, logger: SILENT,
  });
  t.after(async () => { await server.close(); await runtime.stop(); });
  const base = `http://127.0.0.1:${server.port}`;

  const list = await fetch(`${base}/api/models`).then((r) => r.json());
  assert.deepEqual(list.models, [{ id: 'model-a' }, { id: 'model-b' }]);
  assert.equal(list.selected, 'test-model');
  assert.ok(!JSON.stringify(list).includes('secret-should-not-leak'));

  const bad = await fetch(`${base}/api/config`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ apiKey: 'evil' }),
  });
  assert.equal(bad.status, 400);

  const ok = await fetch(`${base}/api/config`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'model-b' }),
  });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).model, 'model-b');

  await fetch(`${base}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
  }).then((r) => r.text());
  const chatCall = calls.find((item) => item && item.messages);
  assert.equal(chatCall.model, 'model-b');
});
