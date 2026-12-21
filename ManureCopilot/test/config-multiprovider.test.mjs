import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  loadConfig,
  publicConfig,
  updateConfigFields,
  listModels,
  resolveModel,
} from '../dist/index.js';

function writeConfig(config) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-config-'));
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, JSON.stringify(config, null, 2), 'utf8');
  return file;
}

function baseConfig() {
  return {
    providers: [
      {
        id: 'p1',
        name: 'Provider One',
        endpoint: 'https://one.example.com/v1/chat/completions',
        apiKey: 'secret-one-1111',
        models: ['text-a', { id: 'vision-a', label: 'Vision A', vision: true }],
      },
      {
        id: 'p2',
        name: 'Provider Two',
        endpoint: 'https://two.example.com/v1/chat/completions',
        apiKey: 'secret-two-2222',
        models: [{ id: 'text-a' }, { id: 'text-b' }],
      },
    ],
    active: { provider: 'p1', model: 'text-a' },
    maxTokens: 128,
    serverToken: 'server-token-secret-3333',
  };
}

test('loadConfig normalizes multi-provider config and string/object models', () => {
  const file = writeConfig(baseConfig());
  const loaded = loadConfig(file);
  assert.equal(loaded.ok, true);
  assert.deepEqual(loaded.config.providers[0].models, [
    { id: 'text-a' },
    { id: 'vision-a', label: 'Vision A', vision: true },
  ]);
  assert.deepEqual(loaded.config.active, { provider: 'p1', model: 'text-a' });
  assert.deepEqual(listModels(loaded.config), [
    {
      id: 'p1',
      name: 'Provider One',
      models: [{ id: 'text-a' }, { id: 'vision-a', label: 'Vision A', vision: true }],
    },
    {
      id: 'p2',
      name: 'Provider Two',
      models: [{ id: 'text-a' }, { id: 'text-b' }],
    },
  ]);
});

test('loadConfig rejects malformed multi-provider configs', () => {
  const cases = [
    ['empty providers', { ...baseConfig(), providers: [] }],
    ['duplicate provider id', {
      ...baseConfig(),
      providers: [baseConfig().providers[0], { ...baseConfig().providers[1], id: 'p1' }],
    }],
    ['provider id contains slash', {
      ...baseConfig(),
      providers: [{ ...baseConfig().providers[0], id: 'bad/id' }],
      active: { provider: 'bad/id', model: 'text-a' },
    }],
    ['missing apiKey', {
      ...baseConfig(),
      providers: [{ ...baseConfig().providers[0], apiKey: '' }],
    }],
    ['empty models', {
      ...baseConfig(),
      providers: [{ ...baseConfig().providers[0], models: [] }],
    }],
    ['duplicate model id', {
      ...baseConfig(),
      providers: [{ ...baseConfig().providers[0], models: ['text-a', 'text-a'] }],
    }],
    ['active provider missing', { ...baseConfig(), active: { provider: 'nope', model: 'text-a' } }],
    ['active model not in provider', { ...baseConfig(), active: { provider: 'p1', model: 'text-b' } }],
  ];
  for (const [label, config] of cases) {
    const loaded = loadConfig(writeConfig(config));
    assert.equal(loaded.ok, false, `${label} 应校验失败`);
    assert.equal(typeof loaded.error, 'string');
  }
});

test('publicConfig masks every provider key and never exposes tokens', () => {
  const loaded = loadConfig(writeConfig(baseConfig()));
  assert.equal(loaded.ok, true);
  const publicData = publicConfig(loaded.config);
  const text = JSON.stringify(publicData);
  assert.ok(!text.includes('secret-one-1111'));
  assert.ok(!text.includes('secret-two-2222'));
  assert.ok(!text.includes('server-token-secret-3333'));
  assert.equal(publicData.providers[0].apiKeyMasked, '****1111');
  assert.equal(publicData.providers[1].apiKeyMasked, '****2222');
  assert.deepEqual(publicData.active, { provider: 'p1', model: 'text-a' });
});

test('resolveModel supports active, provider/model, unique bare and rejects ambiguity', () => {
  const loaded = loadConfig(writeConfig(baseConfig()));
  assert.equal(loaded.ok, true);
  const config = loaded.config;

  const active = resolveModel(config);
  assert.equal(active.providerId, 'p1');
  assert.equal(active.model, 'text-a');
  assert.equal(active.endpoint, 'https://one.example.com/v1/chat/completions');
  assert.equal(active.apiKey, 'secret-one-1111');

  const explicit = resolveModel(config, 'p2/text-b');
  assert.equal(explicit.providerId, 'p2');
  assert.equal(explicit.model, 'text-b');
  assert.equal(explicit.apiKey, 'secret-two-2222');

  const unique = resolveModel(config, 'vision-a');
  assert.equal(unique.providerId, 'p1');
  assert.equal(unique.model, 'vision-a');
  assert.equal(unique.vision, true);

  assert.throws(() => resolveModel(config, 'text-a'), /模型名不唯一/);
  assert.throws(() => resolveModel(config, 'p2/vision-a'), /不可用模型/);
  assert.throws(() => resolveModel(config, 'nope'), /不可用模型/);
  assert.throws(() => resolveModel(config, 'nope/text-a'), /提供商不存在/);
});

test('updateConfigFields switches provider/model and preserves all secrets', () => {
  const file = writeConfig(baseConfig());
  const switched = updateConfigFields(file, { provider: 'p2', model: 'text-b', maxTokens: 256 });
  assert.equal(switched.ok, true);
  assert.deepEqual(switched.config.active, { provider: 'p2', model: 'text-b' });
  assert.equal(switched.config.maxTokens, 256);

  const reread = loadConfig(file);
  assert.equal(reread.ok, true);
  assert.deepEqual(reread.config.active, { provider: 'p2', model: 'text-b' });
  assert.equal(reread.config.providers[0].apiKey, 'secret-one-1111');
  assert.equal(reread.config.providers[1].apiKey, 'secret-two-2222');
  assert.equal(reread.config.serverToken, 'server-token-secret-3333');

  const providerOnly = updateConfigFields(file, { provider: 'p1' });
  assert.equal(providerOnly.ok, true);
  assert.deepEqual(providerOnly.config.active, { provider: 'p1', model: 'text-a' });

  const bad = updateConfigFields(file, { provider: 'p1', model: 'text-b' });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /不在提供商 p1 的 models 中/);
});
