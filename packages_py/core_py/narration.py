"""Lazy narration prompt assembly (mirrors ``narration.ts``)."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Mapping

from .prompts import (
    fecal_incontinence_narration_prompt,
    gas_narration_prompt,
    stool_narration_prompt,
    urinate_narration_prompt,
    urinary_incontinence_narration_prompt,
)
from .stool import StoolToken, format_stool_emission
from .util import format_duration, format_elapsed, is_finite_number

if TYPE_CHECKING:  # pragma: no cover
    from .body import Body
    from .timeline import TimelineEvent


def _read_number(data: Mapping[str, Any], key: str) -> float | None:
    value = data.get(key)
    return value if is_finite_number(value) else None


def _is_toilet_enter(event: "TimelineEvent") -> bool:
    return event.kind == "toilet" and (
        event.data.get("phase") == "enter" or event.text.startswith("前往厕所")
    )


def _is_toilet_leave(event: "TimelineEvent") -> bool:
    return event.kind == "toilet" and (
        event.data.get("phase") == "leave" or event.text.startswith("离开厕所")
    )


def _in_toilet_at(body: "Body", event_index: int, data: Mapping[str, Any]) -> bool:
    """Old snapshots did not store ``inToilet`` on every event; infer it when absent."""
    stored = data.get("inToilet")
    if isinstance(stored, bool):
        return stored
    for index in range(event_index - 1, -1, -1):
        earlier = body.timeline.events[index]
        if earlier.kind != "toilet":
            continue
        if _is_toilet_enter(earlier):
            return True
        if _is_toilet_leave(earlier):
            return False
    return False


def _time_text_from_ticks(ticks: float | None) -> str:
    if ticks is None or ticks <= 0:
        return ""
    return f"本次排出预计用时约{format_duration(ticks)}。"


def _elapsed_since_last_defecation_at(body: "Body", event_index: int) -> int | None:
    if event_index < 0:
        return body.get_ticks_since_last_defecation()
    event = body.timeline.events[event_index]
    data = event.data or {}
    if "sinceLastDefecationTicks" in data:
        raw = data["sinceLastDefecationTicks"]
        if raw is None:
            return None
        if is_finite_number(raw):
            return int(raw)
    last_defecation_tick = None
    for item in body.timeline.events[: event_index + 1]:
        if item.kind == "defecate":
            last_defecation_tick = item.tick
    if (
        last_defecation_tick is None
        and body.lastDefecationTick is not None
        and body.lastDefecationTick <= event.tick
    ):
        last_defecation_tick = body.lastDefecationTick
    if last_defecation_tick is None:
        return None
    return max(0, event.tick - last_defecation_tick)


def _narration_event_text(event: "TimelineEvent") -> str:
    """Historical events may still contain the old “自动…” wording."""
    if event.kind == "autoEat":
        if event.text.startswith("自动选择"):
            return "选择" + event.text[len("自动选择"):]
        return event.text
    if event.kind == "flush":
        if event.text.startswith("自动冲水"):
            return "冲水" + event.text[len("自动冲水"):]
        return event.text
    return event.text


def _visit_event_text(item: "TimelineEvent") -> str:
    """Rebuild a readable excretion line from structured data, including old events."""
    if item.kind != "defecate":
        return _narration_event_text(item)
    data = item.data or {}
    mess = _read_number(data, "mess")
    bristol = _read_number(data, "bristolStoolScale")
    if mess is None or bristol is None:
        return _narration_event_text(item)
    fluid_p = _read_number(data, "fluidP")
    skatole = _read_number(data, "skatole")
    elapsed = _read_number(data, "elapsed")
    stool = StoolToken(
        {
            "mess": mess,
            "vol": 0,
            "isGas": False,
            "fluidP": 0 if fluid_p is None else fluid_p,
            "skatole": 0 if skatole is None else skatole,
            "bristolStoolScale": bristol,
            "elapsed": 0 if elapsed is None else elapsed,
        }
    )
    ticks = _read_number(data, "defecateTicks")
    return format_stool_emission(
        stool,
        0 if ticks is None else ticks,
        data.get("incontinent") is True,
    )


def _toilet_visit_prompt(body: "Body", event_index: int) -> str | None:
    """The leave-toilet event carries no bodily detail of its own. Collect the
    whole visit (from the preceding toilet-enter event through this leave event)
    so the narrative contains every action taken while in the toilet."""
    start_index = -1
    for index in range(event_index - 1, -1, -1):
        earlier = body.timeline.events[index]
        if _is_toilet_enter(earlier):
            start_index = index
            break
        if _is_toilet_leave(earlier):
            break
    if start_index < 0:
        return None
    visit = body.timeline.events[start_index : event_index + 1]
    actions = "\n".join(f"- [{item.timestamp}] {_visit_event_text(item)}" for item in visit)
    since = _elapsed_since_last_defecation_at(body, event_index)
    since_line = (
        "截至离开厕所时，尚无排便记录。\n"
        if since is None
        else f"截至离开厕所时，距上次排便：{format_elapsed(since)}。\n"
    )
    return (
        "你正在结束这次如厕，马上离开厕所。请把这次如厕期间发生的所有动作都纳入同一段叙事，"
        "按时间顺序连贯描述，不要遗漏，也不要写成逐条清单。"
        "事件记录中对布里斯托分级的说明请转化为形状、软硬等自然描述，预计用时请用自然语言表达，"
        "不要照抄 tick 或精确数字：\n"
        + since_line
        + actions
    )


def _generic_prompt(
    body: "Body", event: "TimelineEvent", event_index: int = -1
) -> str:
    lines = [
        f"请根据下面这条事件，为{body.name}写一段简短的叙事文本。",
        f"时间：{event.timestamp}",
        f"类型：{'选食' if event.kind == 'autoEat' else (event.kind or '事件')}",
        f"事件：{_narration_event_text(event)}",
        "只描述这条事件，不要补充没有发生的内容。",
    ]
    data = event.data or {}
    if (
        event.kind == "toilet"
        and data.get("phase") == "enter"
        and isinstance(data.get("reasons"), list)
        and "排便反射" in data["reasons"]
        and "距上次排便" not in event.text
        and "尚无排便记录" not in event.text
    ):
        since = _elapsed_since_last_defecation_at(body, event_index)
        lines.insert(
            len(lines) - 1,
            "距上次排便：尚无排便记录。"
            if since is None
            else f"距上次排便：{format_elapsed(since)}。",
        )
    return "\n".join(lines)


def build_narration_user_prompt(body: "Body", event: "TimelineEvent") -> str:
    """Build the user prompt lazily from the stored event and its surrounding
    timeline. The editable system prompt is rendered separately by the host."""
    events = body.timeline.events
    try:
        event_index = events.index(event)
    except ValueError:
        event_index = -1
    data = event.data or {}
    in_toilet = (
        _in_toilet_at(body, event_index, data)
        if event_index >= 0
        else data.get("inToilet") is True
    )

    if event.kind == "urinate":
        volume = _read_number(data, "volume")
        if volume is not None:
            return urinate_narration_prompt(
                {"name": body.name, "volume": volume, "inToilet": in_toilet}
            )

    if event.kind == "flatulence":
        volume = _read_number(data, "volume")
        if volume is None:
            volume = _read_number(data, "vol")
        if volume is not None:
            skatole = _read_number(data, "skatole")
            return gas_narration_prompt(
                {
                    "name": body.name,
                    "volume": volume,
                    "skatole": 0 if skatole is None else skatole,
                    "inToilet": in_toilet,
                    "incontinent": data.get("incontinent") is True,
                    "timeText": _time_text_from_ticks(_read_number(data, "defecateTicks")),
                }
            )

    if event.kind == "defecate":
        mess = _read_number(data, "mess")
        if mess is not None:
            bristol = _read_number(data, "bristolStoolScale")
            fluid_p = _read_number(data, "fluidP")
            skatole = _read_number(data, "skatole")
            elapsed = _read_number(data, "elapsed")
            return stool_narration_prompt(
                {
                    "name": body.name,
                    "mess": mess,
                    "bristolStoolScale": 0 if bristol is None else bristol,
                    "fluidP": 0 if fluid_p is None else fluid_p,
                    "skatole": 0 if skatole is None else skatole,
                    "elapsed": 0 if elapsed is None else elapsed,
                    "inToilet": in_toilet,
                    "incontinent": data.get("incontinent") is True,
                    "timeText": _time_text_from_ticks(_read_number(data, "defecateTicks")),
                }
            )

    if event.kind == "incontinence":
        since = _elapsed_since_last_defecation_at(body, event_index)
        since_text = "尚无排便记录" if since is None else format_elapsed(since)
        volume = _read_number(data, "volume")
        if volume is not None:
            return urinary_incontinence_narration_prompt(
                {
                    "name": body.name,
                    "volume": volume,
                    "inToilet": in_toilet,
                    "sinceLastDefecationText": since_text,
                }
            )
        solid_mass = _read_number(data, "solidMass")
        if solid_mass is not None:
            count = _read_number(data, "count")
            gas_volume = _read_number(data, "gasVolume")
            return fecal_incontinence_narration_prompt(
                {
                    "name": body.name,
                    "count": 0 if count is None else count,
                    "solidMass": solid_mass,
                    "gasVolume": 0 if gas_volume is None else gas_volume,
                    "inToilet": in_toilet,
                    "sinceLastDefecationText": since_text,
                }
            )

    if event_index >= 0 and _is_toilet_leave(event):
        visit_prompt = _toilet_visit_prompt(body, event_index)
        if visit_prompt is not None:
            return visit_prompt

    return _generic_prompt(body, event, event_index)
