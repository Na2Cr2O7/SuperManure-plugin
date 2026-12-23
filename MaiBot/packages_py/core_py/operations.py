"""Unified operation dispatcher for framework adapters (mirrors ``operations.ts``)."""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Mapping

from .catalog import (
    create_consumables_for_world,
    delete_custom_consumable,
    save_custom_consumable,
    set_consumable_auto_select,
)
from .commands import (
    e_append_to_dining_table,
    e_flush,
    e_get_registry,
    e_toilet_available,
    e_unblock,
    eat_preset,
)
from .creative import apply_creative, e_creative_status
from .presets import preview_stool
from .status import (
    e_agent_status,
    e_preset_list,
    e_stool_token_status,
    e_ticker_status,
    e_timeline,
    e_toilet_status,
    e_world_setting_status,
)
from .util import is_finite_number

if TYPE_CHECKING:  # pragma: no cover
    from .body import Body
    from .world import World

OPERATION_NAMES = (
    "status",
    "timeline",
    "presets",
    "registry",
    "toilet",
    "toilet_available",
    "flush",
    "unblock",
    "eat",
    "append_registry",
    "preview_stool",
    "world_settings",
    "ticker",
    "creative",
    "save_custom_consumable",
    "delete_custom_consumable",
    "set_auto_select",
)


@dataclass
class OperationResult:
    ok: bool
    text: str
    data: Any = None

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {"ok": self.ok, "text": self.text}
        if self.data is not None:
            out["data"] = self.data
        return out


_PARAM_ALIASES = {
    "include_llm": "includeLLM",
    "group_consecutive": "groupConsecutive",
}


def _normalize_params(params: Mapping[str, Any] | None, kwargs: dict[str, Any]) -> dict[str, Any]:
    merged: dict[str, Any] = {}
    if params:
        merged.update(params)
    merged.update(kwargs)
    out: dict[str, Any] = {}
    for key, value in merged.items():
        out[_PARAM_ALIASES.get(key, key)] = value
    return out


def _to_number(value: Any, fallback: float) -> float:
    if is_finite_number(value):
        return value
    if isinstance(value, str) and value.strip() != "":
        try:
            parsed = float(value)
        except ValueError:
            return fallback
        if math.isfinite(parsed):
            return int(parsed) if parsed.is_integer() else parsed
    return fallback


def _to_boolean(value: Any, fallback: bool) -> bool:
    if isinstance(value, bool):
        return value
    if value == "true" or value == "1":
        return True
    if value == "false" or value == "0":
        return False
    return fallback


def _require_body(world: "World", body_id: str) -> "Body":
    body = world.bodies.get(body_id)
    if body is None:
        raise ValueError(f"身体不存在：{body_id}")
    return body


def run_operation(
    world: "World",
    body_id: str,
    operation: str,
    params: Mapping[str, Any] | None = None,
    **kwargs: Any,
) -> OperationResult:
    options = _normalize_params(params, kwargs)
    try:
        if operation == "status":
            body = _require_body(world, body_id)
            return OperationResult(True, e_agent_status(world, body))
        if operation == "timeline":
            body = _require_body(world, body_id)
            if "limit" not in options:
                limit: int | None = 20
            elif options["limit"] is None or options["limit"] == "all":
                limit = None
            else:
                limit = _to_number(options["limit"], 20)
            text = e_timeline(
                body,
                limit=limit,
                kind=options.get("kind"),
                include_llm=_to_boolean(options.get("includeLLM"), True),
                offset=_to_number(options.get("offset"), 0),
                group_consecutive=_to_boolean(options.get("groupConsecutive"), True),
            )
            return OperationResult(True, text)
        if operation == "presets":
            return OperationResult(True, e_preset_list(world))
        if operation == "registry":
            return OperationResult(True, e_get_registry(world))
        if operation == "toilet":
            body = _require_body(world, body_id)
            return OperationResult(True, e_toilet_status(body.toilet))
        if operation == "toilet_available":
            body = _require_body(world, body_id)
            return OperationResult(True, e_toilet_available(body))
        if operation == "flush":
            body = _require_body(world, body_id)
            return OperationResult(True, e_flush(body))
        if operation == "unblock":
            body = _require_body(world, body_id)
            return OperationResult(True, e_unblock(body))
        if operation == "eat":
            body = _require_body(world, body_id)
            name = options.get("preset")
            if name is None:
                name = options.get("name")
            if not name:
                return OperationResult(False, "缺少预设名（preset）。")
            count = _to_number(options.get("count", 1), 1)
            return OperationResult(True, eat_preset(world, body, name, count))
        if operation == "append_registry":
            body = _require_body(world, body_id)
            return OperationResult(True, e_append_to_dining_table(world, body))
        if operation == "preview_stool":
            name = options.get("preset")
            if name is None:
                name = options.get("name")
            if not name:
                return OperationResult(False, "缺少预设名（preset）。")
            item = create_consumables_for_world(world, name, 1)[0]
            token = preview_stool(item, world.settings)
            return OperationResult(
                True,
                f"预览「{name}」消化后的固体 token（不含维D过量修正，不含随机产气）：\n"
                f"{e_stool_token_status(token)}",
                token.to_json(),
            )
        if operation == "world_settings":
            return OperationResult(True, e_world_setting_status(world))
        if operation == "ticker":
            return OperationResult(True, e_ticker_status(world))
        if operation == "creative":
            body = _require_body(world, body_id)
            if "creative" not in options:
                return OperationResult(True, e_creative_status(world, body.id))
            result = apply_creative(world, body.id, options["creative"])
            return OperationResult(result.ok, result.text, result.data)
        if operation == "save_custom_consumable":
            result = save_custom_consumable(world, options.get("custom"))
            return OperationResult(result.ok, result.text, result.data)
        if operation == "delete_custom_consumable":
            result = delete_custom_consumable(world, options.get("name"))
            return OperationResult(result.ok, result.text, result.data)
        if operation == "set_auto_select":
            name = options.get("name")
            if name is None:
                name = options.get("preset")
            result = set_consumable_auto_select(world, name, options.get("enabled"))
            return OperationResult(result.ok, result.text, result.data)
        return OperationResult(
            False,
            f"未知操作：{operation}。可选：{'、'.join(OPERATION_NAMES)}",
        )
    except Exception as error:  # noqa: BLE001 - mirrors the TS catch-all
        message = str(error)
        return OperationResult(False, f"操作失败：{message}")


# TS-name alias
runOperation = run_operation
