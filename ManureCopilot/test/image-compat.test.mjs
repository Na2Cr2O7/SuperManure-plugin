import test from 'node:test';
import assert from 'node:assert/strict';
import { createRuntime, createCopilotServer } from '../dist/index.js';
import {
  makeEnv, providerConfig, patchConfig, SETTINGS_UI_DIR, SILENT, startStub, readBody, writeSse, deltaLine, collectSse,
} from './helpers.mjs';

const DATA_IMAGE = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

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
    base: `http://127.0.0.1:${server.port}`,
    async close() { await server.close(); await runtime.stop(); },
  };
}

test('/api/chat forwards image parts to the upstream model', async (t) => {
  let seen;
  const stub = await startStub(async (req, res) => {
    seen = await readBody(req);
    writeSse(res, [deltaLine({ content: '我看到了图片' })]);
  });
  t.after(() => stub.close());
  const app = await setup('image-ok', stub);
  t.after(() => app.close());

  const response = await fetch(`${app.base}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: '这是什么？' },
          { type: 'image_url', image_url: { url: DATA_IMAGE } },
        ],
      }],
    }),
  });
  assert.equal(response.status, 200);
  const events = await collectSse(response);
  assert.equal(events.filter((e) => e.type === 'text-delta').map((e) => e.text).join(''), '我看到了图片');
  const userMessage = seen.messages.find((m) => m.role === 'user');
  assert.equal(userMessage.content[1].image_url.url, DATA_IMAGE);
});

test('/api/chat rejects invalid image_url schemes', async (t) => {
  for (const badUrl of ['file:///etc/passwd', 'javascript:alert(1)', 'data:text/plain;base64,YQ==']) {
    const stub = await startStub((req, res) => { res.end(); });
    const app = await setup(`image-bad-${badUrl.length}`, stub);
    try {
      const response = await fetch(`${app.base}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: [{
            role: 'user',
            content: [{ type: 'image_url', image_url: { url: badUrl } }],
          }],
        }),
      });
      assert.equal(response.status, 400, `应拒绝 ${badUrl}`);
    } finally {
      await app.close();
      await stub.close();
    }
  }
});

test('/api/chat enforces maxBodyBytes for image requests', async (t) => {
  const stub = await startStub((req, res) => { res.end(); });
  t.after(() => stub.close());
  const app = await setup('image-size', stub, { maxBodyBytes: 256 });
  t.after(() => app.close());
  const response = await fetch(`${app.base}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messages: [{ role: 'user', content: DATA_IMAGE.repeat(10) }],
    }),
  });
  assert.equal(response.status, 413);
});

test('/v1/chat/completions accepts image parts', async (t) => {
  let seen;
  const stub = await startStub(async (req, res) => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'vision-model' }] }));
      return;
    }
    seen = await readBody(req);
    writeSse(res, [deltaLine({ content: '这是一张图片' })]);
  });
  t.after(() => stub.close());
  const app = await setup('image-external', stub, {
    serverToken: 'tok-123',
    providers: [providerConfig(stub.endpoint, { models: [{ id: 'vision-model', vision: true }] })],
    active: { provider: 'test', model: 'vision-model' },
  });
  t.after(() => app.close());

  const response = await fetch(`${app.base}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-123' },
    body: JSON.stringify({
      model: 'vision-model',
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: '描述图片' },
          { type: 'image_url', image_url: { url: DATA_IMAGE } },
        ],
      }],
    }),
  });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.choices[0].message.content, '这是一张图片');
  const userMessage = seen.messages.find((m) => m.role === 'user');
  assert.equal(userMessage.content[1].image_url.url, DATA_IMAGE);
});
