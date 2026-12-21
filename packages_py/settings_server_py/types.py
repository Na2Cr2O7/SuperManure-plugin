"""Typed structures and interfaces for the settings server (mirrors ``types.ts``).

Types in this module are documentation/type-checking contracts only: the
backend and the HTTP API exchange plain JSON-compatible dicts/lists so they can
be handed directly to ``json.dumps`` and to any host adapter.
"""

from __future__ import annotations

from typing import Any, Protocol, TypedDict, runtime_checkable


class SettingsWorldStatus(TypedDict):
    elapsed: int | float
    tps: int | float
    Duplication: int | float
    bodies: int
    registryCount: int


class SettingsStatus(TypedDict, total=False):
    paused: bool
    world: SettingsWorldStatus
    body: dict[str, Any]
    extra: dict[str, Any]


class SettingsInfo(TypedDict, total=False):
    title: str
    description: str
    adapter: dict[str, Any]


class TimelineKindOption(TypedDict):
    value: str
    label: str


class TimelineQuery(TypedDict, total=False):
    limit: int | float
    offset: int | float
    kind: str | None
    includeLLM: bool


class TimelineEventView(TypedDict, total=False):
    id: int
    tick: int
    kind: str
    text: str
    data: dict[str, Any]
    llmPrompt: str | None
    llmText: str | None
    llmError: str | None
    label: str
    llmPending: bool
    timestamp: str


class TimelineResponse(TypedDict):
    events: list[TimelineEventView]
    total: int
    filteredTotal: int
    dropped: int
    maxEvents: int
    kindLabels: dict[str, str]


# Adapter settings fields reuse the core settings field shape, minus the
# core-owned ``target`` / ``path`` keys.
AdapterSettingsFieldDef = dict[str, Any]


class AdapterSettingsGroupDef(TypedDict, total=False):
    id: str
    title: str
    description: str
    fields: list[AdapterSettingsFieldDef]


class AdapterSettingsContribution(TypedDict):
    schema: list[AdapterSettingsGroupDef]
    values: dict[str, Any]


class AdapterSettingsApplyResult(TypedDict):
    ok: bool
    applied: list[str]
    errors: list[dict[str, str]]
    values: dict[str, Any]


@runtime_checkable
class AdapterSettingsBackend(Protocol):
    """Host-adapter-owned fields shown alongside the simulation schema.

    Methods may be synchronous or return an awaitable. Implementations may
    also return plain dicts with the same keys as the TypedDicts above instead
    of the typed containers.
    """

    def read(self) -> Any:
        ...

    def apply(self, patch: dict[str, Any]) -> Any:
        ...


class SettingsBootstrap(TypedDict, total=False):
    schema: list[dict[str, Any]]
    values: dict[str, Any]
    status: SettingsStatus
    presets: list[dict[str, Any]]
    info: SettingsInfo
    timelineKinds: list[TimelineKindOption]
    adapterSchema: list[AdapterSettingsGroupDef]
    adapterValues: dict[str, Any]


class SettingsUpdateResponse(TypedDict):
    ok: bool
    applied: list[str]
    errors: list[dict[str, str]]
    values: dict[str, Any]


class SettingsActionResponse(TypedDict, total=False):
    ok: bool
    message: str
    status: SettingsStatus
    data: Any


@runtime_checkable
class SettingsBackend(Protocol):
    """Interface consumed by :func:`create_settings_server`.

    Every method may be synchronous or return an awaitable. TypeScript-style
    camelCase method names (``getBootstrap`` etc.) are also accepted by the
    server for adapters ported from the Node package.
    """

    def get_bootstrap(self) -> Any:
        ...

    def get_status(self) -> Any:
        ...

    def get_timeline(self, query: TimelineQuery | None = None) -> Any:
        ...

    def update_settings(self, patch: dict[str, Any]) -> Any:
        ...

    def action(self, action: str, args: dict[str, Any]) -> Any:
        ...


@runtime_checkable
class LoggerLike(Protocol):
    """Minimal logger surface (``logging.Logger`` and ``console``-like objects)."""

    def info(self, message: str) -> Any:
        ...

    def warn(self, message: str) -> Any:
        ...

    def error(self, message: str) -> Any:
        ...


__all__ = [
    "AdapterSettingsApplyResult",
    "AdapterSettingsBackend",
    "AdapterSettingsContribution",
    "AdapterSettingsFieldDef",
    "AdapterSettingsGroupDef",
    "LoggerLike",
    "SettingsActionResponse",
    "SettingsBackend",
    "SettingsBootstrap",
    "SettingsInfo",
    "SettingsStatus",
    "SettingsUpdateResponse",
    "SettingsWorldStatus",
    "TimelineEventView",
    "TimelineKindOption",
    "TimelineQuery",
    "TimelineResponse",
]
