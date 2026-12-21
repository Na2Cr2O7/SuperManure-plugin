import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const packageDir = path.resolve(scriptDir, '..');
const distDir = path.join(packageDir, 'dist');
const settingsUiDir = path.resolve(packageDir, '..', 'packages', 'settings-server', 'ui');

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

fs.cpSync(settingsUiDir, path.join(distDir, 'ui'), { recursive: true });
console.log('[live-mcp] bundled dist/index.js and copied ui/');
