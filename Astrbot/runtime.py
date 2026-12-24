"""AstrBot adapter runtime for SuperManure.

Framework-independent glue between AstrBot and the Python port packages in
``packages_py`` (``core_py`` + ``settings_server_py``).  The AstrBot plugin in
``main.py`` only wires events / tools / Web APIs into this runtime.

Responsibilities:

* locate and import ``core_py`` / ``settings_server_py``;
* keep one shared ``world.json`` (and settings token) in the plugin data dir;
* advance ``world.tick(1)`` on the host event loop at ``world.settings.tps``;
* serialize world access between the asyncio tick loop and the settings HTTP
  worker threads with a re-entrant lock (wrapping ``WorldSettingsBackend``);
* drain lazy narration requests sequentially through the host LLM provider,
  combining the selected AstrBot persona prompt with the core narration prompt;
  each request passes the configured max-tokens limit, retries with a higher
  limit when the response is truncated, and rejects truncated output;
* expose the AstrBot narration model / persona / max tokens as adapter settings
  in the SuperManure WebUI (stored in the AstrBot plugin config).
"""

from __future__ import annotations

import asyncio
import contextlib
import copy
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

PROVIDER_CONFIG_KEY = "narrationProviderId"
PERSONA_CONFIG_KEY = "narrationPersonaId"
MAX_TOKENS_CONFIG_KEY = "narrationMaxTokens"
PROVIDER_FIELD = "astrbot.narrationProvider"
PERSONA_FIELD = "astrbot.narrationPersona"
MAX_TOKENS_FIELD = "astrbot.narrationMaxTokens"
DEFAULT_NARRATION_MAX_TOKENS = 1024
MIN_NARRATION_MAX_TOKENS = 64
MAX_NARRATION_MAX_TOKENS = 32768
NARRATION_TRUNCATION_RETRIES = 3

SETTINGS_TITLE = "超级肥料插件"
SETTINGS_DESCRIPTION = "SuperManure · 身体模拟设置"

#: Operations that never mutate the world (``creative`` is read-only unless a
#: ``creative`` request is supplied in the parameters).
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
    """Normalize AstrBot / stdlib loggers to ``info`` / ``warn`` / ``error``."""

    def __init__(self, logger: Any | None) -> None:
        self._logger = logger if logger is not None else logging.getLogger(
            "supermanure.astrbot"
        )

    def info(self, message: str) -> None:
        self._logger.info(message)

    def warn(self, message: str) -> None:
        method = getattr(self._logger, "warning", None) or getattr(
            self._logger, "warn", None
        )
        if method is not None:
            method(message)

    def warning(self, message: str) -> None:
        self.warn(message)

    def error(self, message: str) -> None:
        self._logger.error(message)


def load_packages(
    explicit: str | Path | None = None,
) -> tuple[Any, Any]:
    """Import and return ``(core_py, settings_server_py)``.

    Search order: ``explicit`` argument, ``SUPERMANURE_PACKAGES_PY`` env var,
    ``<plugin>/packages_py``, then ``packages_py`` beside any ancestor of the
    plugin directory or the current working directory.  If nothing matches,
    fall back to modules already importable from ``sys.path``.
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
        return (
            importlib.import_module("core_py"),
            importlib.import_module("settings_server_py"),
        )

    try:
        return (
            importlib.import_module("core_py"),
            importlib.import_module("settings_server_py"),
        )
    except ImportError as error:
        joined = "\n  - ".join(searched) or "(none)"
        raise RuntimeError(
            "无法定位 SuperManure 的 packages_py（需同时包含 core_py 与 "
            "settings_server_py）。可将 packages_py 放在插件目录/仓库根目录，或设置环境变量 "
            f"SUPERMANURE_PACKAGES_PY。已检查：\n  - {joined}"
        ) from error


def resolve_data_dir(config: Mapping[str, Any], default_dir: str | Path) -> Path:
    """Resolve the data directory: env override > plugin config > default."""
    env_dir = os.environ.get("SUPERMANURE_DATA_DIR", "").strip()
    if env_dir:
        return Path(env_dir).expanduser()
    raw = config.get("dataDir") if isinstance(config, Mapping) else None
    if isinstance(raw, str) and raw.strip():
        path = Path(raw.strip()).expanduser()
        if not path.is_absolute():
            path = Path(default_dir) / path
        return path
    return Path(default_dir)


def compose_narration_system_prompt(
    persona_prompt: str | None,
    core_system: str | None,
) -> str:
    """Combine the AstrBot persona prompt with the core narration prompt."""
    parts: list[str] = []
    for value in (persona_prompt, core_system):
        if isinstance(value, str) and value.strip():
            parts.append(value.strip())
    return "\n\n".join(parts)


def extract_response_text(response: Any) -> str:
    """Extract plain text from an AstrBot ``LLMResponse`` or similar object."""
    if response is None:
        return ""
    if isinstance(response, str):
        return response
    if isinstance(response, Mapping):
        for key in ("completion_text", "text", "content"):
            value = response.get(key)
            if isinstance(value, str):
                return value
        return ""
    text = getattr(response, "completion_text", None)
    if isinstance(text, str):
        return text
    text = getattr(response, "text", None)
    return text if isinstance(text, str) else ""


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


def _read_field(value: Any, name: str, default: Any = None) -> Any:
    if isinstance(value, Mapping):
        return value.get(name, default)
    return getattr(value, name, default)


def normalize_finish_reason(value: Any) -> str | None:
    """Normalize provider finish/stop reasons; map truncation to ``max-tokens``."""
    if value is None:
        return None
    enum_value = getattr(value, "value", None)
    enum_name = getattr(value, "name", None)
    if isinstance(enum_value, str) and enum_value:
        text = enum_value
    elif isinstance(enum_name, str) and enum_name:
        text = enum_name
    else:
        text = str(value)
    text = text.strip()
    if not text:
        return None
    lower = text.lower()
    if lower.startswith("finishreason."):
        lower = lower.split(".", 1)[1]
    if (
        lower in {"length", "max-tokens", "max_tokens", "max_output_tokens"}
        or lower.endswith("max_tokens")
    ):
        return "max-tokens"
    return lower


def extract_finish_reason(response: Any) -> str | None:
    """Best-effort finish reason from an AstrBot ``LLMResponse``."""
    if response is None:
        return None
    for attribute in ("finish_reason", "stop_reason"):
        reason = normalize_finish_reason(_read_field(response, attribute))
        if reason:
            return reason
    raw = _read_field(response, "raw_completion")
    if raw is None:
        return None
    status = normalize_finish_reason(_read_field(raw, "status"))
    if status == "incomplete":
        details = _read_field(raw, "incomplete_details")
        reason = normalize_finish_reason(_read_field(details, "reason"))
        return reason or "incomplete"
    choices = _read_field(raw, "choices")
    if isinstance(choices, (list, tuple)) and choices:
        reason = normalize_finish_reason(_read_field(choices[0], "finish_reason"))
        if reason:
            return reason
    reason = normalize_finish_reason(_read_field(raw, "stop_reason"))
    if reason:
        return reason
    candidates = _read_field(raw, "candidates")
    if isinstance(candidates, (list, tuple)) and candidates:
        reason = normalize_finish_reason(_read_field(candidates[0], "finish_reason"))
        if reason:
            return reason
    return None


def extract_reasoning_chars(response: Any) -> int:
    """Count reasoning characters returned alongside an empty answer."""
    reasoning = _read_field(response, "reasoning_content")
    return len(reasoning) if isinstance(reasoning, str) else 0


def _provider_type_id(provider: Any) -> str:
    meta_method = getattr(provider, "meta", None)
    if callable(meta_method):
        try:
            type_id = getattr(meta_method(), "type", None)
            if isinstance(type_id, str) and type_id:
                return type_id
        except Exception:  # noqa: BLE001 - provider metadata is optional
            pass
    config = getattr(provider, "provider_config", None)
    if isinstance(config, Mapping):
        type_id = config.get("type")
        if isinstance(type_id, str):
            return type_id
    return ""


def provider_with_max_tokens(provider: Any, max_tokens: int) -> Any:
    """Return a provider view that applies ``max_tokens`` to this request.

    AstrBot's ``Provider.text_chat`` does not forward arbitrary kwargs to the
    HTTP payload for its built-in adapters; they do merge
    ``provider_config['custom_extra_body']`` into every request.  Shallow-copy
    the provider with a per-request config copy so only this narration request
    gets the limit and the shared provider instance is left untouched.
    """
    config = getattr(provider, "provider_config", None)
    if not isinstance(config, Mapping):
        return provider
    try:
        is_responses = "responses" in _provider_type_id(provider).lower()
        extra_key = "max_output_tokens" if is_responses else "max_tokens"
        other_key = "max_tokens" if is_responses else "max_output_tokens"
        existing = config.get("custom_extra_body")
        merged = dict(existing) if isinstance(existing, Mapping) else {}
        merged.pop(other_key, None)
        merged[extra_key] = max_tokens
        new_config = dict(config)
        new_config["custom_extra_body"] = merged
        clone = copy.copy(provider)
        setattr(clone, "provider_config", new_config)
        return clone
    except Exception:  # noqa: BLE001 - fall back to passing max_tokens kwarg
        return provider


class SettingsHost(Protocol):
    """Host hooks implemented by the AstrBot plugin (``main.py``)."""

    def provider_options(self) -> list[tuple[str, str]]:
        """Return ``(provider_id, label)`` for every configured chat provider."""

    def default_provider_id(self) -> str | None:
        """Return the default chat provider id, if any."""

    def default_provider_label(self) -> str | None:
        """Return a display label for the default chat provider, if any."""

    def persona_options(self) -> list[tuple[str, str]]:
        """Return ``(persona_id, label)`` for every AstrBot persona."""

    def default_persona_name(self) -> str | None:
        """Return the currently selected default persona name, if any."""

    def save_config(self) -> None:
        """Persist the AstrBot plugin config mapping after runtime updates."""

    async def resolve_narration_provider(
        self, umo: str | None, configured_id: str
    ) -> Any:
        """Return the provider object used for narration ``text_chat`` calls."""

    async def resolve_narration_persona_prompt(
        self, umo: str | None, configured_id: str
    ) -> str:
        """Return the system prompt of the selected persona ('' when none)."""


class _LockedSettingsBackend:
    """Factory placeholder replaced below after importing settings_server_py."""


def _make_locked_backend_class(settings_module: Any) -> type:
    base = settings_module.WorldSettingsBackend

    class LockedSettingsBackend(base):  # type: ignore[misc, valid-type]
        """Serialize every settings backend call with the adapter world lock.

        ``settings_server_py`` handles HTTP requests on worker threads while
        the tick loop runs on AstrBot's asyncio loop.  Holding the adapter's
        re-entrant lock around each backend call keeps world reads/writes
        consistent without changing the backend contract.
        """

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
    """Expose AstrBot narration model / persona choices in the settings WebUI."""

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
        config: Any,
        host: SettingsHost,
        logger: Any | None = None,
        packages_dir: str | Path | None = None,
        version: str = "0.1.0",
    ) -> None:
        self.data_dir = Path(data_dir)
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.config = config if config is not None else {}
        self.host = host
        self.logger: LoggerLike = _LoggerAdapter(logger)
        self.version = version

        self.core, self.settings = load_packages(packages_dir)
        self._locked_backend_cls = _make_locked_backend_class(self.settings)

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
        self.backend = self._locked_backend_cls(
            self.world, self._build_hooks(), self.lock
        )
        self.save_now()

    # -- configuration helpers ---------------------------------------------

    def config_value(self, key: str, default: Any = None) -> Any:
        try:
            value = self.config.get(key, default)
        except AttributeError:
            return default
        return default if value is None else value

    def config_str(self, key: str, default: str = "") -> str:
        value = self.config_value(key, default)
        return value.strip() if isinstance(value, str) else default

    def config_enabled(self) -> bool:
        return bool(self.config_value("enabled", True))

    def narration_max_tokens(self) -> int:
        raw = self.config_value(MAX_TOKENS_CONFIG_KEY, DEFAULT_NARRATION_MAX_TOKENS)
        if valid_narration_max_tokens(raw):
            return int(raw)
        return DEFAULT_NARRATION_MAX_TOKENS

    def settings_port(self) -> int:
        env_port = os.environ.get("SUPERMANURE_SETTINGS_PORT", "").strip()
        raw: Any = env_port if env_port else self.config_value(
            "settingsPort", DEFAULT_SETTINGS_PORT
        )
        try:
            value = float(raw)
        except (TypeError, ValueError):
            return DEFAULT_SETTINGS_PORT
        if not math.isfinite(value) or value < 0 or value > 65535:
            return DEFAULT_SETTINGS_PORT
        return int(value)

    def _set_config(self, changes: Mapping[str, Any]) -> str | None:
        """Persist plugin config changes; returns an error message on failure."""
        missing = object()
        with self.lock:
            previous = {key: self.config.get(key, missing) for key in changes}
            try:
                for key, value in changes.items():
                    self.config[key] = value
                self.host.save_config()
            except Exception as error:  # noqa: BLE001 - surfaced to settings UI
                for key, old in previous.items():
                    if old is missing:
                        self.config.pop(key, None)
                    else:
                        self.config[key] = old
                return message_of(error)
        return None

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
            self.logger.warn(
                f"[supermanure] failed to persist settings token: {message_of(error)}"
            )
        return token

    def _load_world(self) -> Any:
        if not self.world_file.is_file():
            return self.core.World()
        try:
            raw = json.loads(self.world_file.read_text(encoding="utf-8"))
            world = self.core.World.from_json(raw)
            if self.core.upgrade_legacy_defaults(world):
                self.logger.info(
                    "[supermanure] upgraded untouched legacy persona and narration defaults"
                )
            self.logger.info(f"[supermanure] loaded world from {self.world_file}")
            return world
        except Exception as error:  # noqa: BLE001 - recover from corrupt files
            backup = self.world_file.with_name(
                f"{self.world_file.name}.corrupt-{int(time.time() * 1000)}"
            )
            try:
                os.replace(self.world_file, backup)
                self.logger.warn(
                    f"[supermanure] world snapshot was unreadable ({message_of(error)}); "
                    f"backed up to {backup}"
                )
            except OSError:
                self.logger.warn(
                    f"[supermanure] world snapshot was unreadable ({message_of(error)}); "
                    "starting fresh"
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
                self.logger.warn(
                    f"[supermanure] failed to close settings server: {message_of(error)}"
                )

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
        configured_provider = self.config_str(PROVIDER_CONFIG_KEY)
        configured_persona = self.config_str(PERSONA_CONFIG_KEY)
        provider_id: str | None = configured_provider or None
        persona_name: str | None = configured_persona or None
        try:
            if provider_id is None:
                provider_id = self.host.default_provider_id()
        except Exception:  # noqa: BLE001 - info is best-effort
            pass
        try:
            if persona_name is None:
                persona_name = self.host.default_persona_name()
        except Exception:  # noqa: BLE001
            pass
        return {
            "runtime": "AstrBot",
            "version": self.version,
            "dataDir": str(self.data_dir),
            "narrationModel": {
                "provider": provider_id,
                "source": "configured" if configured_provider else "astrbot-default",
            },
            "narrationPersona": {
                "name": persona_name,
                "source": "configured" if configured_persona else "astrbot-default",
            },
            "narrationMaxTokens": self.narration_max_tokens(),
        }

    def _extra_status(self) -> dict[str, Any]:
        return {
            "dataDir": str(self.data_dir),
            "pendingNarration": len(self._narration_queue),
        }

    def _on_narration_requested(self) -> None:
        # Settings HTTP requests run on worker threads; hop onto the host loop.
        self._schedule_on_loop(self._drain_narrations)

    # -- adapter settings (SuperManure WebUI) ------------------------------

    def _adapter_values(self) -> dict[str, Any]:
        return {
            PROVIDER_FIELD: self.config_str(PROVIDER_CONFIG_KEY),
            PERSONA_FIELD: self.config_str(PERSONA_CONFIG_KEY),
            MAX_TOKENS_FIELD: self.narration_max_tokens(),
        }

    def _adapter_settings_read(self) -> dict[str, Any]:
        with self.lock:
            provider_notes = [
                "仅用于时间线叙事的后台文本生成请求，不影响主对话模型。",
                "默认跟随 AstrBot 当前默认对话模型；也可在 AstrBot WebUI 的插件设置中选择。",
            ]
            persona_notes = [
                "生成叙事时会先把所选人格的提示词与叙事系统提示词组合后再请求模型。",
                "默认跟随 AstrBot 当前默认人格；也可在 AstrBot WebUI 的插件设置中选择。",
            ]
            provider_options: list[dict[str, str]] = []
            persona_options: list[dict[str, str]] = []

            default_provider_label: str | None = None
            try:
                default_provider_label = self.host.default_provider_label()
            except Exception:  # noqa: BLE001
                default_provider_label = None
            provider_options.append(
                {
                    "value": "",
                    "label": (
                        f"跟随 AstrBot 当前默认对话模型（当前：{default_provider_label}）"
                        if default_provider_label
                        else "跟随 AstrBot 当前默认对话模型"
                    ),
                }
            )

            current_provider = self.config_str(PROVIDER_CONFIG_KEY)
            seen_providers: set[str] = set()
            try:
                provider_items = list(self.host.provider_options())
            except Exception as error:  # noqa: BLE001
                provider_items = []
                provider_notes.append(f"无法读取 AstrBot 对话模型列表：{message_of(error)}")
            for provider_id, label in provider_items:
                if not provider_id or provider_id in seen_providers:
                    continue
                seen_providers.add(provider_id)
                provider_options.append({"value": provider_id, "label": label})
            if current_provider and current_provider not in seen_providers:
                provider_options.append(
                    {
                        "value": current_provider,
                        "label": f"已保存但当前不可用：{current_provider}",
                    }
                )

            # Follow-default must not display any persona name (AstrBot's current
            # default or a previously saved one); it only means "use AstrBot's default".
            persona_options.append(
                {
                    "value": "",
                    "label": "跟随 AstrBot 默认人格",
                }
            )

            current_persona = self.config_str(PERSONA_CONFIG_KEY)
            seen_personas: set[str] = set()
            try:
                persona_items = list(self.host.persona_options())
            except Exception as error:  # noqa: BLE001
                persona_items = []
                persona_notes.append(f"无法读取 AstrBot 人格列表：{message_of(error)}")
            for persona_name, label in persona_items:
                if not persona_name or persona_name in seen_personas:
                    continue
                seen_personas.add(persona_name)
                persona_options.append({"value": persona_name, "label": label})
            if current_persona and current_persona not in seen_personas:
                persona_options.append(
                    {
                        "value": current_persona,
                        "label": f"已保存但当前不可用：{current_persona}",
                    }
                )

            groups = [
                {
                    "id": "astrbot-narration",
                    "title": "叙事模型与人格（AstrBot 适配器）",
                    "description": "选择时间线叙事使用的对话模型与人格，并限制单次输出的长度；与 AstrBot WebUI 中本插件的设置共享同一份配置。",
                    "fields": [
                        {
                            "id": PROVIDER_FIELD,
                            "label": "叙事模型",
                            "type": "enum",
                            "options": provider_options,
                            "description": " ".join(provider_notes),
                        },
                        {
                            "id": PERSONA_FIELD,
                            "label": "叙事人格",
                            "type": "enum",
                            "options": persona_options,
                            "description": " ".join(persona_notes),
                        },
                        {
                            "id": MAX_TOKENS_FIELD,
                            "label": "叙事最大输出（tokens）",
                            "type": "number",
                            "min": MIN_NARRATION_MAX_TOKENS,
                            "max": MAX_NARRATION_MAX_TOKENS,
                            "step": 64,
                            "integer": True,
                            "description": (
                                f"每次叙事生成请求的 maxTokens，默认 {DEFAULT_NARRATION_MAX_TOKENS}。"
                                "若返回因 max-tokens 被截断，会自动提高上限重试；"
                                "仍被截断则报错而不保存半截文本。"
                            ),
                        },
                    ],
                }
            ]
            return {"schema": groups, "values": self._adapter_values()}

    def _adapter_settings_apply(self, patch: Any) -> dict[str, Any]:
        current = self._adapter_values()
        if not isinstance(patch, Mapping):
            return {
                "ok": False,
                "applied": [],
                "errors": [{"field": "*", "message": "设置补丁必须是对象"}],
                "values": current,
            }
        errors: list[dict[str, str]] = []
        changes: dict[str, Any] = {}
        fields_applied: list[str] = []
        with self.lock:
            next_provider = current[PROVIDER_FIELD]
            next_persona = current[PERSONA_FIELD]
            next_max_tokens = current[MAX_TOKENS_FIELD]
            providers_cache: list[tuple[str, str]] | None = None
            personas_cache: list[tuple[str, str]] | None = None

            for key, value in patch.items():
                if key not in (PROVIDER_FIELD, PERSONA_FIELD, MAX_TOKENS_FIELD):
                    errors.append({"field": str(key), "message": "未知设置项"})
                    continue
                if key == MAX_TOKENS_FIELD:
                    if not valid_narration_max_tokens(value):
                        errors.append(
                            {
                                "field": key,
                                "message": (
                                    f"必须是 {MIN_NARRATION_MAX_TOKENS}–"
                                    f"{MAX_NARRATION_MAX_TOKENS} 的整数"
                                ),
                            }
                        )
                        continue
                    normalized_tokens = int(value)
                    if normalized_tokens == next_max_tokens:
                        continue
                    next_max_tokens = normalized_tokens
                    changes[MAX_TOKENS_CONFIG_KEY] = normalized_tokens
                    fields_applied.append(MAX_TOKENS_FIELD)
                    continue
                if not isinstance(value, str):
                    errors.append({"field": key, "message": "必须是字符串"})
                    continue
                if key == PROVIDER_FIELD:
                    if value == next_provider:
                        continue
                    if value != "":
                        if providers_cache is None:
                            try:
                                providers_cache = list(self.host.provider_options())
                            except Exception as error:  # noqa: BLE001
                                providers_cache = []
                                errors.append(
                                    {
                                        "field": key,
                                        "message": (
                                            "无法读取 AstrBot 对话模型列表："
                                            f"{message_of(error)}"
                                        ),
                                    }
                                )
                                continue
                        available = {pid for pid, _ in providers_cache}
                        if value not in available:
                            errors.append({"field": key, "message": "所选模型当前不可用"})
                            continue
                    next_provider = value
                    changes[PROVIDER_CONFIG_KEY] = value
                    fields_applied.append(PROVIDER_FIELD)
                else:
                    if value == next_persona:
                        continue
                    if value != "":
                        if personas_cache is None:
                            try:
                                personas_cache = list(self.host.persona_options())
                            except Exception as error:  # noqa: BLE001
                                personas_cache = []
                                errors.append(
                                    {
                                        "field": key,
                                        "message": (
                                            "无法读取 AstrBot 人格列表："
                                            f"{message_of(error)}"
                                        ),
                                    }
                                )
                                continue
                        available_names = {name for name, _ in personas_cache}
                        if value not in available_names:
                            errors.append({"field": key, "message": "所选人格当前不可用"})
                            continue
                    next_persona = value
                    changes[PERSONA_CONFIG_KEY] = value
                    fields_applied.append(PERSONA_FIELD)

            if errors:
                return {
                    "ok": False,
                    "applied": [],
                    "errors": errors,
                    "values": current,
                }
            if changes:
                failure = self._set_config(changes)
                if failure is not None:
                    return {
                        "ok": False,
                        "applied": [],
                        "errors": [
                            {
                                "field": "*",
                                "message": f"保存 AstrBot 插件配置失败：{failure}",
                            }
                        ],
                        "values": current,
                    }
            return {
                "ok": True,
                "applied": fields_applied,
                "errors": [],
                "values": self._adapter_values(),
            }

    # -- world operations --------------------------------------------------

    @staticmethod
    def _operation_mutates(operation: str, params: Mapping[str, Any] | None) -> bool:
        if operation not in READ_ONLY_OPERATIONS:
            return True
        if operation == "creative":
            return isinstance(params, Mapping) and "creative" in params
        return False

    def run_operation(
        self, operation: str, params: Mapping[str, Any] | None = None
    ) -> Any:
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
                self.world.fail_narration(
                    request.bodyId, request.eventId, "生成被中断（世界已重制）"
                )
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
                        request.bodyId,
                        request.eventId,
                        "文本生成队列已满，丢弃本次请求",
                    )
                    self._dirty = True
                else:
                    self._narration_queue.append(
                        (request, self._narration_generation)
                    )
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
                    if (
                        generation == self._narration_generation
                        and not self._stopping
                    ):
                        with self.lock:
                            self.world.fail_narration(
                                request.bodyId, request.eventId, message
                            )
                            self._dirty = True
                        self.save_now()
                finally:
                    if self._current_narration is item:
                        self._current_narration = None
        finally:
            self._narration_busy = False

    async def _process_narration(self, request: Any, generation: int) -> None:
        configured_provider = self.config_str(PROVIDER_CONFIG_KEY)
        provider = await self.host.resolve_narration_provider(
            None, configured_provider
        )
        if provider is None:
            raise RuntimeError("没有可用的 AstrBot 对话模型")

        persona_prompt = ""
        try:
            persona_prompt = await self.host.resolve_narration_persona_prompt(
                None, self.config_str(PERSONA_CONFIG_KEY)
            )
        except Exception as error:  # noqa: BLE001 - narration still works
            self.logger.warn(
                f"[supermanure] failed to resolve narration persona: {message_of(error)}"
            )
        system_prompt = compose_narration_system_prompt(persona_prompt, request.system)

        max_tokens = self.narration_max_tokens()
        text = ""
        for attempt in range(NARRATION_TRUNCATION_RETRIES + 1):
            request_provider = provider_with_max_tokens(provider, max_tokens)
            response = await request_provider.text_chat(
                prompt=request.prompt,
                system_prompt=system_prompt or None,
                max_tokens=max_tokens,
            )
            finish_kind = extract_finish_reason(response)
            if finish_kind == "max-tokens":
                next_limit = min(MAX_NARRATION_MAX_TOKENS, max_tokens * 2)
                if (
                    attempt >= NARRATION_TRUNCATION_RETRIES
                    or next_limit <= max_tokens
                ):
                    raise RuntimeError(
                        f"叙事文本达到最大输出上限（{max_tokens} tokens），仍被截断。"
                        "请在叙事设置中提高“叙事最大输出”后重试。"
                    )
                self.logger.warn(
                    f"[supermanure] narration hit max-tokens at {max_tokens}; "
                    f"retrying with {next_limit}"
                )
                max_tokens = next_limit
                continue
            text = extract_response_text(response).strip()
            if not text:
                detail = ""
                if finish_kind:
                    reasoning_chars = extract_reasoning_chars(response)
                    detail = f"（finish={finish_kind}"
                    if reasoning_chars > 0:
                        detail += f"，含推理片段 {reasoning_chars} 字符"
                    detail += "）"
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
            return len(self._narration_queue) + (
                1 if self._current_narration is not None else 0
            )

    # -- summaries for the plugin view page --------------------------------

    def role_state_prompt(self) -> str:
        """Compact role status snapshot injected into the host LLM request each turn."""
        with self.lock:
            return self.core.build_role_state_report(self.world, BODY_ID)

    def summary_payload(self) -> dict[str, Any]:
        """Compact status for the AstrBot plugin page (not the settings UI)."""
        with self.lock:
            body = self.core.get_body_summary(self.world, BODY_ID)
            ticker = ""
            try:
                ticker = self.core.e_ticker_status(self.world)
            except Exception:  # noqa: BLE001 - optional display text
                ticker = ""
            handle = self._server_handle
            link_url = handle.link_url if handle is not None else None
            payload: dict[str, Any] = {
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
                    "day": body.get("day"),
                    "dayTick": body.get("dayTick"),
                    "saturation": body.get("saturation"),
                    "sinceLastDefecationTicks": body.get("sinceLastDefecationTicks"),
                    "lastDefecationTick": body.get("lastDefecationTick"),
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
                    "provider": self.config_str(PROVIDER_CONFIG_KEY) or None,
                    "persona": self.config_str(PERSONA_CONFIG_KEY) or None,
                },
                "worldFile": str(self.world_file),
            }
            return payload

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
            self.logger.warn(
                f"[supermanure] settings server failed: {message_of(error)}"
            )
        if self._dirty:
            self.save_now()
        self._tick_task = loop.create_task(self._tick_loop())
        self._save_task = loop.create_task(self._save_loop())

    async def shutdown(self) -> None:
        """Stop loops, fail pending narrations, save the world, close server."""
        if not self._started:
            self._stopping = True
            self._narration_generation += 1
            queued = list(self._narration_queue)
            self._narration_queue.clear()
            current = self._current_narration
            self._current_narration = None
            with self.lock:
                for request, _ in queued:
                    self.world.fail_narration(
                        request.bodyId, request.eventId, "生成被中断（插件卸载）"
                    )
                if current is not None:
                    request, _ = current
                    self.world.fail_narration(
                        request.bodyId, request.eventId, "生成被中断（插件卸载）"
                    )
                self.world.fail_all_pending_narrations("生成被中断（插件卸载）")
                self._dirty = True
            self.save_now()
            self._close_server()
            return

        self._stopping = True
        self._signal_wake()

        self._narration_generation += 1
        queued = list(self._narration_queue)
        self._narration_queue.clear()
        current = self._current_narration
        self._current_narration = None
        with self.lock:
            for request, _ in queued:
                self.world.fail_narration(
                    request.bodyId, request.eventId, "生成被中断（插件卸载）"
                )
            if current is not None:
                request, _ = current
                self.world.fail_narration(
                    request.bodyId, request.eventId, "生成被中断（插件卸载）"
                )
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
