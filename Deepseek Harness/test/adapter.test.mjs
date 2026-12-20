import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { apply } from '../dist/index.js';

function createFakeContext() {
  const effects = [];
  const commands = new Map();
  const routes = [];
  let tool;
  const ctx = {
    effect(callback) {
      const disposer = callback();
      if (typeof disposer === 'function') effects.push(disposer);
      return disposer;
    },
    get(name) {
      if (name === 'profileContext') return { name: 'test-profile', dir: process.env.SUPERMANURE_DATA_DIR };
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
