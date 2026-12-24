"""Long-form text status rendering (mirrors ``status.ts``)."""

from __future__ import annotations

import math
from typing import TYPE_CHECKING, Any

from .constants import DAY_TICKS
from .consumables import (
    Consumable,
    GlycerinSuppository,
    Lactulose,
    Montmorillonite,
)
from .nutrition import Nutrition
from .presets import PRESET_FACTORIES, preview_stool
from .stool import StoolToken
from .toilet import Toilet
from .util import fixed, format_elapsed, format_hms, js_num, pct

if TYPE_CHECKING:  # pragma: no cover
    from .body import Body
    from .settings import WorldSettings
    from .timeline import TimelineEvent
    from .world import World


def e_nutrition_status(
    nutrition: Nutrition,
    recommended: Nutrition | None = None,
) -> str:
    rec = Nutrition() if recommended is None else recommended
    fields = (
        ("碳水化合物", "carbohydrate", "g"),
        ("蛋白质", "protein", "g"),
        ("脂肪", "fat", "g"),
        ("维生素D", "vitaminD", "μg"),
        ("水", "hydrogenoxide", "mL"),
        ("膳食纤维", "fiber", "g"),
    )
    lines = ["今日营养摄入（已摄入/推荐量/达成率）："]
    for label, field_name, unit in fields:
        got = getattr(nutrition, field_name)
        req = getattr(rec, field_name)
        lines.append(
            f"  - {label}: {fixed(got, 1)}/{fixed(req, 1)}{unit} "
            f"({fixed(pct(got, req), 1)}%)"
        )
    return "\n".join(lines)


def e_world_setting_status(world: "World") -> str:
    tps = world.settings.tps
    day_real_seconds = DAY_TICKS / tps if tps > 0 else 0
    n = world.settings.oneDayNutrition
    return "\n".join(
        [
            "WorldSetting：",
            f"- tps {js_num(tps)}，一天 {DAY_TICKS} tick（{fixed(DAY_TICKS / 3600, 1)} 游戏小时，"
            f"{js_num(tps)} tps 下实时约 {fixed(day_real_seconds, 1)}s）",
            f"- Duplication {js_num(world.settings.Duplication)}，"
            f"单 token 拆分上限 {world.settings.MaxStoolTokensPerSplit}",
            f"- 每日推荐：碳水化合物 {fixed(n.carbohydrate, 1)}g，蛋白质 {fixed(n.protein, 1)}g，"
            f"脂肪 {fixed(n.fat, 1)}g，维生素D {fixed(n.vitaminD, 1)}μg，"
            f"水 {fixed(n.hydrogenoxide, 1)}mL，膳食纤维 {fixed(n.fiber, 1)}g",
            f"- 叙事文本：惰性生成（点击时间线事件请求模型）；"
            f"system 提示词 {len(world.settings.narrationSystemPrompt)} 字符",
        ]
    )


def e_ticker_status(world: "World") -> str:
    return "\n".join(
        [
            f"世界时钟：已推进 {world.elapsed} tick（{format_hms(world.elapsed)}）",
            f"- tps {js_num(world.settings.tps)}，身体 {len(world.bodies)} 个",
        ]
    )


def _stink_description(stink: float) -> str:
    if stink >= 80:
        return "臭气熏天"
    if stink >= 50:
        return "明显发臭"
    if stink >= 20:
        return "有异味"
    if stink > 0:
        return "微弱异味"
    return "无味"


def e_stool_token_status(token: StoolToken) -> str:
    kind = "气体" if token.isGas else "固体"
    moisture = max(0.0, 1.0 - abs(token.fluidP - 60.0) / 60.0)
    target_skatole = StoolToken.MAX_SKATOLE * moisture
    skatole_line = (
        f"- 粪臭素 {fixed(token.skatole, 2)}/{fixed(StoolToken.MAX_SKATOLE, 0)}"
        f"（当前目标 {fixed(target_skatole, 1)}）"
    )
    if token.skatole > StoolToken.MAX_SKATOLE:
        skatole_line += (
            f"（超出肠内上限，正在马桶中继续腐败，可至 {fixed(Toilet().StinkSkatoleCeiling, 0)}）"
        )
    return "\n".join(
        [
            f"StoolToken（{kind}）：",
            f"- 质量 {fixed(token.mess, 2)}g，体积 {fixed(token.vol, 1)}mL，"
            f"含水率 {fixed(token.fluidP, 1)}%",
            f"{skatole_line}，布里斯托 {fixed(token.bristolStoolScale / 100, 2)} 级",
            f"- 已停留 {token.elapsed} tick（{format_hms(token.elapsed)}），"
            f"modified {token.modified}，失水阻力 {fixed(token.dehydrationResistance, 1)}",
        ]
    )


def _summarize_overflow(toilet: Toilet) -> str:
    if not toilet.overflow:
        return ""
    solid_count = 0
    solid_mass = 0.0
    gas_count = 0
    gas_volume = 0.0
    urine_count = 0
    urine_volume = 0.0
    for item in toilet.overflow:
        if isinstance(item, StoolToken):
            if item.isGas:
                gas_count += 1
                gas_volume += item.vol
            else:
                solid_count += 1
                solid_mass += item.mess
        else:
            urine_count += 1
            urine_volume += item
    recent_parts: list[str] = []
    for item in toilet.overflow[-3:]:
        if isinstance(item, StoolToken):
            if item.isGas:
                recent_parts.append(f"气体 {fixed(item.vol, 1)}mL")
            else:
                recent_parts.append(
                    f"固体 {fixed(item.mess, 1)}g（{fixed(item.bristolStoolScale / 100, 2)} 级）"
                )
        else:
            recent_parts.append(f"尿液 {fixed(item, 1)}mL")
    recent = "、".join(recent_parts)
    return (
        f"溢出：共 {len(toilet.overflow)} 项（固体 {solid_count} 个 / {fixed(solid_mass, 1)}g，"
        f"尿液 {urine_count} 次 / {fixed(urine_volume, 1)}mL，"
        f"气体 {gas_count} 个 / {fixed(gas_volume, 1)}mL）；"
        f"最近 {min(3, len(toilet.overflow))} 项：{recent}"
    )


def e_toilet_status(toilet: Toilet | None) -> str:
    if toilet is None:
        return "厕所：无（已移除）"
    state = "已堵塞" if toilet.locked else "可用"
    stock = toilet.stock.to_array()
    solid_mass = sum(
        item.mess for item in stock if isinstance(item, StoolToken) and not item.isGas
    )
    gas_count = sum(
        1 for item in stock if isinstance(item, StoolToken) and item.isGas
    )
    gas_volume = sum(item.vol for item in stock if isinstance(item, StoolToken) and item.isGas)
    urine_volume = sum(
        item for item in stock if not isinstance(item, StoolToken) and isinstance(item, (int, float))
    )
    overflow_str = _summarize_overflow(toilet)
    can_flush_text = "可用" if toilet.CanFlush else "关闭（停水中）"
    return (
        f"厕所：{state}，健康值 {fixed(toilet.health, 1)}/100，"
        f"堵塞因子 {js_num(toilet.DefaultCloggedFactor)}，"
        f"水阀{can_flush_text}，"
        f"臭味 {fixed(toilet.stink, 1)}/{fixed(toilet.StinkMax, 0)}"
        f"（{_stink_description(toilet.stink)}），"
        f"储存内容 {toilet.stored_item_count()} 件（固体 {fixed(solid_mass, 1)}g / "
        f"尿液 {fixed(urine_volume, 1)}mL），"
        f"气体 {gas_count} 个 / {fixed(gas_volume, 1)}mL（不计入厕所容量），"
        f"{overflow_str}"
    )


def e_glycerin_suppository_status(item: GlycerinSuppository) -> str:
    return "\n".join(
        [
            f"消耗品：{item.displayName or '开塞露'}（GlycerinSuppository）：",
            f"- 剩余 {item.slice}/{item.DefaultSlice} 口，每口间隔 {item.TakeInterval} tick，"
            f"起效时间 {item.DigestElapse} tick（{format_hms(item.DigestElapse)}）",
            f"- 效果：起效后 damage({js_num(item.DamageValue)})（降低抗肠易激值，受肠防御削弱）",
        ]
    )


def e_lactulose_status(item: Lactulose) -> str:
    total_ticks = item.DefaultSlice * item.DigestElapse
    return "\n".join(
        [
            f"消耗品：{item.displayName or '乳果糖'}（Lactulose）：",
            f"- 剩余 {item.slice}/{item.DefaultSlice} 口，每口间隔 {item.TakeInterval} tick，"
            f"每份起效时间 {item.DigestElapse} tick（{format_hms(item.DigestElapse)}），"
            f"整份约 {total_ticks} tick（{format_hms(total_ticks)}）",
            f"- 效果：最后一口消化完成后 damage({js_num(item.DamageValue)})"
            "（降低抗肠易激值，受肠防御削弱）",
        ]
    )


def e_montmorillonite_status(item: Montmorillonite) -> str:
    return "\n".join(
        [
            f"消耗品：{item.displayName or '蒙脱石散'}（Montmorillonite）：",
            f"- 剩余 {item.slice}/{item.DefaultSlice} 口，每口间隔 {item.TakeInterval} tick，"
            f"起效时间 {item.DigestElapse} tick（{format_hms(item.DigestElapse)}）",
            f"- 效果：起效后 heal({js_num(item.HealValue)})（提高抗肠易激值，上限 100，受肠防御削弱）",
        ]
    )


def e_consumable_status(
    consumable: Consumable,
    settings: "WorldSettings | None" = None,
) -> str:
    if isinstance(consumable, GlycerinSuppository):
        return e_glycerin_suppository_status(consumable)
    if isinstance(consumable, Lactulose):
        return e_lactulose_status(consumable)
    if isinstance(consumable, Montmorillonite):
        return e_montmorillonite_status(consumable)
    n = consumable.nutrition
    digest_total = consumable.DefaultSlice * consumable.DigestElapse
    dup = settings.Duplication if settings is not None else 1
    return "\n".join(
        [
            f"消耗品：{consumable.displayName or '（未命名）'}（Consumable）：",
            f"- 剩余 {consumable.slice}/{consumable.DefaultSlice} 口，每口间隔 "
            f"{consumable.TakeInterval} tick，整份消化约 {digest_total} tick"
            f"（{format_hms(digest_total)}）",
            f"- 营养：碳水化合物 {fixed(n.carbohydrate, 1)}g，蛋白质 {fixed(n.protein, 1)}g，"
            f"脂肪 {fixed(n.fat, 1)}g，维生素D {fixed(n.vitaminD, 1)}μg，"
            f"水 {fixed(n.hydrogenoxide, 1)}mL，膳食纤维 {fixed(n.fiber, 1)}g",
            f"- 排便量 {fixed(consumable.DefectateMess * dup, 1)}g"
            f"（基础 {fixed(consumable.DefectateMess, 1)}g × Duplication），"
            f"布里斯托 {fixed(consumable.bristolStoolScale / 100, 2)} 级，"
            f"产气概率 {fixed(consumable.GasPoss, 1)}%/份，"
            f"满产气体 {fixed(consumable.GasVol * dup, 1)}mL，"
            f"预期尿量 {fixed(consumable.urination * dup, 1)}mL"
            f"（含水×{fixed(consumable.UrineRatio, 2)} × Duplication）",
        ]
    )


def e_agent_status(world: "World", body: "Body") -> str:
    day_tick = max(0, min(body.dayTick, DAY_TICKS))
    hour = day_tick // 3600
    minute = (day_tick % 3600) // 60
    second = day_tick % 60
    remain = max(0, DAY_TICKS - day_tick)
    remain_hour = remain // 3600
    remain_minute = (remain % 3600) // 60
    remain_second = remain % 60

    dining_count = len(body.diningTable)
    stomach_count = len(body.stomach)
    digest_progress = 0
    if len(body.stomach) > 0:
        current = body.stomach.front()
        assert current is not None
        spent = max(0, current.tick - current.prevTick)
        digest_progress = min(100, pct(spent, current.DigestElapse))
    eating_text = "无"
    if len(body.diningTable) > 0:
        eating = body.diningTable.front()
        assert eating is not None
        eating_text = f"{eating.displayName}（本份剩余 {eating.slice}/{eating.DefaultSlice} 口）"

    solid_tokens = body.largeIntestine.filter(lambda token, _i: not token.isGas)
    gas_tokens = body.largeIntestine.filter(lambda token, _i: token.isGas)
    solid_mass = body.solid_mass()
    gas_volume = sum(token.vol for token in gas_tokens)
    avg_fluid = 0.0
    avg_skatole = 0.0
    avg_bristol = 0.0
    if solid_tokens and solid_mass > 0:
        avg_fluid = sum(token.fluidP * token.mess for token in solid_tokens) / solid_mass
        avg_skatole = sum(token.skatole * token.mess for token in solid_tokens) / solid_mass
        avg_bristol = (
            sum(token.bristolStoolScale * token.mess for token in solid_tokens) / solid_mass
        )
    gas_skatole = 0.0
    if gas_tokens and gas_volume > 0:
        gas_skatole = sum(token.skatole * token.vol for token in gas_tokens) / gas_volume

    if 90 <= body.saturation < 100:
        saturation_text = "饱腹"
    elif body.saturation < 90:
        saturation_text = f"{math.floor(body.saturation / 10)}分饱"
    else:
        saturation_text = f"吃撑了(正常状态的{js_num(body.saturation)}%)"

    vitamin_d_ratio = body.get_vitamin_d_excess_ratio()
    if vitamin_d_ratio > 0:
        tendency = "腹泻倾向" if body.DefaultManureFactor >= 1.0 else "便秘倾向"
        vitamin_d_line = (
            f"维生素D过量：{fixed(vitamin_d_ratio * 100, 0)}%（{tendency}）"
        )
    else:
        vitamin_d_line = "维生素D过量：无"
    since_last_defecation = body.get_ticks_since_last_defecation()
    last_defecation_line = (
        "距上次排便：尚无排便记录"
        if since_last_defecation is None
        else f"距上次排便：{format_elapsed(since_last_defecation)}"
    )

    hh = f"{hour:02d}"
    mm = f"{minute:02d}"
    ss = f"{second:02d}"
    rhh = f"{remain_hour:02d}"
    rmm = f"{remain_minute:02d}"
    rss = f"{remain_second:02d}"

    lines = [
        f"【{body.name}】{body.description}",
        f"时间：第 {body.day + 1} 天 {hh}:{mm}:{ss}（本日剩余 {rhh}:{rmm}:{rss}）",
        e_nutrition_status(body.nutrition, world.settings.oneDayNutrition),
        f"消化：餐桌待食 {dining_count} 份，当前进食 {eating_text}；"
        f"胃内待消化 {stomach_count} 份，当前份进度 {fixed(digest_progress, 1)}%",
        f"大肠：固体 {fixed(solid_mass, 1)}g / 便意阈值 {fixed(body.DefecationReflact, 1)}g "
        f"({fixed(pct(solid_mass, body.DefecationReflact), 1)}%)，"
        f"失禁阈值 {fixed(body.IncontinenceDefecation, 1)}g；"
        f"token {len(solid_tokens)} 个，气体 {fixed(gas_volume, 1)}mL（{len(gas_tokens)} 个 token）",
        f"  - 平均含水率 {fixed(avg_fluid, 1)}%，平均粪臭素 {fixed(avg_skatole, 1)}，"
        f"平均布里斯托 {fixed(avg_bristol / 100, 2)} 级；气体粪臭素 {fixed(gas_skatole, 1)}",
        f"  - 距便意还差 {fixed(max(0, body.DefecationReflact - solid_mass), 1)}g，"
        f"距大便失禁还差 {fixed(max(0, body.IncontinenceDefecation - solid_mass), 1)}g",
        f"膀胱：{fixed(body.urination, 1)}mL / 尿意阈值 {fixed(body.UrinaryBladderReflact, 1)}mL "
        f"({fixed(pct(body.urination, body.UrinaryBladderReflact), 1)}%)，"
        f"失禁阈值 {fixed(body.IncontinenceUrinary, 1)}mL，"
        f"距尿意还差 {fixed(max(0, body.UrinaryBladderReflact - body.urination), 1)}mL",
        f"抗肠易激：{fixed(body.antiBowelSyndrome, 1)}/100，"
        f"肠防御：{fixed(body.IntestineDefense, 2)}"
        f"（每 {body.DefenseRecoverDays} 天恢复 1），"
        f"失水阻力：{fixed(body.get_stool_dehydration_resistance(), 1)}",
        f"位置：{'在厕所' if body.inToilet else '不在厕所'}",
        last_defecation_line,
        f"冲水：{'离开厕所后开启' if body.autoFlushToilet else '关闭'}",
        f"饱腹：{saturation_text}",
        vitamin_d_line,
        f"菜单：{'、'.join(item.displayName for item in body.Menu) if body.Menu else '空'}",
        e_toilet_status(body.toilet),
    ]
    return "\n".join(lines)


TIMELINE_KIND_LABELS: dict[str, str] = {
    "eat": "进食",
    "defecate": "排便",
    "flatulence": "排气",
    "urinate": "排尿",
    "incontinence": "失禁",
    "toilet": "如厕",
    "effect": "效果",
    "day": "新的一天",
    "command": "指令",
    "text": "文本",
    "flush": "冲水",
    "clog": "堵塞",
    "overflow": "溢出",
    "unblock": "疏通",
    "autoEat": "选食",
}


def _timeline_llm_lines(event: "TimelineEvent", indent: str) -> list[str]:
    if event.llmText:
        return [f"{indent}LLM：{event.llmText}"]
    if event.llmError:
        return [f"{indent}（LLM 生成失败：{event.llmError}）"]
    if event.llmPrompt is not None:
        return [f"{indent}（LLM 生成中…）"]
    return []


_UNSET: Any = object()


def e_timeline(
    body: "Body",
    limit: int | None | object = _UNSET,
    kind: str | None = None,
    include_llm: bool = True,
    offset: int = 0,
    group_consecutive: bool = True,
) -> str:
    timeline = body.timeline
    all_count = timeline.length
    effective_limit = 20 if limit is _UNSET else limit
    take = None if effective_limit is None or effective_limit <= 0 else int(effective_limit)
    events = timeline.recent(limit=take, kind=kind, offset=offset)
    scope = f"，按 kind={kind} 过滤" if kind else ""

    groups: list[list["TimelineEvent"]] = []
    for event in events:
        last_group = groups[-1] if groups else None
        if (
            group_consecutive
            and last_group is not None
            and last_group[0].tick == event.tick
            and last_group[0].kind == event.kind
        ):
            last_group.append(event)
        else:
            groups.append([event])

    header = f"【{body.name}】时间线：共 {all_count} 条事件{scope}"
    if timeline.dropped:
        header += f"（已滚动丢弃最早 {timeline.dropped} 条）"
    if offset > 0:
        header += f"，从最新往前跳过 {offset} 条"
    if events:
        header += f"，显示 {len(events)} 条"
        if group_consecutive and len(groups) != len(events):
            header += f"（同 tick 同类合并为 {len(groups)} 组展示）"
    else:
        header += "，无匹配事件"
    lines = [header]
    if not events:
        lines.append("（暂无事件）")
        return "\n".join(lines)
    for group in groups:
        first = group[0]
        label = TIMELINE_KIND_LABELS.get(first.kind, first.kind)
        if len(group) == 1:
            lines.append(f"- [{first.timestamp}][{label}] {first.text}")
            if include_llm:
                lines.extend(_timeline_llm_lines(first, "    "))
            continue
        lines.append(f"- [{first.timestamp}][{label}] 同一时刻共 {len(group)} 条：")
        for event in group:
            lines.append(f"    · {event.text}")
            if include_llm:
                lines.extend(_timeline_llm_lines(event, "        "))
    return "\n".join(lines)


def e_preset_list(world: "World") -> str:
    settings = world.settings
    custom_count = len(world.customConsumables)
    lines = [
        f"预设消耗物（{len(PRESET_FACTORIES)} 种内置 + {custom_count} 种自定义，"
        f"Duplication={js_num(settings.Duplication)}）："
    ]
    for name, factory in PRESET_FACTORIES.items():
        c = factory(settings)
        if isinstance(c, GlycerinSuppository):
            detail = (
                f"开塞露 {c.DefaultSlice} 口，起效 {c.DigestElapse} tick → "
                f"damage({js_num(c.DamageValue)})"
            )
        elif isinstance(c, Lactulose):
            detail = (
                f"乳果糖 {c.DefaultSlice} 口，仅最后一口起效 → damage({js_num(c.DamageValue)})"
            )
        elif isinstance(c, Montmorillonite):
            detail = (
                f"蒙脱石散 {c.DefaultSlice} 口，起效 {c.DigestElapse} tick → "
                f"heal({js_num(c.HealValue)})"
            )
        else:
            stool = preview_stool(c, settings)
            detail = (
                f"{c.nutrition}；饱和度 {fixed(c.saturation, 1)}；"
                f"固体 {fixed(stool.mess, 1)}g / 分级 "
                f"{fixed(math.floor(stool.bristolStoolScale / 100), 2)}；"
                f"满产气体 {fixed(c.GasVol * settings.Duplication, 0)}mL"
                f"（{fixed(c.GasPoss, 0)}%/份）；"
                f"尿 {fixed(c.urination * settings.Duplication, 0)}mL"
            )
        lines.append(
            f"- {name}{'（选择）' if name in world.autoSelectPresets else ''}：{detail}"
        )
    for c in world.customConsumables:
        stool = preview_stool(c, settings)
        lines.append(
            f"- [自定义] {c.displayName}{'（选择）' if c.autoSelect else ''}：{c.nutrition}；"
            f"饱和度 {fixed(c.saturation, 1)}；固体 {fixed(stool.mess, 1)}g；"
            f"{c.DefaultSlice} 口/份，每口 {c.TakeInterval} tick，消化 {c.DigestElapse} tick"
        )
    return "\n".join(lines)
