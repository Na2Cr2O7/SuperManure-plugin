import type {
  BodySummary,
  PresetSummary,
  SettingsGroupDef,
  SettingsValidationError,
  TimelineEventJSON,
} from '@supermanure/core';

export interface SettingsWorldStatus {
  elapsed: number;
  tps: number;
  narrationMode: string;
  Duplication: number;
  bodies: number;
  registryCount: number;
}

export interface SettingsStatus {
  paused: boolean;
  world: SettingsWorldStatus;
  body: BodySummary;
  extra?: Record<string, unknown>;
}

export interface SettingsInfo {
  title: string;
  description?: string;
  adapter?: Record<string, unknown>;
}

export interface TimelineKindOption {
  value: string;
  label: string;
}

export interface TimelineQuery {
  limit?: number;
  offset?: number;
  kind?: string | null;
  includeLLM?: boolean;
}

export interface TimelineEventView extends TimelineEventJSON {
  label: string;
  llmPending: boolean;
  timestamp: string;
}

export interface TimelineResponse {
  events: TimelineEventView[];
  total: number;
  filteredTotal: number;
  dropped: number;
  maxEvents: number;
  kindLabels: Record<string, string>;
}

export interface SettingsBootstrap {
  schema: readonly SettingsGroupDef[];
  values: Record<string, unknown>;
  status: SettingsStatus;
  presets: PresetSummary[];
  info: SettingsInfo;
  timelineKinds: readonly TimelineKindOption[];
}

export interface SettingsUpdateResponse {
  ok: boolean;
  applied: string[];
  errors: SettingsValidationError[];
  values: Record<string, unknown>;
}

export interface SettingsActionResponse {
  ok: boolean;
  message: string;
  status?: SettingsStatus;
  data?: unknown;
}

export interface SettingsBackend {
  getBootstrap(): Promise<SettingsBootstrap> | SettingsBootstrap;
  getStatus(): Promise<SettingsStatus> | SettingsStatus;
  getTimeline(query?: TimelineQuery): Promise<TimelineResponse> | TimelineResponse;
  updateSettings(
    patch: Record<string, unknown>,
  ): Promise<SettingsUpdateResponse> | SettingsUpdateResponse;
  action(
    action: string,
    args: Record<string, unknown>,
  ): Promise<SettingsActionResponse> | SettingsActionResponse;
}
