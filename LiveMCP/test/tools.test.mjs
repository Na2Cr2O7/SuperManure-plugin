import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { World } from '@supermanure/core';
import { registerTools } from '../dist/src/tools.js';

function makeRuntime() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lm-tools-'));
  const configFile = path.join(dir, 'config.json');
  fs.writeFileSync(configFile, JSON.stringify({
    apiKey: 'secret-should-not-leak',
    model: 'm',
    endpoint: 'https://example.com/v1/chat/completions',
  }), 'utf8');
  const world = new World();
  world.ensureBody('default');
  return {
    dir,
    runtime: {
      world,
      bodyId: 'default',
      roleStateText: () => '角色：tester\n状态快照',
      requestNarrationDrain: () => {},
    },
  };
}

async function connect(runtime) {
  const server = new McpServer(
    { name: 'test-server', version: '0.0.0' },
    { capabilities: { tools: {}, resources: {} } },
  );
  registerTools(server, runtime);
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

test('exposes supermanure, role_state and narrate tools plus role-state resource', async () => {
  const { runtime } = makeRuntime();
  const client = await connect(runtime);
  try {
    const tools = await client.listTools();
    const names = tools.tools.map((t) => t.name);
    assert.ok(names.includes('supermanure'));
    assert.ok(names.includes('role_state'));
    assert.ok(names.includes('narrate'));
    const resources = await client.listResources();
    assert.ok(resources.resources.some((r) => r.uri === 'supermanure://role-state'));
  } finally {
    await client.close();
  }
});

test('role_state tool returns the snapshot', async () => {
  const { runtime } = makeRuntime();
  const client = await connect(runtime);
  try {
    const result = await client.callTool({ name: 'role_state', arguments: {} });
    assert.match(result.content[0].text, /角色：tester/);
  } finally {
    await client.close();
  }
});

test('supermanure status tool works and does not leak the API key', async () => {
  const { runtime, dir } = makeRuntime();
  const client = await connect(runtime);
  try {
    const result = await client.callTool({ name: 'supermanure', arguments: { action: 'status' } });
    const text = result.content[0].text;
    assert.doesNotMatch(text, /secret-should-not-leak/);
  } finally {
    await client.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
