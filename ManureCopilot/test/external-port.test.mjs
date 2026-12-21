import test from 'node:test';
import assert from 'node:assert/strict';
import { createRuntime, createCopilotServer } from '../dist/index.js';
import {
  makeEnv, providerConfig, patchConfig, SETTINGS_UI_DIR, SILENT, startStub, readBody, writeSse, deltaLine, toolCallLine,
} from './helpers.mjs';

async function setup(label, stub, extraConfig = {}) {
  const env = makeEnv(label, stub.endpoint);
  patchConfig(env.configFile, extraConfig);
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
  return {
    runtime,
    base: `http://127.0.0.1:${server.port}`,
    configFile: env.configFile,
    async close() { await server.close(); await runtime.stop(); },
  };
}

test('external port requires Bearer serverToken', async (t) => {
  const stub = await startStub((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ data: [{ id: 'test-model' }] }));
  });
  t.after(() => stub.close());
  const app = await setup('ext-auth', stub, { serverToken: 'tok-secret' });
  t.after(() => app.close());

  assert.equal((await fetch(`${app.base}/v1/models`)).status, 401);
  assert.equal((await fetch(`${app.base}/v1/models`, {
    headers: { Authorization: 'Bearer wrong' },
  })).status, 401);
  const ok = await fetch(`${app.base}/v1/models`, {
    headers: { Authorization: 'Bearer tok-secret' },
  });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).data[0].id, 'test-model');

  const chat = await fetch(`${app.base}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
  });
  assert.equal(chat.status, 401);
});

test('externalMode off returns 503', async (t) => {
  const stub = await startStub((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ data: [{ id: 'test-model' }] }));
  });
  t.after(() => stub.close());
  const app = await setup('ext-off', stub, { serverToken: 'tok-secret', externalMode: 'off' });
  t.after(() => app.close());
  const res = await fetch(`${app.base}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-secret' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
  });
  assert.equal(res.status, 503);
});

test('readonly mode never sends or executes tools while agent mode does', async (t) => {
  let calls = [];
  const stub = await startStub(async (req, res) => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'test-model' }] }));
      return;
    }
    const body = await readBody(req);
    calls.push(body);
    if (body.tools && calls.length === 1) {
      writeSse(res, [
        toolCallLine(0, {
          id: 'c1', name: 'supermanure',
          arguments: '{"action":"eat","preset":"白米饭","count":1}',
        }),
      ], 'tool_calls');
      return;
    }
    writeSse(res, [deltaLine({ content: '完成' })]);
  });
  t.after(() => stub.close());
  const app = await setup('ext-modes', stub, { serverToken: 'tok-secret', externalMode: 'readonly' });
  t.after(() => app.close());
  const before = JSON.stringify(app.runtime.world.toJSON());
  const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer tok-secret' };

  const ro = await fetch(`${app.base}/v1/chat/completions`, {
    method: 'POST', headers,
    body: JSON.stringify({ messages: [{ role: 'user', content: '吃白米饭' }] }),
  });
  assert.equal(ro.status, 200);
  assert.equal((await ro.json()).choices[0].message.content, '完成');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].tools, undefined);
  assert.equal(JSON.stringify(app.runtime.world.toJSON()), before);

  calls = [];
  patchConfig(app.configFile, { externalMode: 'agent' });
  const agent = await fetch(`${app.base}/v1/chat/completions`, {
    method: 'POST', headers,
    body: JSON.stringify({ messages: [{ role: 'user', content: '吃白米饭' }] }),
  });
  assert.equal(agent.status, 200);
  assert.equal((await agent.json()).choices[0].message.content, '完成');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].tools[0].function.name, 'supermanure');
  assert.notEqual(JSON.stringify(app.runtime.world.toJSON()), before);
});

test('external port enforces model whitelist', async (t) => {
  let seen;
  const stub = await startStub(async (req, res) => {
    seen = await readBody(req);
    writeSse(res, [deltaLine({ content: 'ok' })]);
  });
  t.after(() => stub.close());
  const app = await setup('ext-model', stub, {
    serverToken: 'tok-secret',
    providers: [providerConfig(stub.endpoint, {
      models: [{ id: 'test-model' }, { id: 'allowed-1' }],
    })],
  });
  t.after(() => app.close());
  const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer tok-secret' };

  const bad = await fetch(`${app.base}/v1/chat/completions`, {
    method: 'POST', headers,
    body: JSON.stringify({ model: 'not-in-list', messages: [{ role: 'user', content: 'hi' }] }),
  });
  assert.equal(bad.status, 400);

  const ok = await fetch(`${app.base}/v1/chat/completions`, {
    method: 'POST', headers,
    body: JSON.stringify({ model: 'allowed-1', messages: [{ role: 'user', content: 'hi' }] }),
  });
  assert.equal(ok.status, 200);
  assert.equal(seen.model, 'allowed-1');
});

test('external port routes provider/model references to the matching provider', async (t) => {
  const callsA = [];
  const callsB = [];
  const stubA = await startStub(async (req, res) => {
    callsA.push({ body: await readBody(req), auth: req.headers.authorization });
    writeSse(res, [deltaLine({ content: 'from-a' })]);
  });
  const stubB = await startStub(async (req, res) => {
    callsB.push({ body: await readBody(req), auth: req.headers.authorization });
    writeSse(res, [deltaLine({ content: 'from-b' })]);
  });
  t.after(() => stubA.close());
  t.after(() => stubB.close());
  const env = makeEnv('ext-multi-provider', stubA.endpoint, {
    serverToken: 'tok-secret',
    providers: [
      providerConfig(stubA.endpoint, {
        id: 'p1',
        name: 'Provider One',
        apiKey: 'key-one',
        models: [{ id: 'shared' }],
      }),
      providerConfig(stubB.endpoint, {
        id: 'p2',
        name: 'Provider Two',
        apiKey: 'key-two',
        models: [{ id: 'shared' }, { id: 'only-b', vision: true }],
      }),
    ],
    active: { provider: 'p1', model: 'shared' },
  });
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
  const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer tok-secret' };

  const list = await fetch(`${base}/v1/models`, { headers }).then((r) => r.json());
  assert.deepEqual(list.data.map((model) => model.id), ['p1/shared', 'p2/shared', 'only-b']);
  assert.equal(list.data.find((model) => model.id === 'only-b').vision, true);
  assert.equal(list.data.find((model) => model.id === 'p1/shared').owned_by, 'p1');

  const ambiguous = await fetch(`${base}/v1/chat/completions`, {
    method: 'POST', headers,
    body: JSON.stringify({ model: 'shared', messages: [{ role: 'user', content: 'hi' }] }),
  });
  assert.equal(ambiguous.status, 400);

  const explicit = await fetch(`${base}/v1/chat/completions`, {
    method: 'POST', headers,
    body: JSON.stringify({ model: 'p2/only-b', messages: [{ role: 'user', content: 'hi' }] }),
  });
  assert.equal(explicit.status, 200);
  assert.equal((await explicit.json()).choices[0].message.content, 'from-b');
  assert.equal(callsB.length, 1);
  assert.equal(callsB[0].body.model, 'only-b');
  assert.equal(callsB[0].auth, 'Bearer key-two');
  assert.equal(callsA.length, 0);

  const uniqueBare = await fetch(`${base}/v1/chat/completions`, {
    method: 'POST', headers,
    body: JSON.stringify({ model: 'only-b', messages: [{ role: 'user', content: 'hi' }] }),
  });
  assert.equal(uniqueBare.status, 200);
  assert.equal((await uniqueBare.json()).choices[0].message.content, 'from-b');
  assert.equal(callsB.length, 2);
  assert.equal(callsB[1].body.model, 'only-b');

  const activeDefault = await fetch(`${base}/v1/chat/completions`, {
    method: 'POST', headers,
    body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
  });
  assert.equal(activeDefault.status, 200);
  assert.equal((await activeDefault.json()).choices[0].message.content, 'from-a');
  assert.equal(callsA.length, 1);
  assert.equal(callsA[0].body.model, 'shared');
  assert.equal(callsA[0].auth, 'Bearer key-one');
});
