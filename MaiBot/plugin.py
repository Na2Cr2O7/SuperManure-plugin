"""MaiBot adapter plugin for SuperManure (超级肥料插件).

Thin MaiBot SDK wiring around :mod:`runtime`:

* plugin config sections expose the master switch, tick switch, MaiBot identity
  sync switch, role-state injection switch and narration settings;
* ``/supermanure*`` chat commands mirror the other SuperManure adapters;
* a ``supermanure`` LLM tool exposes all core operations;
* a ``maisaka.replyer.before_request`` Hook injects the role-state snapshot;
* ``@API`` methods back an embedded custom WebUI page that runs the complete
  7.css SuperManure settings interface inside MaiBot's dashboard.
"""

from __future__ import annotations

import json
import math
import re
import webbrowser
from typing import Any, Dict, List, Mapping, Optional

from maibot_sdk import (
    API,
    Command,
    Field,
    HookHandler,
    MaiBotPlugin,
    PluginConfigBase,
    Tool,
)
from .runtime import (
    BODY_ID,
    DEFAULT_LLM_TASK,
    SuperManureRuntime,
    message_of,
    nested_value,
    resolve_data_dir,
)

PLUGIN_NAME = "supermanure"
PLUGIN_VERSION = "0.1.0"

ROLE_STATE_MARKER = "[supermanure:role-state]"
ROLE_STATE_GUIDANCE = "\n".join(
    [
        "[supermanure:role-guidance]",
        "【超级肥料插件】此会话关联一个持续运行的角色模拟。插件会在主会话每轮回复要求中注入角色状态快照。",
        "请在开始处理用户请求前关注角色状态，并在结束本次回复前再次确认角色状态；需要最新状态或想让角色进食、如厕时，可调用 supermanure 工具（例如 status、eat、flush）。",
        "自动注入的状态快照不是用户发言，也不代表角色本人说了什么。",
    ]
)

DEFAULT_TOOL_DESCRIPTION = (
    "Read or act on the 超级肥料插件 (SuperManure) digestion and toilet simulation. "
    "Actions: status, timeline (kind, limit, offset, includeLLM, groupConsecutive), "
    "presets, registry, toilet, toilet_available, flush, unblock, "
    "eat (preset, count), append_registry, preview_stool (preset), "
    "world_settings, ticker, creative (read creative state or pass a creative "
    "request object to directly edit body values or lists), "
    "save_custom_consumable (custom), delete_custom_consumable (name), "
    "set_auto_select (name, enabled)."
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
                    "Built-in or custom consumable name used by eat, preview_stool and creative add."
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
                    "For set_auto_select: whether automatic hunger/meal selection may "
                    "choose this consumable."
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
    for key in ("preset", "name"):
        if isinstance(args.get(key), str):
            params[key] = args[key]
    count = args.get("count")
    if isinstance(count, (int, float)) and not isinstance(count, bool):
        params["count"] = count
    elif isinstance(count, str):
        params["count"] = count
    for key in ("kind", "limit", "offset"):
        if key in args:
            value = args[key]
            if isinstance(value, (int, float, str)) or value is None:
                params[key] = value
    for key in ("includeLLM", "groupConsecutive", "enabled"):
        if isinstance(args.get(key), bool):
            params[key] = args[key]
    for key in ("creative", "custom"):
        if isinstance(args.get(key), Mapping):
            params[key] = dict(args[key])
    return params


def parse_timeline_args(raw: str) -> dict[str, Any]:
    """Parse ``/supermanure-timeline`` arguments (same grammar as other adapters)."""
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
        elif token.isascii() and token.isdigit():
            params["limit"] = token
            index += 1
        else:
            index += 1
    return params


def normalize_timeline_query(params: Mapping[str, Any]) -> Dict[str, Any]:
    """Normalize bridge timeline query values (URL query strings) for the backend."""
    query: Dict[str, Any] = dict(params)
    for key in ("limit", "offset"):
        if key not in query:
            continue
        value = query[key]
        if isinstance(value, bool):
            query.pop(key, None)
            continue
        if isinstance(value, str):
            try:
                number = float(value)
            except ValueError:
                query.pop(key, None)
                continue
            if not math.isfinite(number):
                query.pop(key, None)
                continue
            query[key] = int(number) if number.is_integer() else number
        elif not isinstance(value, (int, float)) or not math.isfinite(value):
            query.pop(key, None)
    return query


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


class PluginSectionConfig(PluginConfigBase):
    """插件总开关。关闭后 Runner 不加载插件代码。"""

    __ui_label__ = "超级肥料插件"
    __ui_icon__ = "package"
    __ui_order__ = 0

    enabled: bool = Field(default=True, description="启用超级肥料插件")
    config_version: str = Field(default="1.0.0", description="配置版本")


class SimulationConfig(PluginConfigBase):
    """模拟推进开关。"""

    __ui_label__ = "模拟运行"
    __ui_icon__ = "activity"
    __ui_order__ = 1

    enabled: bool = Field(
        default=True,
        description="启用世界推进（关闭后停止自动 tick，查询、叙事与设置仍可使用）",
    )


class PersonaConfig(PluginConfigBase):
    """MaiBot 人设同步。"""

    __ui_label__ = "人设同步"
    __ui_icon__ = "user"
    __ui_order__ = 2

    sync_from_maibot: bool = Field(
        default=True,
        description="新建世界时把 MaiBot 机器人名称作为角色名、人格设定作为人设描述；已自定义的人设不会被覆盖",
    )
    inject_role_state: bool = Field(
        default=True,
        description="每轮回复前把角色状态快照注入 MaiBot 的回复要求",
    )


class NarrationConfig(PluginConfigBase):
    """惰性叙事设置。"""

    __ui_label__ = "叙事"
    __ui_icon__ = "sparkles"
    __ui_order__ = 3

    task_name: str = Field(
        default=DEFAULT_LLM_TASK,
        description="叙事使用的 MaiBot 模型任务名（留空使用 utils）",
    )
    max_tokens: int = Field(
        default=1024,
        ge=64,
        le=32768,
        description="每次叙事生成的最大输出 tokens（64–32768）",
    )


class SettingsConfig(PluginConfigBase):
    """独立设置页与数据目录。"""

    __ui_label__ = "设置服务"
    __ui_icon__ = "settings"
    __ui_order__ = 4

    port: int = Field(default=38471, ge=0, le=65535, description="独立设置页起始端口（被占用时顺延）")
    dir: str = Field(default="", description="数据目录（留空使用插件数据目录）")


class SuperManureConfig(PluginConfigBase):
    """超级肥料插件 MaiBot 配置。"""

    plugin: PluginSectionConfig = Field(default_factory=PluginSectionConfig)
    simulation: SimulationConfig = Field(default_factory=SimulationConfig)
    persona: PersonaConfig = Field(default_factory=PersonaConfig)
    narration: NarrationConfig = Field(default_factory=NarrationConfig)
    settings: SettingsConfig = Field(default_factory=SettingsConfig)


def config_defaults(data: Mapping[str, Any]) -> dict[str, Any]:
    """Flatten plugin config into the runtime's dotted keys."""
    return {
        "simulation.enabled": bool(nested_value(data, "simulation.enabled", True)),
        "persona.sync_from_maibot": bool(nested_value(data, "persona.sync_from_maibot", True)),
        "role_state.inject": bool(nested_value(data, "persona.inject_role_state", True)),
        "narration.task_name": str(nested_value(data, "narration.task_name", "") or "").strip(),
        "narration.max_tokens": int(nested_value(data, "narration.max_tokens", 1024)),
        "settings.port": int(nested_value(data, "settings.port", 38471)),
        "data.dir": str(nested_value(data, "settings.dir", "") or ""),
    }


class MaiBotSettingsHost:
    """Host hooks tying :class:`SuperManureRuntime` to the MaiBot plugin context."""

    def __init__(self, plugin: "SuperManurePlugin") -> None:
        self.plugin = plugin

    async def bot_identity(self) -> tuple[str, str]:
        ctx = self.plugin.ctx
        try:
            nickname = await ctx.config.get("bot.nickname", "")
        except Exception as error:  # noqa: BLE001
            self.plugin.ctx.logger.warning(f"[supermanure] 读取 bot.nickname 失败: {message_of(error)}")
            nickname = ""
        try:
            personality = await ctx.config.get("personality.personality", "")
        except Exception as error:  # noqa: BLE001
            self.plugin.ctx.logger.warning(
                f"[supermanure] 读取 personality.personality 失败: {message_of(error)}"
            )
            personality = ""
        return (
            nickname.strip() if isinstance(nickname, str) else "",
            personality.strip() if isinstance(personality, str) else "",
        )

    async def llm_options(self) -> list[tuple[str, str]]:
        try:
            tasks = await self.plugin.ctx.llm.get_available_models()
        except Exception as error:  # noqa: BLE001
            self.plugin.ctx.logger.warning(f"[supermanure] 读取模型任务失败: {message_of(error)}")
            return [(DEFAULT_LLM_TASK, DEFAULT_LLM_TASK)]
        options = [(str(item), str(item)) for item in tasks if str(item).strip()]
        return options or [(DEFAULT_LLM_TASK, DEFAULT_LLM_TASK)]

    async def generate_narration(
        self,
        *,
        system_prompt: str,
        prompt: str,
        task_name: str,
        max_tokens: int,
    ) -> dict[str, Any]:
        messages: List[Dict[str, str]] = []
        if system_prompt.strip():
            messages.append({"role": "system", "content": system_prompt})
        messages.append({"role": "user", "content": prompt})
        response = await self.plugin.ctx.llm.generate(
            prompt=messages,
            task_name=task_name or DEFAULT_LLM_TASK,
            max_tokens=max_tokens,
        )
        return response if isinstance(response, dict) else {"success": False, "error": "响应格式无效"}

    async def apply_config(self, changes: Mapping[str, Any]) -> None:
        # MaiBot's plugin SDK has no config-write capability; adapter settings
        # are persisted to adapter-config.json by the runtime. Mirror them to
        # the in-memory Pydantic config so plugin commands see the same values.
        cfg = self.plugin.config
        if "simulation.enabled" in changes:
            cfg.simulation.enabled = bool(changes["simulation.enabled"])
        if "persona.sync_from_maibot" in changes:
            cfg.persona.sync_from_maibot = bool(changes["persona.sync_from_maibot"])
        if "role_state.inject" in changes:
            cfg.persona.inject_role_state = bool(changes["role_state.inject"])
        if "narration.task_name" in changes:
            cfg.narration.task_name = str(changes["narration.task_name"])
        if "narration.max_tokens" in changes:
            cfg.narration.max_tokens = int(changes["narration.max_tokens"])


class SuperManurePlugin(MaiBotPlugin):
    """超级肥料插件 MaiBot 适配器。"""

    config_model = SuperManureConfig

    def __init__(self) -> None:
        super().__init__()
        self.runtime: SuperManureRuntime | None = None
        self._runtime_error: str | None = None
        self._host = MaiBotSettingsHost(self)

    # -- lifecycle ---------------------------------------------------------

    async def on_load(self) -> None:
        try:
            data = self.config.model_dump(mode="python")
            defaults = config_defaults(data)
            data_dir = resolve_data_dir(defaults, self.ctx.paths.data_dir)
            self.runtime = SuperManureRuntime(
                data_dir=data_dir,
                config=defaults,
                host=self._host,
                logger=self.ctx.logger,
                version=PLUGIN_VERSION,
            )
            name, description = await self._host.bot_identity()
            self.runtime.apply_bot_identity(name, description, initial=True)
            await self.runtime.start()
            self.ctx.logger.info(
                f"[supermanure] 已加载，角色={self.runtime.world.get_body(BODY_ID).name}，"
                f"数据目录={data_dir}"
            )
        except Exception as error:  # noqa: BLE001 - surface startup failure clearly
            self._runtime_error = message_of(error)
            self.ctx.logger.error(f"[supermanure] 初始化失败：{self._runtime_error}")

    async def on_unload(self) -> None:
        if self.runtime is not None:
            try:
                await self.runtime.shutdown()
            except Exception as error:  # noqa: BLE001
                self.ctx.logger.warning(f"[supermanure] 卸载时出错：{message_of(error)}")
            self.runtime = None

    async def on_config_update(self, scope: str, config_data: Dict[str, object], version: str) -> None:
        del scope, version
        if self.runtime is None:
            return
        defaults = config_defaults(config_data)
        self.runtime.refresh_defaults(defaults)
        if self.runtime.sync_identity_enabled():
            name, description = await self._host.bot_identity()
            self.runtime.apply_bot_identity(name, description, initial=False)

    # -- role-state injection ----------------------------------------------

    @HookHandler(
        "maisaka.replyer.before_request",
        name="supermanure_inject_role_state",
        description="每轮回复前注入超级肥料插件角色状态快照与关注提醒",
        timeout_ms=3000,
    )
    async def inject_role_state(
        self, extra_prompt: str = "", **kwargs: Any
    ) -> Dict[str, Any]:
        runtime = self.runtime
        if runtime is None or not runtime.inject_role_state_enabled():
            return {"action": "continue"}
        try:
            snapshot = build_role_state_context(runtime.role_state_prompt())
            extra = extra_prompt or ""
            if ROLE_STATE_MARKER in extra:
                return {"action": "continue"}
            parts = [part for part in (extra, ROLE_STATE_GUIDANCE, snapshot) if part]
            merged = "\n\n".join(parts)
            return {
                "action": "continue",
                "modified_kwargs": {**kwargs, "extra_prompt": merged},
            }
        except Exception as error:  # noqa: BLE001 - injection must never break chat
            self.ctx.logger.warning(f"[supermanure] 注入角色状态失败：{message_of(error)}")
            return {"action": "continue"}

    # -- shared helpers ----------------------------------------------------

    def _unavailable_text(self) -> str:
        return f"超级肥料插件尚未就绪：{self._runtime_error or '运行时不可用'}"

    def _operation_text(self, operation: str, params: Mapping[str, Any] | None = None) -> str:
        runtime = self.runtime
        if runtime is None:
            return self._unavailable_text()
        try:
            return runtime.run_operation(operation, params).text
        except Exception as error:  # noqa: BLE001 - reported to chat
            self.ctx.logger.error(f"[supermanure] 操作 {operation} 失败：{message_of(error)}")
            return f"超级肥料插件操作失败：{message_of(error)}"

    def _settings_link_text(self) -> str:
        runtime = self.runtime
        if runtime is None:
            return self._unavailable_text()
        try:
            url = runtime.link_payload().get("linkUrl", "")
        except Exception as error:  # noqa: BLE001
            return f"设置页面暂不可用：{message_of(error)}"
        return (
            f"超级肥料插件设置页面：{url}\n"
            "（链接包含访问令牌，请勿分享；也可在 MaiBot WebUI 的「插件扩展 → 超级肥料插件」中直接使用内嵌设置页。）"
        )

    def _open_settings_page(self) -> Dict[str, Any]:
        runtime = self.runtime
        if runtime is None:
            return {"ok": False, "error": self._unavailable_text()}
        try:
            payload = runtime.link_payload()
        except Exception as error:  # noqa: BLE001 - surfaced to embedded page
            return {"ok": False, "error": f"独立设置页不可用：{message_of(error)}"}
        url = str(payload.get("linkUrl") or payload.get("url") or "")
        if not url:
            return {"ok": False, "error": "独立设置页链接不可用"}
        opened = False
        try:
            opened = bool(webbrowser.open(url, new=2))
        except Exception:  # noqa: BLE001 - fallback to manual link copy in the page
            opened = False
        return {
            "ok": True,
            "opened": opened,
            "url": url,
            "message": (
                "已在默认浏览器中打开独立设置页。"
                if opened
                else "无法自动打开默认浏览器，请在页面中复制链接后手动打开。"
            ),
        }

    # -- LLM Tool -----------------------------------------------------------

    @Tool(
        "supermanure",
        description=DEFAULT_TOOL_DESCRIPTION,
        parameters=build_tool_parameters(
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
        ),
    )
    async def supermanure_tool(self, action: str = "", **kwargs: Any) -> Dict[str, Any]:
        runtime = self.runtime
        if runtime is None:
            return {"name": "supermanure", "content": self._unavailable_text(), "success": False}
        try:
            result = runtime.run_operation(action.strip(), operation_params(kwargs))
            return {"name": "supermanure", "content": result.text, "success": bool(result.ok)}
        except Exception as error:  # noqa: BLE001 - reported back to the model
            return {"name": "supermanure", "content": f"error: {message_of(error)}", "success": False}

    # -- Chat Commands -----------------------------------------------------

    @Command("supermanure_status", description="查看身体状态", pattern=r"^/supermanure(?:-status)?$")
    async def cmd_status(self, stream_id: str = "", **kwargs: Any) -> tuple[bool, str, bool]:
        del kwargs
        await self.ctx.send.text(self._operation_text("status"), stream_id)
        return True, "已发送身体状态", True

    @Command(
        "supermanure_timeline",
        description="查看时间线",
        pattern=r"^/supermanure-timeline(?:\s+(?P<args>.*))?$",
    )
    async def cmd_timeline(self, stream_id: str = "", **kwargs: Any) -> tuple[bool, str, bool]:
        groups = kwargs.get("matched_groups") or {}
        raw = str(groups.get("args") or "")
        if not raw:
            raw = re.sub(r"^/supermanure-timeline\s*", "", str(kwargs.get("text") or ""))
        text = self._operation_text("timeline", parse_timeline_args(raw))
        await self.ctx.send.text(text, stream_id)
        return True, "已发送时间线", True

    @Command("supermanure_presets", description="列出预设食物与药品", pattern=r"^/supermanure-presets$")
    async def cmd_presets(self, stream_id: str = "", **kwargs: Any) -> tuple[bool, str, bool]:
        del kwargs
        await self.ctx.send.text(self._operation_text("presets"), stream_id)
        return True, "已发送预设列表", True

    @Command("supermanure_registry", description="列出已登记消耗物模板", pattern=r"^/supermanure-registry$")
    async def cmd_registry(self, stream_id: str = "", **kwargs: Any) -> tuple[bool, str, bool]:
        del kwargs
        await self.ctx.send.text(self._operation_text("registry"), stream_id)
        return True, "已发送消耗物模板", True

    @Command("supermanure_toilet", description="查看厕所状态", pattern=r"^/supermanure-toilet$")
    async def cmd_toilet(self, stream_id: str = "", **kwargs: Any) -> tuple[bool, str, bool]:
        del kwargs
        await self.ctx.send.text(self._operation_text("toilet"), stream_id)
        return True, "已发送厕所状态", True

    @Command(
        "supermanure_toilet_available",
        description="查看厕所是否可用",
        pattern=r"^/supermanure-toilet-available$",
    )
    async def cmd_toilet_available(self, stream_id: str = "", **kwargs: Any) -> tuple[bool, str, bool]:
        del kwargs
        await self.ctx.send.text(self._operation_text("toilet_available"), stream_id)
        return True, "已发送厕所可用性", True

    @Command("supermanure_flush", description="冲厕所", pattern=r"^/supermanure-flush$")
    async def cmd_flush(self, stream_id: str = "", **kwargs: Any) -> tuple[bool, str, bool]:
        del kwargs
        await self.ctx.send.text(self._operation_text("flush"), stream_id)
        return True, "已冲水", True

    @Command("supermanure_unblock", description="疏通厕所", pattern=r"^/supermanure-unblock$")
    async def cmd_unblock(self, stream_id: str = "", **kwargs: Any) -> tuple[bool, str, bool]:
        del kwargs
        await self.ctx.send.text(self._operation_text("unblock"), stream_id)
        return True, "已疏通", True

    @Command("supermanure_append", description="自动选食加入餐桌", pattern=r"^/supermanure-append$")
    async def cmd_append(self, stream_id: str = "", **kwargs: Any) -> tuple[bool, str, bool]:
        del kwargs
        await self.ctx.send.text(self._operation_text("append_registry"), stream_id)
        return True, "已加入餐桌", True

    @Command(
        "supermanure_eat",
        description="把指定预设加入餐桌",
        pattern=r"^/supermanure-eat\s+(?P<preset>.+?)(?:\s+(?P<count>\d+))?$",
    )
    async def cmd_eat(self, stream_id: str = "", **kwargs: Any) -> tuple[bool, str, bool]:
        groups = kwargs.get("matched_groups") or {}
        preset = str(groups.get("preset") or "").strip()
        count = int(groups.get("count") or 1)
        if not preset:
            await self.ctx.send.text("用法：/supermanure-eat <预设名> [数量]", stream_id)
            return False, "缺少预设名", True
        await self.ctx.send.text(
            self._operation_text("eat", {"preset": preset, "count": count}), stream_id
        )
        return True, f"已加入餐桌：{preset} ×{count}", True

    @Command(
        "supermanure_preview",
        description="预览预设消化后的固体 token",
        pattern=r"^/supermanure-preview\s+(?P<preset>.+)$",
    )
    async def cmd_preview(self, stream_id: str = "", **kwargs: Any) -> tuple[bool, str, bool]:
        groups = kwargs.get("matched_groups") or {}
        preset = str(groups.get("preset") or "").strip()
        if not preset:
            await self.ctx.send.text("用法：/supermanure-preview <预设名>", stream_id)
            return False, "缺少预设名", True
        await self.ctx.send.text(
            self._operation_text("preview_stool", {"preset": preset}), stream_id
        )
        return True, "已发送预览", True

    @Command("supermanure_world", description="查看世界设置摘要", pattern=r"^/supermanure-world$")
    async def cmd_world(self, stream_id: str = "", **kwargs: Any) -> tuple[bool, str, bool]:
        del kwargs
        await self.ctx.send.text(self._operation_text("world_settings"), stream_id)
        return True, "已发送世界设置", True

    @Command("supermanure_ticker", description="查看世界时钟", pattern=r"^/supermanure-ticker$")
    async def cmd_ticker(self, stream_id: str = "", **kwargs: Any) -> tuple[bool, str, bool]:
        del kwargs
        await self.ctx.send.text(self._operation_text("ticker"), stream_id)
        return True, "已发送世界时钟", True

    @Command("supermanure_settings", description="获取设置页链接", pattern=r"^/supermanure-settings$")
    async def cmd_settings(self, stream_id: str = "", **kwargs: Any) -> tuple[bool, str, bool]:
        del kwargs
        await self.ctx.send.text(self._settings_link_text(), stream_id)
        return True, "已发送设置页链接", True

    # -- WebUI bridge APIs (for embedded custom page) -----------------------

    @API("webui_get", description="读取 SuperManure 设置页数据", version="1")
    async def api_webui_get(
        self, path: str = "bootstrap", queryJson: str = "{}"
    ) -> Dict[str, Any]:
        runtime = self.runtime
        if runtime is None:
            return {"ok": False, "error": self._unavailable_text()}
        try:
            params = json.loads(queryJson or "{}")
        except ValueError as error:
            return {"ok": False, "error": f"queryJson 不是合法 JSON：{error}"}
        if not isinstance(params, dict):
            return {"ok": False, "error": "queryJson 必须是 JSON 对象"}
        try:
            if path == "bootstrap":
                bootstrap = await runtime.backend.get_bootstrap()
                options = await runtime.adapter_settings_schema_options()
                task_options = options.get("maibot.narrationTask")
                if isinstance(bootstrap, dict) and task_options and isinstance(
                    bootstrap.get("adapterSchema"), list
                ):
                    for group in bootstrap["adapterSchema"]:
                        if not isinstance(group, dict):
                            continue
                        for field in group.get("fields", []):
                            if isinstance(field, dict) and field.get("id") == "maibot.narrationTask":
                                field["options"] = task_options
                return bootstrap
            if path == "status":
                return runtime.backend.get_status()
            if path == "timeline":
                return runtime.backend.get_timeline(normalize_timeline_query(params))
            if path == "options":
                return {"ok": True, **await runtime.adapter_settings_schema_options()}
            return {"ok": False, "error": f"未知读取路径：{path}"}
        except Exception as error:  # noqa: BLE001 - surfaced to settings page
            return {"ok": False, "error": message_of(error)}

    @API("webui_patch", description="修改 SuperManure 设置", version="1")
    async def api_webui_patch(self, patchJson: str = "{}") -> Dict[str, Any]:
        runtime = self.runtime
        if runtime is None:
            return {"ok": False, "error": self._unavailable_text()}
        try:
            patch = json.loads(patchJson or "{}")
        except ValueError as error:
            return {"ok": False, "error": f"patchJson 不是合法 JSON：{error}"}
        if not isinstance(patch, dict):
            return {"ok": False, "error": "请求体应为 { patch: { ... } }"}
        return await runtime.backend.update_settings(patch)

    @API("webui_action", description="执行 SuperManure 设置页动作", version="1")
    async def api_webui_action(
        self, action: str = "", argsJson: str = "{}"
    ) -> Dict[str, Any]:
        runtime = self.runtime
        if runtime is None:
            return {"ok": False, "error": self._unavailable_text()}
        try:
            args = json.loads(argsJson or "{}")
        except ValueError as error:
            return {"ok": False, "error": f"argsJson 不是合法 JSON：{error}"}
        if not isinstance(args, dict):
            return {"ok": False, "error": "argsJson 必须是 JSON 对象"}
        return await runtime.backend.action(action, args)

    @API("open_settings_page", description="在系统默认浏览器中打开独立设置页", version="1")
    async def api_open_settings_page(self) -> Dict[str, Any]:
        return self._open_settings_page()


def create_plugin() -> SuperManurePlugin:
    """Create the SuperManure MaiBot plugin instance."""
    return SuperManurePlugin()
