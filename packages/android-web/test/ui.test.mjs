import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { pkgDir, workspaceDir } from './helpers.mjs';

const uiSrc = path.join(workspaceDir, 'packages/settings-server/ui');
const distWeb = path.join(pkgDir, 'dist-web');
const distEngine = path.join(pkgDir, 'dist-engine');
const androidAssets = path.join(workspaceDir, 'Android/app/src/main/assets/web');
const androidEngineAssets = path.join(workspaceDir, 'Android/app/src/main/assets/engine');

test('WebUI files are byte-identical except the single injected shim tag', () => {
  for (const name of ['app.js', 'style.css', '7.css']) {
    assert.deepEqual(
      fs.readFileSync(path.join(distWeb, name)),
      fs.readFileSync(path.join(uiSrc, name)),
      `${name} must be byte-identical`,
    );
  }
  const srcHtml = fs.readFileSync(path.join(uiSrc, 'index.html'), 'utf8');
  const distHtml = fs.readFileSync(path.join(distWeb, 'index.html'), 'utf8');
  const expected = srcHtml.replace(
    '<script src="/app.js"></script>',
    '<script src="/web.js"></script>\n  <script src="/app.js"></script>',
  );
  assert.equal(distHtml, expected);
});

test('engine bundle has no node/DOM/localStorage/fetch dependencies', () => {
  const code = fs.readFileSync(path.join(distEngine, 'engine.js'), 'utf8');
  for (const forbidden of ['node:', 'fetch(', 'localStorage', 'document', 'window.', 'console.', 'URLSearchParams']) {
    assert.equal(code.includes(forbidden), false, `engine bundle must not contain ${forbidden}`);
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(distEngine, 'manifest.json'), 'utf8'));
  assert.equal(manifest.contractVersion, 1);
  const hashed = fs.readFileSync(path.join(distEngine, manifest.engine));
  assert.equal(crypto.createHash('sha256').update(hashed).digest('hex'), manifest.sha256);
  assert.deepEqual(hashed, fs.readFileSync(path.join(distEngine, 'engine.js')));
  assert.equal(fs.existsSync(path.join(distWeb, 'web.js')), true);
});

test('Android WebView assets mirror dist-web', () => {
  for (const name of ['index.html', 'app.js', 'style.css', '7.css', 'web.js']) {
    assert.deepEqual(
      fs.readFileSync(path.join(androidAssets, name)),
      fs.readFileSync(path.join(distWeb, name)),
      `assets/web/${name} out of sync`,
    );
  }
});

test('Android engine assets mirror dist-engine', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(distEngine, 'manifest.json'), 'utf8'));
  for (const name of ['manifest.json', 'engine.js', manifest.engine]) {
    assert.deepEqual(
      fs.readFileSync(path.join(androidEngineAssets, name)),
      fs.readFileSync(path.join(distEngine, name)),
      `assets/engine/${name} out of sync`,
    );
  }
});
