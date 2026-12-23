import assert from 'node:assert/strict';
import { test } from 'node:test';
import { envelope, loadEngine } from './helpers.mjs';

function call(api, method, pathAndQuery = '', body = '') {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  const env = envelope(api.handleApi(method, pathAndQuery, text));
  assert.equal(env.ok, true, `unexpected engine error: ${env.error}`);
  return { status: env.data.status, body: env.data.body };
}

const ENDPOINT = 'https://api.example.com/v1/chat/completions';
const MODEL = 'Qwen/Qwen2.5-7B-Instruct';

test('adapterSettings read/apply: mask, clear, override and no-op', () => {
  const { api, host } = loadEngine();
  let res = call(api, 'GET', '/api/bootstrap');
  assert.equal(res.body.adapterValues['adapter.apiKey'], '');
  assert.equal(res.body.adapterValues['adapter.maxTokens'], 1024);
  assert.equal(res.body.info.adapter.apiKeyConfigured, false);

  res = call(api, 'PATCH', '/api/settings', {
    patch: {
      'adapter.endpoint': ENDPOINT,
      'adapter.apiKey': 'sk-abcdef1234',
      'adapter.model': MODEL,
      'adapter.maxTokens': 2048,
    },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.values['adapter.apiKey'], '****1234');
  assert.equal(res.body.values['adapter.endpoint'], ENDPOINT);
  assert.equal(res.body.values['adapter.model'], MODEL);
  assert.equal(res.body.values['adapter.maxTokens'], 2048);
  assert.equal(JSON.parse(host.secrets.get('model.v1')).apiKey, 'sk-abcdef1234');

  res = call(api, 'GET', '/api/bootstrap');
  const info = JSON.stringify(res.body.info.adapter);
  assert.equal(info.includes('sk-abcdef1234'), false);
  assert.equal(res.body.info.adapter.runtime, 'Android');
  assert.equal(res.body.info.adapter.apiKeyConfigured, true);
  assert.equal(res.body.info.adapter.endpoint, ENDPOINT);
  assert.equal(res.body.info.adapter.model, MODEL);

  // Mask sent back by the UI is a no-op, while other fields still apply.
  res = call(api, 'PATCH', '/api/settings', {
    patch: { 'adapter.apiKey': '****1234', 'adapter.maxTokens': 4096 },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.values['adapter.apiKey'], '****1234');
  assert.equal(res.body.values['adapter.maxTokens'], 4096);
  assert.equal(JSON.parse(host.secrets.get('model.v1')).apiKey, 'sk-abcdef1234');

  // Empty string clears the key.
  res = call(api, 'PATCH', '/api/settings', { patch: { 'adapter.apiKey': '' } });
  assert.equal(res.status, 200);
  assert.equal(res.body.values['adapter.apiKey'], '');
  assert.equal(JSON.parse(host.secrets.get('model.v1')).apiKey, '');
  assert.equal(call(api, 'GET', '/api/bootstrap').body.info.adapter.apiKeyConfigured, false);

  // New key overrides.
  res = call(api, 'PATCH', '/api/settings', { patch: { 'adapter.apiKey': 'new-secret-key' } });
  assert.equal(res.status, 200);
  assert.equal(res.body.values['adapter.apiKey'], '****-key');
  assert.equal(JSON.parse(host.secrets.get('model.v1')).apiKey, 'new-secret-key');
});

test('adapterSettings validation is all-or-nothing and never leaks keys', () => {
  const { api, host } = loadEngine();
  assert.equal(call(api, 'PATCH', '/api/settings', {
    patch: { 'adapter.apiKey': 'abcd' },
  }).body.values['adapter.apiKey'], '****');

  assert.equal(call(api, 'PATCH', '/api/settings', {
    patch: { 'adapter.apiKey': 'sk-real-secret-key', 'adapter.model': MODEL, 'adapter.endpoint': ENDPOINT },
  }).status, 200);
  const before = host.secrets.get('model.v1');

  const failed = call(api, 'PATCH', '/api/settings', {
    patch: {
      'adapter.endpoint': 'ftp://example.com/chat',
      'adapter.maxTokens': 63,
      'adapter.apiKey': 123,
    },
  });
  assert.equal(failed.status, 400);
  assert.equal(failed.body.ok, false);
  assert.equal(failed.body.errors.length, 3);
  assert.equal(failed.body.errors[0].field, 'adapter.endpoint');
  assert.equal(failed.body.errors[1].field, 'adapter.maxTokens');
  assert.equal(failed.body.errors[2].field, 'adapter.apiKey');
  assert.equal(failed.body.values['adapter.apiKey'], '****-key');
  assert.equal(failed.body.values['adapter.maxTokens'], 1024);
  assert.equal(host.secrets.get('model.v1'), before);

  const invalidEndpoint = call(api, 'PATCH', '/api/settings', {
    patch: { 'adapter.endpoint': 'not-a-url' },
  });
  assert.equal(invalidEndpoint.status, 400);
  assert.match(invalidEndpoint.body.errors[0].message, /http 或 https/);
});

test('narration job contract and readable error when model is not configured', () => {
  const { api, host } = loadEngine();
  const ensureEvent = call(api, 'POST', '/api/action', { action: 'eat', preset: '白米饭', count: 1 });
  assert.equal(ensureEvent.status, 200);
  const timeline = call(api, 'GET', '/api/timeline').body;
  const eventId = timeline.events[0].id;
  assert.equal(timeline.events[0].llmPending, false);

  const narrate = call(api, 'POST', '/api/action', { action: 'narrate', eventId });
  assert.equal(narrate.status, 200);
  assert.equal(narrate.body.ok, true);
  assert.equal(host.narrationRequested, 1);

  const jobEnvelope = envelope(api.takeNarrationJob());
  assert.equal(jobEnvelope.ok, true);
  const job = jobEnvelope.data;
  assert.equal(job.eventId, eventId);
  assert.equal(typeof job.systemPrompt, 'string');
  assert.ok(job.systemPrompt.length > 0);
  assert.equal(typeof job.userPrompt, 'string');
  assert.equal(job.maxTokens, 1024);
  assert.equal('apiKey' in job, false);
  assert.equal('endpoint' in job, false);
  assert.equal(envelope(api.takeNarrationJob()).data, null);

  const message = '尚未配置叙事模型：请在设置页填写接口地址、API Key 与模型名';
  assert.equal(envelope(api.failNarration(eventId, message)).ok, true);
  const updated = call(api, 'GET', '/api/timeline').body.events.find((e) => e.id === eventId);
  assert.equal(updated.llmError, message);

  assert.equal(envelope(api.completeNarration(eventId, '中文叙事 ✨ 测试')).data, true);
  const completed = call(api, 'GET', '/api/timeline').body.events.find((e) => e.id === eventId);
  assert.equal(completed.llmText, '中文叙事 ✨ 测试');
  assert.equal(completed.llmError, null);
});
