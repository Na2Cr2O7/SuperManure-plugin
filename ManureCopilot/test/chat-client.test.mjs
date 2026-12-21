import test from 'node:test';
import assert from 'node:assert/strict';
import { streamChat } from '../dist/index.js';
import { makeEnv, startStub, deltaLine, toolCallLine, readBody, writeSse } from './helpers.mjs';

function messages() {
  return [{ role: 'user', content: '你好' }];
}

test('streamChat folds split SSE text chunks', async (t) => {
  const stub = await startStub((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write('data: {"choices":[{"delta":{"content":"你"}}]}\n\n');
    res.write('data: {"choices":[{"delta":{"cont');
    res.write('ent":"好"}}]}\n\n');
    res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
    res.end('data: [DONE]\n\n');
  });
  t.after(() => stub.close());
  const env = makeEnv('chat-text', stub.endpoint);
  const events = [];
  for await (const event of streamChat({ configFile: env.configFile, messages: messages() })) {
    events.push(event);
  }
  assert.equal(events.filter((e) => e.type === 'text-delta').map((e) => e.text).join(''), '你好');
  assert.equal(events.at(-1).type, 'finish');
  assert.equal(events.at(-1).reason, 'stop');
});

test('streamChat accumulates tool call arguments by index', async (t) => {
  const stub = await startStub((req, res) => {
    writeSse(res, [
      toolCallLine(0, { id: 'call_a', name: 'supermanure', arguments: '{"act' }),
      toolCallLine(1, { id: 'call_b', name: 'supermanure', arguments: '{"action":"status"}' }),
      toolCallLine(0, { arguments: 'ion":"eat"}' }),
    ], 'tool_calls');
  });
  t.after(() => stub.close());
  const env = makeEnv('chat-tools', stub.endpoint);
  const events = [];
  for await (const event of streamChat({ configFile: env.configFile, messages: messages() })) {
    events.push(event);
  }
  const accumulated = new Map();
  for (const event of events) {
    if (event.type === 'tool-call') {
      const item = accumulated.get(event.id) ?? { name: '', args: '' };
      if (event.name) item.name = event.name;
      item.args += event.argumentsDelta;
      accumulated.set(event.id, item);
    }
  }
  assert.deepEqual(accumulated.get('call_a'), { name: 'supermanure', args: '{"action":"eat"}' });
  assert.deepEqual(accumulated.get('call_b'), { name: 'supermanure', args: '{"action":"status"}' });
  assert.deepEqual(
    events.filter((e) => e.type === 'tool-call-done').map((e) => e.id).sort(),
    ['call_a', 'call_b'],
  );
});

test('streamChat sends tools and forwards HTTP errors', async (t) => {
  const stub = await startStub((req, res) => {
    res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end('upstream broken');
  });
  t.after(() => stub.close());
  const env = makeEnv('chat-error', stub.endpoint);
  await assert.rejects(
    async () => {
      for await (const _event of streamChat({ configFile: env.configFile, messages: messages() })) {
        // exhaust stream
      }
    },
    /HTTP 500/,
  );
});

test('streamChat includes tools and selected model in the upstream request', async (t) => {
  let seen;
  const stub = await startStub(async (req, res) => {
    seen = await readBody(req);
    writeSse(res, [deltaLine({ content: 'ok' })]);
  });
  t.after(() => stub.close());
  const env = makeEnv('chat-req', stub.endpoint, {
    providers: [{
      id: 'test',
      name: 'Test Provider',
      endpoint: stub.endpoint,
      apiKey: 'secret-should-not-leak-1234',
      models: [{ id: 'test-model' }, { id: 'override-model' }],
    }],
  });
  const events = [];
  for await (const event of streamChat({
    configFile: env.configFile,
    messages: messages(),
    model: 'override-model',
    tools: [{ type: 'function', function: { name: 'supermanure', description: 'd', parameters: {} } }],
  })) {
    events.push(event);
  }
  assert.equal(seen.model, 'override-model');
  assert.equal(seen.tools[0].function.name, 'supermanure');
  assert.equal(seen.stream, true);
  assert.equal(events.filter((e) => e.type === 'text-delta').map((e) => e.text).join(''), 'ok');
});

test('streamChat resolves provider/model and uses that provider key', async (t) => {
  let seen;
  let seenAuth;
  const stub = await startStub(async (req, res) => {
    seen = await readBody(req);
    seenAuth = req.headers.authorization;
    writeSse(res, [deltaLine({ content: 'ok' })]);
  });
  t.after(() => stub.close());
  const env = makeEnv('chat-provider', 'http://127.0.0.1:1/v1/chat/completions', {
    providers: [
      {
        id: 'first',
        name: 'First',
        endpoint: 'http://127.0.0.1:1/v1/chat/completions',
        apiKey: 'first-key',
        models: [{ id: 'test-model' }],
      },
      {
        id: 'second',
        name: 'Second',
        endpoint: stub.endpoint,
        apiKey: 'second-key',
        models: [{ id: 'second-model' }],
      },
    ],
    active: { provider: 'first', model: 'test-model' },
  });
  for await (const _event of streamChat({
    configFile: env.configFile,
    messages: messages(),
    model: 'second/second-model',
  })) {
    // exhaust stream
  }
  assert.equal(seen.model, 'second-model');
  assert.equal(seenAuth, 'Bearer second-key');
});
