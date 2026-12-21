import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  loadConfig,
  publicConfig,
  updateConfigFields,
  DEFAULT_MAX_TOKENS,
} from '../dist/src/config.js';

function tempConfig(data) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lm-config-'));
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, JSON.stringify(data), 'utf8');
  return { dir, file };
}

test('loadConfig reads a valid JSON config', () => {
  const { dir, file } = tempConfig({
    apiKey: 'sk-1234567890abcdef',
    model: 'glm-4-flash-250414',
    endpoint: 'https://example.com/v1/chat/completions',
  });
  try {
    const result = loadConfig(file);
    assert.equal(result.ok, true);
    assert.equal(result.config.model, 'glm-4-flash-250414');
    assert.equal(result.config.maxTokens, DEFAULT_MAX_TOKENS);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('loadConfig rejects missing and invalid fields', () => {
  const { dir, file } = tempConfig({ apiKey: '', model: 'm', endpoint: 'https://x/v1' });
  try {
    assert.equal(loadConfig(file).ok, false);
    fs.writeFileSync(file, JSON.stringify({ apiKey: 'k', model: 'm', endpoint: 'ftp://x/v1' }), 'utf8');
    assert.equal(loadConfig(file).ok, false);
    fs.writeFileSync(file, JSON.stringify({ apiKey: 'k', model: 'm', endpoint: 'https://x/v1', maxTokens: 3 }), 'utf8');
    assert.equal(loadConfig(file).ok, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('publicConfig masks the API key', () => {
  const masked = publicConfig({
    apiKey: 'abcdefghijklmnop',
    model: 'm',
    endpoint: 'https://x/v1',
    maxTokens: 1024,
  });
  assert.equal(masked.apiKeyMasked, '****mnop');
  assert.equal('apiKey' in masked, false);
});

test('updateConfigFields preserves apiKey and hot-reloads', () => {
  const { dir, file } = tempConfig({
    apiKey: 'keep-this-key',
    model: 'old-model',
    endpoint: 'https://old/v1/chat/completions',
    maxTokens: 1024,
  });
  try {
    const updated = updateConfigFields(file, { model: 'new-model', maxTokens: 2048 });
    assert.equal(updated.ok, true);
    const reloaded = loadConfig(file);
    assert.equal(reloaded.config.apiKey, 'keep-this-key');
    assert.equal(reloaded.config.model, 'new-model');
    assert.equal(reloaded.config.maxTokens, 2048);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
