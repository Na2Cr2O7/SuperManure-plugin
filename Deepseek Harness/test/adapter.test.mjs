import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { DEFAULT_DESCRIPTION, DEFAULT_NAME } from '@supermanure/core';
import { apply } from '../dist/index.js';

async function waitFor(check, timeoutMs = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return check();
}

function createFakeContext() {
  const effects = [];
  const commands = new Map();
  const routes = [];
  const llmCalls = [];
  let truncateNext = 0;
  const promptSections = [];
  const preStepListeners = [];
  const reasoning = {
    'fake-fast': {
      efforts: [{ id: 'off', name: 'Off' }, { id: 'high', name: 'High' }],
      defaultEffort: 'high',
    },
    'fake-reason': {
      efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }],
      defaultEffort: 'high',
    },
  };
  const modelCatalog = {
    default: { provider: 'fake', model: 'fake-fast', reasoningEffort: 'high' },
    routableProviders: ['fake'],
    groups: [{
      id: 'fake',
      name: 'Fake Provider',
      models: [
        { id: 'fake-fast', name: 'Fake Fast', reasoning: reasoning['fake-fast'] },
        { id: 'fake-reason', name: 'Fake Reason', reasoning: reasoning['fake-reason'] },
      ],
    }],
    failures: [],
  };
  const llm = {
    async resolveModelInfo(provider, model) {
      return { provider, id: model, name: model, reasoning: reasoning[model] };
    },
    stream(options) {
      llmCalls.push(options);
      if (truncateNext > 0) {
        truncateNext -= 1;
        return (async function* () {
          yield { type: 'text-delta', index: 0, text: '被截断的测试叙事。' };
          yield { type: 'finish', reason: { kind: 'max-tokens' } };
        })();
      }
      return (async function* () {
        yield { type: 'text-delta', index: 0, text: '测试叙事。' };
        yield { type: 'finish', reason: { kind: 'stop' } };
      })();
    },
  };
  let tool;
  const ctx = {
    effect(callback) {
      const disposer = callback();
      if (typeof disposer === 'function') effects.push(disposer);
      return disposer;
    },
    get(name) {
      if (name === 'profileContext') return { name: 'test-profile', dir: process.env.SUPERMANURE_DATA_DIR };
      if (name === 'llm') return llm;
      if (name === 'agentDefaultModel') {
        return {
          currentSelection: () => ({ provider: 'fake', model: 'fake-fast', reasoningEffort: 'high' }),
        };
      }
      if (name === 'modelController') {
        return { async catalog() { return modelCatalog; } };
      }
      if (name === 'systemPrompt') {
        return {
          section(definition) {
            promptSections.push(definition);
            return () => {
              const index = promptSections.indexOf(definition);
              if (index >= 0) promptSections.splice(index, 1);
            };
          },
        };
      }
      if (name === 'webServer') {
        return {
          register(route) {
            routes.push(route);
            return () => {};
          },
        };
      }
      return undefined;
    },
    on(event, listener) {
      if (event === 'agent/pre-step') {
        preStepListeners.push(listener);
        return () => {
          const index = preStepListeners.indexOf(listener);
          if (index >= 0) preStepListeners.splice(index, 1);
        };
      }
      return () => {};
    },
    tools: {
      register(definition) {
        tool = definition;
        return () => {};
      },
    },
    commands: {
      register(definition) {
        commands.set(definition.name, definition);
        return () => {};
      },
    },
  };
  return {
    ctx,
    commands,
    routes,
    llmCalls,
    setTruncateNext(value) { truncateNext = value; },
    modelCatalog,
    promptSections,
    preStepListeners,
    get tool() { return tool; },
    dispose() {
      while (effects.length > 0) {
        const disposer = effects.pop();
        try { disposer(); } catch { /* ignore test cleanup errors */ }
      }
    },
  };
}

test('DSH adapter registers tools/commands, runs actions, and starts its settings page', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'supermanure-adapter-'));
  const oldDataDir = process.env.SUPERMANURE_DATA_DIR;
  const oldPort = process.env.SUPERMANURE_SETTINGS_PORT;
  process.env.SUPERMANURE_DATA_DIR = dataDir;
  process.env.SUPERMANURE_SETTINGS_PORT = '0';
  const fake = createFakeContext();
  try {
    apply(fake.ctx, {});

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
    assert.equal(fake.routes.length, 1);
    assert.equal(fake.routes[0].path, '/plugins/supermanure/settings');
    assert.equal(fake.routes[0].auth, 'required');

    const status = await fake.tool.execute({ action: 'status' });
    assert.ok(status.includes('时间：'));
    assert.ok(status.includes('厕所：'));

    const eat = await fake.commands.get('supermanure-eat').handler({ rawInput: '白米饭 2' });
    assert.equal(eat.kind, 'success');
    assert.ok(eat.text.includes('2 份'));
    const afterEat = await fake.tool.execute({ action: 'status' });
    assert.ok(afterEat.includes('餐桌待食 2 份'));

    const timeline = await fake.commands.get('supermanure-timeline').handler({ rawInput: '--kind command --no-llm 5' });
    assert.equal(timeline.kind, 'success');
    assert.ok(timeline.text.includes('时间线'));
    assert.ok(timeline.text.includes('指令'));

    const presets = await fake.tool.execute({ action: 'presets' });
    assert.ok(presets.includes('白米饭'));
    assert.ok(presets.includes('开塞露'));

    const settingsResult = await fake.commands.get('supermanure-settings').handler({ rawInput: '' });
    assert.equal(settingsResult.kind, 'success');
    const match = settingsResult.text.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[0-9a-f]+/);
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
    const modelGroup = (boot.adapterSchema || []).find((group) => group.id === 'dsh-narration-model');
    assert.ok(modelGroup, 'DSH narration model group is present');
    const modelField = modelGroup.fields.find((field) => field.id === 'dsh.narrationModel');
    assert.ok(modelField, 'narration model field is present');
    const optionValues = modelField.options.map((option) => option.value);
    assert.equal(optionValues[0], '');
    assert.ok(optionValues.includes(fastValue));
    assert.ok(optionValues.includes(reasonValue));
    assert.equal(boot.adapterValues['dsh.narrationModel'], '');
    assert.equal(boot.adapterValues['dsh.narrationMaxTokens'], 1024);
    assert.equal(
      modelGroup.fields.find((field) => field.id === 'dsh.narrationMaxTokens')?.max,
      32768,
    );
    const roleGuidance = fake.promptSections.find((section) => section.name === 'supermanure:role-guidance');
    assert.ok(roleGuidance, 'role guidance is contributed to the system prompt');
    assert.ok(roleGuidance.text.includes('开始处理用户请求前'));
    assert.ok(roleGuidance.text.includes('结束本次回复前'));

    const preStep = fake.preStepListeners.find((listener) => typeof listener === 'function');
    assert.ok(preStep, 'pre-step listener is registered');
    const userMessage = {
      id: 'test-user-message',
      role: 'user',
      content: [{ type: 'text', text: '帮我看一下现在的状态。' }],
      source: { kind: 'user' },
    };
    const next = async () => ({ kind: 'enter', messages: [userMessage] });
    const injected = await preStep({
      agent: { session: { header: {} } },
      messages: [userMessage],
      turn: 1,
      step: 1,
    }, next);
    assert.equal(injected.kind, 'enter');
    assert.equal(injected.messages.length, 2);
    assert.equal(injected.messages[0].source.kind, 'supermanure');
    assert.ok(injected.messages[0].content[0].text.includes('【超级肥料插件 · 自动注入的角色状态】'));
    assert.ok(injected.messages[0].content[0].text.includes('角色：'));
    assert.ok(injected.messages[0].content[0].text.includes('饱腹度'));
    assert.equal(injected.messages[1], userMessage);
    const laterStep = await preStep({
      agent: { session: { header: {} } },
      messages: [userMessage],
      turn: 1,
      step: 2,
    }, next);
    assert.equal(laterStep.messages.length, 1);
    const subagentStep = await preStep({
      agent: { session: { header: { origin: 'subagent' } } },
      messages: [userMessage],
      turn: 1,
      step: 1,
    }, next);
    assert.equal(subagentStep.messages.length, 1);

    response = await fetch(apiUrl('/api/settings'), {
      method: 'PATCH',
      headers: writeHeaders,
      body: JSON.stringify({ patch: { 'dsh.narrationModel': fastValue } }),
    });
    assert.equal(response.status, 200);
    const selected = await response.json();
    assert.equal(selected.ok, true);
    assert.equal(selected.values['dsh.narrationModel'], fastValue);
    assert.deepEqual(
      JSON.parse(fs.readFileSync(path.join(dataDir, 'narration-model.json'), 'utf8')),
      { provider: 'fake', model: 'fake-fast' },
    );

    response = await fetch(apiUrl('/api/settings'), {
      method: 'PATCH',
      headers: writeHeaders,
      body: JSON.stringify({ patch: { 'dsh.narrationModel': JSON.stringify(['fake', 'missing']) } }),
    });
    assert.equal(response.status, 400);
    const invalidModel = await response.json();
    assert.equal(invalidModel.ok, false);
    assert.ok(invalidModel.errors.some((item) => item.field === 'dsh.narrationModel'));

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
    assert.equal(fake.llmCalls.length, 0, 'no narration call happens automatically');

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
    fake.setTruncateNext(1);
    response = await fetch(apiUrl('/api/action'), {
      method: 'POST',
      headers: writeHeaders,
      body: JSON.stringify({ action: 'narrate', eventId: firstUrination.id }),
    });
    assert.equal(response.status, 200);
    assert.ok(await waitFor(() => fake.llmCalls.length >= 1), 'narration is generated after an explicit request');
    assert.equal(fake.llmCalls[0].provider, 'fake');
    assert.equal(fake.llmCalls[0].model, 'fake-fast');
    assert.equal(fake.llmCalls[0].reasoningEffort, 'off');
    assert.equal(fake.llmCalls[0].maxTokens, 1024);
    assert.equal(
      fake.llmCalls[0].system,
      `SYSTEM ${DEFAULT_NAME} / ${DEFAULT_DESCRIPTION}`,
    );
    assert.ok(fake.llmCalls[0].messages[0].content[0].text.includes('尿失禁'));
    assert.ok(
      await waitFor(() => fake.llmCalls.length >= 2),
      'a max-tokens narration is retried with a larger limit',
    );
    assert.equal(fake.llmCalls[1].provider, 'fake');
    assert.equal(fake.llmCalls[1].model, 'fake-fast');
    assert.equal(fake.llmCalls[1].maxTokens, 2048);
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
    const beforeSecond = fake.llmCalls.length;

    response = await fetch(apiUrl('/api/settings'), {
      method: 'PATCH',
      headers: writeHeaders,
      body: JSON.stringify({ patch: { 'dsh.narrationModel': reasonValue } }),
    });
    assert.equal(response.status, 200);
    response = await fetch(apiUrl('/api/settings'), {
      method: 'PATCH',
      headers: writeHeaders,
      body: JSON.stringify({ patch: { 'dsh.narrationMaxTokens': 1536 } }),
    });
    assert.equal(response.status, 200);
    const changedLimit = await response.json();
    assert.equal(changedLimit.ok, true);
    assert.equal(changedLimit.values['dsh.narrationMaxTokens'], 1536);
    assert.equal(
      fs.readFileSync(path.join(dataDir, 'narration-max-tokens.txt'), 'utf8').trim(),
      '1536',
    );
    response = await fetch(apiUrl('/api/settings'), {
      method: 'PATCH',
      headers: writeHeaders,
      body: JSON.stringify({ patch: { 'dsh.narrationMaxTokens': 0 } }),
    });
    assert.equal(response.status, 400);
    const badLimit = await response.json();
    assert.equal(badLimit.errors[0].field, 'dsh.narrationMaxTokens');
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
    assert.ok(await waitFor(() => fake.llmCalls.length > beforeSecond), 'narration uses the newly selected model');
    const secondCall = fake.llmCalls[beforeSecond];
    assert.equal(secondCall.model, 'fake-reason');
    assert.equal(secondCall.reasoningEffort, 'low');
    assert.equal(secondCall.maxTokens, 1536);

    const routeResponse = {
      status: 0,
      headers: {},
      body: '',
      writeHead(status, headers) {
        this.status = status;
        this.headers = headers;
      },
      end(body) {
        this.body = body ?? '';
      },
    };
    await fake.routes[0].handler({}, routeResponse);
    assert.equal(routeResponse.status, 302);
    assert.ok(String(routeResponse.headers.Location).includes('?token='));

    const unknown = await fake.commands.get('supermanure-eat').handler({ rawInput: '' });
    assert.equal(unknown.kind, 'error');

    const creativeState = await fake.tool.execute({ action: 'creative' });
    assert.ok(creativeState.includes('创造模式'));
    const creativeSet = await fake.tool.execute({
      action: 'creative',
      creative: { type: 'set', values: { saturation: 35 } },
    });
    assert.ok(creativeSet.includes('饱和度=35.0'));
    const creativeAfter = await fake.tool.execute({ action: 'creative' });
    assert.ok(creativeAfter.includes('饱和度：35.0'));

    const savedCustom = await fake.tool.execute({
      action: 'save_custom_consumable',
      custom: {
        displayName: '自动化测试餐',
        nutrition: {
          carbohydrate: 20, protein: 5, fat: 3, vitaminD: 0, hydrogenoxide: 80, fiber: 2,
        },
        defaultSlice: 4,
        autoSelect: true,
      },
    });
    assert.ok(savedCustom.includes('已添加自定义消耗物「自动化测试餐」'));
    const presetList = await fake.tool.execute({ action: 'presets' });
    assert.ok(presetList.includes('[自定义] 自动化测试餐'));
    const disabledCustom = await fake.tool.execute({
      action: 'set_auto_select',
      name: '自动化测试餐',
      enabled: false,
    });
    assert.ok(disabledCustom.includes('已将「自动化测试餐」移出选择范围'));
    const deletedCustom = await fake.tool.execute({
      action: 'delete_custom_consumable',
      name: '自动化测试餐',
    });
    assert.ok(deletedCustom.includes('已删除自定义消耗物「自动化测试餐」'));
  } finally {
    fake.dispose();
    await new Promise((resolve) => setTimeout(resolve, 100));
    fs.rmSync(dataDir, { recursive: true, force: true });
    if (oldDataDir === undefined) delete process.env.SUPERMANURE_DATA_DIR;
    else process.env.SUPERMANURE_DATA_DIR = oldDataDir;
    if (oldPort === undefined) delete process.env.SUPERMANURE_SETTINGS_PORT;
    else process.env.SUPERMANURE_SETTINGS_PORT = oldPort;
  }
});
