"""supermanure settings server — Python port of ``@supermanure/settings-server``.

Standalone local WebUI and HTTP API for a SuperManure-compatible simulation
backend. The Node package's ``http`` server is replaced by a standard-library
threaded HTTP server with identical routes, authentication, validation and
JSON layouts; the static UI in ``ui/`` is the same 7.css Windows 7-style
interface bundled with the Node package.

The server talks to any :class:`SettingsBackend`; :class:`WorldSettingsBackend`
adapts a :class:`core_py.World` and accepts host-adapter hooks for ticking,
persistence, lazy narration and adapter-owned settings.
"""

from __future__ import annotations

from .backend import (
    WorldBackendHooks,
    WorldBackendOptions,
    WorldSettingsBackend,
)
from .server import (
    SettingsServerHandle,
    SettingsServerOptions,
    createSettingsServer,
    create_settings_server,
    defaultUiDir,
    default_ui_dir,
)
from .types import (
    AdapterSettingsApplyResult,
    AdapterSettingsBackend,
    AdapterSettingsContribution,
    AdapterSettingsFieldDef,
    AdapterSettingsGroupDef,
    LoggerLike,
    SettingsActionResponse,
    SettingsBackend,
    SettingsBootstrap,
    SettingsInfo,
    SettingsStatus,
    SettingsUpdateResponse,
    SettingsWorldStatus,
    TimelineEventView,
    TimelineKindOption,
    TimelineQuery,
    TimelineResponse,
)

__version__ = "0.1.0"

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
    "SettingsServerHandle",
    "SettingsServerOptions",
    "SettingsStatus",
    "SettingsUpdateResponse",
    "SettingsWorldStatus",
    "TimelineEventView",
    "TimelineKindOption",
    "TimelineQuery",
    "TimelineResponse",
    "WorldBackendHooks",
    "WorldBackendOptions",
    "WorldSettingsBackend",
    "createSettingsServer",
    "create_settings_server",
    "defaultUiDir",
    "default_ui_dir",
]
