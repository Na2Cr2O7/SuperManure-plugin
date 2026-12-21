import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  generateNarration,
  loadConfig,
  publicConfig,
  updateConfigFields,
} from '../dist/index.js';

function makeConfig(maxTokens = 64, endpoint = 'http://127.0.0.1:1/v1/chat/completions') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-narration-'));
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, JSON.stringify({
    providers: [{
      id: 'test',
      name: 'Test Provider',
      endpoint,
      apiKey: 'test-key-do-not-leak',
      models: [{ id: 'test-model' }, { id: 'new-model' }],
    }],
    active: { provider: 'test', model: 'test-model' },
    maxTokens,
    serverToken: 'server-secret-do-not-leak',
  }), 'utf8');
  return file;
}

function makeRequest() {
  return { eventId: 1, bodyId: 'default', system: 'sys', prompt: 'prompt', kind: 'text' };
}

async function withUpstream(handler, run) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    return await run(`http://127.0.0.1:${server.address().port}/v1/chat/completions`);
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
}

function sse(res, deltas, finish = 'stop') {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const delta of deltas) {
    res.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`);
  }
  res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: finish }] })}\n\n`);
  res.end('data: [DONE]\n\n');
}

test('SSE chunks split across reads and reasoning deltas are handled', async () => {
  await withUpstream((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    // Break a data line across two writes on purpose.
    res.write('data: {"cho');
    res.write('ices":[{"delta":{"content":"你好","reasoning_content":"思考"}}]}\n\n');
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '世界' } }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
    res.end('data: [DONE]\n\n');
  }, async (endpoint) => {
    const outcome = await generateNarration(makeConfig(64, endpoint), makeRequest(), new AbortController().signal);
    assert.equal(outcome.ok, true);
    assert.equal(outcome.text, '你好世界');
    assert.equal(outcome.error, null);
  });
});

test('length truncation doubles maxTokens on retry', async () => {
  await withUpstream((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk.toString('utf8'); });
    req.on('end', () => {
      const sent = JSON.parse(body).max_tokens;
      if (sent === 64) sse(res, [{ content: '半截' }], 'length');
      else sse(res, [{ content: '完整' }], 'stop');
    });
  }, async (endpoint) => {
    const outcome = await generateNarration(makeConfig(64, endpoint), makeRequest(), new AbortController().signal);
    assert.equal(outcome.ok, true);
    assert.equal(outcome.text, '完整');
  });
});

test('truncation retries stop at three and report an error', async () => {
  let calls = 0;
  await withUpstream((req, res) => {
    calls += 1;
    sse(res, [{ content: '半截' }], 'max_tokens');
  }, async (endpoint) => {
    const outcome = await generateNarration(makeConfig(64, endpoint), makeRequest(), new AbortController().signal);
    assert.equal(outcome.ok, false);
    assert.match(outcome.error, /仍被截断/);
    assert.equal(calls, 4);
  });
});

test('empty answer with reasoning reports the reasoning character count', async () => {
  await withUpstream((req, res) => {
    sse(res, [{ reasoning_content: '思考很久' }], 'stop');
  }, async (endpoint) => {
    const outcome = await generateNarration(makeConfig(64, endpoint), makeRequest(), new AbortController().signal);
    assert.equal(outcome.ok, false);
    assert.match(outcome.error, /模型返回空文本/);
    assert.match(outcome.error, /含推理片段 4 字符/);
  });
});

test('aborted request returns a cancellation error', async () => {
  await withUpstream((req, res) => {
    // Never answer; the client will abort.
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  }, async (endpoint) => {
    const controller = new AbortController();
    const promise = generateNarration(makeConfig(64, endpoint), makeRequest(), controller.signal);
    setTimeout(() => controller.abort(), 20);
    const outcome = await promise;
    assert.equal(outcome.ok, false);
    assert.equal(outcome.error, '模型调用被取消');
  });
});

test('publicConfig strips secrets and config updates preserve them', () => {
  const file = makeConfig();
  const loaded = loadConfig(file);
  assert.equal(loaded.ok, true);
  const safe = JSON.stringify(publicConfig(loaded.config));
  assert.ok(!safe.includes('test-key-do-not-leak'));
  assert.ok(!safe.includes('server-secret-do-not-leak'));
  assert.match(safe, /\*\*\*\*leak/);

  const updated = updateConfigFields(file, { model: 'new-model', maxTokens: 128 });
  assert.equal(updated.ok, true);
  const reread = loadConfig(file);
  assert.equal(reread.ok, true);
  assert.deepEqual(reread.config.active, { provider: 'test', model: 'new-model' });
  assert.equal(reread.config.maxTokens, 128);
  assert.equal(reread.config.providers[0].apiKey, 'test-key-do-not-leak');
  assert.equal(reread.config.serverToken, 'server-secret-do-not-leak');
});
