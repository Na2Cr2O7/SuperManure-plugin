import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createRuntime,
  runAgent,
  ROLE_STATE_GUIDANCE,
  SUPERMANURE_TOOL,
} from '../dist/index.js';
import {
  makeEnv,
  SETTINGS_UI_DIR,
  SILENT,
  startStub,
  readBody,
  writeSse,
  deltaLine,
  toolCallLine,
} from './helpers.mjs';

function makeRuntime(env) {
  return createRuntime({
    dataDir: env.dataDir,
    configFile: env.configFile,
    settingsPort: 0,
    host: '127.0.0.1',
    settingsUiDir: SETTINGS_UI_DIR,
    logger: SILENT,
  });
}

test('runAgent injects role state, executes domain tool and feeds result back', async (t) => {
  const calls = [];
  const stub = await startStub(async (req, res) => {
    const body = await readBody(req);
    calls.push(body);
    if (calls.length === 1) {
      writeSse(res, [
        toolCallLine(0, {
          id: 'call_1',
          name: 'supermanure',
          arguments: '{"action":"eat","preset":"白米饭","count":1}',
        }),
      ], 'tool_calls');
    } else {
      writeSse(res, [deltaLine({ content: '已经吃了白米饭' })]);
    }
  });
  t.after(() => stub.close());
  const env = makeEnv('agent-tool', stub.endpoint);
  const runtime = makeRuntime(env);
  t.after(() => runtime.stop());
  const before = JSON.stringify(runtime.world.toJSON());

  const events = [];
  for await (const event of runAgent({
    configFile: env.configFile,
    runtime,
    messages: [{ role: 'user', content: '吃一份白米饭' }],
  })) {
    events.push(event);
  }
  assert.equal(calls.length, 2);
  assert.ok(calls[0].messages[0].content.includes(ROLE_STATE_GUIDANCE));
  assert.ok(calls[0].messages[0].content.includes('角色状态'));
  assert.equal(calls[0].tools[0].function.name, SUPERMANURE_TOOL.function.name);
  assert.equal(calls[0].tools[0].function.parameters.properties.action.enum.length, 17);
  assert.equal(calls[1].messages[1].role, 'user');
  assert.equal(calls[1].messages[2].role, 'assistant');
  assert.equal(calls[1].messages[2].tool_calls[0].id, 'call_1');
  assert.equal(calls[1].messages[2].tool_calls[0].type, 'function');
  assert.equal(calls[1].messages[3].role, 'tool');
  assert.equal(calls[1].messages[3].tool_call_id, 'call_1');
  assert.ok(events.some((event) => event.type === 'tool-result' && event.ok === true));
  assert.equal(events.filter((event) => event.type === 'text-delta').map((event) => event.text).join(''), '已经吃了白米饭');
  assert.notEqual(JSON.stringify(runtime.world.toJSON()), before, '工具执行应改变 world');
});

test('runAgent stops after 8 tool rounds', async (t) => {
  let calls = 0;
  const stub = await startStub(async (req, res) => {
    calls += 1;
    await readBody(req);
    writeSse(res, [
      toolCallLine(0, {
        id: `c${calls}`,
        name: 'supermanure',
        // Vary arguments so duplicate-call suppression does not end the run early.
        arguments: JSON.stringify({ action: 'status', kind: `round-${calls}` }),
      }),
    ], 'tool_calls');
  });
  t.after(() => stub.close());
  const env = makeEnv('agent-rounds', stub.endpoint);
  const runtime = makeRuntime(env);
  t.after(() => runtime.stop());

  const events = [];
  for await (const event of runAgent({
    configFile: env.configFile,
    runtime,
    messages: [{ role: 'user', content: '循环' }],
  })) {
    events.push(event);
  }
  assert.equal(calls, 8);
  assert.equal(events.at(-1).reason, 'max_rounds');
});

test('runAgent breaks out when the model repeats an already-executed tool call', async (t) => {
  let calls = 0;
  const stub = await startStub(async (req, res) => {
    calls += 1;
    await readBody(req);
    writeSse(res, [
      toolCallLine(0, { id: `c${calls}`, name: 'supermanure', arguments: '{"action":"status"}' }),
    ], 'tool_calls');
  });
  t.after(() => stub.close());
  const env = makeEnv('agent-loop-break', stub.endpoint);
  const runtime = makeRuntime(env);
  t.after(() => runtime.stop());

  const events = [];
  for await (const event of runAgent({
    configFile: env.configFile,
    runtime,
    messages: [{ role: 'user', content: '循环' }],
  })) {
    events.push(event);
  }
  assert.equal(calls, 2);
  assert.equal(events.filter((event) => event.type === 'tool-result').length, 1);
  assert.ok(events.some((event) => event.type === 'text-delta' && event.text.includes('已完成操作')));
  assert.equal(events.at(-1).reason, 'stop');
});

test('runAgent with allowTools=false sends no tools and does not execute them', async (t) => {
  const calls = [];
  const stub = await startStub(async (req, res) => {
    calls.push(await readBody(req));
    writeSse(res, [
      toolCallLine(0, { id: 'c1', name: 'supermanure', arguments: '{"action":"eat","preset":"白米饭"}' }),
    ], 'tool_calls');
  });
  t.after(() => stub.close());
  const env = makeEnv('agent-readonly', stub.endpoint);
  const runtime = makeRuntime(env);
  t.after(() => runtime.stop());
  const before = JSON.stringify(runtime.world.toJSON());

  const events = [];
  for await (const event of runAgent({
    configFile: env.configFile,
    runtime,
    allowTools: false,
    messages: [{ role: 'user', content: '吃白米饭' }],
  })) {
    events.push(event);
  }
  assert.equal(calls.length, 1);
  assert.equal(calls[0].tools, undefined);
  assert.ok(!events.some((event) => event.type === 'tool-result'));
  assert.equal(JSON.stringify(runtime.world.toJSON()), before);
});
