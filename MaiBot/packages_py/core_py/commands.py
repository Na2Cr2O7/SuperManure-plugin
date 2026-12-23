"""User-facing text commands (mirrors ``commands.ts``)."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from .catalog import create_consumables_for_world
from .status import e_toilet_status
from .util import fixed, is_finite_number, js_bool, js_num, js_trunc

if TYPE_CHECKING:  # pragma: no cover
    from .body import Body
    from .world import World


def e_toilet_available(body: "Body") -> str:
    if body.toilet is None:
        return "厕所不存在"
    return (
        f"厕所上锁:{js_bool(body.toilet.locked)},"
        f"堵塞{js_bool(body.toilet.health <= 0)},"
        f"可冲水:{js_bool(body.toilet.CanFlush)}"
    )


def e_append_to_dining_table(world: "World", body: "Body") -> str:
    items = world.registry.clone_all()
    body.add_consumables_to_dining_table(items)
    if items:
        body.record_event(
            "command",
            f"指令：向餐桌加入 {len(items)} 份注册消耗物",
            {"count": len(items)},
        )
        return f"已向餐桌加入 {len(items)} 份注册消耗物。"
    return "注册表为空，未向餐桌加入任何消耗物。"


def e_get_registry(world: "World") -> str:
    items = world.registry.list()
    if not items:
        return "注册表为空。"
    names = "、".join(item.displayName or "（未命名）" for item in items)
    return f"注册消耗物（{len(items)} 种）：{names}"


def e_flush(body: "Body") -> str:
    toilet = body.toilet
    if toilet is None:
        return "厕所：无（已移除），无法冲水。"

    if toilet.locked:
        toilet.report_event(
            "flush",
            f"冲水失败：厕所已堵塞（健康值 {fixed(toilet.health, 1)}/100），需先 unBlock() 疏通",
            {"failed": True, "reason": "locked", "health": toilet.health},
        )
        return "\n".join(
            [
                f"冲厕所失败：厕所已堵塞（健康值 {fixed(toilet.health, 1)}/100），"
                f"需先用 unBlock() 疏通；桶内仍有 {toilet.stored_item_count()} 件内容物。",
                e_toilet_status(toilet),
            ]
        )

    if not toilet.CanFlush:
        toilet.report_event(
            "flush",
            f"冲水失败：厕所停水中（CanFlush=False），桶内 {toilet.stored_item_count()} 件内容物滞留，"
            f"臭味 {fixed(toilet.stink, 1)}/100",
            {
                "failed": True,
                "reason": "noWater",
                "stockCount": toilet.stored_item_count(),
                "stink": toilet.stink,
            },
        )
        return "\n".join(
            [
                f"冲厕所失败：厕所停水中（CanFlush=False），无法冲水；"
                f"桶内仍有 {toilet.stored_item_count()} 件内容物，臭味 {fixed(toilet.stink, 1)}/100，"
                "只能等水阀恢复或等待溢出。",
                e_toilet_status(toilet),
            ]
        )

    result = toilet.flush()
    if result is None:
        return "\n".join(["冲厕所失败：厕所状态异常。", e_toilet_status(toilet)])

    lines = ["冲厕所完成："]
    if result.urine > 0:
        lines.append(f"- 冲入尿液 {fixed(result.urine, 1)}mL")
    if result.gasCount > 0:
        lines.append(f"- 冲入气体 {fixed(result.gasVolume, 1)}mL（{result.gasCount} 个 token）")
    if result.solidCount > 0:
        lines.append(
            f"- 冲入粪便 {fixed(result.solidMass, 1)}g（{result.solidCount} 个 token），"
            f"平均布里斯托分级 {fixed(result.bristol / 100, 2)}"
        )
    if result.urine <= 0 and result.gasCount <= 0 and result.solidCount <= 0:
        lines.append("- 桶内没有内容物")

    if result.healthLoss > 0:
        lines.append(
            f"- 健康值 {fixed(result.healthBefore, 1)} → {fixed(result.healthAfter, 1)}"
            f"（消耗 {fixed(result.healthLoss, 1)}）"
        )
    elif result.solidCount > 0:
        lines.append(
            f"- 健康值 {fixed(result.healthBefore, 1)} → {fixed(result.healthAfter, 1)}"
            "（布里斯托分级 >= 6.50，未消耗健康值）"
        )
    else:
        lines.append(
            f"- 健康值 {fixed(result.healthBefore, 1)} → {fixed(result.healthAfter, 1)}"
            "（未消耗健康值）"
        )

    if result.clogged:
        lines.append("- 结果：厕所已堵塞（健康值归零），需先用 unBlock() 疏通。")
    else:
        lines.append(f"- 结果：厕所可用，剩余健康值 {fixed(result.healthAfter, 1)}/100。")
    if result.overflow is not None:
        lines.append(
            f"- 堵塞溢出：一份粪便 {fixed(result.overflow.mess, 1)}g 落到地面（已记入 overflow）"
        )
    lines.append(e_toilet_status(toilet))
    return "\n".join(lines)


def e_unblock(body: "Body") -> str:
    if body.toilet is None:
        return "厕所不存在，无法疏通。"
    body.toilet.un_block()
    return "\n".join(["已疏通厕所。", e_toilet_status(body.toilet)])


def eat_preset(world: "World", body: "Body", name: str, count: float = 1) -> str:
    if not is_finite_number(count) or count < 1:
        raise ValueError("数量必须是大于 0 的数字")
    actual = max(1, js_trunc(count))
    if actual > 10000:
        raise ValueError("单次加入的数量不能超过 10000")
    items = create_consumables_for_world(world, name, actual)
    body.add_consumables_to_dining_table(items)
    body.record_event(
        "command",
        f"指令：向餐桌加入 {actual} 份 {name}",
        {"displayName": name, "count": actual},
    )
    return f"已向餐桌加入 {actual} 份「{name}」。"


def e_menu_select() -> str:
    """The prototype leaves menu selection framework-specific; use eat_preset instead."""
    return "EMenuSelect 因框架而异：请使用 eat 操作并传入预设名。"


# TS-name aliases
EToiletAvailable = e_toilet_available
EAppendToDiningTable = e_append_to_dining_table
EgetRegistry = e_get_registry
Eflush = e_flush
EUnblock = e_unblock
EatPreset = eat_preset
EMenuSelect = e_menu_select
