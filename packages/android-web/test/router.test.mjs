import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryHost, envelope, loadEngine } from './helpers.mjs';

function call(api, method, pathAndQuery = '', body = '') {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  const env = envelope(api.handleApi(method, pathAndQuery, text));
  assert.equal(env.ok, true, `unexpected engine error: ${env.error}`);
  return { status: env.data.status, body: env.data.body };
}

test('bootstrap, status and timeline match server.ts contract', () => {
  const { api, host } = loadEngine();
  let res = call(api, 'GET', '/api/bootstrap');
  assert.equal(res.status, 200);
  assert.equal(res.body.schema.length, 5);
  assert.equal(res.body.values['world.tps'], 20);
  assert.equal(res.body.values['world.autoEatEnabled'], true);
  assert.equal(res.body.status.body.name, '缄钥铃');
  assert.equal(res.body.presets.length, 27);
  assert.equal(res.body.info.adapter.runtime, 'Android');
  assert.equal(res.body.info.adapter.apiKeyConfigured, false);
  assert.equal(res.body.adapterSchema.length, 1);
  assert.equal(res.body.adapterSchema[0].title, '叙事模型（Android）');
  assert.equal(res.body.adapterValues['adapter.apiKey'], '');
  assert.equal(res.body.adapterValues['adapter.maxTokens'], 1024);
  assert.ok(res.body.timelineKinds.some((item) => item.value === 'text' && item.label === '文本'));

  // Seed two events via creative/eat then read timeline.
  res = call(api, 'POST', '/api/action', { action: 'eat', preset: '白米饭', count: 2 });
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  res = call(api, 'GET', '/api/timeline');
  assert.equal(res.status, 200);
  assert.ok(res.body.total >= 1);
  assert.equal(typeof res.body.events[0].timestamp, 'string');
  assert.equal(typeof res.body.events[0].label, 'string');
  assert.equal(res.body.kindLabels.text, '文本');

  res = call(api, 'GET', '/api/timeline?limit=1&offset=0');
  assert.equal(res.status, 200);
  assert.equal(res.body.events.length, 1);

  res = call(api, 'GET', '/api/timeline?includeLLM=0');
  assert.equal(res.status, 200);
  assert.ok(res.body.events.every((event) => event.llmPrompt === null && event.llmText === null));

  res = call(api, 'GET', '/api/timeline?kind=not-a-kind');
  assert.equal(res.status, 200);
  assert.equal(res.body.events.length, 0);
  assert.equal(res.body.filteredTotal, 0);

  res = call(api, 'GET', '/api/status');
  assert.equal(res.status, 200);
  assert.equal(res.body.world.tps, 20);
  assert.equal(res.body.paused, false);
  assert.ok(host.kv.has('world.v1'));
});

test('PATCH /api/settings validation and error mapping', () => {
  const { api } = loadEngine();
  let res = call(api, 'PATCH', '/api/settings', { patch: { 'world.tps': 40, 'world.Duplication': 3 } });
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.values['world.tps'], 40);
  assert.deepEqual(res.body.applied.sort(), ['world.Duplication', 'world.tps']);

  res = call(api, 'PATCH', '/api/settings', { patch: { 'world.tps': 0 } });
  assert.equal(res.status, 400);
  assert.equal(res.body.ok, false);
  assert.equal(res.body.errors[0].field, 'world.tps');

  res = call(api, 'PATCH', '/api/settings', { patch: { 'world.target': 1 } });
  assert.equal(res.status, 400);
  assert.equal(res.body.errors[0].field, 'world.target');

  res = call(api, 'PATCH', '/api/settings', { patch: { 'adapter.unknown': 'x' } });
  assert.equal(res.status, 400);
  assert.equal(res.body.errors[0].message, '未知设置项');

  res = call(api, 'PATCH', '/api/settings', { patch: 'not-object' });
  assert.equal(res.status, 400);
  assert.equal(res.body.error, '请求体应为 { patch: { ... } }');

  res = call(api, 'PATCH', '/api/settings', '{bad json');
  assert.equal(res.status, 500);
  assert.equal(res.body.error, '请求体不是合法 JSON');

  res = call(api, 'PATCH', '/api/settings', JSON.stringify({ patch: { 'world.tps': 20 } }).padEnd(1024 * 1024 + 10, ' '));
  assert.equal(res.status, 500);
  assert.equal(res.body.error, '请求体过大');
});

test('POST /api/action covers core operations and error semantics', () => {
  const { api } = loadEngine();
  let res = call(api, 'POST', '/api/action', {
    action: 'creative',
    type: 'set',
    values: { saturation: 42, bladderCapacity: 700, protein: 77.5, fiber: 18 },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.status.body.saturation, 42);
  assert.equal(res.body.status.body.nutrition.protein, 77.5);

  res = call(api, 'POST', '/api/action', { action: 'pause' });
  assert.equal(res.status, 200);
  assert.equal(res.body.status.paused, true);

  res = call(api, 'POST', '/api/action', { action: 'resume' });
  assert.equal(res.status, 200);
  assert.equal(res.body.status.paused, false);

  res = call(api, 'POST', '/api/action', { action: 'save' });
  assert.equal(res.status, 200);
  assert.equal(res.body.message, '已保存。');

  res = call(api, 'POST', '/api/action', { action: 'unknown-action' });
  assert.equal(res.status, 400);
  assert.equal(res.body.message, '未知操作：unknown-action');

  res = call(api, 'POST', '/api/action', { action: 42 });
  assert.equal(res.status, 400);
  assert.equal(res.body.error, '请求体应为 { action: string, ... }');

  res = call(api, 'POST', '/api/action', { action: 'narrate', eventId: 99999 });
  assert.equal(res.status, 400);
  assert.equal(res.body.ok, false);

  res = call(api, 'POST', '/api/action', { action: 'reset' });
  assert.equal(res.status, 200);
  assert.equal(res.body.message, '已重置世界。');
  assert.equal(call(api, 'GET', '/api/timeline').body.total, 0);
});

test('method mismatch, unknown routes and auth headers are ignored', () => {
  const { api } = loadEngine();
  for (const [method, path] of [
    ['POST', '/api/bootstrap'],
    ['POST', '/api/status'],
    ['POST', '/api/timeline'],
    ['GET', '/api/settings'],
    ['GET', '/api/action'],
  ]) {
    const res = call(api, method, path);
    assert.equal(res.status, 405, `${method} ${path}`);
    assert.equal(res.body.error, 'Method not allowed');
  }
  const missing = call(api, 'GET', '/api/missing');
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error, 'Not found');
  const root = call(api, 'GET', '/');
  assert.equal(root.status, 404);
});

test('world snapshot restores across engine restarts (host KV)', () => {
  const memory = createMemoryHost();
  const first = loadEngine(memory);
  assert.equal(call(first.api, 'PATCH', '/api/settings', { patch: { 'world.tps': 77 } }).status, 200);
  assert.equal(call(first.api, 'POST', '/api/action', { action: 'eat', preset: '白米饭', count: 1 }).status, 200);
  const before = call(first.api, 'GET', '/api/timeline').body.total;

  const second = loadEngine(memory);
  assert.equal(call(second.api, 'GET', '/api/status').body.world.tps, 77);
  assert.equal(call(second.api, 'GET', '/api/timeline').body.total, before);
});
