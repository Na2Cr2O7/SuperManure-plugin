import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { defaultConfigPath, ensureConfigTemplate } from '../dist/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const packageDir = path.resolve(here, '..');
const repoRoot = path.resolve(packageDir, '..');
const distEntry = path.join(packageDir, 'dist', 'index.js');

function runNode(args, cwd) {
  return spawn(process.execPath, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
}

async function waitForLine(child, pattern, timeout = 10000) {
  return new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error(`等待启动输出超时：${output}`)), timeout);
    const onData = (chunk) => {
      output += chunk.toString('utf8');
      const match = output.match(pattern);
      if (match) {
        clearTimeout(timer);
        resolve(match);
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`进程提前退出（${code}）：${output}`));
    });
  });
}

test('default config path is anchored to the package root, not process.cwd()', async () => {
  const child = runNode(
    ['-e', `import(${JSON.stringify(pathToFileURL(distEntry).href)}).then((m) => console.log(m.defaultConfigPath()))`],
    repoRoot,
  );
  let output = '';
  for await (const chunk of child.stdout) output += chunk.toString('utf8');
  assert.equal(output.trim(), path.join(packageDir, 'config.json'));
  assert.equal(defaultConfigPath(), path.join(packageDir, 'config.json'));
});

test('first CLI run creates config template and keeps WebUI available', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-firstrun-'));
  const configFile = path.join(dir, 'config.json');
  fs.copyFileSync(path.join(packageDir, 'config.example.json'), path.join(dir, 'config.example.json'));
  assert.equal(ensureConfigTemplate(configFile), true);
  assert.equal(ensureConfigTemplate(configFile), false);
  const template = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  assert.equal(template.providers[0].apiKey, '');
  assert.equal(typeof template.active.provider, 'string');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // Fresh temp directory with no config.json: simulate the real first launch.
  fs.rmSync(configFile);
  const child = runNode([
    distEntry,
    '--config', configFile,
    '--data-dir', path.join(dir, 'data'),
    '--port', '0',
    '--settings-port', '0',
  ], repoRoot);
  t.after(async () => {
    if (!child.killed) child.kill('SIGTERM');
    await new Promise((resolve) => {
      const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 2000);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
    });
  });

  const match = await waitForLine(child, /web UI: (http:\/\/127\.0\.0\.1:\d+)\//);
  const base = match[1];
  assert.equal(fs.existsSync(configFile), true, '首次启动应生成 config.json');
  assert.equal((await fetch(`${base}/`)).status, 200);
  const bootstrap = await fetch(`${base}/copilot/bootstrap`).then((r) => r.json());
  assert.equal(bootstrap.config, null, '配置未填写时不应暴露配置');
  assert.match(bootstrap.settingsLinkUrl, /token=/);

  // Fill in config and verify hot reload without restart.
  const stub = await import('./helpers.mjs').then((m) => m.startStub((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ data: [{ id: 'hot-reloaded-model' }] }));
  }));
  t.after(() => stub.close());
  fs.writeFileSync(configFile, JSON.stringify({
    providers: [{
      id: 'stub',
      name: 'Stub',
      endpoint: stub.endpoint,
      apiKey: 'real-looking-key',
      models: [{ id: 'hot-reloaded-model' }],
    }],
    active: { provider: 'stub', model: 'hot-reloaded-model' },
  }), 'utf8');
  const models = await fetch(`${base}/api/models`).then((r) => r.json());
  assert.deepEqual(models.selected, { provider: 'stub', model: 'hot-reloaded-model' });
  assert.deepEqual(models.providers, [{
    id: 'stub',
    name: 'Stub',
    models: [{ id: 'hot-reloaded-model' }],
  }]);
});
