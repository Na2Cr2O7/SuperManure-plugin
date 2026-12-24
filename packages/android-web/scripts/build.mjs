import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgDir = path.resolve(here, '..');
const workspaceDir = path.resolve(pkgDir, '../..');
const uiDir = path.join(workspaceDir, 'packages/settings-server/ui');
const distWeb = path.join(pkgDir, 'dist-web');
const distEngine = path.join(pkgDir, 'dist-engine');
const androidAssets = path.join(workspaceDir, 'Android/app/src/main/assets/web');
const androidEngineAssets = path.join(workspaceDir, 'Android/app/src/main/assets/engine');
const UI_FILES = ['index.html', 'app.js', 'style.css', '7.css'];
const SHIM_TAG = '<script src="/web.js"></script>';

fs.rmSync(distWeb, { recursive: true, force: true });
fs.rmSync(distEngine, { recursive: true, force: true });
fs.mkdirSync(distWeb, { recursive: true });
fs.mkdirSync(distEngine, { recursive: true });

const common = {
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2020',
  charset: 'utf8',
  minify: true,
  logLevel: 'warning',
  write: false,
  define: { 'process.env.NODE_ENV': '"production"' },
};

async function bundleTo(entry, outfile, define) {
  const result = await build({
    ...common,
    define,
    entryPoints: [entry],
  });
  const output = result.outputFiles?.[0];
  if (!output) throw new Error(`esbuild produced no output for ${entry}`);
  fs.mkdirSync(path.dirname(outfile), { recursive: true });
  fs.writeFileSync(outfile, output.contents);
}

await bundleTo(
  path.join(pkgDir, 'src/web-main.ts'),
  path.join(distWeb, 'web.js'),
  { ...common.define, __SUPERMANURE_ENGINE__: 'false' },
);

const engineBasename = 'engine.js';
await bundleTo(
  path.join(pkgDir, 'src/engine-main.ts'),
  path.join(distEngine, engineBasename),
  { ...common.define, __SUPERMANURE_ENGINE__: 'true' },
);

for (const name of UI_FILES) {
  const source = fs.readFileSync(path.join(uiDir, name));
  if (name === 'index.html') {
    const html = source.toString('utf8');
    if (html.includes(SHIM_TAG)) throw new Error('源 index.html 已包含 shim 标签');
    const marker = '<script src="/app.js"></script>';
    if (!html.includes(marker)) throw new Error('源 index.html 缺少 app.js 脚本标记');
    fs.writeFileSync(
      path.join(distWeb, name),
      html.replace(marker, `${SHIM_TAG}\n  ${marker}`),
      'utf8',
    );
  } else {
    fs.writeFileSync(path.join(distWeb, name), source);
  }
}

const engineSource = fs.readFileSync(path.join(distEngine, engineBasename));
const engineHash = createHash('sha256').update(engineSource).digest('hex').slice(0, 12);
const hashedEngine = `engine.${engineHash}.js`;
fs.writeFileSync(path.join(distEngine, hashedEngine), engineSource);
fs.writeFileSync(path.join(distEngine, 'manifest.json'), JSON.stringify({
  contractVersion: 1,
  engine: hashedEngine,
  sha256: createHash('sha256').update(engineSource).digest('hex'),
}, null, 2) + '\n', 'utf8');

// Keep the Android WebView asset directory in sync for stage 1.
fs.rmSync(androidAssets, { recursive: true, force: true });
fs.mkdirSync(androidAssets, { recursive: true });
for (const name of [...UI_FILES, 'web.js']) {
  fs.copyFileSync(path.join(distWeb, name), path.join(androidAssets, name));
}
fs.rmSync(androidEngineAssets, { recursive: true, force: true });
fs.mkdirSync(androidEngineAssets, { recursive: true });
for (const name of ['manifest.json', 'engine.js', hashedEngine]) {
  fs.copyFileSync(path.join(distEngine, name), path.join(androidEngineAssets, name));
}

console.log(`[android-web] dist-web: ${UI_FILES.length + 1} files (ui + web.js)`);
console.log(`[android-web] dist-engine: ${hashedEngine} (contractVersion=1)`);
console.log(`[android-web] Android assets: ${androidAssets}, ${androidEngineAssets}`);
