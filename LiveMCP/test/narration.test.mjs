import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generateNarration } from '../dist/src/narration.js';

function setupConfig(maxTokens = 64) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lm-narr-'));
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, JSON.stringify({
    apiKey: 'test-key',
    model: 'test-model',
    endpoint: 'https://example.com/v1/chat/completions',
    maxTokens,
  }), 'utf8');
  return { dir, file };
}

const request = {
  eventId: 1,
  bodyId: 'default',
  prompt: 'describe the event',
  system: 'be brief',
  kind: 'defecate',
};

function sseResponse(chunks, finishReason = 'stop') {
  const lines = chunks.map((delta) =>
    `data: ${JSON.stringify({ choices: [{ delta: { content: delta }, finish_reason: null }] })}\n\n`);
  lines.push(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: finishReason }] })}\n\n`);
  lines.push('data: [DONE]\n\n');
  const body = lines.join('');
  return {
    ok: true,
    body: {
      getReader() {
        let done = false;
        return {
          async read() {
            if (done) return { done: true, value: undefined };
            done = true;
            return { done: false, value: new TextEncoder().encode(body) };
          },
          releaseLock() {},
        };
      },
    },
  };
}

function captureFetch(impl) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (...args) => {
    calls.push(args);
    return impl(...args);
  };
  return {
    calls,
    restore() {
      globalThis.fetch = original;
    },
  };
}

test('generateNarration returns joined text on success', async () => {
  const { dir, file } = setupConfig();
  const capture = captureFetch(async () => sseResponse(['Hello ', 'world']));
  try {
    const out = await generateNarration(file, request, new AbortController().signal);
    assert.equal(out.ok, true);
    assert.equal(out.text, 'Hello world');
    const body = JSON.parse(capture.calls[0][1].body);
    assert.equal(body.model, 'test-model');
    assert.equal(body.max_tokens, 64);
    assert.equal(body.messages[0].role, 'system');
  } finally {
    capture.restore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('generateNarration retries with doubled maxTokens on truncation', async () => {
  const { dir, file } = setupConfig(64);
  let call = 0;
  const capture = captureFetch(async () => {
    call += 1;
    if (call === 1) return sseResponse(['truncated'], 'length');
    return sseResponse(['ok'], 'stop');
  });
  try {
    const out = await generateNarration(file, request, new AbortController().signal);
    assert.equal(out.ok, true);
    assert.equal(call, 2);
    assert.equal(JSON.parse(capture.calls[1][1].body).max_tokens, 128);
  } finally {
    capture.restore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('generateNarration fails on empty text', async () => {
  const { dir, file } = setupConfig();
  const capture = captureFetch(async () => sseResponse([]));
  try {
    const out = await generateNarration(file, request, new AbortController().signal);
    assert.equal(out.ok, false);
    assert.match(out.error, /空文本/);
  } finally {
    capture.restore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('generateNarration hot-reloads model from config between calls', async () => {
  const { dir, file } = setupConfig();
  const capture = captureFetch(async () => sseResponse(['ok']));
  try {
    await generateNarration(file, request, new AbortController().signal);
    fs.writeFileSync(file, JSON.stringify({
      apiKey: 'test-key', model: 'changed-model',
      endpoint: 'https://example.com/v1/chat/completions', maxTokens: 64,
    }), 'utf8');
    await generateNarration(file, request, new AbortController().signal);
    assert.equal(JSON.parse(capture.calls[1][1].body).model, 'changed-model');
  } finally {
    capture.restore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
