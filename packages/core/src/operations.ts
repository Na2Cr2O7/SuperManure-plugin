import type { Body } from './body.js';
import {
  deleteCustomConsumable,
  saveCustomConsumable,
  setConsumableAutoSelect,
} from './catalog.js';
import { applyCreative, ECreativeStatus } from './creative.js';
import {
  EAppendToDiningTable,
  EToiletAvailable,
  EUnblock,
  EatPreset,
  Eflush,
  EgetRegistry,
} from './commands.js';
import { createConsumablesForWorld } from './catalog.js';
import { previewStool } from './presets.js';
import {
  EAgentstatus,
  EStoolTokenstatus,
  EToiletstatus,
  EWorldSettingstatus,
  EPresetList,
  ETimeline,
  ETickerstatus,
} from './status.js';
import type { World } from './world.js';

export const OPERATION_NAMES = [
  'status',
  'timeline',
  'presets',
  'registry',
  'toilet',
  'toilet_available',
  'flush',
  'unblock',
  'eat',
  'append_registry',
  'preview_stool',
  'world_settings',
  'ticker',
  'creative',
  'save_custom_consumable',
  'delete_custom_consumable',
  'set_auto_select',
] as const;

export type OperationName = typeof OPERATION_NAMES[number];

export interface OperationParams {
  preset?: string;
  name?: string;
  count?: number | string;
  kind?: string | null;
  limit?: number | string | null;
  offset?: number | string;
  includeLLM?: boolean;
  groupConsecutive?: boolean;
  /** Raw creative-mode request; omit to read the creative state. */
  creative?: unknown;
  /** Custom-consumable definition for save_custom_consumable. */
  custom?: unknown;
  /** Whether a consumable is allowed to be auto-selected. */
  enabled?: boolean;
}

export interface OperationResult {
  ok: boolean;
  text: string;
  data?: unknown;
}

function toNumber(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function toBoolean(value: unknown, fallback: boolean): boolean {
  if (typeof value === 'boolean') return value;
  if (value === 'true' || value === '1') return true;
  if (value === 'false' || value === '0') return false;
  return fallback;
}

function requireBody(world: World, bodyId: string): Body {
  const body = world.bodies.get(bodyId);
  if (!body) throw new Error(`身体不存在：${bodyId}`);
  return body;
}

export function runOperation(
  world: World,
  bodyId: string,
  operation: string,
  params: OperationParams = {},
): OperationResult {
  try {
    switch (operation) {
      case 'status': {
        const body = requireBody(world, bodyId);
        return { ok: true, text: EAgentstatus(world, body) };
      }
      case 'timeline': {
        const body = requireBody(world, bodyId);
        const limitRaw = params.limit;
        let limit: number | null = 20;
        if (limitRaw === null || limitRaw === 'all') limit = null;
        else if (limitRaw !== undefined) limit = toNumber(limitRaw, 20);
        const text = ETimeline(body, {
          limit,
          kind: params.kind ?? null,
          includeLLM: toBoolean(params.includeLLM, true),
          offset: toNumber(params.offset, 0),
          groupConsecutive: toBoolean(params.groupConsecutive, true),
        });
        return { ok: true, text };
      }
      case 'presets':
        return { ok: true, text: EPresetList(world) };
      case 'registry':
        return { ok: true, text: EgetRegistry(world) };
      case 'toilet': {
        const body = requireBody(world, bodyId);
        return { ok: true, text: EToiletstatus(body.toilet) };
      }
      case 'toilet_available': {
        const body = requireBody(world, bodyId);
        return { ok: true, text: EToiletAvailable(body) };
      }
      case 'flush': {
        const body = requireBody(world, bodyId);
        return { ok: true, text: Eflush(body) };
      }
      case 'unblock': {
        const body = requireBody(world, bodyId);
        return { ok: true, text: EUnblock(body) };
      }
      case 'eat': {
        const body = requireBody(world, bodyId);
        const name = params.preset ?? params.name;
        if (!name) return { ok: false, text: '缺少预设名（preset）。' };
        const count = toNumber(params.count, 1);
        return { ok: true, text: EatPreset(world, body, name, count) };
      }
      case 'append_registry': {
        const body = requireBody(world, bodyId);
        return { ok: true, text: EAppendToDiningTable(world, body) };
      }
      case 'preview_stool': {
        const name = params.preset ?? params.name;
        if (!name) return { ok: false, text: '缺少预设名（preset）。' };
        const item = createConsumablesForWorld(world, name, 1)[0]!;
        const token = previewStool(item, world.settings);
        return {
          ok: true,
          text: `预览「${name}」消化后的固体 token（不含维D过量修正，不含随机产气）：\n${EStoolTokenstatus(token)}`,
          data: token.toJSON(),
        };
      }
      case 'world_settings':
        return { ok: true, text: EWorldSettingstatus(world) };
      case 'ticker':
        return { ok: true, text: ETickerstatus(world) };
      case 'creative': {
        const body = requireBody(world, bodyId);
        if (params.creative === undefined) {
          return { ok: true, text: ECreativeStatus(world, body.id) };
        }
        return applyCreative(world, body.id, params.creative);
      }
      case 'save_custom_consumable':
        return saveCustomConsumable(world, params.custom);
      case 'delete_custom_consumable':
        return deleteCustomConsumable(world, params.name);
      case 'set_auto_select':
        return setConsumableAutoSelect(world, params.name ?? params.preset, params.enabled);
      default:
        return {
          ok: false,
          text: `未知操作：${operation}。可选：${OPERATION_NAMES.join('、')}`,
        };
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, text: `操作失败：${message}` };
  }
}
