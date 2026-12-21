import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultConfigPath, ensureConfigTemplate, loadConfig } from './config.js';
import { createRuntime, type CopilotRuntimeOptions } from './runtime.js';
import { createCopilotServer } from './server.js';

// Public API for embedding and tests; the CLI guard at the bottom keeps
// importing this module side-effect free.
export { createRuntime } from './runtime.js';
export { createCopilotServer } from './server.js';
export { generateNarration } from './narration.js';
export { loadConfig, publicConfig, updateConfigFields, seedConfig, defaultConfigPath, ensureConfigTemplate } from './config.js';
export type { CopilotConfig, ProviderConfig, ModelEntry, ModelSelection, ConfigPatch } from './config.js';
export { streamChat } from './chat-client.js';
export { SUPERMANURE_TOOL, executeTool } from './tools.js';
export { runAgent, buildSystemPrompt, ROLE_STATE_GUIDANCE } from './agent.js';
export { listModels, resolveModel, getSelected } from './models.js';
export { normalizeToChatMessages, toCompletionChunk, toCompletionResponse } from './openai-compat.js';

export interface ServerOptions {
  dataDir: string;
  configFile: string;
  host: string;
  port: number;
  settingsPort: number;
  uiDir: string;
  settingsUiDir: string;
}

function argValue(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  if (index < 0) return undefined;
  return args[index + 1];
}

function envNumber(name: string, fallback: number): number {
  const raw = process.env[name];
  if (typeof raw !== 'string' || raw.trim() === '') return fallback;
  const value = Number(raw);
  return Number.isInteger(value) && value >= 0 ? value : fallback;
}

function distDir(): string {
  return path.dirname(fileURLToPath(import.meta.url));
}

export function parseOptions(argv = process.argv.slice(2)): ServerOptions {
  const dist = distDir();
  const dataDir = process.env.SUPERMANURE_COPILOT_DATA_DIR
    ?? argValue(argv, '--data-dir')
    ?? path.join(os.homedir(), '.supermanure', 'copilot');
  return {
    dataDir,
    configFile: argValue(argv, '--config') ?? defaultConfigPath(),
    host: argValue(argv, '--host') ?? '127.0.0.1',
    port: envNumber('SUPERMANURE_COPILOT_PORT', Number(argValue(argv, '--port') ?? 38500)),
    settingsPort: envNumber(
      'SUPERMANURE_COPILOT_SETTINGS_PORT',
      Number(argValue(argv, '--settings-port') ?? 38471),
    ),
    uiDir: argValue(argv, '--ui-dir') ?? path.join(dist, 'ui'),
    settingsUiDir: argValue(argv, '--settings-ui-dir') ?? path.join(dist, 'settings-ui'),
  };
}

export async function main(argv = process.argv.slice(2)): Promise<() => Promise<void>> {
  const options = parseOptions(argv);
  for (const dir of [options.uiDir, options.settingsUiDir]) {
    if (!fs.existsSync(dir)) {
      throw new Error(`资源缺失：${dir}；请先运行 copilot 构建脚本。`);
    }
  }
  if (ensureConfigTemplate(options.configFile)) {
    console.info(`[copilot] 已生成默认配置：${options.configFile}；请填写 endpoint / apiKey / model`);
  }
  const loaded = loadConfig(options.configFile);
  if (!loaded.ok || !loaded.config) {
    console.warn(`[copilot] 配置尚未就绪：${loaded.error ?? '未知错误'}；WebUI 可先启动，填好 config.json 后自动热重载`);
  }

  const runtimeOptions: CopilotRuntimeOptions = {
    dataDir: options.dataDir,
    configFile: options.configFile,
    settingsPort: options.settingsPort,
    host: options.host,
    settingsUiDir: options.settingsUiDir,
  };
  const runtime = createRuntime(runtimeOptions);
  const server = await createCopilotServer({
    host: options.host,
    port: options.port,
    uiDir: options.uiDir,
    runtime,
  });
  runtime.start();

  let closing = false;
  const shutdown = async (): Promise<void> => {
    if (closing) return;
    closing = true;
    await server.close();
    await runtime.stop();
  };
  return shutdown;
}

const invokedDirectly = process.argv[1]
  && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  main().then((shutdown) => {
    const onSignal = () => {
      void shutdown().finally(() => process.exit(0));
    };
    process.once('SIGINT', onSignal);
    process.once('SIGTERM', onSignal);
  }).catch((error) => {
    console.error(`[copilot] fatal: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
    process.exit(1);
  });
}
