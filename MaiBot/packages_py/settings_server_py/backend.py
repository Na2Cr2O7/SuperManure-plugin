"""Adapter-facing settings backend for a ``core_py`` World (mirrors ``backend.ts``)."""

from __future__ import annotations

import dataclasses
import inspect
import math
from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, Callable

from core_py import (
    SETTINGS_GROUPS,
    TIMELINE_KIND_LABELS,
    ApplySettingsResult,
    CreativeResult,
    OperationResult,
    World,
    all_settings_fields,
    apply_creative,
    apply_settings_patch,
    get_body_summary,
    get_preset_summaries,
    get_settings_values,
    run_operation,
)

if TYPE_CHECKING:  # pragma: no cover
    from .types import (
        AdapterSettingsBackend,
        SettingsActionResponse,
        SettingsBootstrap,
        SettingsStatus,
        SettingsUpdateResponse,
        TimelineQuery,
        TimelineResponse,
    )

_MISSING: Any = object()
_UNKNOWN = float("nan")


class WorldBackendHooks:
    """Callbacks supplied by the host adapter (mirrors ``WorldBackendHooks``).

    Primary keyword names are snake_case; TypeScript camelCase aliases
    (``isPaused``, ``onSettingsApplied``, ``adapterInfo``, ``extraStatus``,
    ``onNarrationRequested``, ``adapterSettings``) are accepted as well.

    ``is_paused`` / ``adapter_info`` / ``extra_status`` are invoked from
    synchronous code paths (``get_status`` / ``get_bootstrap``), so they should
    be plain callables. The remaining hooks may be synchronous or return an
    awaitable.
    """

    _FIELDS = (
        "is_paused",
        "pause",
        "resume",
        "reset",
        "on_settings_applied",
        "save",
        "adapter_info",
        "extra_status",
        "on_narration_requested",
        "adapter_settings",
        "title",
        "description",
    )
    _ALIASES = {
        "isPaused": "is_paused",
        "onSettingsApplied": "on_settings_applied",
        "adapterInfo": "adapter_info",
        "extraStatus": "extra_status",
        "onNarrationRequested": "on_narration_requested",
        "adapterSettings": "adapter_settings",
    }

    is_paused: Callable[[], bool] | None
    pause: Callable[[], Any] | None
    resume: Callable[[], Any] | None
    reset: Callable[[], Any] | None
    on_settings_applied: Callable[[list[str]], Any] | None
    save: Callable[[], Any] | None
    adapter_info: Callable[[], dict[str, Any]] | None
    extra_status: Callable[[], dict[str, Any]] | None
    on_narration_requested: Callable[[], Any] | None
    adapter_settings: "AdapterSettingsBackend | None"
    title: str | None
    description: str | None

    def __init__(self, **kwargs: Any) -> None:
        values: dict[str, Any] = {name: None for name in self._FIELDS}
        for key, value in kwargs.items():
            target = self._ALIASES.get(key, key)
            if target not in values:
                raise TypeError(f"未知的钩子参数：{key}")
            if values[target] is not None:
                raise TypeError(f"钩子参数重复：{key} / {target}")
            values[target] = value
        for key, value in values.items():
            setattr(self, key, value)

    @classmethod
    def coerce(cls, value: Any) -> "WorldBackendHooks":
        if value is None:
            return cls()
        if isinstance(value, cls):
            return value
        if isinstance(value, Mapping):
            return cls(**dict(value))
        params: dict[str, Any] = {}
        for name in cls._FIELDS:
            attr = getattr(value, name, None)
            if attr is None:
                for camel, snake in cls._ALIASES.items():
                    if snake == name:
                        attr = getattr(value, camel, None)
                        break
            if attr is not None:
                params[name] = attr
        known = any(hasattr(value, name) for name in cls._FIELDS) or any(
            hasattr(value, camel) for camel in cls._ALIASES
        )
        if not known:
            raise TypeError("hooks 必须是 WorldBackendHooks 或映射/属性对象")
        return cls(**params)


@dataclasses.dataclass
class WorldBackendOptions:
    """Options for :class:`WorldSettingsBackend` (mirrors ``WorldBackendOptions``)."""

    body_id: str = "default"
    hooks: WorldBackendHooks | Mapping[str, Any] | None = None


async def _maybe_await(value: Any) -> Any:
    if inspect.isawaitable(value):
        return await value
    return value


def _field(obj: Any, name: str, default: Any = None) -> Any:
    if obj is None:
        return default
    if isinstance(obj, Mapping):
        return obj.get(name, default)
    return getattr(obj, name, default)


def _error_to_dict(error: Any) -> dict[str, str]:
    if isinstance(error, Mapping):
        return {str(key): value for key, value in error.items()}
    to_dict = getattr(error, "to_dict", None)
    if callable(to_dict):
        return dict(to_dict())
    if dataclasses.is_dataclass(error) and not isinstance(error, type):
        return dataclasses.asdict(error)  # type: ignore[arg-type]
    return {
        "field": str(getattr(error, "field", "*")),
        "message": str(getattr(error, "message", error)),
    }


def _errors_to_json(errors: Any) -> list[dict[str, str]]:
    if not errors:
        return []
    return [_error_to_dict(item) for item in errors]


def _js_number(value: Any) -> float | int:
    """Approximate JavaScript ``Number(value)`` for ``narrate`` event ids."""
    if value is _MISSING:
        return float("nan")
    if value is None:
        return 0
    if isinstance(value, bool):
        return 1 if value else 0
    if isinstance(value, (int, float)):
        return value
    if isinstance(value, str):
        text = value.strip()
        if text == "":
            return 0
        if "_" in text:
            return float("nan")
        sign = 1
        body = text
        if body[0] in "+-":
            if body[0] == "-":
                sign = -1
            body = body[1:]
        lowered = body.lower()
        if lowered.startswith(("0x", "0o", "0b")):
            base = {"0x": 16, "0o": 8, "0b": 2}[lowered[:2]]
            try:
                return sign * int(lowered[2:], base)
            except ValueError:
                return float("nan")
        try:
            return sign * float(body)
        except ValueError:
            return float("nan")
    return float("nan")


def _is_integer_number(value: Any) -> bool:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    return math.isfinite(value) and float(value).is_integer()


class WorldSettingsBackend:
    """Expose a ``core_py.World`` through the settings server contract.

    Usage::

        backend = WorldSettingsBackend(world, body_id="default", hooks=hooks)
        # or: WorldSettingsBackend(world, WorldBackendOptions(body_id=..., hooks=...))
        # or: WorldSettingsBackend(world, {"bodyId": "default", "hooks": {...}})
    """

    world: World

    def __init__(
        self,
        world: World,
        options: WorldBackendOptions | Mapping[str, Any] | None = None,
        *,
        body_id: str | None = None,
        hooks: WorldBackendHooks | Mapping[str, Any] | None = None,
    ) -> None:
        self.world = world
        option_body_id: str | None = None
        option_hooks: Any = None
        if options is not None:
            if isinstance(options, WorldBackendOptions):
                option_body_id = options.body_id
                option_hooks = options.hooks
            elif isinstance(options, Mapping):
                value = options.get("bodyId", options.get("body_id"))
                option_body_id = value if isinstance(value, str) else None
                option_hooks = options.get("hooks")
            else:
                raise TypeError("options 必须是 WorldBackendOptions 或映射")
        if body_id is not None:
            option_body_id = body_id
        if hooks is not None:
            option_hooks = hooks
        self._requested_body_id = (
            option_body_id if isinstance(option_body_id, str) else "default"
        )
        self._hooks: WorldBackendHooks = WorldBackendHooks.coerce(option_hooks)

    # -- internals ---------------------------------------------------------

    def _body_id(self) -> str:
        if self._requested_body_id in self.world.bodies:
            return self._requested_body_id
        for first in self.world.bodies:
            return first
        raise ValueError("世界中没有任何身体")

    def _build_status(self) -> "SettingsStatus":
        paused: Any = False
        if self._hooks.is_paused is not None:
            paused = self._hooks.is_paused()
            if paused is None:
                paused = False
        status: dict[str, Any] = {
            "paused": paused,
            "world": {
                "elapsed": self.world.elapsed,
                "tps": self.world.settings.tps,
                "Duplication": self.world.settings.Duplication,
                "bodies": len(self.world.bodies),
                "registryCount": len(self.world.registry.list()),
            },
            "body": get_body_summary(self.world, self._body_id()),
        }
        if self._hooks.extra_status is not None:
            extra = self._hooks.extra_status()
            if extra is not None:
                status["extra"] = extra
        return status  # type: ignore[return-value]

    async def _save(self) -> None:
        if self._hooks.save is not None:
            await _maybe_await(self._hooks.save())

    async def _notify_settings_applied(self, applied: list[str]) -> None:
        if self._hooks.on_settings_applied is not None:
            await _maybe_await(self._hooks.on_settings_applied(applied))

    # -- SettingsBackend ---------------------------------------------------

    async def get_bootstrap(self) -> "SettingsBootstrap":
        body_id = self._body_id()
        adapter: Any = None
        if self._hooks.adapter_settings is not None:
            adapter = await _maybe_await(self._hooks.adapter_settings.read())

        info: dict[str, Any] = {
            "title": self._hooks.title if self._hooks.title is not None else "超级肥料插件",
        }
        if self._hooks.description is not None:
            info["description"] = self._hooks.description
        if self._hooks.adapter_info is not None:
            adapter_info = self._hooks.adapter_info()
            if adapter_info is not None:
                info["adapter"] = adapter_info

        bootstrap: dict[str, Any] = {
            "schema": SETTINGS_GROUPS,
            "values": get_settings_values(self.world, body_id),
            "status": self._build_status(),
            "presets": get_preset_summaries(self.world),
            "info": info,
            "timelineKinds": [
                {"value": value, "label": label}
                for value, label in TIMELINE_KIND_LABELS.items()
            ],
        }
        if adapter is not None:
            adapter_schema = _field(adapter, "schema")
            adapter_values = _field(adapter, "values")
            if adapter_schema is not None:
                bootstrap["adapterSchema"] = adapter_schema
            if adapter_values is not None:
                bootstrap["adapterValues"] = adapter_values
        return bootstrap  # type: ignore[return-value]

    def get_status(self) -> "SettingsStatus":
        return self._build_status()

    def get_timeline(self, query: "TimelineQuery | Mapping[str, Any] | None" = None) -> "TimelineResponse":
        body = self.world.bodies.get(self._body_id())
        if body is None:
            raise ValueError("世界中没有任何身体")
        if query is None:
            query = {}
        if not isinstance(query, Mapping):
            raise TypeError("query 必须是映射")

        raw_limit_value = query.get("limit")
        raw_limit = (
            math.trunc(raw_limit_value)
            if isinstance(raw_limit_value, (int, float))
            and not isinstance(raw_limit_value, bool)
            and math.isfinite(raw_limit_value)
            else 50
        )
        limit = max(1, min(1000, raw_limit or 50))

        raw_offset_value = query.get("offset")
        raw_offset = (
            math.trunc(raw_offset_value)
            if isinstance(raw_offset_value, (int, float))
            and not isinstance(raw_offset_value, bool)
            and math.isfinite(raw_offset_value)
            else 0
        )
        offset = max(0, raw_offset)

        kind_value = query.get("kind")
        kind = kind_value if isinstance(kind_value, str) and kind_value != "" else None
        include_llm = query.get("includeLLM") is not False

        selected = body.timeline.recent(limit=limit, offset=offset, kind=kind)
        filtered_total = len(body.timeline.recent(kind=kind))

        events: list[dict[str, Any]] = []
        for event in selected:
            base = event.to_dict()
            if not include_llm:
                base["llmPrompt"] = None
                base["llmText"] = None
                base["llmError"] = None
            events.append(
                {
                    **base,
                    "label": TIMELINE_KIND_LABELS.get(event.kind, event.kind),
                    "llmPending": bool(event.llmPending),
                    "timestamp": event.timestamp,
                }
            )
        return {
            "events": events,
            "total": body.timeline.length,
            "filteredTotal": filtered_total,
            "dropped": body.timeline.dropped,
            "maxEvents": body.timeline.maxEvents,
            "kindLabels": dict(TIMELINE_KIND_LABELS),
        }  # type: ignore[return-value]

    async def update_settings(
        self,
        patch: Mapping[str, Any],
    ) -> "SettingsUpdateResponse":
        adapter_settings = self._hooks.adapter_settings
        if adapter_settings is None:
            result: ApplySettingsResult = apply_settings_patch(
                self.world, self._body_id(), patch
            )
            if result.ok:
                await self._notify_settings_applied(result.applied)
            return {
                "ok": result.ok,
                "applied": list(result.applied),
                "errors": _errors_to_json(result.errors),
                "values": result.values,
            }

        if not isinstance(patch, Mapping):
            result = apply_settings_patch(self.world, self._body_id(), patch)
            return {
                "ok": False,
                "applied": [],
                "errors": _errors_to_json(result.errors),
                "values": result.values,
            }

        core_ids = {item["id"] for item in all_settings_fields()}
        core_patch: dict[str, Any] = {}
        adapter_patch: dict[str, Any] = {}
        for key, value in patch.items():
            if key in core_ids:
                core_patch[key] = value
            else:
                adapter_patch[key] = value

        core_result: ApplySettingsResult | None = None
        if core_patch:
            core_result = apply_settings_patch(self.world, self._body_id(), core_patch)
        if core_result is not None and not core_result.ok:
            adapter = await _maybe_await(adapter_settings.read())
            values = dict(core_result.values)
            adapter_values = _field(adapter, "values")
            if isinstance(adapter_values, Mapping):
                values.update(adapter_values)
            return {
                "ok": False,
                "applied": [],
                "errors": _errors_to_json(core_result.errors),
                "values": values,
            }

        adapter_result: Any = None
        if adapter_patch:
            adapter_result = await _maybe_await(adapter_settings.apply(adapter_patch))
        errors = _errors_to_json(_field(adapter_result, "errors")) if adapter_result is not None else []
        adapter_result_ok = True
        if adapter_result is not None:
            raw_ok = _field(adapter_result, "ok", False)
            adapter_result_ok = bool(raw_ok)
            if not adapter_result_ok and not errors:
                errors.append({"field": "*", "message": "适配器设置保存失败"})

        applied: list[str] = []
        if core_result is not None:
            applied.extend(core_result.applied)
        if adapter_result is not None:
            adapter_applied = _field(adapter_result, "applied")
            if adapter_applied:
                applied.extend(adapter_applied)

        adapter_values_raw = (
            _field(adapter_result, "values") if adapter_result is not None else None
        )
        if adapter_values_raw is None:
            adapter_read = await _maybe_await(adapter_settings.read())
            adapter_values_raw = _field(adapter_read, "values")
        values = dict(
            core_result.values
            if core_result is not None
            else get_settings_values(self.world, self._body_id())
        )
        if isinstance(adapter_values_raw, Mapping):
            values.update(adapter_values_raw)

        ok = adapter_result is None or adapter_result_ok
        if ok and applied:
            await self._notify_settings_applied(applied)
        return {
            "ok": ok,
            "applied": applied,
            "errors": errors,
            "values": values,
        }

    async def action(
        self,
        action: str,
        args: Mapping[str, Any] | None = None,
    ) -> "SettingsActionResponse":
        args = {} if args is None else args
        if action == "pause":
            if self._hooks.pause is None:
                return {"ok": False, "message": "此适配器不支持暂停。"}
            await _maybe_await(self._hooks.pause())
            return {"ok": True, "message": "已暂停推进。", "status": self._build_status()}
        if action == "resume":
            if self._hooks.resume is None:
                return {"ok": False, "message": "此适配器不支持继续。"}
            await _maybe_await(self._hooks.resume())
            return {"ok": True, "message": "已继续推进。", "status": self._build_status()}
        if action == "reset":
            if self._hooks.reset is None:
                return {"ok": False, "message": "此适配器不支持重置。"}
            await _maybe_await(self._hooks.reset())
            await self._save()
            return {"ok": True, "message": "已重置世界。", "status": self._build_status()}
        if action == "save":
            await self._save()
            return {"ok": True, "message": "已保存。", "status": self._build_status()}
        if action == "creative":
            result: CreativeResult = apply_creative(self.world, self._body_id(), args)
            if result.ok:
                await self._save()
            response: dict[str, Any] = {
                "ok": result.ok,
                "message": result.text,
                "status": self._build_status(),
            }
            if result.data is not None:
                response["data"] = result.data
            return response  # type: ignore[return-value]
        if action == "narrate":
            raw_event_id = args.get("eventId", _MISSING)
            event_number = _js_number(raw_event_id)
            if not _is_integer_number(event_number):
                return {
                    "ok": False,
                    "message": "eventId 必须是整数。",
                    "status": self._build_status(),
                }
            event_id = int(event_number)
            result_narration = self.world.request_narration_for_event(
                self._body_id(), event_id
            )
            if not result_narration.ok:
                return {
                    "ok": False,
                    "message": result_narration.text,
                    "status": self._build_status(),
                }
            if self._hooks.on_narration_requested is not None:
                await _maybe_await(self._hooks.on_narration_requested())
            await self._save()
            return {
                "ok": True,
                "message": result_narration.text,
                "status": self._build_status(),
            }
        if action in (
            "flush",
            "unblock",
            "append_registry",
            "eat",
            "save_custom_consumable",
            "delete_custom_consumable",
            "set_auto_select",
        ):
            params: dict[str, Any] = {}
            preset = args.get("preset")
            if isinstance(preset, str):
                params["preset"] = preset
            name = args.get("name")
            if isinstance(name, str):
                params["name"] = name
            count = args.get("count")
            if not isinstance(count, bool) and isinstance(count, (int, float, str)):
                params["count"] = count
            if "custom" in args:
                params["custom"] = args.get("custom")
            enabled = args.get("enabled")
            if isinstance(enabled, bool):
                params["enabled"] = enabled
            result_op: OperationResult = run_operation(
                self.world, self._body_id(), action, params
            )
            if result_op.ok:
                await self._save()
            catalog_changed = action in (
                "save_custom_consumable",
                "delete_custom_consumable",
                "set_auto_select",
            )
            response: dict[str, Any] = {
                "ok": result_op.ok,
                "message": result_op.text,
                "status": self._build_status(),
            }
            if catalog_changed and result_op.ok:
                data: dict[str, Any] = (
                    dict(result_op.data) if isinstance(result_op.data, dict) else {}
                )
                data["presets"] = get_preset_summaries(self.world)
                response["data"] = data
            return response  # type: ignore[return-value]
        return {"ok": False, "message": f"未知操作：{action}"}

    # TypeScript-compatible method aliases (snake_case is canonical).
    getBootstrap = get_bootstrap
    getStatus = get_status
    getTimeline = get_timeline
    updateSettings = update_settings


__all__ = [
    "WorldBackendHooks",
    "WorldBackendOptions",
    "WorldSettingsBackend",
]
