import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const packageDir = path.resolve(scriptDir, '..');
const packageJson = JSON.parse(
  fs.readFileSync(path.join(packageDir, 'package.json'), 'utf8'),
);
const distDir = path.join(packageDir, 'dist');
const settingsUiDir = path.resolve(packageDir, '..', 'packages', 'settings-server', 'ui');

fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(distDir, { recursive: true });

await build({
  entryPoints: [path.join(packageDir, 'src', 'index.ts')],
  outfile: path.join(distDir, 'index.js'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  sourcemap: false,
  define: {
    __PLUGIN_VERSION__: JSON.stringify(packageJson.version),
  },
  external: ['node:*'],
  logLevel: 'info',
});

fs.copyFileSync(
  path.join(packageDir, 'src', 'client.js'),
  path.join(distDir, 'client.js'),
);
fs.cpSync(settingsUiDir, path.join(distDir, 'ui'), { recursive: true });
