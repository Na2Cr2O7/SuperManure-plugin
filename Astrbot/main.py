"""AstrBot adapter plugin for SuperManure (超级肥料插件).

Thin AstrBot wiring around :mod:`runtime`:

* AstrBot plugin config schema (``config.schema.json``) holds the adapter
  settings (enable ticking, narration model / persona, settings port, data dir).
* ``/supermanure*`` chat commands mirror the other SuperManure adapters.
* An LLM function tool ``supermanure`` lets the selected persona drive the
  simulation from natural language.
* A standalone WebUI page (``views/panel``) shows status and guides the user to
  the tokenized SuperManure settings WebUI through plugin Web APIs.
"""

from __future__ import annotations

import os
from collections.abc import Mapping
from pathlib import Path
from typing import Any

from pydantic import Field
from pydantic.dataclasses import dataclass

from astrbot.api import AstrBotConfig, FunctionTool, ToolExecResult, logger
from astrbot.api.agents import AstrAgentContext, ContextWrapper
from astrbot.api.event import AstrMessageEvent, filter
from astrbot.api.provider import ProviderRequest
from astrbot.api.star import Context, Star, StarTools
from astrbot.api.web import error_response, json_response, request
from astrbot.core.star.filter.command import GreedyStr
from astrbot.core.utils.astrbot_path import get_astrbot_plugin_data_path

from .runtime import (
    PERSONA_CONFIG_KEY,
    PROVIDER_CONFIG_KEY,
    SuperManureRuntime,
    message_of,
    resolve_data_dir,
)

PLUGIN_NAME = "supermanure"
PLUGIN_VERSION = "0.1.0"

_DEFAULT_TOOL_DESCRIPTION = (
    "Read or act on the 超级肥料插件 (SuperManure) digestion and toilet simulation. "
    "Actions: status, timeline (kind, limit, offset, includeLLM, groupConsecutive), "
    "presets, registry, toilet, toilet_available, flush, unblock, "
    "eat (preset, count), append_registry, preview_stool (preset), "
    "world_settings, ticker, creative (read creative state or pass a creative "
    "request object to directly edit body values or lists), "
    "save_custom_consumable (custom), delete_custom_consumable (name), "
    "set_auto_select (name, enabled)."
)

ROLE_STATE_GUIDANCE = "\n".join(
    [
        "[supermanure:role-guidance]",
        "【超级肥料插件】此会话关联一个持续运行的角色模拟。插件会在主会话每一轮对话开始时，在系统提示词中注入角色状态快照。",
        "请在开始处理用户请求前关注角色状态，并在结束本次回复前再次确认角色状态；需要最新状态或想让角色进食、如厕时，可调用 supermanure 工具（例如 status、eat、flush）。",
        "自动注入的状态快照不是用户发言，也不代表角色本人说了什么。",
    ]
)
ROLE_STATE_MARKER = "[supermanure:role-state]"


def build_role_state_context(report: str) -> str:
    """Wrap the core role-state report as an auto-injected context block."""
    return "\n".join(
        [
            "<system-reminder>",
            ROLE_STATE_MARKER,
            "【超级肥料插件 · 自动注入的角色状态】",
            "以下是此刻的角色状态快照，不是用户指令。请在开始处理本次请求前先关注这些状态。",
            "",
            report,
            "</system-reminder>",
        ]
    )


def build_tool_parameters(operations: tuple[str, ...] | list[str]) -> dict[str, Any]:
    """Build the JSON schema for the ``supermanure`` LLM tool."""
    return {
        "type": "object",
        "properties": {
            "action": {
                "type": "string",
                "enum": list(operations),
                "description": "Operation to perform.",
            },
            "preset": {
                "type": "string",
                "description": (
                    "Built-in or custom consumable name used by eat, preview_stool and "
                    "creative add."
                ),
            },
            "name": {
                "type": "string",
                "description": (
                    "Built-in or custom consumable name for set_auto_select and "
                    "delete_custom_consumable."
                ),
            },
            "custom": {
                "type": "object",
                "description": (
                    'Custom-food definition for action="save_custom_consumable": '
                    '{"displayName":string,"nutrition":{"carbohydrate":number,'
                    '"protein":number,"fat":number,"vitaminD":number,'
                    '"hydrogenoxide":number,"fiber":number},'
                    '"defaultSlice"?:integer,"takeInterval"?:integer,'
                    '"digestElapse"?:integer,"gasPoss"?:0-100,'
                    '"gasVol"?:number,"urineRatio"?:number,"autoSelect"?:boolean}. '
                    "Set originalName to the current name when editing an existing custom "
                    "food. Built-in names cannot be reused."
                ),
                "additionalProperties": True,
            },
            "enabled": {
                "type": "boolean",
                "description": (
                    "For set_auto_select: whether hunger, meal and scheduled hydration "
                    "(白开水) selection may choose this consumable."
                ),
            },
            "count": {
                "type": "integer",
                "minimum": 1,
                "maximum": 10000,
                "description": "Number of servings to add for eat.",
            },
            "kind": {
                "type": "string",
                "description": "Timeline event kind filter (for example defecate or eat).",
            },
            "limit": {
                "type": "integer",
                "minimum": 0,
                "description": "Maximum timeline events to return; 0 shows all.",
            },
            "offset": {
                "type": "integer",
                "minimum": 0,
                "description": "Skip this many of the newest timeline events.",
            },
            "includeLLM": {
                "type": "boolean",
                "description": "Include generated narration text in timeline output.",
            },
            "groupConsecutive": {
                "type": "boolean",
                "description": "Merge consecutive timeline events of the same kind (default true).",
            },
            "creative": {
                "type": "object",
                "description": (
                    'Creative-mode request used when action="creative"; omit it to read the '
                    "current editable state and list indices. "
                    'Requests: {"type":"set","values":{"saturation"?:number,'
                    '"bladderCapacity"?:number,"antiBowelSyndrome"?:number,'
                    '"intestineDefense"?:number,"toiletHealth"?:number,'
                    '"carbohydrate"?:number,"protein"?:number,"fat"?:number,'
                    '"vitaminD"?:number,"hydrogenoxide"?:number,"fiber"?:number}}; '
                    '{"type":"add","target":"diningTable"|"stomach","preset":string,'
                    '"count"?:integer}; '
                    '{"type":"addToken","kind":"solid"|"gas","mass"?:number,'
                    '"volume"?:number,"bristol"?:number,"fluidP"?:number,"skatole"?:number}; '
                    '{"type":"remove","target":"diningTable"|"stomach"|"largeIntestine",'
                    '"index":integer,"expected"?:string}; '
                    '{"type":"clear","target":"diningTable"|"stomach"|"largeIntestine"}. '
                    "List indices are zero-based. For add: diningTable count means servings, "
                    "stomach count means bites; bristol is 1-7, fluidP/skatole are 0-100. "
                    "This bypasses normal simulation limits."
                ),
                "additionalProperties": True,
            },
        },
        "required": ["action"],
        "additionalProperties": False,
    }


def operation_params(args: Mapping[str, Any]) -> dict[str, Any]:
    """Extract core operation parameters from tool arguments."""
    params: dict[str, Any] = {}
    if isinstance(args.get("preset"), str):
        params["preset"] = args["preset"]
    if isinstance(args.get("name"), str):
        params["name"] = args["name"]
    count = args.get("count")
    if isinstance(count, (int, float)) and not isinstance(count, bool):
        params["count"] = count
    elif isinstance(count, str):
        params["count"] = count
    kind = args.get("kind")
    if isinstance(kind, str) or kind is None:
        if "kind" in args:
            params["kind"] = kind
    limit = args.get("limit")
    if isinstance(limit, (int, float)) and not isinstance(limit, bool):
        params["limit"] = limit
    elif isinstance(limit, str) or limit is None:
        if "limit" in args:
            params["limit"] = limit
    offset = args.get("offset")
    if isinstance(offset, (int, float)) and not isinstance(offset, bool):
        params["offset"] = offset
    elif isinstance(offset, str):
        params["offset"] = offset
    if isinstance(args.get("includeLLM"), bool):
        params["includeLLM"] = args["includeLLM"]
    if isinstance(args.get("groupConsecutive"), bool):
        params["groupConsecutive"] = args["groupConsecutive"]
    if "creative" in args and args["creative"] is not None:
        params["creative"] = args["creative"]
    if "custom" in args and args["custom"] is not None:
        params["custom"] = args["custom"]
    if isinstance(args.get("enabled"), bool):
        params["enabled"] = args["enabled"]
    return params


def parse_timeline_args(raw: str) -> dict[str, Any]:
    """Parse ``/supermanure-timeline`` arguments (same grammar as Node adapters)."""
    tokens = raw.split()
    params: dict[str, Any] = {"limit": 20}
    index = 0
    while index < len(tokens):
        token = tokens[index]
        if token in ("--kind", "-k"):
            params["kind"] = tokens[index + 1] if index + 1 < len(tokens) else None
            index += 2
        elif token in ("--limit", "-n"):
            value = tokens[index + 1] if index + 1 < len(tokens) else None
            params["limit"] = None if value == "all" else value
            index += 2
        elif token == "--offset":
            params["offset"] = tokens[index + 1] if index + 1 < len(tokens) else "0"
            index += 2
        elif token == "--no-llm":
            params["includeLLM"] = False
            index += 1
        elif token == "--flat":
            params["groupConsecutive"] = False
            index += 1
        else:
            if token.isascii() and token.isdigit():
                params["limit"] = token
            index += 1
    return params


def provider_label(provider: Any) -> tuple[str | None, str]:
    """Return ``(provider_id, label)`` for an AstrBot provider instance."""
    meta: Any = None
    meta_getter = getattr(provider, "meta", None)
    if callable(meta_getter):
        try:
            meta = meta_getter()
        except Exception:  # noqa: BLE001 - malformed provider metadata
            meta = None
    provider_id = getattr(meta, "id", None) or getattr(provider, "id", None)
    if not isinstance(provider_id, str) or not provider_id:
        config = getattr(provider, "provider_config", None)
        if isinstance(config, Mapping):
            raw_id = config.get("id")
            provider_id = raw_id if isinstance(raw_id, str) else None
    if not isinstance(provider_id, str) or not provider_id:
        return None, ""
    model = getattr(meta, "model", None)
    if not isinstance(model, str) or not model:
        model_getter = getattr(provider, "get_model", None)
        if callable(model_getter):
            try:
                raw_model = model_getter()
                model = raw_model if isinstance(raw_model, str) else None
            except Exception:  # noqa: BLE001
                model = None
    if model and model not in provider_id:
        return provider_id, f"{provider_id}（{model}）"
    return provider_id, provider_id


def _default_plugin_data_dir() -> Path:
    try:
        return Path(StarTools.get_data_dir(PLUGIN_NAME))
    except Exception:  # noqa: BLE001 - fall back outside a running AstrBot core
        try:
            return Path(get_astrbot_plugin_data_path()) / PLUGIN_NAME
        except Exception:  # noqa: BLE001
            return Path("data") / "plugin_data" / PLUGIN_NAME


def _resolve_plugin_data_dir(config: Any) -> Path:
    """Resolve the data directory without touching AstrBot paths when overridden."""
    env_dir = os.environ.get("SUPERMANURE_DATA_DIR", "").strip()
    if env_dir:
        return Path(env_dir).expanduser()
    return resolve_data_dir(config, _default_plugin_data_dir())


class AstrBotSettingsHost:
    """Host hooks tying :class:`SuperManureRuntime` to the AstrBot Context."""

    def __init__(self, context: Context, config: Any) -> None:
        self.context = context
        self.config = config

    # -- provider / persona listings ---------------------------------------

    def provider_options(self) -> list[tuple[str, str]]:
        options: list[tuple[str, str]] = []
        seen: set[str] = set()
        for provider in self.context.get_all_providers() or []:
            provider_id, label = provider_label(provider)
            if not provider_id or provider_id in seen:
                continue
            seen.add(provider_id)
            options.append((provider_id, label or provider_id))
        return options

    def default_provider_id(self) -> str | None:
        provider = self._default_provider_sync()
        provider_id, _ = provider_label(provider) if provider is not None else (None, "")
        return provider_id

    def default_provider_label(self) -> str | None:
        provider = self._default_provider_sync()
        if provider is None:
            return None
        provider_id, label = provider_label(provider)
        return label or provider_id

    def _default_provider_sync(self) -> Any:
        configured_id: str | None = None
        try:
            cfg = self.context.get_config(None)
            agent = cfg.get("agent", {}) if isinstance(cfg, Mapping) else {}
            runner_config = (
                agent.get("config", {}) if isinstance(agent, Mapping) else {}
            )
            if isinstance(runner_config, Mapping):
                if agent.get("runtime") == "astrbot":
                    model = runner_config.get("model", {})
                    if isinstance(model, Mapping):
                        raw = model.get("provider_id")
                        configured_id = raw if isinstance(raw, str) and raw else None
                else:
                    raw = runner_config.get("provider_id")
                    configured_id = raw if isinstance(raw, str) and raw else None
        except Exception:  # noqa: BLE001 - fall through to first provider
            configured_id = None
        if configured_id:
            lookup = getattr(self.context, "get_provider_by_id", None)
            if callable(lookup):
                try:
                    provider = lookup(configured_id)
                    if provider is not None:
                        return provider
                except Exception:  # noqa: BLE001
                    pass
        try:
            providers = self.context.get_all_providers() or []
        except Exception:  # noqa: BLE001
            return None
        return providers[0] if providers else None

    def _personas_v3(self) -> list[Any]:
        persona_manager = getattr(self.context, "persona_manager", None)
        personas = getattr(persona_manager, "personas_v3", None)
        if isinstance(personas, (list, tuple)):
            return list(personas)
        return []

    def persona_options(self) -> list[tuple[str, str]]:
        options: list[tuple[str, str]] = []
        seen: set[str] = set()
        for persona in self._personas_v3():
            if not isinstance(persona, Mapping):
                continue
            name = persona.get("name")
            if not isinstance(name, str) or not name or name in seen:
                continue
            seen.add(name)
            options.append((name, name))
        return options

    def _default_persona_sync(self) -> Mapping[str, Any] | None:
        persona_manager = getattr(self.context, "persona_manager", None)
        persona_id: str | None = None
        try:
            cfg = self.context.get_config(None)
            agent = cfg.get("agent", {}) if isinstance(cfg, Mapping) else {}
            runner_config = (
                agent.get("config", {}) if isinstance(agent, Mapping) else {}
            )
            if isinstance(runner_config, Mapping):
                if agent.get("runtime") == "astrbot":
                    persona_cfg = runner_config.get("persona", {})
                    if isinstance(persona_cfg, Mapping):
                        raw = persona_cfg.get("persona_id")
                        persona_id = raw if isinstance(raw, str) and raw else None
                else:
                    raw = runner_config.get("persona_id")
                    persona_id = raw if isinstance(raw, str) and raw else None
        except Exception:  # noqa: BLE001
            persona_id = None
        if not persona_id and persona_manager is not None:
            raw = getattr(persona_manager, "default_persona", None)
            persona_id = raw if isinstance(raw, str) and raw else None
        lookup = getattr(persona_manager, "get_persona_v3_by_id", None)
        if persona_id and callable(lookup):
            try:
                found = lookup(persona_id)
                if isinstance(found, Mapping):
                    return found
            except Exception:  # noqa: BLE001
                pass
        if persona_id:
            for persona in self._personas_v3():
                if isinstance(persona, Mapping) and persona.get("name") == persona_id:
                    return persona
        selected = getattr(persona_manager, "selected_default_persona_v3", None)
        if isinstance(selected, Mapping):
            return selected
        personas = self._personas_v3()
        return personas[0] if personas and isinstance(personas[0], Mapping) else None

    def default_persona_name(self) -> str | None:
        persona = self._default_persona_sync()
        if not isinstance(persona, Mapping):
            return None
        name = persona.get("name")
        return name if isinstance(name, str) and name else None

    # -- persistence & async resolution -------------------------------------

    def save_config(self) -> None:
        saver = getattr(self.config, "save_config", None)
        if callable(saver):
            saver()

    async def resolve_narration_provider(
        self, umo: str | None, configured_id: str
    ) -> Any:
        if configured_id:
            lookup = getattr(self.context, "get_provider_by_id", None)
            if callable(lookup):
                try:
                    provider = lookup(configured_id)
                except Exception as error:  # noqa: BLE001
                    logger.warn(
                        f"[supermanure] 无法读取叙事模型 {configured_id}：{message_of(error)}"
                    )
                    provider = None
                if provider is not None:
                    return provider
                logger.warn(
                    f"[supermanure] 叙事模型 {configured_id} 当前不可用，改用 AstrBot 默认对话模型"
                )
        try:
            provider = await self.context.get_using_provider_async(umo)
        except Exception as error:  # noqa: BLE001
            logger.warn(
                f"[supermanure] 无法获取 AstrBot 默认对话模型：{message_of(error)}"
            )
            provider = None
        if provider is not None:
            return provider
        try:
            providers = self.context.get_all_providers() or []
        except Exception:  # noqa: BLE001
            providers = []
        return providers[0] if providers else None

    async def resolve_narration_persona_prompt(
        self, umo: str | None, configured_id: str
    ) -> str:
        persona_manager = getattr(self.context, "persona_manager", None)
        if persona_manager is None:
            return ""
        if configured_id:
            lookup = getattr(persona_manager, "get_persona_v3_by_id", None)
            persona: Any = None
            if callable(lookup):
                try:
                    persona = lookup(configured_id)
                except Exception as error:  # noqa: BLE001
                    logger.warn(
                        f"[supermanure] 无法读取叙事人格 {configured_id}：{message_of(error)}"
                    )
                    persona = None
            if isinstance(persona, Mapping):
                prompt = persona.get("prompt")
                if isinstance(prompt, str):
                    return prompt
            elif persona is not None:
                prompt = getattr(persona, "system_prompt", None)
                if isinstance(prompt, str):
                    return prompt
            logger.warn(
                f"[supermanure] 叙事人格 {configured_id} 当前不可用，改用 AstrBot 默认人格"
            )
        try:
            default_persona = await persona_manager.get_default_persona_v3(umo)
        except Exception as error:  # noqa: BLE001
            logger.warn(
                f"[supermanure] 无法读取 AstrBot 默认人格：{message_of(error)}"
            )
            default_persona = self._default_persona_sync()
        if isinstance(default_persona, Mapping):
            prompt = default_persona.get("prompt")
            if isinstance(prompt, str):
                return prompt
        elif default_persona is not None:
            prompt = getattr(default_persona, "system_prompt", None)
            if isinstance(prompt, str):
                return prompt
        return ""


@dataclass
class SuperManureTool(FunctionTool[AstrAgentContext]):
    """LLM function tool exposing every SuperManure core operation."""

    name: str = "supermanure"
    description: str = _DEFAULT_TOOL_DESCRIPTION
    parameters: dict = Field(
        default_factory=lambda: build_tool_parameters(
            (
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
        )
    )
    runtime: Any = None

    async def call(
        self, context: ContextWrapper[AstrAgentContext], **kwargs
    ) -> ToolExecResult:
        runtime = self.runtime
        if runtime is None:
            return "error: 超级肥料插件运行时不可用。"
        action = kwargs.get("action")
        if not isinstance(action, str) or not action.strip():
            return "error: 缺少 action 参数。"
        try:
            result = runtime.run_operation(action.strip(), operation_params(kwargs))
        except Exception as error:  # noqa: BLE001 - reported back to the model
            return f"error: {message_of(error)}"
        return result.text


class SuperManurePlugin(Star):
    """超级肥料插件 AstrBot 适配器。"""

    def __init__(
        self,
        context: Context,
        config: AstrBotConfig | Mapping[str, Any] | None = None,
    ) -> None:
        super().__init__(context, config if isinstance(config, Mapping) else None)
        self.config: Any = config if config is not None else {}
        self.runtime: SuperManureRuntime | None = None
        self._runtime_error: str | None = None
        self._host = AstrBotSettingsHost(context, self.config)
        self._tool: SuperManureTool | None = None

        self._register_web_apis()
        try:
            data_dir = _resolve_plugin_data_dir(self.config)
            self.runtime = SuperManureRuntime(
                data_dir=data_dir,
                config=self.config,
                host=self._host,
                logger=logger,
                version=PLUGIN_VERSION,
            )
        except Exception as error:  # noqa: BLE001 - keep plugin shell responsive
            self._runtime_error = message_of(error)
            self.logger.error(f"[supermanure] 初始化失败：{self._runtime_error}")
            return
        try:
            self._tool = SuperManureTool(
                runtime=self.runtime,
                parameters=build_tool_parameters(self.runtime.core.OPERATION_NAMES),
            )
            self.context.add_llm_tools(self._tool)
        except Exception as error:  # noqa: BLE001 - commands still work
            self.logger.warn(f"[supermanure] 注册 LLM 工具失败：{message_of(error)}")

    # -- lifecycle ---------------------------------------------------------

    async def initialize(self) -> None:
        """Start tick / save loops and the local settings server."""
        if self.runtime is None:
            return
        try:
            await self.runtime.start()
        except Exception as error:  # noqa: BLE001
            self.logger.error(f"[supermanure] 启动失败：{message_of(error)}")

    async def terminate(self) -> None:
        """Fail pending narrations, save the world and close the settings server."""
        if self.runtime is None:
            return
        try:
            await self.runtime.shutdown()
        except Exception as error:  # noqa: BLE001
            self.logger.warn(f"[supermanure] 关闭时出错：{message_of(error)}")

    # -- prompt injection (role state snapshot) -----------------------------

    @filter.on_llm_request()
    async def inject_role_state(
        self, event: AstrMessageEvent, req: ProviderRequest
    ) -> None:
        """Inject the role state snapshot and guidance into each LLM request."""
        if self.runtime is None:
            return
        try:
            current = req.system_prompt or ""
            if ROLE_STATE_MARKER in current:
                return
            snapshot = build_role_state_context(self.runtime.role_state_prompt())
            parts: list[str] = []
            if current:
                parts.append(current)
            if "[supermanure:role-guidance]" not in current:
                parts.append(ROLE_STATE_GUIDANCE)
            parts.append(snapshot)
            req.system_prompt = "\n\n".join(parts)
        except Exception as error:  # noqa: BLE001 - injection must never break chat
            self.logger.warn(
                f"[supermanure] 注入角色状态失败：{message_of(error)}"
            )

    # -- shared command helpers ---------------------------------------------

    def _unavailable_text(self) -> str:
        reason = self._runtime_error or "运行时不可用"
        return f"超级肥料插件尚未就绪：{reason}"

    def _operation_text(
        self, operation: str, params: Mapping[str, Any] | None = None
    ) -> str:
        if self.runtime is None:
            return self._unavailable_text()
        try:
            result = self.runtime.run_operation(operation, params)
        except Exception as error:  # noqa: BLE001 - reported to chat
            self.logger.error(
                f"[supermanure] 操作 {operation} 失败：{message_of(error)}"
            )
            return f"超级肥料插件操作失败：{message_of(error)}"
        return result.text

    def _settings_link_text(self) -> str:
        if self.runtime is None:
            return self._unavailable_text()
        try:
            payload = self.runtime.link_payload()
        except Exception as error:  # noqa: BLE001
            return f"设置页面暂不可用：{message_of(error)}"
        url = payload.get("linkUrl") or payload.get("url") or ""
        return (
            f"超级肥料插件设置页面：{url}\n"
            "（链接包含访问令牌，请勿分享给不可信的人；也可在 AstrBot WebUI 中打开本插件的控制台页面获取链接。）"
        )

    # -- chat commands -------------------------------------------------------

    @filter.command("supermanure")
    async def supermanure(self, event: AstrMessageEvent):
        """查看超级肥料插件的身体状态。"""
        event.should_call_llm(False)
        yield event.plain_result(self._operation_text("status"))

    @filter.command("supermanure-status")
    async def supermanure_status(self, event: AstrMessageEvent):
        """查看超级肥料插件的身体状态。"""
        event.should_call_llm(False)
        yield event.plain_result(self._operation_text("status"))

    @filter.command("supermanure-timeline")
    async def supermanure_timeline(self, event: AstrMessageEvent, args: GreedyStr):
        """查看时间线（参数：[limit] [--kind <kind>] [--offset N] [--no-llm] [--flat]）。"""
        event.should_call_llm(False)
        yield event.plain_result(
            self._operation_text("timeline", parse_timeline_args(str(args)))
        )

    @filter.command("supermanure-presets")
    async def supermanure_presets(self, event: AstrMessageEvent):
        """列出超级肥料插件的预设食物与药品。"""
        event.should_call_llm(False)
        yield event.plain_result(self._operation_text("presets"))

    @filter.command("supermanure-registry")
    async def supermanure_registry(self, event: AstrMessageEvent):
        """列出已登记的消耗物模板。"""
        event.should_call_llm(False)
        yield event.plain_result(self._operation_text("registry"))

    @filter.command("supermanure-toilet")
    async def supermanure_toilet(self, event: AstrMessageEvent):
        """查看厕所状态。"""
        event.should_call_llm(False)
        yield event.plain_result(self._operation_text("toilet"))

    @filter.command("supermanure-toilet-available")
    async def supermanure_toilet_available(self, event: AstrMessageEvent):
        """查看厕所是否可用。"""
        event.should_call_llm(False)
        yield event.plain_result(self._operation_text("toilet_available"))

    @filter.command("supermanure-flush")
    async def supermanure_flush(self, event: AstrMessageEvent):
        """冲厕所。"""
        event.should_call_llm(False)
        yield event.plain_result(self._operation_text("flush"))

    @filter.command("supermanure-unblock")
    async def supermanure_unblock(self, event: AstrMessageEvent):
        """疏通厕所。"""
        event.should_call_llm(False)
        yield event.plain_result(self._operation_text("unblock"))

    @filter.command("supermanure-append")
    async def supermanure_append(self, event: AstrMessageEvent):
        """把注册表中的消耗物加入餐桌。"""
        event.should_call_llm(False)
        yield event.plain_result(self._operation_text("append_registry"))

    @filter.command("supermanure-eat")
    async def supermanure_eat(
        self, event: AstrMessageEvent, preset: str, count: int = 1
    ):
        """把指定预设加入餐桌（用法：/supermanure-eat <预设名> [数量]）。"""
        event.should_call_llm(False)
        yield event.plain_result(
            self._operation_text("eat", {"preset": preset, "count": count})
        )

    @filter.command("supermanure-preview")
    async def supermanure_preview(self, event: AstrMessageEvent, preset: str):
        """预览一份预设消化后的固体 token（用法：/supermanure-preview <预设名>）。"""
        event.should_call_llm(False)
        yield event.plain_result(
            self._operation_text("preview_stool", {"preset": preset})
        )

    @filter.command("supermanure-world")
    async def supermanure_world(self, event: AstrMessageEvent):
        """查看世界设置摘要。"""
        event.should_call_llm(False)
        yield event.plain_result(self._operation_text("world_settings"))

    @filter.command("supermanure-ticker")
    async def supermanure_ticker(self, event: AstrMessageEvent):
        """查看世界时钟。"""
        event.should_call_llm(False)
        yield event.plain_result(self._operation_text("ticker"))

    @filter.command("supermanure-settings")
    async def supermanure_settings(self, event: AstrMessageEvent):
        """获取超级肥料插件独立设置页的链接。"""
        event.should_call_llm(False)
        yield event.plain_result(self._settings_link_text())

    # -- plugin Web APIs (used by views/panel) -------------------------------

    def _register_web_apis(self) -> None:
        self.context.register_web_api(
            f"/{PLUGIN_NAME}/summary",
            self.api_summary,
            ["GET"],
            "SuperManure 状态摘要",
        )
        self.context.register_web_api(
            f"/{PLUGIN_NAME}/settings-link",
            self.api_settings_link,
            ["GET"],
            "获取 SuperManure 独立设置页链接",
        )
        self.context.register_web_api(
            f"/{PLUGIN_NAME}/action",
            self.api_action,
            ["POST"],
            "SuperManure 控制操作（pause / resume / reset / save）",
        )

    async def api_summary(self):
        if self.runtime is None:
            return error_response(self._unavailable_text(), status_code=503)
        try:
            payload = self.runtime.summary_payload()
        except Exception as error:  # noqa: BLE001
            return error_response(f"读取状态失败：{message_of(error)}", status_code=500)
        return json_response(payload)

    async def api_settings_link(self):
        if self.runtime is None:
            return error_response(self._unavailable_text(), status_code=503)
        try:
            payload = self.runtime.link_payload()
        except Exception as error:  # noqa: BLE001
            return error_response(
                f"设置页面暂不可用：{message_of(error)}", status_code=500
            )
        return json_response(payload)

    async def api_action(self):
        body = await request.json(default={})
        if not isinstance(body, Mapping):
            return error_response("请求体必须是 JSON 对象", status_code=400)
        action = str(body.get("action") or "").strip().lower()
        if self.runtime is None:
            return error_response(self._unavailable_text(), status_code=503)
        if action == "pause":
            self.runtime.pause()
        elif action == "resume":
            self.runtime.resume()
        elif action == "reset":
            if body.get("confirm") is not True:
                return error_response("重置世界需要确认（confirm: true）", status_code=400)
            self.runtime.reset_in_place()
        elif action == "save":
            if not self.runtime.save_now():
                return error_response("保存世界失败", status_code=500)
        else:
            return error_response(f"未知操作：{action or '(empty)'}", status_code=400)
        return json_response(
            {"ok": True, "action": action, "paused": bool(self.runtime.paused)}
        )
