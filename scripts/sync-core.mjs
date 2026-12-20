import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'packages', 'core');
const target = path.join(root, 'core');

fs.rmSync(target, { recursive: true, force: true });
fs.mkdirSync(target, { recursive: true });

for (const entry of ['package.json', 'tsconfig.json', 'src', 'test', 'dist', 'README.md']) {
  const from = path.join(source, entry);
  if (!fs.existsSync(from)) continue;
  fs.cpSync(from, path.join(target, entry), { recursive: true });
}

// The copy sits one level higher than the package source, so its tsconfig
// must extend the workspace base from a different relative path.
const copiedTsconfig = path.join(target, 'tsconfig.json');
if (fs.existsSync(copiedTsconfig)) {
  const text = fs.readFileSync(copiedTsconfig, 'utf8')
    .replace('"extends": "../../tsconfig.base.json"', '"extends": "../tsconfig.base.json"');
  fs.writeFileSync(copiedTsconfig, text, 'utf8');
}

console.log(`[supermanure] synced core copy: ${target}`);
