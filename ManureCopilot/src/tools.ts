import { OPERATION_NAMES, runOperation, type OperationParams } from '@supermanure/core';
import type { CopilotRuntime } from './runtime.js';

export interface ToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

/** Self-contained copy of the DSH supermanure tool schema (17 domain operations). */
export const SUPERMANURE_TOOL: ToolDefinition = {
  type: 'function',
  function: {
    name: 'supermanure',
    description:
      'Read or act on the 超级肥料插件 (SuperManure) digestion and toilet simulation. '
      + 'Actions: status, timeline, presets, registry, toilet, toilet_available, flush, unblock, '
      + 'eat (preset, count), append_registry, preview_stool (preset), world_settings, ticker, '
      + 'creative (read creative state or pass a creative request object to directly edit body values or lists), '
      + 'save_custom_consumable (custom), delete_custom_consumable (name), set_auto_select (name, enabled).',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [...OPERATION_NAMES],
          description: 'Operation to perform.',
        },
        preset: {
          type: 'string',
          description: 'Preset display name used by eat and preview_stool.',
        },
        count: {
          type: 'integer',
          minimum: 1,
          maximum: 10000,
          description: 'Number of servings to add for eat.',
        },
        kind: {
          type: 'string',
          description: 'Timeline event kind filter (for example defecate or eat).',
        },
        limit: {
          type: 'integer',
          minimum: 0,
          description: 'Maximum timeline events to return; 0 shows all.',
        },
        offset: {
          type: 'integer',
          minimum: 0,
          description: 'Skip this many of the newest timeline events.',
        },
        includeLLM: {
          type: 'boolean',
          description: 'Include generated narration text in timeline output.',
        },
        creative: {
          type: 'object',
          description:
            'Creative-mode request used when action="creative"; omit it to read the current editable state and list indices. '
              + 'Requests: {"type":"set","values":{"saturation"?:number,"bladderCapacity"?:number,"antiBowelSyndrome"?:number,"intestineDefense"?:number,"toiletHealth"?:number,"carbohydrate"?:number,"protein"?:number,"fat"?:number,"vitaminD"?:number,"hydrogenoxide"?:number,"fiber"?:number}}; '
            + '{"type":"add","target":"diningTable"|"stomach","preset":string,"count"?:integer}; '
            + '{"type":"addToken","kind":"solid"|"gas","mass"?:number,"volume"?:number,"bristol"?:number,"fluidP"?:number,"skatole"?:number}; '
            + '{"type":"remove","target":"diningTable"|"stomach"|"largeIntestine","index":integer,"expected"?:string}; '
            + '{"type":"clear","target":"diningTable"|"stomach"|"largeIntestine"}. '
            + 'List indices are zero-based. For add: diningTable count means servings, stomach count means bites; '
            + 'bristol is 1–7, fluidP/skatole are 0–100. This bypasses normal simulation limits.',
          additionalProperties: true,
        },
        custom: {
          type: 'object',
          description:
            'Custom-food definition for action="save_custom_consumable": '
            + '{"displayName":string,"nutrition":{"carbohydrate":number,"protein":number,"fat":number,"vitaminD":number,"hydrogenoxide":number,"fiber":number},'
            + '"defaultSlice"?:integer,"takeInterval"?:integer,"digestElapse"?:integer,"bristol"?:1-7,"gasPoss"?:0-100,"gasVol"?:number,"urineRatio"?:number,"autoSelect"?:boolean}. '
            + 'Set originalName to the current name when editing an existing custom food. Built-in names cannot be reused.',
          additionalProperties: true,
        },
        enabled: {
          type: 'boolean',
          description: 'For set_auto_select: whether automatic hunger/meal selection may choose this consumable.',
        },
        name: {
          type: 'string',
          description: 'Built-in or custom consumable name for set_auto_select and delete_custom_consumable.',
        },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
};

export interface ToolExecutionResult {
  ok: boolean;
  text: string;
}

function operationParams(args: Record<string, unknown>): OperationParams {
  const params: OperationParams = {};
  if (typeof args.preset === 'string') params.preset = args.preset;
  if (typeof args.name === 'string') params.name = args.name;
  if (typeof args.count === 'number' || typeof args.count === 'string') params.count = args.count;
  if (typeof args.kind === 'string' || args.kind === null) params.kind = args.kind as string | null;
  if (typeof args.limit === 'number' || typeof args.limit === 'string' || args.limit === null) {
    params.limit = args.limit as number | string | null;
  }
  if (typeof args.offset === 'number' || typeof args.offset === 'string') params.offset = args.offset;
  if (typeof args.includeLLM === 'boolean') params.includeLLM = args.includeLLM;
  if (typeof args.groupConsecutive === 'boolean') params.groupConsecutive = args.groupConsecutive;
  if (args.creative !== undefined) params.creative = args.creative;
  if (args.custom !== undefined) params.custom = args.custom;
  if (typeof args.enabled === 'boolean') params.enabled = args.enabled;
  return params;
}

/** Execute one domain tool call; persists the world immediately, never ticks. */
export function executeTool(
  runtime: CopilotRuntime,
  name: string,
  argsJson: string,
): ToolExecutionResult {
  if (name !== SUPERMANURE_TOOL.function.name) {
    return { ok: false, text: `未知工具：${name}` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(argsJson === '' ? '{}' : argsJson) as unknown;
  } catch (error) {
    return {
      ok: false,
      text: `工具参数不是合法 JSON：${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, text: '工具参数必须是 JSON 对象' };
  }
  const input = parsed as Record<string, unknown>;
  const action = typeof input.action === 'string' ? input.action : '';
  const allowed = new Set<string>(OPERATION_NAMES);
  if (!allowed.has(action)) {
    return { ok: false, text: `未知操作：${action}` };
  }
  const result = runOperation(runtime.world, runtime.bodyId, action, operationParams(input));
  runtime.saveNow();
  return { ok: result.ok, text: result.text };
}
