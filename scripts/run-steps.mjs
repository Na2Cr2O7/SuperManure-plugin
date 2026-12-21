import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tsc = 'node_modules/typescript/bin/tsc';

export function runStep(label, args) {
  console.log(`\n[supermanure] ${label}`);
  const result = spawnSync(process.execPath, args, {
    cwd: root,
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

export function buildSteps() {
  runStep('core typecheck + build', [tsc, '-p', 'packages/core/tsconfig.json']);
  runStep('settings-server typecheck + build', [tsc, '-p', 'packages/settings-server/tsconfig.json']);
  runStep('dsh-plugin typecheck', [tsc, '-p', 'Deepseek Harness/tsconfig.json']);
  runStep('dsh-plugin bundle', ['Deepseek Harness/scripts/build.mjs']);
  runStep('opencode-plugin typecheck', [tsc, '-p', 'OpenCode/tsconfig.json']);
  runStep('opencode-plugin bundle', ['OpenCode/scripts/build.mjs']);
  runStep('live-mcp typecheck', [tsc, '-p', 'LiveMCP/tsconfig.json', '--noEmit']);
  runStep('live-mcp bundle', ['LiveMCP/scripts/build.mjs']);
  runStep('copilot typecheck', [tsc, '-p', 'ManureCopilot/tsconfig.json', '--noEmit']);
  runStep('copilot bundle + ui', ['ManureCopilot/scripts/build.mjs']);
}

export function testSteps() {
  buildSteps();
  runStep('tests', [
    '--test',
    'packages/core/dist/test/*.test.js',
    'packages/settings-server/dist/test/*.test.js',
    'Deepseek Harness/test/*.test.mjs',
    'OpenCode/test/*.test.mjs',
    'LiveMCP/test/*.test.mjs',
    'ManureCopilot/test/*.test.mjs',
  ]);
}

export { root };
