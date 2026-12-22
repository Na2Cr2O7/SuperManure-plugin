"""Cross-language parity scenario for settings_server_py.

The exact same steps live in ``js_reference.mjs`` (running against
``@supermanure/settings-server`` + ``@supermanure/core``). Comparing the
resulting JSON checks backend responses, timeline queries, settings merging,
adapter-settings behavior, action messages, narration hooks and status payloads
against the TypeScript reference implementation.
"""

from __future__ import annotations

import asyncio
from typing import Any

import core_py as core
import settings_server_py as ss


class _ConstantRng:
    def __init__(self, value: float = 0.5) -> None:
        self.value = value

    def random(self) -> float:
        return self.value


def build_reference() -> dict[str, Any]:
    out: dict[str, Any] = {}

    async def run() -> None:
        # ------------------------------------------------------------ main backend
        world = core.World(rng=_ConstantRng(0.5))
        body = world.ensure_body("default", "N", "")
        first = body.record_event("text", "时间线测试事件 A")
        first.llmPrompt = "测试提示词"
        first.llmText = "生成的文本"
        second = body.record_event("eat", "时间线测试事件 B")
        second.llmPrompt = "等待生成"
        third = body.record_event("urinate", "第三层事件")
        third.llmPrompt = "提示 3"
        third.llmError = "生成失败"

        state: dict[str, Any] = {
            "saved": 0,
            "paused": False,
            "narrated": 0,
            "appliedLog": [],
        }

        def is_paused() -> bool:
            return state["paused"]

        def pause() -> None:
            state["paused"] = True

        def resume() -> None:
            state["paused"] = False

        def reset_hook() -> None:
            world.fail_all_pending_narrations("世界已重制")
            world.reset()
            world.ensure_body("default", "N", "")

        def on_settings_applied(applied: list[str]) -> None:
            state["appliedLog"].append(list(applied))

        def save() -> None:
            state["saved"] += 1

        def adapter_info() -> dict[str, Any]:
            return {"runtime": "parity", "version": "0.1.0"}

        def extra_status() -> dict[str, Any]:
            return {
                "saved": state["saved"],
                "paused": state["paused"],
                "narrated": state["narrated"],
                "appliedCalls": len(state["appliedLog"]),
            }

        def on_narration_requested() -> None:
            state["narrated"] += 1

        hooks = ss.WorldBackendHooks(
            title="Parity settings",
            description="Settings parity description",
            isPaused=is_paused,
            pause=pause,
            resume=resume,
            reset=reset_hook,
            onSettingsApplied=on_settings_applied,
            save=save,
            adapterInfo=adapter_info,
            extraStatus=extra_status,
            onNarrationRequested=on_narration_requested,
        )
        backend = ss.WorldSettingsBackend(world, {"bodyId": "default", "hooks": hooks})

        out["bootstrap"] = await backend.get_bootstrap()
        out["statusBefore"] = backend.get_status()

        out["timelineDefault"] = backend.get_timeline()
        out["timelineLimited"] = backend.get_timeline({"limit": 2, "offset": 1})
        out["timelineKind"] = backend.get_timeline({"kind": "eat"})
        out["timelineKindNoLLM"] = backend.get_timeline(
            {"kind": "eat", "includeLLM": False}
        )
        out["timelineEmptyKind"] = backend.get_timeline({"kind": ""})
        out["timelineOffsetPastEnd"] = backend.get_timeline({"offset": 100})
        out["timelineZeroLimit"] = backend.get_timeline({"limit": 0})
        out["timelineNegativeLimit"] = backend.get_timeline({"limit": -5})
        out["timelineHugeLimit"] = backend.get_timeline({"limit": 100000})

        out["settingsPatch"] = await backend.update_settings(
            {"world.Duplication": 2.5, "world.tps": 30}
        )
        out["settingsInvalid"] = await backend.update_settings(
            {"world.tps": 0, "body.name": "", "world.unknown": 1}
        )
        out["statusAfterSettings"] = backend.get_status()

        out["pause"] = await backend.action("pause", {})
        out["resume"] = await backend.action("resume", {})
        out["saveAction"] = await backend.action("save", {})

        out["eat"] = await backend.action("eat", {"preset": "白米饭", "count": 2})
        out["unblock"] = await backend.action("unblock", {})
        out["appendRegistry"] = await backend.action("append_registry", {})
        out["eatMissingPreset"] = await backend.action("eat", {})
        out["eatBadCount"] = await backend.action(
            "eat", {"preset": "白米饭", "count": True}
        )

        out["creativeSet"] = await backend.action(
            "creative",
            {
                "type": "set",
                "values": {
                    "saturation": 42,
                    "bladderCapacity": 700,
                    "antiBowelSyndrome": 50,
                    "intestineDefense": 12.5,
                    "toiletHealth": 88,
                    "protein": 77.5,
                    "fiber": 18,
                },
            },
        )
        out["creativeInvalid"] = await backend.action(
            "creative", {"type": "set", "values": {"unknownStat": 1}}
        )
        out["creativeAddToken"] = await backend.action(
            "creative",
            {
                "type": "addToken",
                "kind": "solid",
                "mass": 120,
                "bristol": 4.2,
                "fluidP": 70,
                "skatole": 5,
            },
        )

        out["catalogSave"] = await backend.action(
            "save_custom_consumable",
            {
                "custom": {
                    "displayName": "测试饭团",
                    "nutrition": {
                        "carbohydrate": 20,
                        "protein": 5,
                        "fat": 3,
                        "vitaminD": 0,
                        "hydrogenoxide": 80,
                        "fiber": 2,
                    },
                    "defaultSlice": 4,
                    "takeInterval": 5,
                    "digestElapse": 7,
                    "bristol": 4.5,
                    "gasPoss": 12,
                    "gasVol": 130,
                    "urineRatio": 0.3,
                    "autoSelect": True,
                }
            },
        )
        out["catalogSetAuto"] = await backend.action(
            "set_auto_select", {"name": "白米饭", "enabled": False}
        )
        out["catalogSetCustomAuto"] = await backend.action(
            "set_auto_select", {"name": "测试饭团", "enabled": False}
        )
        out["catalogInvalidSave"] = await backend.action(
            "save_custom_consumable", {"custom": {"displayName": "白米饭"}}
        )
        out["bootstrapAfterCatalog"] = await backend.get_bootstrap()
        out["catalogDelete"] = await backend.action(
            "delete_custom_consumable", {"name": "测试饭团"}
        )
        out["catalogDeleteMissing"] = await backend.action(
            "delete_custom_consumable", {"name": "测试饭团"}
        )

        out["narrateMissingId"] = await backend.action("narrate", {})
        out["narrateNullId"] = await backend.action("narrate", {"eventId": None})
        out["narrateStringId"] = await backend.action("narrate", {"eventId": "1"})
        out["narrateAgain"] = await backend.action("narrate", {"eventId": "1"})
        out["narrateInvalidId"] = await backend.action("narrate", {"eventId": 1.5})
        out["unknownAction"] = await backend.action("teleport", {})

        out["timelineAfterNarration"] = backend.get_timeline({"limit": 10})
        out["statusAfterActions"] = backend.get_status()

        out["reset"] = await backend.action("reset", {})
        out["timelineAfterReset"] = backend.get_timeline()
        out["statusAfterReset"] = backend.get_status()
        out["state"] = state

        # ------------------------------------------------------------ adapter settings
        world2 = core.World(rng=_ConstantRng(0.5))
        world2.ensure_body("default", "N", "")
        adapter_schema = [
            {
                "id": "adapter.narration",
                "title": "叙事模型",
                "description": "宿主适配器提供的设置",
                "fields": [
                    {"id": "adapter.model", "label": "叙事模型", "type": "string"},
                    {
                        "id": "adapter.reasoning",
                        "label": "推理强度",
                        "type": "enum",
                        "options": [
                            {"value": "low", "label": "低"},
                            {"value": "high", "label": "高"},
                        ],
                    },
                ],
            }
        ]
        adapter: dict[str, Any] = {
            "values": {"adapter.model": "model-a", "adapter.reasoning": "low"},
            "applied_calls": [],
            "fail_silently": False,
        }

        class Adapter:
            async def read(self) -> dict[str, Any]:
                return {
                    "schema": adapter_schema,
                    "values": dict(adapter["values"]),
                }

            async def apply(self, patch: dict[str, Any]) -> dict[str, Any]:
                adapter["applied_calls"].append(dict(patch))
                if adapter["fail_silently"]:
                    return {
                        "ok": False,
                        "applied": [],
                        "errors": [],
                        "values": dict(adapter["values"]),
                    }
                errors = [
                    {"field": key, "message": "模型被禁用"}
                    for key, value in patch.items()
                    if key == "adapter.model" and value == "forbidden"
                ]
                if errors:
                    return {
                        "ok": False,
                        "applied": [],
                        "errors": errors,
                        "values": dict(adapter["values"]),
                    }
                for key, value in patch.items():
                    adapter["values"][key] = value
                return {
                    "ok": True,
                    "applied": list(patch.keys()),
                    "errors": [],
                    "values": dict(adapter["values"]),
                }

        notifications: list[list[str]] = []
        backend2 = ss.WorldSettingsBackend(
            world2,
            {
                "bodyId": "default",
                "hooks": {
                    "adapterSettings": Adapter(),
                    "onSettingsApplied": lambda applied: notifications.append(
                        list(applied)
                    ),
                },
            },
        )

        out["adapterBootstrap"] = await backend2.get_bootstrap()
        out["adapterPatch"] = await backend2.update_settings(
            {
                "world.tps": 45,
                "adapter.model": "model-b",
                "adapter.reasoning": "high",
            }
        )
        out["adapterCoreInvalid"] = await backend2.update_settings(
            {"world.tps": 0, "adapter.model": "model-c"}
        )
        out["adapterRejected"] = await backend2.update_settings(
            {"adapter.model": "forbidden"}
        )
        adapter["fail_silently"] = True
        out["adapterSilentFailure"] = await backend2.update_settings(
            {"adapter.model": "model-x"}
        )
        adapter["fail_silently"] = False
        out["adapterOnly"] = await backend2.update_settings(
            {"adapter.model": "model-d"}
        )
        out["adapterNotifications"] = notifications
        out["adapterAppliedCalls"] = adapter["applied_calls"]
        out["adapterStatus"] = backend2.get_status()

    asyncio.run(run())
    return out


if __name__ == "__main__":
    import json

    print(json.dumps(build_reference(), ensure_ascii=False))
