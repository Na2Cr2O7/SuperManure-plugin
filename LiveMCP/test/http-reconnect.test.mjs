import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createRuntime } from '../dist/src/runtime.js';
import { runHttpServer } from '../dist/src/index.js';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lm-reconnect-'));
  const configFile = path.join(dir, 'config.json');
  fs.writeFileSync(configFile, JSON.stringify({
    apiKey: 'test-key',
    model: 'test-model',
    endpoint: 'https://example.com/v1/chat/completions',
  }), 'utf8');
  const uiDir = path.resolve('dist/ui');
  return { dir, configFile, uiDir };
}

async function connect(baseUrl) {
  const client = new Client({ name: 'reconnect-test', version: '1' });
  const transport = new StreamableHTTPClientTransport(new URL(baseUrl));
  await client.connect(transport);
  return client;
}

test('HTTP endpoint survives close and reopen without Already-connected error', async () => {
  const { dir, configFile, uiDir } = setup();
  const runtime = createRuntime({
    dataDir: path.join(dir, 'data'),
    configFile,
    settingsPort: 0,
    settingsHost: '127.0.0.1',
    uiDir,
  });
  // Port 0 lets the OS pick a free port for the test.
  const httpServer = await runHttpServer(runtime, {
    httpPort: 0,
    httpHost: '127.0.0.1',
    settingsPort: 0,
  });
  const address = httpServer.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const baseUrl = `http://127.0.0.1:${port}/mcp`;
  try {
    // First connection
    const first = await connect(baseUrl);
    const firstTools = await first.listTools();
    assert.ok(firstTools.tools.some((t) => t.name === 'supermanure'));
    await first.close();

    // Reconnect: previously failed with "Already connected to a transport"
    const second = await connect(baseUrl);
    const secondTools = await second.listTools();
    assert.ok(secondTools.tools.some((t) => t.name === 'role_state'));
    const result = await second.callTool({ name: 'supermanure', arguments: { action: 'status' } });
    assert.equal(result.isError, undefined);
    await second.close();
  } finally {
    await new Promise((resolve) => httpServer.close(resolve));
    await runtime.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
