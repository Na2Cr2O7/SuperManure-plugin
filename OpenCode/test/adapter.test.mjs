import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { DEFAULT_DESCRIPTION, DEFAULT_NAME } from '@supermanure/core';
import plugin, { apply } from '../dist/index.js';

async function waitFor(check, timeoutMs = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return check();
}

function createFakeContext(projectDir) {
  const tools = new Map();
  const commands = new Map();
  const synthetic = [];
  const generateCalls = [];
  const models = [
    {
      id: 'fake-fast',
      modelID: 'fake-fast',
      providerID: 'fake',
      name: 'Fake Fast',
      type: 'chat',
      enabled: true,
      variants: [{ id: 'none' }, { id: 'high' }],
    },
    {
      id: 'fake-reason',
      modelID: 'fake-reason',
      providerID: 'fake',
      name: 'Fake Reason',
      type: 'chat',
      enabled: true,
      variants: [{ id: 'low' }, { id: 'high' }],
    },
  ];
  const ctx = {
    location: {
      directory: projectDir,
      project: { id: 'fake-project', directory: projectDir, canonical: projectDir },
    },
    options: {},
    tool: {
      async transform(callback) {
        const editor = {
          add(definition) {
            tools.set(definition.name, definition);
          },
        };
        await callback(editor);
        return { dispose: async () => {} };
      },
    },
    command: {
      async transform(callback) {
        const editor = {
          add(definition) {
            commands.set(definition.name, definition);
          },
        };
        await callback(editor);
        return { dispose: async () => {} };
      },
    },
    session: {
      async synthetic(input) {
        synthetic.push(input);
        return {};
      },
    },
    model: {
      async list() {
        return { location: { directory: projectDir }, data: models };
      },
      async default() {
        return { location: { directory: projectDir }, data: models[0] };
      },
    },
    experimental: {
      generate: {
        async text(input, options) {
          generateCalls.push({ input, options });
          return { text: '测试叙事。' };
        },
      },
    },
  };
  return {
    ctx,
    tools,
    commands,
    synthetic,
    generateCalls,
    get tool() {
      return tools.get('supermanure');
    },
  };
}

test('OpenCode adapter registers tools/commands, runs operations, and starts its settings page', async () => {
  assert.equal(plugin.id, 'supermanure');
  assert.equal(typeof plugin.setup, 'function');

  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'supermanure-opencode-project-'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'supermanure-opencode-data-'));
  const oldDataDir = process.env.SUPERMANURE_DATA_DIR;
  const oldPort = process.env.SUPERMANURE_SETTINGS_PORT;
  process.env.SUPERMANURE_DATA_DIR = dataDir;
  process.env.SUPERMANURE_SETTINGS_PORT = '0';
  const fake = createFakeContext(projectDir);
  let cleanup;
  try {
    cleanup = await apply(fake.ctx, {});

    assert.ok(fake.tool, 'tool registered');
    assert.equal(fake.tool.name, 'supermanure');
    for (const name of [
      'supermanure',
      'supermanure-status',
      'supermanure-timeline',
      'supermanure-presets',
      'supermanure-flush',
      'supermanure-eat',
      'supermanure-settings',
    ]) {
      assert.ok(fake.commands.has(name), `command ${name} registered`);
    }

    const status = await fake.tool.execute({ action: 'status' }, {});
    assert.ok(status.content.includes('时间：'));
    assert.ok(status.content.includes('厕所：'));

    await fake.commands.get('supermanure-eat').execute({
      sessionID: 'ses_test',
      prompt: { text: '白米饭 2' },
      delivery: 'steer',
    });
    const eatResult = fake.synthetic.at(-1);
    assert.equal(eatResult.metadata.ok, true);
    assert.ok(eatResult.text.includes('2 份'));
    assert.equal(eatResult.resume, false);
    const afterEat = await fake.tool.execute({ action: 'status' }, {});
    assert.ok(afterEat.content.includes('餐桌待食 2 份'));

    await fake.commands.get('supermanure-timeline').execute({
      sessionID: 'ses_test',
      prompt: { text: '--kind command --no-llm 5' },
      delivery: 'steer',
    });
    const timelineText = fake.synthetic.at(-1).text;
    assert.ok(timelineText.includes('时间线'));
    assert.ok(timelineText.includes('指令'));

    const presets = await fake.tool.execute({ action: 'presets' }, {});
    assert.ok(presets.content.includes('白米饭'));
    assert.ok(presets.content.includes('开塞露'));

    await fake.commands.get('supermanure-settings').execute({
      sessionID: 'ses_test',
      prompt: { text: '' },
      delivery: 'steer',
    });
    const settingsText = fake.synthetic.at(-1).text;
    const match = settingsText.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[0-9a-f]+/);
    assert.ok(match, 'settings link contains a tokenized localhost URL');
    const link = new URL(match[0]);
    const page = await fetch(link, { redirect: 'manual' });
    assert.equal(page.status, 302);
    assert.ok(page.headers.get('set-cookie')?.startsWith('supermanure_settings_token='));
    assert.ok(fs.existsSync(path.join(dataDir, 'world.json')));

    const cookie = (page.headers.get('set-cookie') || '').split(';')[0];
    assert.ok(cookie.startsWith('supermanure_settings_token='));
    assert.ok(link.searchParams.get('token'));
    const apiUrl = (suffix) => new URL(suffix, link).href;
    const getHeaders = { cookie };
    const writeHeaders = {
      cookie,
      'Content-Type': 'application/json',
      'X-Supermanure-Request': '1',
    };
    const fastValue = JSON.stringify(['fake', 'fake-fast']);
    const reasonValue = JSON.stringify(['fake', 'fake-reason']);

    let response = await fetch(apiUrl('/api/bootstrap'), { headers: getHeaders });
    assert.equal(response.status, 200);
    const boot = await response.json();
    assert.equal(boot.info.adapter.runtime, 'OpenCode');
    const modelGroup = (boot.adapterSchema || []).find((group) => group.id === 'opencode-narration-model');
    assert.ok(modelGroup, 'OpenCode narration model group is present');
    const modelField = modelGroup.fields.find((field) => field.id === 'opencode.narrationModel');
    assert.ok(modelField, 'narration model field is present');
    const optionValues = modelField.options.map((option) => option.value);
    assert.equal(optionValues[0], '');
    assert.ok(optionValues.includes(fastValue));
    assert.ok(optionValues.includes(reasonValue));
    assert.ok(modelField.options[0].label.includes('Fake Fast'));
    assert.equal(boot.adapterValues['opencode.narrationModel'], '');

    response = await fetch(apiUrl('/api/settings'), {
      method: 'PATCH',
      headers: writeHeaders,
      body: JSON.stringify({ patch: { 'opencode.narrationModel': fastValue } }),
    });
    assert.equal(response.status, 200);
    const selected = await response.json();
    assert.equal(selected.ok, true);
    assert.equal(selected.values['opencode.narrationModel'], fastValue);
    assert.deepEqual(
      JSON.parse(fs.readFileSync(path.join(dataDir, 'narration-model.json'), 'utf8')),
      { provider: 'fake', model: 'fake-fast' },
    );

    response = await fetch(apiUrl('/api/settings'), {
      method: 'PATCH',
      headers: writeHeaders,
      body: JSON.stringify({ patch: { 'opencode.narrationModel': JSON.stringify(['fake', 'missing']) } }),
    });
    assert.equal(response.status, 400);
    const invalidModel = await response.json();
    assert.equal(invalidModel.ok, false);
    assert.ok(invalidModel.errors.some((item) => item.field === 'opencode.narrationModel'));

    // Lazy narration: recording an event alone never calls the model.
    const customSystem = 'SYSTEM {{name}} / {{description}}';
    response = await fetch(apiUrl('/api/settings'), {
      method: 'PATCH',
      headers: writeHeaders,
      body: JSON.stringify({
        patch: { 'world.narrationSystemPrompt': customSystem, 'body.IncontinenceUrinary': 1 },
      }),
    });
    assert.equal(response.status, 200);
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(fake.generateCalls.length, 0, 'no narration call happens automatically');

    const findUrinationEvent = async () => {
      for (let attempt = 0; attempt < 60; attempt += 1) {
        const timelineResponse = await fetch(
          apiUrl('/api/timeline?kind=incontinence&limit=20&includeLLM=0'),
          { headers: getHeaders },
        );
        const timeline = await timelineResponse.json();
        const event = timeline.events.find((item) => item.data && typeof item.data.volume === 'number');
        if (event) return event;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return null;
    };
    const firstUrination = await findUrinationEvent();
    assert.ok(firstUrination, 'urinary incontinence event was recorded');
    response = await fetch(apiUrl('/api/action'), {
      method: 'POST',
      headers: writeHeaders,
      body: JSON.stringify({ action: 'narrate', eventId: firstUrination.id }),
    });
    assert.equal(response.status, 200);
    assert.ok(await waitFor(() => fake.generateCalls.length >= 1), 'narration is generated after an explicit request');
    const firstCall = fake.generateCalls[0];
    assert.equal(firstCall.input.model.providerID, 'fake');
    assert.equal(firstCall.input.model.id, 'fake-fast');
    assert.equal(firstCall.input.model.variant, 'none');
    assert.ok(firstCall.input.prompt.includes(`SYSTEM ${DEFAULT_NAME} / ${DEFAULT_DESCRIPTION}`));
    assert.ok(firstCall.input.prompt.includes('尿失禁'));
    assert.ok(firstCall.options.signal instanceof AbortSignal);
    let narrationCompleted = false;
    for (let attempt = 0; attempt < 40 && !narrationCompleted; attempt += 1) {
      const timelineResponse = await fetch(
        apiUrl('/api/timeline?kind=incontinence&limit=20'),
        { headers: getHeaders },
      );
      const timeline = await timelineResponse.json();
      const event = timeline.events.find((item) => item.id === firstUrination.id);
      if (event && event.llmText === '测试叙事。') narrationCompleted = true;
      else await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.ok(narrationCompleted, 'narration completed for the requested event');

    response = await fetch(apiUrl('/api/action'), {
      method: 'POST',
      headers: writeHeaders,
      body: JSON.stringify({ action: 'reset' }),
    });
    assert.equal(response.status, 200);
    const beforeSecond = fake.generateCalls.length;

    response = await fetch(apiUrl('/api/settings'), {
      method: 'PATCH',
      headers: writeHeaders,
      body: JSON.stringify({ patch: { 'opencode.narrationModel': reasonValue } }),
    });
    assert.equal(response.status, 200);
    response = await fetch(apiUrl('/api/settings'), {
      method: 'PATCH',
      headers: writeHeaders,
      body: JSON.stringify({ patch: { 'body.IncontinenceUrinary': 1 } }),
    });
    assert.equal(response.status, 200);
    const secondUrination = await findUrinationEvent();
    assert.ok(secondUrination, 'second urinary incontinence event was recorded');
    response = await fetch(apiUrl('/api/action'), {
      method: 'POST',
      headers: writeHeaders,
      body: JSON.stringify({ action: 'narrate', eventId: secondUrination.id }),
    });
    assert.equal(response.status, 200);
    assert.ok(await waitFor(() => fake.generateCalls.length > beforeSecond), 'narration uses the newly selected model');
    const secondCall = fake.generateCalls[beforeSecond];
    assert.equal(secondCall.input.model.id, 'fake-reason');
    assert.equal(secondCall.input.model.variant, 'low');

    await fake.commands.get('supermanure-eat').execute({
      sessionID: 'ses_test',
      prompt: { text: '' },
      delivery: 'steer',
    });
    const unknown = fake.synthetic.at(-1);
    assert.equal(unknown.metadata.ok, false);
    assert.equal(unknown.description, undefined);
    assert.ok(unknown.text.includes('失败'));
    assert.ok(unknown.text.includes('用法'));

    const creativeState = await fake.tool.execute({ action: 'creative' }, {});
    assert.ok(creativeState.content.includes('创造模式'));
    const creativeSet = await fake.tool.execute({
      action: 'creative',
      creative: { type: 'set', values: { saturation: 35 } },
    }, {});
    assert.ok(creativeSet.content.includes('饱和度=35.0'));
    const creativeAfter = await fake.tool.execute({ action: 'creative' }, {});
    assert.ok(creativeAfter.content.includes('饱和度：35.0'));
  } finally {
    if (cleanup) cleanup();
    await new Promise((resolve) => setTimeout(resolve, 100));
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(projectDir, { recursive: true, force: true });
    if (oldDataDir === undefined) delete process.env.SUPERMANURE_DATA_DIR;
    else process.env.SUPERMANURE_DATA_DIR = oldDataDir;
    if (oldPort === undefined) delete process.env.SUPERMANURE_SETTINGS_PORT;
    else process.env.SUPERMANURE_SETTINGS_PORT = oldPort;
  }
});
