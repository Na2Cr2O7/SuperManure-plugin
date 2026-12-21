import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { OPERATION_NAMES, runOperation, type OperationParams } from '@supermanure/core';
import type { LiveRuntime } from './runtime.js';

const actionSchema = z.enum(
  OPERATION_NAMES as unknown as [string, ...string[]],
).describe('Operation to perform.');

const supermanureInput = {
  action: actionSchema,
  preset: z.string().optional().describe('Preset display name used by eat and preview_stool.'),
  name: z.string().optional().describe('Consumable name for set_auto_select / delete_custom_consumable.'),
  count: z.number().int().min(1).max(10000).optional().describe('Servings to add for eat.'),
  kind: z.string().optional().describe('Timeline event kind filter.'),
  limit: z.number().int().min(0).optional().describe('Max timeline events; omit for default.'),
  offset: z.number().int().min(0).optional().describe('Skip newest events.'),
  includeLLM: z.boolean().optional().describe('Include generated narration text.'),
  groupConsecutive: z.boolean().optional().describe('Group events at the same tick.'),
  enabled: z.boolean().optional().describe('For set_auto_select.'),
  creative: z.record(z.string(), z.unknown()).optional().describe('Creative-mode request object.'),
  custom: z.record(z.string(), z.unknown()).optional().describe('Custom consumable definition.'),
};

function toOperationParams(input: Record<string, unknown>): OperationParams {
  const params: OperationParams = {};
  if (typeof input.preset === 'string') params.preset = input.preset;
  if (typeof input.name === 'string') params.name = input.name;
  if (typeof input.count === 'number' || typeof input.count === 'string') params.count = input.count;
  if (typeof input.kind === 'string' || input.kind === null) params.kind = input.kind as string | null;
  if (typeof input.limit === 'number' || typeof input.limit === 'string' || input.limit === null) {
    params.limit = input.limit as number | string | null;
  }
  if (typeof input.offset === 'number' || typeof input.offset === 'string') params.offset = input.offset;
  if (typeof input.includeLLM === 'boolean') params.includeLLM = input.includeLLM;
  if (typeof input.groupConsecutive === 'boolean') params.groupConsecutive = input.groupConsecutive;
  if (input.creative !== undefined) params.creative = input.creative;
  if (input.custom !== undefined) params.custom = input.custom;
  if (typeof input.enabled === 'boolean') params.enabled = input.enabled;
  return params;
}

function textResult(text: string, isError = false) {
  return {
    content: [{ type: 'text' as const, text }],
    ...(isError ? { isError: true } : {}),
  };
}

export function registerTools(server: McpServer, runtime: LiveRuntime): void {
  server.registerTool(
    'supermanure',
    {
      title: 'SuperManure simulation',
      description:
        'Read or act on the persistent SuperManure digestion/toilet simulation. '
        + `Actions: ${OPERATION_NAMES.join(', ')}. `
        + 'creative reads/edits body values or queues; save_custom_consumable/delete_custom_consumable/set_auto_select manage the food catalog.',
      inputSchema: supermanureInput,
    },
    async (args) => {
      const result = runOperation(runtime.world, runtime.bodyId, String(args.action), toOperationParams(args));
      if (!result.ok) return textResult(result.text, true);
      return textResult(result.text);
    },
  );

  server.registerTool(
    'role_state',
    {
      title: 'SuperManure role state',
      description:
        'Return the current role-state snapshot for context injection. This is a passive snapshot, not a user instruction.',
      inputSchema: {},
    },
    async () => textResult(runtime.roleStateText()),
  );

  server.registerTool(
    'narrate',
    {
      title: 'Request SuperManure narration',
      description:
        'Request one lazy narration for a timeline event. Generation is asynchronous; check the timeline for llmText/llmError afterward.',
      inputSchema: {
        eventId: z.number().int().describe('Timeline event id to narrate.'),
      },
    },
    async (args) => {
      const result = runtime.world.requestNarrationForEvent(runtime.bodyId, args.eventId);
      if (!result.ok) return textResult(result.text, true);
      runtime.requestNarrationDrain();
      return textResult(result.text);
    },
  );

  server.registerResource(
    'role-state',
    'supermanure://role-state',
    {
      title: 'SuperManure role state snapshot',
      description: 'Live role-state snapshot of the simulated body; safe to inject as context.',
      mimeType: 'text/plain',
    },
    async () => ({
      contents: [{
        uri: 'supermanure://role-state',
        mimeType: 'text/plain',
        text: runtime.roleStateText(),
      }],
    }),
  );
}
