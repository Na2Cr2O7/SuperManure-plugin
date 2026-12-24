"""Narration prompt templates (mirrors ``prompts.ts``).

Every template is deterministic except for the numbers supplied by callers.
"""

from __future__ import annotations

from typing import Any, Mapping

from .stool import describe_bristol_stool_scale
from .util import fixed, js_bool

# Shipped before narration was told to avoid parroting simulation numbers.
# Kept only so untouched snapshots can be upgraded when loaded.
LEGACY_NARRATION_SYSTEM_PROMPT = "\n".join(
    [
        "你正在为「超级肥料插件」中的身体「{{name}}」撰写叙事文本。{{description}}",
        "请用第二人称叙述刚刚发生的消化道与排泄事件，语气自然生动；忠实于给出的信息，不编造未发生的行为或数值，不做医疗建议，避免露骨色情。只输出一段叙事正文，不要复述提示词、列点或加标题。",
    ]
)

# Editable system prompt for lazy narration. ``{{name}}`` and ``{{description}}``
# are replaced with the current body's values when a timeline event is
# requested. User prompts are constructed separately from event data.
DEFAULT_NARRATION_SYSTEM_PROMPT = "\n".join(
    [
        "你正在为「超级肥料插件」中的身体「{{name}}」撰写叙事文本。{{description}}",
        "请用第二人称叙述刚刚发生的消化道与排泄事件，语气自然生动；忠实于给出的信息，不编造未发生的行为或数值，不做医疗建议，避免露骨色情。不应当随意给出数值：事件记录里的体积、质量、浓度、百分比、评级、耗时都只是模拟内部数据，不要把叙事写成数据报告。请用“一点点”“憋得发胀”“满得快要溢出来”“淡得几乎闻不到／刺鼻得让人皱眉”这类自然说法表现程度，不要逐项抄录事件原文、换算或解释这些数字，也不要添加带单位的数值；只有某个数字本身对情节必不可少时，才用约数带过一次。使用便意代替排便反射，使用尿意代替排尿反射。只输出一段叙事正文，不要复述提示词、列点或加标题。",
    ]
)


def render_narration_system_prompt(template: str, name: str, description: str) -> str:
    return template.replace("{{name}}", name).replace("{{description}}", description)


def gas_narration_prompt(args: Mapping[str, Any]) -> str:
    return (
        f"{args['name']}要放一个屁，体积{fixed(args['volume'], 1)}mL，"
        f"粪臭素浓度{fixed(args['skatole'], 2)}。{args.get('timeText') or ''}"
        f"当前在厕所:{js_bool(bool(args['inToilet']))}。"
        f"是否失禁:{js_bool(bool(args['incontinent']))}。"
        "正常情况下一次放屁体积约 50~100mL。"
    )


def stool_narration_prompt(args: Mapping[str, Any]) -> str:
    return (
        f"{args['name']}要排出大便，质量{fixed(args['mess'], 1)}g，"
        f"布里斯托分类{fixed(args['bristolStoolScale'] / 100, 2)}级"
        f"（{describe_bristol_stool_scale(args['bristolStoolScale'])}），"
        f"含水率{fixed(args['fluidP'], 1)}%，粪臭素浓度{fixed(args['skatole'], 2)}，"
        f"已在大肠停留{args['elapsed']}tick。{args.get('timeText') or ''}"
        f"当前在厕所:{js_bool(bool(args['inToilet']))}。"
        f"是否失禁:{js_bool(bool(args['incontinent']))}。"
        "正常一次排便质量约 200~500g。"
        "请把布里斯托分类写成质地、形状的自然描述，把预计用时写成自然语言，"
        "不要直接报出等级、tick 或单位。"
    )


def urinate_narration_prompt(args: Mapping[str, Any]) -> str:
    return (
        f"{args['name']}排尿 {fixed(args['volume'], 1)}mL。"
        f"当前在厕所:{js_bool(bool(args['inToilet']))}。"
    )


def urinary_incontinence_narration_prompt(args: Mapping[str, Any]) -> str:
    since_text = args.get("sinceLastDefecationText")
    return (
        f"{args['name']}发生尿失禁，排出 {fixed(args['volume'], 1)}mL 尿液。"
        f"是否处于厕所:{js_bool(bool(args['inToilet']))}。"
        + (f"距上次排便：{since_text}。" if since_text else "")
    )


def fecal_incontinence_narration_prompt(args: Mapping[str, Any]) -> str:
    since_text = args.get("sinceLastDefecationText")
    return (
        f"{args['name']}发生大便失禁：排出 {args['count']} 个内容物"
        f"（固体 {fixed(args['solidMass'], 1)}g，气体 {fixed(args['gasVolume'], 1)}mL）。"
        f"是否处于厕所:{js_bool(bool(args['inToilet']))}。"
        + (f"距上次排便：{since_text}。" if since_text else "")
    )
