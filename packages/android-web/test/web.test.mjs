import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadWeb } from './helpers.mjs';

test('fetch shim serves local API router without Bridge and passes through other URLs', async () => {
  const { fetch, calls, storage } = loadWeb();
  const res = await fetch('/api/status');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /application\/json/);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const status = await res.json();
  assert.equal(status.world.tps, 20);

  const patch = await fetch('/api/settings', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', 'X-Supermanure-Request': '1' },
    body: JSON.stringify({ patch: { 'world.tps': 66 } }),
  });
  assert.equal(patch.status, 200);
  assert.equal((await patch.json()).values['world.tps'], 66);

  const action = await fetch('/api/action', {
    method: 'POST',
    body: JSON.stringify({ action: 'eat', preset: '白米饭', count: 1 }),
  });
  assert.equal(action.status, 200);
  assert.equal((await action.json()).ok, true);

  const external = await fetch('https://example.com/health');
  assert.equal(external.status, 200);
  assert.equal((await external.json()).native, true);
  assert.equal(calls.length, 1);

  // Reboot with the same localStorage to verify persistence.
  const reboot = loadWeb({ storage });
  const restored = await reboot.fetch('/api/status');
  assert.equal((await restored.json()).world.tps, 66);
  assert.equal(storage.getItem('supermanure.world.v1') !== null, true);
});

test('fetch shim unwraps native Bridge envelopes and maps Bridge errors to 500 JSON', async () => {
  const seen = [];
  const bridge = {
    api(method, pathAndQuery, bodyText) {
      seen.push({ method, pathAndQuery, bodyText });
      if (pathAndQuery.startsWith('/api/broken')) throw new Error('桥接异常');
      return JSON.stringify({
        ok: true,
        data: { status: 200, body: { ok: true, fromBridge: true, method, pathAndQuery } },
      });
    },
  };
  const { fetch } = loadWeb({ bridge });
  const res = await fetch('/api/timeline?limit=5&kind=eat', {
    method: 'GET',
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.fromBridge, true);
  assert.equal(body.pathAndQuery, '/api/timeline?limit=5&kind=eat');
  assert.equal(seen[0].method, 'GET');

  const post = await fetch('/api/settings', {
    method: 'PATCH',
    body: JSON.stringify({ patch: { 'world.tps': 30 } }),
  });
  assert.equal(post.status, 200);
  assert.equal(seen[1].bodyText, JSON.stringify({ patch: { 'world.tps': 30 } }));

  const broken = await fetch('/api/broken');
  assert.equal(broken.status, 500);
  assert.deepEqual(await broken.json(), { ok: false, error: '桥接异常' });
});

test('browser adapter settings use localStorage and narrate reports readable error', async () => {
  const { fetch, storage } = loadWeb();
  const patch = await fetch('/api/settings', {
    method: 'PATCH',
    body: JSON.stringify({
      patch: {
        'adapter.endpoint': 'https://api.example.com/v1/chat/completions',
        'adapter.apiKey': 'sk-browser-9876',
        'adapter.model': 'Qwen/Qwen2.5-7B-Instruct',
      },
    }),
  });
  assert.equal(patch.status, 200);
  assert.equal((await patch.json()).values['adapter.apiKey'], '****9876');
  const saved = JSON.parse(storage.getItem('supermanure.android.model.v1'));
  assert.equal(saved.apiKey, 'sk-browser-9876');

  const maskNoop = await fetch('/api/settings', {
    method: 'PATCH',
    body: JSON.stringify({ patch: { 'adapter.apiKey': '****9876', 'adapter.maxTokens': 512 } }),
  });
  assert.equal(maskNoop.status, 200);
  assert.equal((await maskNoop.json()).values['adapter.maxTokens'], 512);
  assert.equal(JSON.parse(storage.getItem('supermanure.android.model.v1')).apiKey, 'sk-browser-9876');

  // Clear key, then request narration without a configured model.
  await fetch('/api/settings', {
    method: 'PATCH',
    body: JSON.stringify({ patch: { 'adapter.apiKey': '' } }),
  });
  await fetch('/api/action', { method: 'POST', body: JSON.stringify({ action: 'eat', preset: '白米饭' }) });
  const timeline = await (await fetch('/api/timeline')).json();
  const eventId = timeline.events[0].id;
  const narrate = await (await fetch('/api/action', {
    method: 'POST',
    body: JSON.stringify({ action: 'narrate', eventId }),
  })).json();
  assert.equal(narrate.ok, true);

  // Browser narration pump runs asynchronously.
  await new Promise((resolve) => setTimeout(resolve, 20));
  const updated = await (await fetch('/api/timeline')).json();
  const event = updated.events.find((item) => item.id === eventId);
  assert.equal(event.llmError, '尚未配置叙事模型：请在设置页填写接口地址、API Key 与模型名');
  assert.equal(event.llmText, null);
});
