import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createRuntime,
  createCopilotServer,
  normalizeToChatMessages,
  toCompletionChunk,
  toCompletionResponse,
} from '../dist/index.js';
import {
  makeEnv, SETTINGS_UI_DIR, SILENT, startStub, writeSse, deltaLine, collectSse,
} from './helpers.mjs';

test('normalizeToChatMessages handles string and array content', () => {
  const out = normalizeToChatMessages({
    messages: [
      { role: 'system', content: 'ignored' },
      { role: 'user', content: 'hello' },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'what is this' },
          { type: 'image_url', image_url: { url: 'https://example.com/a.png' } },
        ],
      },
      { role: 'tool', tool_call_id: 'c1', content: 'tool output' },
      { role: 'unknown', content: 'dropped' },
    ],
  });
  assert.equal(out.length, 3);
  assert.equal(out[0].content, 'hello');
  assert.equal(out[1].content[1].image_url.url, 'https://example.com/a.png');
  assert.equal(out[2].tool_call_id, 'c1');
});

test('toCompletionChunk and toCompletionResponse produce OpenAI shapes', () => {
  const chunk = JSON.parse(toCompletionChunk({ type: 'text-delta', text: 'hi' }, 'id-1', 'm1'));
  assert.equal(chunk.id, 'id-1');
  assert.equal(chunk.object, 'chat.completion.chunk');
  assert.equal(chunk.model, 'm1');
  assert.equal(chunk.choices[0].delta.content, 'hi');
  const finish = JSON.parse(toCompletionChunk({ type: 'finish', reason: 'stop' }, 'id-1', 'm1'));
  assert.equal(finish.choices[0].finish_reason, 'stop');
  const response = toCompletionResponse('hello world', 'id-1', 'm1');
  assert.equal(response.object, 'chat.completion');
  assert.equal(response.choices[0].message.content, 'hello world');
});

async function setup(stub) {
  const env = makeEnv('openai-compat', stub.endpoint);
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

test('/v1/chat/completions supports both stream and non-stream modes', async (t) => {
  const stub = await startStub((req, res) => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'test-model' }] }));
      return;
    }
    writeSse(res, [deltaLine({ content: '你好' }), deltaLine({ content: '，世界' })]);
  });
  t.after(() => stub.close());
  const app = await setup(stub);
  t.after(() => app.close());

  const nonStream = await fetch(`${app.base}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
  });
  assert.equal(nonStream.status, 200);
  const json = await nonStream.json();
  assert.equal(json.object, 'chat.completion');
  assert.equal(json.choices[0].message.content, '你好，世界');

  const stream = await fetch(`${app.base}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }], stream: true }),
  });
  assert.equal(stream.status, 200);
  assert.match(stream.headers.get('content-type') ?? '', /text\/event-stream/);
  const text = await stream.text();
  assert.ok(text.includes('data: [DONE]'));
  const chunks = text.split('\n')
    .filter((line) => line.startsWith('data: ') && !line.includes('[DONE]'))
    .map((line) => JSON.parse(line.slice(6)));
  assert.ok(chunks.every((chunk) => chunk.object === 'chat.completion.chunk'));
  assert.equal(chunks.filter((chunk) => chunk.choices[0].delta.content).map((chunk) => chunk.choices[0].delta.content).join(''), '你好，世界');
  assert.ok(chunks.some((chunk) => chunk.choices[0].finish_reason === 'stop'));
});
