import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const adapterSource = path.resolve(here, '../ui/src/lib/chat-adapter.ts');

async function loadAdapter() {
  const result = await build({
    entryPoints: [adapterSource],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'neutral',
    target: 'es2022',
    logLevel: 'silent',
  });
  const code = result.outputFiles[0].text;
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
  return import(dataUrl);
}

test('toChatMessages merges assistant-ui image attachments into image_url parts', async () => {
  const { toChatMessages } = await loadAdapter();
  const image = 'data:image/png;base64,iVBORw0KGgo=';
  const wire = toChatMessages([
    {
      role: 'user',
      content: [{ type: 'text', text: '这是什么？' }],
      attachments: [{
        id: 'att-1',
        type: 'image',
        name: 'a.png',
        contentType: 'image/png',
        status: { type: 'complete' },
        content: [{ type: 'image', image, filename: 'a.png' }],
      }],
      metadata: { custom: {} },
    },
    {
      role: 'user',
      content: [{ type: 'text', text: '只有文字' }],
      attachments: [],
      metadata: { custom: {} },
    },
    {
      role: 'user',
      content: [],
      attachments: [{
        id: 'att-2',
        type: 'image',
        name: 'b.png',
        contentType: 'image/png',
        status: { type: 'complete' },
        content: [{ type: 'image', image, filename: 'b.png' }],
      }],
      metadata: { custom: {} },
    },
  ]);

  assert.deepEqual(wire[0], {
    role: 'user',
    content: [
      { type: 'text', text: '这是什么？' },
      { type: 'image_url', image_url: { url: image } },
    ],
  });
  assert.deepEqual(wire[1], { role: 'user', content: '只有文字' });
  assert.deepEqual(wire[2], {
    role: 'user',
    content: [{ type: 'image_url', image_url: { url: image } }],
  });
});
