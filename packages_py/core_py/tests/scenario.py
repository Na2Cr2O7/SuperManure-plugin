"""Cross-language parity scenario run against the TypeScript fixture.

The exact same steps live in ``js_reference.mjs``.  Running both and comparing
the resulting JSON (numeric int/float differences ignored, bool kept distinct)
checks RNG output, tick numbers, snapshots, narration prompts, text status,
settings schema and creative mode against the reference implementation.
"""

from __future__ import annotations

import json
from typing import Any

import core_py as core


def _compact(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def _clone(value: Any) -> Any:
    return json.loads(json.dumps(value))


def build_reference() -> dict[str, Any]:
    out: dict[str, Any] = {}

    # ------------------------------------------------------------------ RNG + schema
    rng = core.SeededRng(42)
    out["rng"] = [rng.random() for _ in range(8)]
    out["rngState"] = rng.snapshot()
    out["rngZero"] = core.SeededRng(0).random()
    out["rngStateSeeded"] = core.SeededRng.from_state(0x12345678).random()
    out["settingsGroups"] = _clone(core.SETTINGS_GROUPS)
    out["defaults"] = {
        "DEFAULT_NAME": core.DEFAULT_NAME,
        "DEFAULT_DESCRIPTION": core.DEFAULT_DESCRIPTION,
    }

    # ------------------------------------------------------------------ presets
    w = core.World(seed=1)
    out["presetNames"] = core.preset_names()
    out["presetSummaries"] = core.get_preset_summaries(w)
    out["presetsText"] = core.run_operation(w, "default", "presets").text
    out["worldSettingsText"] = core.run_operation(w, "default", "world_settings").text
    out["previewRice"] = core.run_operation(w, "default", "preview_stool", {"preset": "白米饭"}).to_dict()
    out["previewLactulose"] = core.run_operation(
        w, "default", "preview_stool", {"preset": "乳果糖"}
    ).to_dict()
    out["previewUnknown"] = core.run_operation(
        w, "default", "preview_stool", {"preset": "不存在"}
    ).to_dict()

    # ------------------------------------------------------------------ main trajectory
    w = core.World(seed=12345)
    b = w.ensure_body()
    ops: list[list[str]] = []

    def note(name: str, value: str) -> None:
        ops.append([name, value])

    def eat(name: str, count: int = 1) -> None:
        b.add_consumables_to_dining_table(core.create_preset(name, count, w.settings))

    eat("红薯", 2)
    eat("白开水", 1)
    eat("白米饭", 1)
    w.tick(2500)
    note("status@2500", core.run_operation(w, b.id, "status").text)
    note("timeline@2500", core.run_operation(w, b.id, "timeline").text)
    out["snapA"] = _clone(w.to_json())

    eat("燕麦粥", 2)
    eat("牛奶", 1)
    eat("辣条", 2)
    w.tick(5000)
    out["snapB"] = _clone(w.to_json())
    out["summaryB"] = _clone(core.get_body_summary(w, b.id))
    note("timelineB", core.run_operation(w, b.id, "timeline", {"limit": 12}).text)
    note(
        "timelineB-filtered",
        core.run_operation(w, b.id, "timeline", {"limit": 5, "kind": "flatulence"}).text,
    )
    note(
        "timelineB-offset",
        core.run_operation(
            w, b.id, "timeline", {"limit": 3, "offset": 3, "includeLLM": False}
        ).text,
    )
    note(
        "timelineB-flat",
        core.run_operation(w, b.id, "timeline", {"limit": 8, "groupConsecutive": False}).text,
    )
    note(
        "timelineB-allLen",
        str(len(core.run_operation(w, b.id, "timeline", {"limit": "all"}).text)),
    )
    note("tickerB", core.run_operation(w, b.id, "ticker").text)
    note("registryEmpty", core.run_operation(w, b.id, "registry").text)
    w.registry.register(core.create_preset("鸡蛋", 1, w.settings)[0])
    w.registry.register(core.create_preset("香蕉", 1, w.settings)[0])
    note("registry", core.run_operation(w, b.id, "registry").text)
    note("append", core.run_operation(w, b.id, "append_registry").text)
    w2_append = core.World(seed=3)
    w2_append.ensure_body()
    note("appendEmpty", core.run_operation(w2_append, "default", "append_registry").text)

    # narration over assorted events
    kinds_seen: set[str] = set()
    targets = []
    allowed = {
        "eat",
        "urinate",
        "flatulence",
        "defecate",
        "toilet",
        "day",
        "command",
        "incontinence",
        "effect",
    }
    for event in b.timeline.events:
        if event.kind in kinds_seen:
            continue
        if event.kind in allowed:
            kinds_seen.add(event.kind)
            targets.append(event)
    out["narration"] = []
    for index, event in enumerate(targets):
        before = {
            "prompt": event.llmPrompt,
            "text": event.llmText,
            "error": event.llmError,
        }
        req = w.request_narration_for_event(b.id, event.id).to_dict()
        pending_again = w.request_narration_for_event(b.id, event.id).to_dict()
        requests = [r.to_dict() for r in w.take_narration_requests()]
        if index % 3 == 2:
            w.fail_narration(b.id, event.id, "模拟失败")
        else:
            w.complete_narration(b.id, event.id, f"叙事-{event.id}")
        out["narration"].append(
            {
                "eventId": event.id,
                "kind": event.kind,
                "before": before,
                "req": req,
                "pendingAgain": pending_again,
                "requests": requests,
            }
        )
    note(
        "narrationMissingBody",
        _compact(w.request_narration_for_event("nope", 1).to_dict()),
    )
    note(
        "narrationMissingEvent",
        _compact(w.request_narration_for_event(b.id, 999999).to_dict()),
    )
    note("timelineWithLLM", core.run_operation(w, b.id, "timeline", {"limit": 6}).text)

    # medicine + flush path
    eat("开塞露", 1)
    eat("蒙脱石散", 1)
    w.tick(2000)
    out["snapMedicine"] = _clone(w.to_json())
    note("statusMedicine", core.run_operation(w, b.id, "status").text)
    note("toiletMedicine", core.run_operation(w, b.id, "toilet").text)
    note("toiletAvailableMedicine", core.run_operation(w, b.id, "toilet_available").text)
    note("flushMedicine", core.run_operation(w, b.id, "flush").text)
    note("flushAgain", core.run_operation(w, b.id, "flush").text)

    # creative mode
    creative_results: list[dict[str, Any]] = []

    def do_creative(req: dict[str, Any]) -> None:
        result = core.apply_creative(w, b.id, req)
        creative_results.append({"req": req, "result": result.to_dict()})

    do_creative(
        {
            "type": "set",
            "values": {
                "saturation": 33,
                "bladderCapacity": 750,
                "antiBowelSyndrome": 42,
                "intestineDefense": 12.5,
                "toiletHealth": 88,
                "carbohydrate": 123.5,
                "protein": 45.6,
                "fat": 12.3,
                "vitaminD": 7.8,
                "hydrogenoxide": 900,
                "fiber": 21.2,
            },
        }
    )
    do_creative(
        {"type": "set", "values": {"saturation": -1, "antiBowelSyndrome": 200, "protein": 99}}
    )
    do_creative({"type": "set", "values": {}})
    do_creative({"type": "set", "values": {"unknownStat": 1}})
    do_creative({"type": "add", "target": "diningTable", "preset": "白米饭", "count": 2})
    do_creative({"type": "add", "target": "stomach", "preset": "白米饭", "count": 2})
    do_creative({"type": "add", "target": "stomach", "preset": "白米饭", "count": 0})
    do_creative(
        {
            "type": "addToken",
            "kind": "solid",
            "mass": 120,
            "bristol": 4.2,
            "fluidP": 65,
            "skatole": 3,
        }
    )
    do_creative({"type": "addToken", "kind": "gas", "volume": 300, "skatole": 5})
    do_creative({"type": "addToken", "kind": "liquid", "mass": 1})
    out["creativeStatus"] = core.e_creative_status(w, b.id)
    summary = core.get_body_summary(w, b.id)
    do_creative(
        {
            "type": "remove",
            "target": "largeIntestine",
            "index": 0,
            "expected": "not-the-key",
        }
    )
    do_creative(
        {
            "type": "remove",
            "target": "largeIntestine",
            "index": 0,
            "expected": summary["largeIntestine"][0]["key"],
        }
    )
    summary = core.get_body_summary(w, b.id)
    do_creative(
        {
            "type": "remove",
            "target": "diningTable",
            "index": 1,
            "expected": summary["diningTable"][1]["key"],
        }
    )
    do_creative(
        {
            "type": "remove",
            "target": "stomach",
            "index": 0,
            "expected": summary["stomach"][0]["key"],
        }
    )
    do_creative({"type": "clear", "target": "stomach"})
    do_creative({"type": "clear", "target": "largeIntestine"})
    do_creative({"type": "unknown"})
    out["creativeResults"] = creative_results
    out["creativeStatusAfter"] = core.e_creative_status(w, b.id)
    note(
        "creativeViaOperation",
        _compact(
            core.run_operation(
                w, b.id, "creative", {"creative": {"type": "set", "values": {"saturation": 44}}}
            ).to_dict()
        ),
    )
    note("creativeReadViaOperation", core.run_operation(w, b.id, "creative").text)
    out["snapCreative"] = _clone(w.to_json())

    # settings
    out["settingsValues"] = core.get_settings_values(w, b.id)
    out["settingsPatchOk"] = core.apply_settings_patch(
        w,
        b.id,
        {
            "world.tps": 30,
            "world.Duplication": 2.5,
            "body.DefecationReflact": 250,
            "toilet.CanFlush": False,
            "toilet.locked": True,
            "body.name": "新名字",
            "world.oneDayNutrition.fiber": 32,
        },
    ).to_dict()
    out["settingsPatchBad"] = core.apply_settings_patch(
        w,
        b.id,
        {
            "world.tps": 0,
            "body.name": "",
            "no.such.field": 1,
            "body.autoGotoToilet": "yes",
            "body.DefenseRecoverDays": 1.5,
        },
    ).to_dict()
    out["settingsPatchNotObject"] = core.apply_settings_patch(w, b.id, [1, 2]).to_dict()
    note("flushLocked", core.run_operation(w, b.id, "flush").text)
    note("unblock", core.run_operation(w, b.id, "unblock").text)
    note("statusAfterSettings", core.run_operation(w, b.id, "status").text)
    out["snapSettings"] = _clone(w.to_json())

    # day boundary + defense recovery
    b.day = 0
    b.dayTick = 86395
    b.IntestineDefense = 3.4
    b.lastDefenseChangeTick = 0
    b.DefenseRecoverDays = 1
    w.tick(10)
    note("statusDayBoundary", core.run_operation(w, b.id, "status").text)
    note("timelineDayBoundary", core.run_operation(w, b.id, "timeline", {"limit": 10}).text)
    out["snapDayBoundary"] = _clone(w.to_json())

    # toilet clog / incontinence scenario in separate worlds
    w2 = core.World(seed=7)
    b2 = w2.ensure_body("default", "测试员", "简短的描述")
    b2.autoGotoToilet = False
    b2.urination = 2000
    b2.UrinaryBladderReflact = 5000
    b2.IncontinenceUrinary = 800
    b2.largeIntestine.push(
        core.StoolToken(
            {"mess": 1200, "vol": 0, "fluidP": 70, "bristolStoolScale": 300, "skatole": 12}
        )
    )
    b2.largeIntestine.push(
        core.StoolToken(
            {
                "isGas": True,
                "mess": 0.2,
                "vol": 140,
                "skatole": 8,
                "fluidP": 70,
                "bristolStoolScale": 420,
            }
        )
    )
    b2.MinGasRelief = 100000
    w2.tick(2)
    note("incontinenceStatus", core.run_operation(w2, b2.id, "status").text)
    note("incontinenceTimeline", core.run_operation(w2, b2.id, "timeline", {"limit": 20}).text)
    out["snapIncontinence"] = _clone(w2.to_json())

    w3 = core.World(seed=9)
    b3 = w3.ensure_body()
    b3.saturation = 0
    b3.HungerFactor = 0
    for _ in range(2):
        b3.largeIntestine.push(
            core.StoolToken(
                {"mess": 3500, "vol": 0, "fluidP": 70, "bristolStoolScale": 300, "skatole": 1}
            )
        )
    assert b3.toilet is not None
    b3.toilet.add_to_stock(
        core.StoolToken(
            {"mess": 4000, "vol": 0, "fluidP": 70, "bristolStoolScale": 300, "skatole": 1}
        )
    )
    b3.toilet.add_to_stock(5000)
    out["snapToiletOverflow"] = _clone(w3.to_json())
    note("statusOverflowClog", core.run_operation(w3, b3.id, "status").text)
    note("flushClog", core.run_operation(w3, b3.id, "flush").text)
    note("toiletLocked", core.run_operation(w3, b3.id, "toilet").text)
    out["snapClog"] = _clone(w3.to_json())
    note("unblockClog", core.run_operation(w3, b3.id, "unblock").text)

    # no toilet body + settings patch error
    w4 = core.World(seed=11)
    b4 = w4.ensure_body()
    b4.remove_toilet()
    note("noToiletStatus", core.run_operation(w4, b4.id, "status").text)
    note("noToiletAvailable", core.run_operation(w4, b4.id, "toilet_available").text)
    note("noToiletFlush", core.run_operation(w4, b4.id, "flush").text)
    note("noToiletUnblock", core.run_operation(w4, b4.id, "unblock").text)
    out["settingsNoToilet"] = core.get_settings_values(w4, b4.id)
    try:
        out["settingsNoToiletPatch"] = core.apply_settings_patch(
            w4, b4.id, {"toilet.locked": True}
        ).ok
    except Exception as error:  # noqa: BLE001 - mirrored in JS fixture
        out["settingsNoToiletPatch"] = f"threw:{error}"
    out["creativeNoToilet"] = core.apply_creative(
        w4, b4.id, {"type": "set", "values": {"toiletHealth": 10}}
    ).to_dict()

    # legacy default upgrade
    legacy = core.World(seed=2)
    legacy_body = legacy.ensure_body("default", "N", "")
    legacy_body.record_event("text", "旧时间线事件")
    legacy.settings.narrationSystemPrompt = core.LEGACY_NARRATION_SYSTEM_PROMPT
    restored = core.World.from_json(_clone(legacy.to_json()))
    out["legacyChanged"] = core.upgrade_legacy_defaults(restored)
    out["legacyAgain"] = core.upgrade_legacy_defaults(restored)
    out["legacySnap"] = _clone(restored.to_json())
    out["legacyPromptIsDefault"] = (
        restored.settings.narrationSystemPrompt == core.DEFAULT_NARRATION_SYSTEM_PROMPT
    )
    custom = core.World(seed=2)
    custom.ensure_body("default", "N", "保留我的人设")
    custom.settings.narrationSystemPrompt = "我的叙事提示词"
    kept = core.World.from_json(_clone(custom.to_json()))
    out["customChanged"] = core.upgrade_legacy_defaults(kept)
    out["customSnap"] = _clone(kept.to_json())

    # misc direct API checks
    w5 = core.World(seed=5)
    b5 = w5.ensure_body()
    b5.description = "叙事测试人设"
    b5.urination = 100
    b5.urinate()
    urinate_event = b5.timeline.events[-1]
    w5.settings.narrationSystemPrompt = "SYSTEM {{name}} / {{description}}"
    out["narrationCustom"] = w5.request_narration_for_event(b5.id, urinate_event.id).to_dict()
    out["narrationCustomRequests"] = [r.to_dict() for r in w5.take_narration_requests()]
    out["timelineEventJson"] = b5.timeline.events[-1].to_dict()
    out["timelineEventTimestamp"] = b5.timeline.events[-1].timestamp

    toilet = core.Toilet()
    toilet.add_to_stock(
        core.StoolToken({"mess": 300, "vol": 0, "bristolStoolScale": 570})
    )
    result = toilet.flush()
    out["toiletFlush"] = result.to_dict() if result is not None else None
    urine_toilet = core.Toilet()
    urine_toilet.add_to_stock(3000)
    urine_toilet.add_to_stock(1500)
    out["toiletUrineStock"] = urine_toilet.stock.to_array()
    out["toiletUrineOverflow"] = list(urine_toilet.overflow)
    out["toiletUrineJson"] = urine_toilet.to_json()

    left = core.StoolToken(
        {"mess": 100, "fluidP": 70, "skatole": 10, "bristolStoolScale": 400, "elapsed": 3}
    )
    right = core.StoolToken(
        {"mess": 300, "fluidP": 50, "skatole": 30, "bristolStoolScale": 600, "elapsed": 5}
    )
    out["tokenMerge"] = {
        "merge": left.merge(right).to_json(),
        "static": core.Body._merge_tokens([left, right]).to_json(),
    }

    b5.day = 1
    b5.dayTick = 3661
    cross_event = b5.record_event("text", "跨天事件")
    out["crossDayEvent"] = cross_event.to_json()

    settings_before = _compact(w5.settings.to_json())
    next_id_before = w5.nextEventId
    w5.reset(99)
    out["resetCheck"] = {
        "settingsPreserved": settings_before == _compact(w5.settings.to_json()),
        "bodies": len(w5.bodies),
        "nextEventIdKept": w5.nextEventId == next_id_before,
        "elapsed": w5.elapsed,
    }

    # ------------------------------------------------------------ auto eat / flush
    wa = core.World(seed=7)
    ba = wa.ensure_body()
    ba.saturation = 10
    ba.dayTick = 44999  # next tick is 12:30, a meal opportunity
    wa.tick(1)
    out["autoEatSnap"] = _clone(wa.to_json())
    out["autoEatReport"] = core.build_role_state_report(wa, ba.id)
    out["autoEatStatus"] = core.run_operation(wa, ba.id, "status").text
    out["autoEatPresets"] = core.run_operation(wa, ba.id, "presets").text

    wf = core.World(seed=8)
    bf = wf.ensure_body()
    bf.inToilet = True
    assert bf.toilet is not None
    bf.toilet.add_to_stock(
        core.StoolToken(
            {"mess": 100, "vol": 0, "bristolStoolScale": 570, "fluidP": 70, "skatole": 5}
        )
    )
    wf.tick(1)
    out["autoFlushSnap"] = _clone(wf.to_json())
    out["autoFlushStatus"] = core.run_operation(wf, bf.id, "toilet").text

    wd = core.World(seed=7)
    bd = wd.ensure_body()
    wd.settings.autoEatEnabled = False
    bd.saturation = 10
    bd.dayTick = 44999
    wd.tick(1)
    out["autoEatDisabledSnap"] = _clone(wd.to_json())
    out["autoEatDisabledReport"] = core.build_role_state_report(wd, bd.id)

    # ------------------------------------------------------------ catalog
    wc = core.World(seed=21)
    bc = wc.ensure_body()
    custom = {
        "displayName": "测试蜂蜜吐司",
        "nutrition": {
            "carbohydrate": 30,
            "protein": 6,
            "fat": 4,
            "vitaminD": 0,
            "hydrogenoxide": 100,
            "fiber": 2,
        },
        "defaultSlice": 10,
        "takeInterval": 8,
        "digestElapse": 20,
        "bristol": 5.5,
        "gasPoss": 10,
        "gasVol": 80,
        "urineRatio": 0.3,
        "autoSelect": True,
    }

    def op(name: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
        return core.run_operation(wc, bc.id, name, params).to_dict()

    out["catalogSave"] = op("save_custom_consumable", {"custom": custom})
    out["catalogPresetSummary"] = core.get_preset_summaries(wc)[-1]
    out["catalogList"] = op("presets")["text"]
    out["catalogEat"] = op("eat", {"preset": "测试蜂蜜吐司", "count": 2})
    out["catalogPreview"] = op("preview_stool", {"preset": "测试蜂蜜吐司"})["text"]
    out["catalogToggle"] = op("set_auto_select", {"name": "白米饭", "enabled": False})
    out["catalogToggle2"] = op("set_auto_select", {"name": "测试蜂蜜吐司", "enabled": False})
    out["catalogSnap"] = _clone(wc.to_json())
    out["catalogRoles"] = core.build_role_state_report(wc, bc.id)
    out["catalogErrors"] = [
        op("save_custom_consumable", {"custom": {"displayName": "白米饭"}}),
        op("save_custom_consumable", {"custom": {"displayName": "测试蜂蜜吐司", "nutrition": custom["nutrition"]}}),
        op("save_custom_consumable", {"custom": {"displayName": "x", "nutrition": {"carbohydrate": 1}}}),
        op(
            "save_custom_consumable",
            {"custom": {**custom, "displayName": "新名字", "originalName": "不存在"}},
        ),
        op("delete_custom_consumable", {"name": "不存在"}),
        op("set_auto_select", {"name": "不存在", "enabled": True}),
    ]
    wc2 = core.World.from_json(_clone(wc.to_json()))
    out["catalogRestored"] = {
        "presets": core.get_preset_summaries(wc2)[-1],
        "autoSelectPresets": list(wc2.autoSelectPresets.keys()),
        "customCount": len(wc2.customConsumables),
        "eat": core.run_operation(wc2, bc.id, "eat", {"preset": "测试蜂蜜吐司"}).text,
    }
    out["catalogEdit"] = op(
        "save_custom_consumable",
        {
            "custom": {
                **custom,
                "displayName": "测试蜂蜜吐司改",
                "originalName": "测试蜂蜜吐司",
            }
        },
    )
    out["catalogAfterEdit"] = core.get_preset_summaries(wc)[-2:]
    out["catalogDelete"] = op("delete_custom_consumable", {"name": "测试蜂蜜吐司改"})
    out["catalogAfterDelete"] = core.get_preset_summaries(wc)[-2:]

    out["mainOps"] = ops
    return out


if __name__ == "__main__":
    print(json.dumps(build_reference(), ensure_ascii=False))
