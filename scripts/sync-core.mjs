import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'packages', 'core');
const target = path.join(root, 'core');

fs.mkdirSync(target, { recursive: true });
// Sync inside the existing directory instead of removing it. On Windows the
// target can still be a process's working directory, which makes removing the
// directory itself fail with EPERM even though all of its contents are writable.
for (const entry of fs.readdirSync(target)) {
  fs.rmSync(path.join(target, entry), { recursive: true, force: true });
}

for (const entry of ['AGENTS.md', 'package.json', 'tsconfig.json', 'src', 'test', 'dist', 'README.md']) {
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
