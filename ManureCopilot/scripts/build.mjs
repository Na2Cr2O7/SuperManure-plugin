import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { build as viteBuild } from 'vite';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const packageDir = path.resolve(scriptDir, '..');
const distDir = path.join(packageDir, 'dist');
const uiSource = path.join(packageDir, 'ui');
const settingsUiSource = path.resolve(packageDir, '..', 'packages', 'settings-server', 'ui');

fs.mkdirSync(distDir, { recursive: true });

await build({
  entryPoints: [path.join(packageDir, 'src', 'index.ts')],
  outfile: path.join(distDir, 'index.js'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  sourcemap: false,
  external: ['node:*'],
  logLevel: 'info',
});

await viteBuild({
  root: uiSource,
  configFile: path.join(uiSource, 'vite.config.ts'),
  mode: 'production',
  logLevel: 'info',
});

fs.cpSync(path.join(uiSource, 'dist'), path.join(distDir, 'ui'), { recursive: true });
fs.cpSync(settingsUiSource, path.join(distDir, 'settings-ui'), { recursive: true });
console.log('[copilot] bundled dist/index.js and copied ui/ + settings-ui/');
