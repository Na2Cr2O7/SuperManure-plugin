"""MaiBot adapter runtime for SuperManure.

Framework-independent glue between MaiBot and the embedded Python port packages
(``packages_py/core_py`` + ``packages_py/settings_server_py``).  ``plugin.py``
only wires MaiBot SDK components into this runtime.

Responsibilities:

* locate and import the embedded ``core_py`` / ``settings_server_py``;
* initialize the world body from MaiBot's ``bot.nickname`` and
  ``personality.personality`` (unless the user edited the world persona);
* keep one shared ``world.json`` (and settings token) in the plugin data dir;
* advance ``world.tick(1)`` at ``world.settings.tps`` on the runner event loop;
* serialize world access between the tick loop and the settings HTTP workers;
* drain lazy narration requests through MaiBot's ``ctx.llm.generate``;
* expose adapter settings (tick switch, identity sync, role-state injection,
  narration task/max tokens) inside the SuperManure settings WebUI.
"""

from __future__ import annotations

import asyncio
import contextlib
import importlib
import json
import logging
import math
import os
import secrets
import sys
import threading
import time
from collections import deque
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import Any, Protocol

BODY_ID = "default"
MAX_NARRATION_QUEUE = 64
SAVE_INTERVAL_SECONDS = 5.0
DEFAULT_SETTINGS_PORT = 38471
DEFAULT_NARRATION_MAX_TOKENS = 1024
MIN_NARRATION_MAX_TOKENS = 64
MAX_NARRATION_MAX_TOKENS = 32768
NARRATION_TRUNCATION_RETRIES = 3
DEFAULT_LLM_TASK = "utils"

SETTINGS_TITLE = "超级肥料插件"
SETTINGS_DESCRIPTION = "SuperManure · 身体模拟设置（MaiBot）"

CONFIG_KEYS = {
    "simulation.enabled",
    "persona.sync_from_maibot",
    "role_state.inject",
    "narration.task_name",
    "narration.max_tokens",
    "settings.port",
    "data.dir",
}

READ_ONLY_OPERATIONS = frozenset(
    {
        "status",
        "timeline",
        "presets",
        "registry",
        "toilet",
        "toilet_available",
        "preview_stool",
        "world_settings",
        "ticker",
    }
)


def message_of(error: BaseException) -> str:
    """Return a non-empty human readable message for an exception."""
    text = str(error).strip()
    return text or error.__class__.__name__


class LoggerLike(Protocol):
    def info(self, message: str) -> Any: ...

    def warn(self, message: str) -> Any: ...

    def error(self, message: str) -> Any: ...


class _LoggerAdapter:
    """Normalize stdlib / MaiBot loggers to ``info`` / ``warn`` / ``error``."""

    def __init__(self, logger: Any | None) -> None:
        self._logger = logger if logger is not None else logging.getLogger("supermanure.maibot")

    def info(self, message: str) -> None:
        self._logger.info(message)

    def warn(self, message: str) -> None:
        method = getattr(self._logger, "warning", None) or getattr(self._logger, "warn", None)
        if method is not None:
            method(message)

    def warning(self, message: str) -> None:
        self.warn(message)

    def error(self, message: str) -> None:
        self._logger.error(message)


def load_packages(explicit: str | Path | None = None) -> tuple[Any, Any]:
    """Import and return ``(core_py, settings_server_py)``.

    Search order: ``explicit``, ``SUPERMANURE_PACKAGES_PY``, the embedded
    ``<plugin>/packages_py``, then ancestor directories of the plugin / cwd.
    """
    searched: list[str] = []
    seen: set[str] = set()

    def _check(candidate: str | Path) -> Path | None:
        try:
            path = Path(candidate).expanduser().resolve()
        except OSError:
            return None
        key = str(path)
        if key in seen:
            return None
        seen.add(key)
        searched.append(key)
        if (path / "core_py" / "__init__.py").is_file() and (
            path / "settings_server_py" / "__init__.py"
        ).is_file():
            return path
        return None

    candidates: list[str | Path] = []
    if explicit:
        candidates.append(explicit)
    env_dir = os.environ.get("SUPERMANURE_PACKAGES_PY", "").strip()
    if env_dir:
        candidates.append(env_dir)
    plugin_dir = Path(__file__).resolve().parent
    candidates.append(plugin_dir / "packages_py")
    for base in (plugin_dir, Path.cwd().resolve()):
        for parent in (base, *base.parents):
            candidates.append(parent / "packages_py")

    found: Path | None = None
    for candidate in candidates:
        found = _check(candidate)
        if found is not None:
            break

    if found is not None:
        location = str(found)
        if location not in sys.path:
            sys.path.insert(0, location)
        return importlib.import_module("core_py"), importlib.import_module("settings_server_py")

    try:
        return importlib.import_module("core_py"), importlib.import_module("settings_server_py")
    except ImportError as error:
        joined = "\n  - ".join(searched) or "(none)"
        raise RuntimeError(
            "无法定位 SuperManure 的 packages_py（需同时包含 core_py 与 "
            "settings_server_py）。插件应自带 packages_py/，也可设置环境变量 "
            f"SUPERMANURE_PACKAGES_PY。已检查：\n  - {joined}"
        ) from error


def resolve_data_dir(config: Mapping[str, Any], default_dir: str | Path) -> Path:
    """Resolve the data directory: env override > config > default."""
    env_dir = os.environ.get("SUPERMANURE_DATA_DIR", "").strip()
    if env_dir:
        return Path(env_dir).expanduser()
    raw = config.get("data.dir") if isinstance(config, Mapping) else None
    if isinstance(raw, str) and raw.strip():
        path = Path(raw.strip()).expanduser()
        if not path.is_absolute():
            path = Path(default_dir) / path
        return path
    return Path(default_dir)


def nested_value(config: Mapping[str, Any], dotted_key: str, default: Any = None) -> Any:
    """Read a dotted key from either a nested mapping or a flat config dict."""
    if dotted_key in config:
        return config[dotted_key]
    current: Any = config
    for part in dotted_key.split("."):
        if not isinstance(current, Mapping) or part not in current:
            return default
        current = current[part]
    return current


def valid_narration_max_tokens(value: Any) -> bool:
    """Return whether ``value`` is an integer in the allowed range."""
    if isinstance(value, bool):
        return False
    if isinstance(value, int):
        return MIN_NARRATION_MAX_TOKENS <= value <= MAX_NARRATION_MAX_TOKENS
    if isinstance(value, float):
        return (
            math.isfinite(value)
            and value.is_integer()
            and MIN_NARRATION_MAX_TOKENS <= value <= MAX_NARRATION_MAX_TOKENS
        )
    return False


async def extract_response_text(response: Any) -> str:
    """Extract plain text from a MaiBot ``ctx.llm.generate`` response."""
    if response is None:
        return ""
    if isinstance(response, str):
        return response
    if isinstance(response, Mapping):
        for key in ("response", "completion_text", "text", "content"):
            value = response.get(key)
            if isinstance(value, str):
                return value
    return ""


def extract_finish_reason(response: Any) -> str | None:
    """Extract a finish reason if the host provides one."""
    if not isinstance(response, Mapping):
        return None
    for key in ("finish_reason", "finishReason", "finish"):
        value = response.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip().lower()
    return None


class SettingsHost(Protocol):
    """Host hooks implemented by the MaiBot plugin (``plugin.py``)."""

    async def bot_identity(self) -> tuple[str, str]:
        """Return MaiBot's ``(nickname, personality)``."""

    async def llm_options(self) -> list[tuple[str, str]]:
        """Return ``(task_name, label)`` for available LLM tasks."""

    async def generate_narration(
        self,
        *,
        system_prompt: str,
        prompt: str,
        task_name: str,
        max_tokens: int,
    ) -> dict[str, Any]:
        """Generate narration text through MaiBot's LLM capability."""

    async def apply_config(self, changes: Mapping[str, Any]) -> None:
        """Persist adapter config changes to the plugin's own config file."""


class _LockedSettingsBackend:
    """Factory placeholder replaced below after importing settings_server_py."""


def _make_locked_backend_class(settings_module: Any) -> type:
    base = settings_module.WorldSettingsBackend

    class LockedSettingsBackend(base):  # type: ignore[misc, valid-type]
        """Serialize settings backend calls with the adapter world lock."""

        def __init__(self, world: Any, hooks: Any, lock: threading.RLock) -> None:
            self._world_lock = lock
            super().__init__(world, body_id=BODY_ID, hooks=hooks)

        def get_status(self) -> Any:
            with self._world_lock:
                return super().get_status()

        def get_timeline(self, query: Any = None) -> Any:
            with self._world_lock:
                return super().get_timeline(query)

        async def get_bootstrap(self) -> Any:
            with self._world_lock:
                return await super().get_bootstrap()

        async def update_settings(self, patch: Any) -> Any:
            with self._world_lock:
                return await super().update_settings(patch)

        async def action(self, action: str, args: Any = None) -> Any:
            with self._world_lock:
                return await super().action(action, args)

    return LockedSettingsBackend


class _AdapterSettingsBackend:
    """Expose MaiBot adapter settings in the SuperManure settings WebUI."""

    def __init__(self, runtime: "SuperManureRuntime") -> None:
        self._runtime = runtime

    def read(self) -> dict[str, Any]:
        return self._runtime._adapter_settings_read()

    def apply(self, patch: Any) -> dict[str, Any]:
        return self._runtime._adapter_settings_apply(patch)


class SuperManureRuntime:
    """Owns the shared world, its tick/save loops, narration pump and server."""

    def __init__(
        self,
        *,
        data_dir: str | Path,
        config: Mapping[str, Any],
        host: SettingsHost,
        logger: Any | None = None,
        packages_dir: str | Path | None = None,
        version: str = "0.1.0",
    ) -> None:
        self.data_dir = Path(data_dir)
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.host = host
        self.logger: LoggerLike = _LoggerAdapter(logger)
        self.version = version

        self.core, self.settings = load_packages(packages_dir)
        self._locked_backend_cls = _make_locked_backend_class(self.settings)

        self.config_file = self.data_dir / "adapter-config.json"
        self.identity_file = self.data_dir / "maibot-identity.json"
        self.config: dict[str, Any] = dict(config)
        self._config_overrides: dict[str, Any] = {}
        self._load_adapter_config()

        self.lock = threading.RLock()
        self.world_file = self.data_dir / "world.json"
        self.token_file = self.data_dir / "settings-token.txt"
        self.token = self._load_or_create_token()

        self.paused = False
        self._dirty = True
        self._stopping = False
        self._started = False
        self._loop: asyncio.AbstractEventLoop | None = None
        self._wake_event: asyncio.Event | None = None
        self._tick_task: asyncio.Task[Any] | None = None
        self._save_task: asyncio.Task[Any] | None = None
        self._pump_task: asyncio.Task[Any] | None = None

        self._narration_queue: deque[tuple[Any, int]] = deque()
        self._narration_busy = False
        self._narration_generation = 0
        self._current_narration: tuple[Any, int] | None = None

        self._server_handle: Any = None
        self._server_lock = threading.Lock()

        with self.lock:
            self.world = self._load_world()
            self.world.ensure_body(BODY_ID)

        self.adapter_settings = _AdapterSettingsBackend(self)
        self.backend = self._locked_backend_cls(self.world, self._build_hooks(), self.lock)
        self.save_now()

    # -- configuration helpers ---------------------------------------------

    def _load_adapter_config(self) -> None:
        if not self.config_file.is_file():
            return
        try:
            raw = json.loads(self.config_file.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return
        if not isinstance(raw, dict):
            return
        for key in CONFIG_KEYS:
            if key in raw:
                self.config[key] = raw[key]
                self._config_overrides[key] = raw[key]

    def refresh_defaults(self, defaults: Mapping[str, Any]) -> None:
        """Apply plugin config defaults for keys not overridden from WebUI."""
        for key in CONFIG_KEYS:
            if key in defaults and key not in self._config_overrides:
                self.config[key] = defaults[key]

    def config_value(self, key: str, default: Any = None) -> Any:
        value = nested_value(self.config, key, default)
        return default if value is None else value

    def config_str(self, key: str, default: str = "") -> str:
        value = self.config_value(key, default)
        return value.strip() if isinstance(value, str) else default

    def config_enabled(self) -> bool:
        return bool(self.config_value("simulation.enabled", True))

    def sync_identity_enabled(self) -> bool:
        return bool(self.config_value("persona.sync_from_maibot", True))

    def inject_role_state_enabled(self) -> bool:
        return bool(self.config_value("role_state.inject", True))

    def narration_task_name(self) -> str:
        return self.config_str("narration.task_name") or DEFAULT_LLM_TASK

    def narration_max_tokens(self) -> int:
        raw = self.config_value("narration.max_tokens", DEFAULT_NARRATION_MAX_TOKENS)
        if valid_narration_max_tokens(raw):
            return int(raw)
        return DEFAULT_NARRATION_MAX_TOKENS

    def settings_port(self) -> int:
        env_port = os.environ.get("SUPERMANURE_SETTINGS_PORT", "").strip()
        raw: Any = env_port if env_port else self.config_value("settings.port", DEFAULT_SETTINGS_PORT)
        try:
            value = float(raw)
        except (TypeError, ValueError):
            return DEFAULT_SETTINGS_PORT
        if not math.isfinite(value) or value < 0 or value > 65535:
            return DEFAULT_SETTINGS_PORT
        return int(value)

    def _set_config(self, changes: Mapping[str, Any]) -> str | None:
        """Persist settings WebUI changes; returns an error message on failure."""
        missing = object()
        with self.lock:
            previous = {key: self.config.get(key, missing) for key in changes}
            previous_overrides = dict(self._config_overrides)
            try:
                for key, value in changes.items():
                    if key not in CONFIG_KEYS:
                        raise ValueError(f"不支持的设置项: {key}")
                    self.config[key] = value
                    self._config_overrides[key] = value
                payload = json.dumps(self._config_overrides, ensure_ascii=False, indent=2)
                temporary = self.config_file.with_name(self.config_file.name + ".tmp")
                temporary.write_text(payload, encoding="utf-8")
                os.replace(temporary, self.config_file)
                self._schedule_on_loop(lambda: self._notify_config_saved(changes))
            except Exception as error:  # noqa: BLE001 - surfaced to settings UI
                self.config = {**self.config, **{
                    key: (self.config[key] if old is missing else old)
                    for key, old in previous.items()
                }}
                self._config_overrides = previous_overrides
                return message_of(error)
        return None

    def _notify_config_saved(self, changes: Mapping[str, Any]) -> None:
        task = self._loop.create_task(self.host.apply_config(changes)) if self._loop else None
        if task is not None:
            task.add_done_callback(self._log_config_save_error)

    @staticmethod
    def _log_config_save_error(task: asyncio.Task[Any]) -> None:
        if task.cancelled():
            return
        error = task.exception()
        if error is not None:
            logging.getLogger("supermanure.maibot").warning(
                f"[supermanure] failed to mirror config to MaiBot: {message_of(error)}"
            )

    # -- identity sync ------------------------------------------------------

    def _read_identity(self) -> tuple[str, str]:
        try:
            raw = json.loads(self.identity_file.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                name = raw.get("name")
                description = raw.get("description")
                if isinstance(name, str) and isinstance(description, str):
                    return name, description
        except (OSError, ValueError):
            pass
        return "", ""

    def _write_identity(self, name: str, description: str) -> None:
        try:
            self.identity_file.write_text(
                json.dumps({"name": name, "description": description}, ensure_ascii=False, indent=2),
                encoding="utf-8",
            )
        except OSError as error:
            self.logger.warn(f"[supermanure] failed to save identity: {message_of(error)}")

    def apply_bot_identity(self, name: str, description: str, *, initial: bool = False) -> None:
        """Sync MaiBot nickname/personality into the world body when safe."""
        if not self.sync_identity_enabled() or not name.strip():
            return
        name = name.strip()
        description = description.strip()
        previous_name, previous_description = self._read_identity()
        with self.lock:
            body = self.world.ensure_body(BODY_ID)
            unchanged = (
                body.name == previous_name and body.description.strip() == previous_description
            )
            if not initial and not unchanged:
                return
            if initial and body.name not in ("", "N", "缄钥铃") and not unchanged:
                # Loaded an existing world with a custom persona: keep it.
                self._write_identity(body.name, body.description)
                return
            body.name = name
            body.description = description
            self._dirty = True
        self._write_identity(name, description)
        self.save_now()

    # -- persistence -------------------------------------------------------

    def _load_or_create_token(self) -> str:
        try:
            existing = self.token_file.read_text(encoding="utf-8").strip()
            if len(existing) >= 32:
                return existing
        except OSError:
            pass
        token = secrets.token_hex(32)
        try:
            self.token_file.write_text(token, encoding="utf-8")
            with contextlib.suppress(OSError):
                os.chmod(self.token_file, 0o600)
        except OSError as error:
            self.logger.warn(f"[supermanure] failed to persist settings token: {message_of(error)}")
        return token

    def _load_world(self) -> Any:
        if not self.world_file.is_file():
            return self.core.World()
        try:
            raw = json.loads(self.world_file.read_text(encoding="utf-8"))
            world = self.core.World.from_json(raw)
            if self.core.upgrade_legacy_defaults(world):
                self.logger.info("[supermanure] upgraded untouched legacy persona and narration defaults")
            self.logger.info(f"[supermanure] loaded world from {self.world_file}")
            return world
        except Exception as error:  # noqa: BLE001 - recover from corrupt files
            backup = self.world_file.with_name(f"{self.world_file.name}.corrupt-{int(time.time() * 1000)}")
            try:
                os.replace(self.world_file, backup)
                self.logger.warn(
                    f"[supermanure] world snapshot was unreadable ({message_of(error)}); "
                    f"backed up to {backup}"
                )
            except OSError:
                self.logger.warn(
                    f"[supermanure] world snapshot was unreadable ({message_of(error)}); starting fresh"
                )
            return self.core.World()

    def save_now(self) -> bool:
        """Atomically write ``world.json`` under the adapter lock."""
        with self.lock:
            try:
                payload = json.dumps(self.world.to_json(), ensure_ascii=False)
                temporary = self.world_file.with_name(self.world_file.name + ".tmp")
                temporary.write_text(payload, encoding="utf-8")
                os.replace(temporary, self.world_file)
                self._dirty = False
                return True
            except Exception as error:  # noqa: BLE001 - logged, never raised
                self.logger.warn(f"[supermanure] failed to save world: {message_of(error)}")
                return False

    # -- settings server ---------------------------------------------------

    def ensure_server(self) -> Any:
        """Start (once) and return the local settings server handle."""
        with self._server_lock:
            if self._server_handle is not None:
                return self._server_handle
            handle = self.settings.create_settings_server(
                backend=self.backend,
                token=self.token,
                host="127.0.0.1",
                port=self.settings_port(),
                logger=self.logger,
            )
            self._server_handle = handle
            self.logger.info(f"[supermanure] settings page: {handle.link_url}")
            return handle

    def _close_server(self) -> None:
        with self._server_lock:
            handle = self._server_handle
            self._server_handle = None
        if handle is not None:
            try:
                handle.close()
            except Exception as error:  # noqa: BLE001 - shutdown must continue
                self.logger.warn(f"[supermanure] failed to close settings server: {message_of(error)}")

    def link_payload(self) -> dict[str, Any]:
        """Return the tokenized settings page link and related paths."""
        handle = self.ensure_server()
        return {
            "ok": True,
            "url": handle.link_url,
            "linkUrl": handle.link_url,
            "port": handle.port,
            "dataDir": str(self.data_dir),
            "tokenFile": str(self.token_file),
        }

    # -- backend hooks -----------------------------------------------------

    def _build_hooks(self) -> Any:
        hooks_cls = self.settings.WorldBackendHooks
        return hooks_cls(
            title=SETTINGS_TITLE,
            description=SETTINGS_DESCRIPTION,
            adapter_settings=self.adapter_settings,
            is_paused=lambda: self.paused,
            pause=self.pause,
            resume=self.resume,
            reset=self.reset_in_place,
            on_settings_applied=self._on_settings_applied,
            save=lambda: self.save_now(),
            adapter_info=self._adapter_info,
            extra_status=self._extra_status,
            on_narration_requested=self._on_narration_requested,
        )

    def pause(self) -> None:
        self.paused = True
        self._signal_wake()

    def resume(self) -> None:
        self.paused = False
        self._signal_wake()

    def _on_settings_applied(self, applied: list[str]) -> None:
        if "world.tps" in applied:
            self._signal_wake()
        self.save_now()

    def _adapter_info(self) -> dict[str, Any]:
        return {
            "runtime": "MaiBot",
            "version": self.version,
            "dataDir": str(self.data_dir),
            "narrationTask": self.narration_task_name(),
            "narrationMaxTokens": self.narration_max_tokens(),
            "syncIdentity": self.sync_identity_enabled(),
            "injectRoleState": self.inject_role_state_enabled(),
        }

    def _extra_status(self) -> dict[str, Any]:
        return {
            "dataDir": str(self.data_dir),
            "pendingNarration": len(self._narration_queue),
        }

    def _on_narration_requested(self) -> None:
        self._schedule_on_loop(self._drain_narrations)

    # -- adapter settings (SuperManure WebUI) ------------------------------

    def _adapter_settings_read(self) -> dict[str, Any]:
        current_task = self.narration_task_name()
        groups = [
            {
                "id": "maibot-adapter",
                "title": "MaiBot 适配器设置",
                "description": "控制世界推进、MaiBot 人设同步、角色状态注入与叙事模型；与 MaiBot 插件配置共享同一份设置。",
                "fields": [
                    {
                        "id": "maibot.enabled",
                        "label": "启用世界推进",
                        "type": "boolean",
                        "description": "关闭后停止自动 tick（查询、叙事与设置仍可使用），等同于暂停。",
                    },
                    {
                        "id": "maibot.syncIdentity",
                        "label": "同步 MaiBot 名称与人设",
                        "type": "boolean",
                        "description": "新建世界时把 MaiBot 机器人名称作为角色名、人格设定作为人设描述；已自定义的人设不会被覆盖。",
                    },
                    {
                        "id": "maibot.injectRoleState",
                        "label": "注入角色状态到回复要求",
                        "type": "boolean",
                        "description": "每轮 MaiBot 回复前把角色状态快照与关注提醒追加到回复要求。",
                    },
                    {
                        "id": "maibot.narrationTask",
                        "label": "叙事模型任务",
                        "type": "enum",
                        "options": [{"value": current_task, "label": current_task}],
                        "description": "仅用于时间线点击“生成叙事”时的后台文本生成，默认 utils。",
                    },
                    {
                        "id": "maibot.narrationMaxTokens",
                        "label": "叙事最大输出（tokens）",
                        "type": "number",
                        "min": MIN_NARRATION_MAX_TOKENS,
                        "max": MAX_NARRATION_MAX_TOKENS,
                        "step": 64,
                        "integer": True,
                        "description": (
                            f"默认 {DEFAULT_NARRATION_MAX_TOKENS}；若因 max-tokens 被截断会自动提高上限重试，"
                            "仍被截断则报错且不保存半截文本。"
                        ),
                    },
                ],
            }
        ]
        return {"schema": groups, "values": {
            "maibot.enabled": self.config_enabled(),
            "maibot.syncIdentity": self.sync_identity_enabled(),
            "maibot.injectRoleState": self.inject_role_state_enabled(),
            "maibot.narrationTask": current_task,
            "maibot.narrationMaxTokens": self.narration_max_tokens(),
        }}

    async def adapter_settings_schema_options(self) -> dict[str, Any]:
        """Return dynamic option lists for the embedded settings page."""
        try:
            options = await self.host.llm_options()
        except Exception as error:  # noqa: BLE001 - best effort
            self.logger.warn(f"[supermanure] failed to list LLM tasks: {message_of(error)}")
            options = [(DEFAULT_LLM_TASK, DEFAULT_LLM_TASK)]
        if not options:
            options = [(DEFAULT_LLM_TASK, DEFAULT_LLM_TASK)]
        return {"maibot.narrationTask": [{"value": key, "label": label} for key, label in options]}

    def _adapter_settings_apply(self, patch: Any) -> dict[str, Any]:
        values = self._adapter_settings_read()["values"]
        if not isinstance(patch, Mapping):
            return {
                "ok": False,
                "applied": [],
                "errors": [{"field": "*", "message": "设置补丁必须是对象"}],
                "values": values,
            }
        errors: list[dict[str, str]] = []
        changes: dict[str, Any] = {}
        applied: list[str] = []
        for key, value in patch.items():
            if key in ("maibot.enabled", "maibot.syncIdentity", "maibot.injectRoleState"):
                if not isinstance(value, bool):
                    errors.append({"field": key, "message": "必须是布尔值"})
                    continue
                changes[{
                    "maibot.enabled": "simulation.enabled",
                    "maibot.syncIdentity": "persona.sync_from_maibot",
                    "maibot.injectRoleState": "role_state.inject",
                }[key]] = value
                applied.append(key)
            elif key == "maibot.narrationTask":
                if not isinstance(value, str) or not value.strip():
                    errors.append({"field": key, "message": "必须是非空字符串"})
                    continue
                changes["narration.task_name"] = value.strip()
                applied.append(key)
            elif key == "maibot.narrationMaxTokens":
                if not valid_narration_max_tokens(value):
                    errors.append({"field": key, "message": "必须是 64–32768 的整数"})
                    continue
                changes["narration.max_tokens"] = int(value)
                applied.append(key)
            else:
                errors.append({"field": str(key), "message": "未知设置项"})
        if errors:
            return {"ok": False, "applied": [], "errors": errors, "values": values}
        error = self._set_config(changes)
        if error is not None:
            return {
                "ok": False,
                "applied": [],
                "errors": [{"field": "*", "message": f"保存设置失败：{error}"}],
                "values": values,
            }
        if "simulation.enabled" in changes:
            self._signal_wake()
        if "persona.sync_from_maibot" in changes and changes["persona.sync_from_maibot"]:
            task = self._loop.create_task(self._sync_identity_now()) if self._loop else None
            if task is not None:
                task.add_done_callback(self._log_config_save_error)
        return {
            "ok": True,
            "applied": applied,
            "errors": [],
            "values": self._adapter_settings_read()["values"],
        }

    async def _sync_identity_now(self) -> None:
        name, description = await self.host.bot_identity()
        self.apply_bot_identity(name, description, initial=False)

    # -- world operations --------------------------------------------------

    @staticmethod
    def _operation_mutates(operation: str, params: Mapping[str, Any] | None) -> bool:
        if operation not in READ_ONLY_OPERATIONS:
            return True
        if operation == "creative":
            return isinstance(params, Mapping) and "creative" in params
        return False

    def run_operation(self, operation: str, params: Mapping[str, Any] | None = None) -> Any:
        """Run a core operation under the adapter lock and persist mutations."""
        with self.lock:
            result = self.core.run_operation(
                self.world, BODY_ID, operation, dict(params) if params else None
            )
            if result.ok and self._operation_mutates(operation, params):
                self._dirty = True
                self.save_now()
            return result

    def complete_narration_for_test(self, body_id: str, event_id: int, text: str) -> bool:
        """Test helper: record narration text without invoking a model."""
        with self.lock:
            return bool(self.world.complete_narration(body_id, event_id, text))

    def reset_in_place(self) -> None:
        """Reset the world while keeping the same settings and monotonic ids."""
        with self.lock:
            self._narration_generation += 1
            self._narration_queue.clear()
            current = self._current_narration
            self._current_narration = None
            if current is not None:
                request, _ = current
                self.world.fail_narration(request.bodyId, request.eventId, "生成被中断（世界已重制）")
            self.world.fail_all_pending_narrations("世界已重制")
            self.world.reset()
            self.world.ensure_body(BODY_ID)
            self._dirty = True
        self._signal_wake()

    def _tick_once(self) -> None:
        with self.lock:
            if self.paused or self._stopping:
                return
            self.world.tick(1)
            self._dirty = True
        self._drain_narrations()

    # -- narration pump ----------------------------------------------------

    def _drain_narrations(self) -> None:
        requests: list[Any] = []
        with self.lock:
            requests = list(self.world.take_narration_requests())
            for request in requests:
                if len(self._narration_queue) >= MAX_NARRATION_QUEUE:
                    self.world.fail_narration(
                        request.bodyId, request.eventId, "文本生成队列已满，丢弃本次请求"
                    )
                    self._dirty = True
                else:
                    self._narration_queue.append((request, self._narration_generation))
        if requests:
            self._ensure_pump()

    def _ensure_pump(self) -> None:
        if self._narration_busy or self._stopping:
            return
        loop = self._loop
        if loop is None or loop.is_closed():
            return
        if self._pump_task is None or self._pump_task.done():
            self._pump_task = loop.create_task(self._pump_narrations())

    async def _pump_narrations(self) -> None:
        if self._narration_busy:
            return
        self._narration_busy = True
        try:
            while not self._stopping and self._narration_queue:
                item = self._narration_queue.popleft()
                request, generation = item
                if generation != self._narration_generation:
                    continue
                self._current_narration = item
                try:
                    await self._process_narration(request, generation)
                except asyncio.CancelledError:
                    raise
                except Exception as error:  # noqa: BLE001 - report on the event
                    message = message_of(error)
                    self.logger.warn(f"[supermanure] narration failed: {message}")
                    if generation == self._narration_generation and not self._stopping:
                        with self.lock:
                            self.world.fail_narration(request.bodyId, request.eventId, message)
                            self._dirty = True
                        self.save_now()
                finally:
                    if self._current_narration is item:
                        self._current_narration = None
        finally:
            self._narration_busy = False

    async def _process_narration(self, request: Any, generation: int) -> None:
        max_tokens = self.narration_max_tokens()
        task_name = self.narration_task_name()
        text = ""
        for attempt in range(NARRATION_TRUNCATION_RETRIES + 1):
            response = await self.host.generate_narration(
                system_prompt=request.system,
                prompt=request.prompt,
                task_name=task_name,
                max_tokens=max_tokens,
            )
            if not isinstance(response, Mapping) or not response.get("success", False):
                detail = response.get("error", "") if isinstance(response, Mapping) else ""
                raise RuntimeError(f"MaiBot 模型调用失败: {detail or '未知错误'}")
            finish_kind = extract_finish_reason(response)
            completion_tokens = response.get("completion_tokens")
            hit_limit = finish_kind == "max-tokens" or (
                finish_kind is None
                and isinstance(completion_tokens, int)
                and completion_tokens >= max_tokens
            )
            if hit_limit:
                next_limit = min(MAX_NARRATION_MAX_TOKENS, max_tokens * 2)
                if attempt >= NARRATION_TRUNCATION_RETRIES or next_limit <= max_tokens:
                    raise RuntimeError(
                        f"叙事文本达到最大输出上限（{max_tokens} tokens），仍被截断。"
                        "请在叙事设置中提高“叙事最大输出”后重试。"
                    )
                self.logger.warn(
                    f"[supermanure] narration hit max-tokens at {max_tokens}; retrying with {next_limit}"
                )
                max_tokens = next_limit
                continue
            text = (await extract_response_text(response)).strip()
            if not text:
                detail = f"（finish={finish_kind}）" if finish_kind else ""
                raise RuntimeError(f"模型返回空文本{detail}")
            break
        if not text:
            raise RuntimeError("模型返回空文本")
        if self._stopping or generation != self._narration_generation:
            return
        with self.lock:
            self.world.complete_narration(request.bodyId, request.eventId, text)
            self._dirty = True
        self.save_now()

    def pending_narration_count(self) -> int:
        with self.lock:
            return len(self._narration_queue) + (1 if self._current_narration is not None else 0)

    # -- summaries for the plugin view -------------------------------------

    def role_state_prompt(self) -> str:
        """Compact role status snapshot injected into MaiBot replyer prompts."""
        with self.lock:
            return self.core.build_role_state_report(self.world, BODY_ID)

    def summary_payload(self) -> dict[str, Any]:
        """Compact status for the MaiBot WebUI page."""
        with self.lock:
            body = self.core.get_body_summary(self.world, BODY_ID)
            ticker = ""
            try:
                ticker = self.core.e_ticker_status(self.world)
            except Exception:  # noqa: BLE001 - optional display text
                ticker = ""
            handle = self._server_handle
            link_url = handle.link_url if handle is not None else None
            return {
                "ok": True,
                "paused": bool(self.paused),
                "enabled": self.config_enabled(),
                "ticker": ticker,
                "world": {
                    "elapsed": self.world.elapsed,
                    "tps": self.world.settings.tps,
                    "nextEventId": self.world.nextEventId,
                },
                "body": {
                    "name": body.get("name"),
                    "description": body.get("description"),
                    "day": body.get("day"),
                    "dayTick": body.get("dayTick"),
                    "saturation": body.get("saturation"),
                    "urination": body.get("urination"),
                    "inToilet": body.get("inToilet"),
                    "stomachCount": body.get("stomachCount"),
                    "diningCount": body.get("diningCount"),
                    "solidTokenCount": body.get("solidTokenCount"),
                    "gasTokenCount": body.get("gasTokenCount"),
                    "timelineCount": body.get("timelineCount"),
                    "toilet": body.get("toilet"),
                    "lastMessage": body.get("lastMessage"),
                    "lastGenerationError": body.get("lastGenerationError"),
                },
                "pendingNarration": self.pending_narration_count(),
                "dataDir": str(self.data_dir),
                "linkUrl": link_url,
                "narration": {
                    "taskName": self.narration_task_name(),
                    "maxTokens": self.narration_max_tokens(),
                },
                "worldFile": str(self.world_file),
            }

    # -- lifecycle ---------------------------------------------------------

    def _signal_wake(self) -> None:
        loop = self._loop
        if loop is None or loop.is_closed():
            return

        def _set() -> None:
            if self._wake_event is not None:
                self._wake_event.set()

        try:
            loop.call_soon_threadsafe(_set)
        except RuntimeError:
            pass

    def _schedule_on_loop(self, callback: Callable[[], None]) -> None:
        loop = self._loop
        if loop is not None and not loop.is_closed():
            try:
                loop.call_soon_threadsafe(callback)
                return
            except RuntimeError:
                pass
        callback()

    def _tick_delay(self) -> float:
        raw = 20.0
        try:
            with self.lock:
                raw = float(self.world.settings.tps or 20)
        except (TypeError, ValueError):
            raw = 20.0
        if not math.isfinite(raw) or raw <= 0:
            raw = 20.0
        tps = max(1.0, min(1000.0, raw))
        delay_ms = max(4.0, math.floor(1000.0 / tps))
        return delay_ms / 1000.0

    async def _tick_loop(self) -> None:
        assert self._wake_event is not None
        try:
            while not self._stopping:
                try:
                    if self.paused or not self.config_enabled():
                        self._wake_event.clear()
                        await self._wake_event.wait()
                        continue
                    delay = self._tick_delay()
                    self._wake_event.clear()
                    try:
                        await asyncio.wait_for(self._wake_event.wait(), timeout=delay)
                        continue
                    except asyncio.TimeoutError:
                        pass
                    if self.paused or self._stopping:
                        continue
                    self._tick_once()
                except asyncio.CancelledError:
                    raise
                except Exception as error:  # noqa: BLE001 - keep ticking
                    self.logger.warn(f"[supermanure] tick failed: {message_of(error)}")
                    await asyncio.sleep(0.1)
        except asyncio.CancelledError:
            raise

    async def _save_loop(self) -> None:
        try:
            while not self._stopping:
                await asyncio.sleep(SAVE_INTERVAL_SECONDS)
                if self._dirty:
                    self.save_now()
        except asyncio.CancelledError:
            raise

    async def start(self) -> None:
        """Bind the settings server and start tick/save loops on the loop."""
        if self._started:
            return
        self._started = True
        self._stopping = False
        loop = asyncio.get_running_loop()
        self._loop = loop
        self._wake_event = asyncio.Event()
        try:
            self.ensure_server()
        except Exception as error:  # noqa: BLE001 - plugin keeps working
            self.logger.warn(f"[supermanure] settings server failed: {message_of(error)}")
        if self._dirty:
            self.save_now()
        self._tick_task = loop.create_task(self._tick_loop())
        self._save_task = loop.create_task(self._save_loop())

    async def shutdown(self) -> None:
        """Stop loops, fail pending narrations, save the world, close server."""
        self._stopping = True
        self._signal_wake()
        self._narration_generation += 1
        queued = list(self._narration_queue)
        self._narration_queue.clear()
        current = self._current_narration
        self._current_narration = None
        with self.lock:
            for request, _ in queued:
                self.world.fail_narration(request.bodyId, request.eventId, "生成被中断（插件卸载）")
            if current is not None:
                request, _ = current
                self.world.fail_narration(request.bodyId, request.eventId, "生成被中断（插件卸载）")
            self.world.fail_all_pending_narrations("生成被中断（插件卸载）")
            self._dirty = True

        pump = self._pump_task
        self._pump_task = None
        if pump is not None and not pump.done():
            pump.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await pump

        for task in (self._tick_task, self._save_task):
            if task is not None and not task.done():
                task.cancel()
        for task in (self._tick_task, self._save_task):
            if task is not None:
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await task
        self._tick_task = None
        self._save_task = None

        self.save_now()
        self._close_server()
        self._loop = None
        self._wake_event = None
        self._started = False
