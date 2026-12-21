import assert from 'node:assert/strict';
import { test } from 'node:test';
import { World, createPreset } from '@supermanure/core';
import {
  WorldSettingsBackend,
  createSettingsServer,
} from '../src/index.js';

test('settings server bootstraps, authenticates, mutates, and closes', async () => {
  const world = new World({ rng: { random: () => 0.5 } });
  const body = world.ensureBody('default', 'N', '');
  const firstEvent = body.recordEvent('text', '时间线测试事件 A');
  firstEvent.llmPrompt = '测试提示词';
  firstEvent.llmText = '生成的文本';
  const secondEvent = body.recordEvent('eat', '时间线测试事件 B');
  secondEvent.llmPrompt = '等待生成';
  let saved = 0;
  let paused = false;
  const backend = new WorldSettingsBackend(world, {
    hooks: {
      title: 'Test settings',
      isPaused: () => paused,
      pause: () => { paused = true; },
      resume: () => { paused = false; },
      reset: () => {
        world.reset();
        world.ensureBody('default', 'N', '');
      },
      save: () => { saved += 1; },
      adapterInfo: () => ({ runtime: 'test', version: '0.1.0' }),
      onSettingsApplied: () => { saved += 1; },
    },
  });
  const token = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  const server = await createSettingsServer({
    backend,
    token,
    port: 0,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
  });
  try {
    const auth = { Authorization: `Bearer ${token}` };
    let response = await fetch(`${server.url}api/bootstrap`);
    assert.equal(response.status, 401);

    response = await fetch(`${server.url}api/bootstrap`, { headers: auth });
    assert.equal(response.status, 200);
    const bootstrap = await response.json() as any;
    assert.equal(bootstrap.schema.length, 5);
    assert.equal(bootstrap.values['world.tps'], 20);
    assert.equal(bootstrap.values['world.autoEatEnabled'], true);
    assert.equal(bootstrap.status.body.name, 'N');
    assert.equal(bootstrap.presets.length, 27);
    assert.ok(Array.isArray(bootstrap.timelineKinds));
    assert.ok(bootstrap.timelineKinds.some((item: any) => item.value === 'text' && item.label === '文本'));

    response = await fetch(server.linkUrl, { redirect: 'manual' });
    assert.equal(response.status, 302);
    const setCookie = response.headers.get('set-cookie');
    assert.ok(setCookie);
    const cookie = setCookie.split(';')[0]!;

    response = await fetch(server.url, { headers: { cookie } });
    assert.equal(response.status, 200);
    const page = await response.text();
    assert.ok(page.includes('超级肥料插件'));
    assert.ok(page.includes('时间线'));
    assert.ok(page.includes('custom-food-save'));
    assert.ok(page.includes('auto-eat-enabled'));
    assert.ok(page.includes('/7.css'));

    response = await fetch(`${server.url}7.css`, { headers: { cookie } });
    assert.equal(response.status, 200);
    assert.ok((response.headers.get('content-type') || '').includes('text/css'));
    assert.ok((await response.text()).includes('.window'));

    response = await fetch(`${server.url}api/timeline`, { headers: auth });
    assert.equal(response.status, 200);
    let timeline = await response.json() as any;
    assert.equal(timeline.total, 2);
    assert.equal(timeline.events.length, 2);
    assert.equal(timeline.events[0].kind, 'text');
    assert.equal(timeline.events[0].label, '文本');
    assert.equal(timeline.events[0].llmText, '生成的文本');
    assert.equal(timeline.events[1].kind, 'eat');
    assert.equal(timeline.events[1].llmPending, true);
    assert.equal(typeof timeline.events[0].timestamp, 'string');
    assert.equal(timeline.kindLabels.text, '文本');

    response = await fetch(`${server.url}api/timeline?limit=1&offset=1`, { headers: auth });
    timeline = await response.json() as any;
    assert.equal(timeline.events.length, 1);
    assert.equal(timeline.events[0].kind, 'text');

    response = await fetch(`${server.url}api/timeline?kind=eat&includeLLM=0`, { headers: auth });
    timeline = await response.json() as any;
    assert.equal(timeline.events.length, 1);
    assert.equal(timeline.events[0].kind, 'eat');
    assert.equal(timeline.events[0].llmPrompt, null);
    assert.equal(timeline.events[0].llmText, null);
    assert.equal(timeline.events[0].llmPending, true);

    response = await fetch(`${server.url}api/timeline?kind=not-a-kind`, { headers: auth });
    timeline = await response.json() as any;
    assert.equal(timeline.events.length, 0);
    assert.equal(timeline.filteredTotal, 0);

    response = await fetch(`${server.url}api/timeline`);
    assert.equal(response.status, 401);

    response = await fetch(`${server.url}api/settings`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Supermanure-Request': '1',
        cookie,
      },
      body: JSON.stringify({ patch: { 'world.Duplication': 3, 'world.tps': 40 } }),
    });
    assert.equal(response.status, 200);
    const patched = await response.json() as any;
    assert.equal(patched.ok, true);
    assert.equal(world.settings.Duplication, 3);
    assert.equal(world.settings.tps, 40);
    assert.ok(saved > 0);

    response = await fetch(`${server.url}api/settings`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Supermanure-Request': '1',
        cookie,
      },
      body: JSON.stringify({ patch: { 'world.tps': 0 } }),
    });
    assert.equal(response.status, 400);
    const invalid = await response.json() as any;
    assert.equal(invalid.ok, false);
    assert.equal(invalid.errors[0].field, 'world.tps');
    assert.equal(world.settings.tps, 40);

    response = await fetch(`${server.url}api/action`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Supermanure-Request': '1',
        cookie,
      },
      body: JSON.stringify({ action: 'eat', preset: '白米饭', count: 2 }),
    });
    assert.equal(response.status, 200);
    assert.equal(body.diningTable.length, 2);

    response = await fetch(`${server.url}api/timeline?kind=command`, { headers: auth });
    assert.equal(response.status, 200);
    timeline = await response.json() as any;
    assert.ok(timeline.events.length >= 1);
    assert.ok(timeline.events.every((event: any) => event.kind === 'command'));

    response = await fetch(`${server.url}api/action`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Supermanure-Request': '1',
        cookie,
      },
      body: JSON.stringify({
        action: 'creative',
        type: 'set',
        values: { saturation: 42, bladderCapacity: 700, protein: 77.5, fiber: 18 },
      }),
    });
    assert.equal(response.status, 200);
    const creative = await response.json() as any;
    assert.equal(creative.ok, true);
    assert.equal(world.getBody('default').saturation, 42);
    assert.equal(world.getBody('default').UrinaryBladderReflact, 700);
    assert.equal(world.getBody('default').nutrition.protein, 77.5);
    assert.equal(world.getBody('default').nutrition.fiber, 18);
    assert.equal(creative.status.body.saturation, 42);
    assert.equal(creative.status.body.nutrition.protein, 77.5);
    assert.ok(Array.isArray(creative.status.body.diningTable));
    assert.ok(Array.isArray(creative.status.body.largeIntestine));

    response = await fetch(`${server.url}api/action`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Supermanure-Request': '1',
        cookie,
      },
      body: JSON.stringify({
        action: 'save_custom_consumable',
        custom: {
          displayName: '网页测试食物',
          nutrition: {
            carbohydrate: 20, protein: 5, fat: 3, vitaminD: 0, hydrogenoxide: 80, fiber: 2,
          },
          defaultSlice: 4,
          autoSelect: true,
        },
      }),
    });
    assert.equal(response.status, 200);
    const savedCustom = await response.json() as any;
    assert.equal(savedCustom.ok, true);
    assert.equal(savedCustom.data.presets.length, 28);
    assert.equal(savedCustom.data.presets.find((item: any) => item.name === '网页测试食物')?.source, 'custom');
    assert.equal(savedCustom.data.presets.find((item: any) => item.name === '网页测试食物')?.autoSelect, true);

    response = await fetch(`${server.url}api/action`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Supermanure-Request': '1',
        cookie,
      },
      body: JSON.stringify({ action: 'set_auto_select', name: '网页测试食物', enabled: false }),
    });
    assert.equal(response.status, 200);
    const switched = await response.json() as any;
    assert.equal(switched.ok, true);
    assert.equal(switched.data.presets.find((item: any) => item.name === '网页测试食物')?.autoSelect, false);

    response = await fetch(`${server.url}api/action`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Supermanure-Request': '1',
        cookie,
      },
      body: JSON.stringify({ action: 'delete_custom_consumable', name: '网页测试食物' }),
    });
    assert.equal(response.status, 200);
    const deletedCustom = await response.json() as any;
    assert.equal(deletedCustom.ok, true);
    assert.equal(deletedCustom.data.presets.length, 27);

    response = await fetch(`${server.url}api/action`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Supermanure-Request': '1',
        cookie,
      },
      body: JSON.stringify({ action: 'pause' }),
    });
    assert.equal(response.status, 200);
    assert.equal(paused, true);

    response = await fetch(`${server.url}api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({ patch: { 'world.target': 1 } }),
    });
    assert.equal(response.status, 400);

    response = await fetch(`${server.url}api/action`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Supermanure-Request': '1',
        cookie,
      },
      body: JSON.stringify({ action: 'reset' }),
    });
    assert.equal(response.status, 200);
    assert.equal(world.getBody('default').diningTable.length, 0);
    assert.ok(saved > 0);

    response = await fetch(`${server.url}api/timeline`, { headers: auth });
    timeline = await response.json() as any;
    assert.equal(timeline.total, 0);

    response = await fetch(`${server.url}missing`, { headers: { cookie } });
    assert.equal(response.status, 404);
  } finally {
    await server.close();
  }
});

test('WorldSettingsBackend rejects unknown actions without touching state', async () => {
  const world = new World();
  const body = world.ensureBody('default', 'N', '');
  const backend = new WorldSettingsBackend(world);
  body.addConsumablesToDiningTable(createPreset('白米饭', 1, world.settings)[0]!);
  const result = await backend.action('not-an-action', {});
  assert.equal(result.ok, false);
  assert.equal(body.diningTable.length, 1);
});
