"""A single simulated body (mirrors ``body.ts``)."""

from __future__ import annotations

import math
from typing import TYPE_CHECKING, Any, Iterable, Mapping

from .constants import (
    AUTO_EAT_HUNGER_TARGET,
    AUTO_EAT_HUNGER_THRESHOLD,
    AUTO_EAT_MEAL_TARGET,
    AUTO_DRINK_END_TICK,
    AUTO_DRINK_INTERVAL_TICKS,
    AUTO_DRINK_SLOTS,
    AUTO_DRINK_START_TICK,
    DAY_TICKS,
    INCONTINENCE_TIME_TICKS,
    MEAL_TICKS,
    TOILET_FIRST_EXCRETION_TICKS,
    TOILET_POST_FLUSH_TICKS,
    TOILET_PRE_FLUSH_TICKS,
)
from .consumables import Consumable, consumable_from_json
from .nutrition import Nutrition
from .stool import (
    StoolToken,
    bristol_stool_grade,
    format_stool_emission,
    merge_stool_tokens,
)
from .timeline import Timeline, TimelineEvent
from .toilet import Toilet
from .util import Deque, fixed, format_elapsed, is_finite_number, js_num, js_round

if TYPE_CHECKING:  # pragma: no cover
    from .world import World

MANURE_DEHYDRATION_FACTOR_MIN = 0.01
MANURE_DEHYDRATION_FACTOR_MAX = 100


# Node/V8 Math.pow differs from libm by one ULP for this integer grade.
_TARGET_ULP_DELTAS = {667: 1}


class Body:
    def __init__(
        self,
        world: "World",
        id: str = "default",
        name: str = "default",
        description: str = "",
    ) -> None:
        self.world = world
        self.id = id
        self.name = name
        self.description = description

        self.nutrition: Nutrition = Nutrition.zero()
        self.toilet: Toilet | None = Toilet()
        self.inToilet = False

        self.stomach: Deque[Consumable] = Deque()
        self.largeIntestine: Deque[StoolToken] = Deque()

        self.antiBowelSyndrome = 100.0
        self.IntestineDefense = 0.0
        self.DefenseRecoverDays = 40
        self.lastDefenseChangeTick = 0
        self.DefaultManureFactor = 1.0

        self.diningTable: Deque[Consumable] = Deque()
        self.urination = 50.0
        self.lastTrimmed = 0
        self.trimTick = 0
        self.autoFlushToilet = True
        self.autoGotoToilet = True
        #: Persistent target of the current auto-selection episode: 30 for
        #: hunger, 90 for a meal, or None.
        self.autoEatTarget: float | None = None
        self.waterPlanDay = -1
        self.waterPlan: list[int | None] = [None] * AUTO_DRINK_SLOTS
        self.MinGasRelief = 80.0
        self.DefualtTrimTime = 1200
        self.UrinaryBladderReflact = 500.0
        self.IncontinenceUrinary = 800.0
        self.DefecationReflact = 300.0
        self.IncontinenceDefecation = 800.0

        self.day = 0
        self.dayTick = 0
        self.lastDefecationTick: int | float | None = None
        self.lastMessage = ""
        self.lastGenerationError: str | None = None
        self.timeline = Timeline(world.settings.TimelineMaxEvents)
        self.Menu: list[Consumable] = []

        self.saturation = 90
        self.HungerFactor = 2.0
        self.ExSaturationDecayRefFactor = 2.0
        self.ExSaturationDecayRefTicks = 4 * 3600
        self.ExSaturationDecayRefFrom = 80.0
        self.ExSaturationDecayRefTo = 18.0

        self._attach_toilet()

    def _attach_toilet(self) -> None:
        if self.toilet is not None:
            self.toilet.eventSink = lambda kind, text, data: self.record_event(kind, text, data)

    def record_event(
        self,
        kind: str,
        text: str,
        data: dict[str, Any] | None = None,
    ) -> TimelineEvent:
        return self.world.record_event(self, kind, text, {} if data is None else data)

    def _absolute_tick(self) -> int:
        return self.day * DAY_TICKS + self.dayTick

    def get_ticks_since_last_defecation(self) -> int | None:
        if self.lastDefecationTick is None:
            return None
        return max(0, self._absolute_tick() - self.lastDefecationTick)

    def advance_clock_silently(self, ticks: float) -> None:
        """Advance only the clock; crossed midnights still run day_reset()
        for nutrition settlement and a day event, then stably sort the
        timeline by tick."""
        remaining = max(0, int(math.trunc(ticks))) if is_finite_number(ticks) else 0
        if remaining == 0:
            return
        crossed_day = False
        while remaining > 0:
            until_midnight = max(0, DAY_TICKS - self.dayTick)
            if remaining < until_midnight:
                self.dayTick += remaining
                remaining = 0
            else:
                remaining -= until_midnight
                self.dayTick = DAY_TICKS
                self.day_reset()
                crossed_day = True
        if crossed_day:
            self.timeline.events.sort(key=lambda event: event.tick)

    def add_consumables_to_dining_table(
        self,
        consumables: Consumable | Iterable[Consumable],
    ) -> None:
        items = [consumables] if isinstance(consumables, Consumable) else list(consumables)
        for item in items:
            self.diningTable.push(item)

    def add_consumables_to_menu(self, consumables: Consumable | Iterable[Consumable]) -> None:
        items = [consumables] if isinstance(consumables, Consumable) else list(consumables)
        for item in items:
            self.Menu.append(item)

    def day_reset(self) -> None:
        need = self.world.settings.oneDayNutrition
        for field in ("carbohydrate", "protein", "fat", "vitaminD", "hydrogenoxide", "fiber"):
            current = getattr(self.nutrition, field)
            setattr(self.nutrition, field, max(0, current - getattr(need, field)))
        self.day += 1
        self.dayTick = 0
        self.waterPlanDay = self.day
        self.waterPlan = [None] * AUTO_DRINK_SLOTS
        self.record_event("day", f"进入第 {self.day + 1} 天，前一日营养已结算")

    def _tick_consume(self) -> None:
        if len(self.diningTable) == 0:
            return
        current = self.diningTable.front()
        assert current is not None
        finished = current.take(self)
        if current.lastBiteTaken:
            if current.slice == current.DefaultSlice - 1 and current.DefaultSlice > 1:
                self.record_event(
                    "eat",
                    f"开始吃{current.displayName}（共 {current.DefaultSlice} 口）",
                    {
                        "displayName": current.displayName,
                        "phase": "start",
                        "slice": current.DefaultSlice,
                    },
                )
            self.stomach.push(current.clone())
        if finished:
            self.record_event(
                "eat",
                f"吃完了{current.displayName}（共 {current.DefaultSlice} 口）",
                {
                    "displayName": current.displayName,
                    "phase": "finish",
                    "slice": current.DefaultSlice,
                },
            )
            self.diningTable.shift()

    def _tick_digest(self) -> None:
        if len(self.stomach) == 0:
            return
        current = self.stomach.front()
        assert current is not None
        if current.digest(self):
            self.stomach.shift()

    def _decay_saturation(self) -> None:
        if (
            self.HungerFactor <= 0
            or self.ExSaturationDecayRefTicks <= 0
            or self.saturation <= 0
            or self.ExSaturationDecayRefFrom <= 0
            or self.ExSaturationDecayRefTo <= 0
        ):
            return
        ratio = self.ExSaturationDecayRefTo / self.ExSaturationDecayRefFrom
        keep = ratio ** (
            self.HungerFactor / (self.ExSaturationDecayRefFactor * self.ExSaturationDecayRefTicks)
        )
        self.saturation = max(0, self.saturation * keep)

    def _projected_saturation(self) -> float:
        """Saturation already reached plus everything the remaining dining-table
        bites will add."""
        total = self.saturation
        for item in self.diningTable:
            divisor = item.DefaultSlice if item.DefaultSlice > 0 else 1
            remaining = max(0, min(item.slice, item.DefaultSlice))
            total += max(0.0, item.saturation) * remaining / divisor
        return total

    def _auto_select_food(self) -> None:
        """Automatic food selection. A hunger episode starts below 20 and
        remains active until saturation reaches 30; the three meal times start
        a 90-target episode even without hunger. Only enabled catalog items are
        eligible."""
        from .catalog import auto_select_candidates

        if not self.world.settings.autoEatEnabled:
            self.autoEatTarget = None
            return
        if self.autoEatTarget is not None and self.saturation >= self.autoEatTarget:
            self.autoEatTarget = None
        if self.dayTick in MEAL_TICKS and self.saturation < AUTO_EAT_MEAL_TARGET:
            self.autoEatTarget = AUTO_EAT_MEAL_TARGET
        elif self.autoEatTarget is None and self.saturation < AUTO_EAT_HUNGER_THRESHOLD:
            self.autoEatTarget = AUTO_EAT_HUNGER_TARGET
        target = self.autoEatTarget
        if target is None:
            return

        projected = self._projected_saturation()
        if projected >= target:
            return
        candidates = auto_select_candidates(self.world)
        if len(candidates) == 0:
            return
        # Water and medicine can be enabled, but at least one enabled item must
        # be able to move saturation or the target could never be reached.
        if not any(candidate.item.saturation > 0 for candidate in candidates):
            return

        added = 0
        while projected < target and added < 1000:
            index = min(
                len(candidates) - 1,
                math.floor(self.world.rng.random() * len(candidates)),
            )
            candidate = candidates[index]
            item = candidate.item.clone()
            self.diningTable.push(item)
            projected += max(0.0, item.saturation)
            added += 1
            self.record_event(
                "autoEat",
                f"选择「{candidate.name}」（{'正餐' if target >= AUTO_EAT_MEAL_TARGET else '饥饿'}，"
                f"目标饱腹 ≥{js_num(target)}）",
                {
                    "name": candidate.name,
                    "source": candidate.source,
                    "target": target,
                    "reason": "meal" if target >= AUTO_EAT_MEAL_TARGET else "hunger",
                },
            )

    def _tick_hydration(self) -> None:
        """Four random-time servings of 白开水 per day, one per 4h window
        from 06:00 to 22:00. Both the world switch and the white-water item's
        auto-select flag gate planning and serving."""
        if self.dayTick < AUTO_DRINK_START_TICK or self.dayTick >= AUTO_DRINK_END_TICK:
            return
        slot = math.floor(
            (self.dayTick - AUTO_DRINK_START_TICK) / AUTO_DRINK_INTERVAL_TICKS
        )
        if slot < 0 or slot >= AUTO_DRINK_SLOTS:
            return
        if self.waterPlanDay != self.day:
            self.waterPlanDay = self.day
            self.waterPlan = [None] * AUTO_DRINK_SLOTS
        enabled = (
            self.world.settings.autoEatEnabled
            and "白开水" in self.world.autoSelectPresets
        )
        planned = self.waterPlan[slot]
        if planned is None:
            if not enabled:
                return
            start = AUTO_DRINK_START_TICK + slot * AUTO_DRINK_INTERVAL_TICKS
            end = min(AUTO_DRINK_END_TICK, start + AUTO_DRINK_INTERVAL_TICKS)
            lower = max(self.dayTick, start)
            span = max(1, end - lower)
            planned = lower + min(
                span - 1, math.floor(self.world.rng.random() * span)
            )
            self.waterPlan[slot] = planned
        if not isinstance(planned, (int, float)) or planned < 0 or self.dayTick < planned:
            return
        self.waterPlan[slot] = -1
        if not enabled:
            return
        from .catalog import create_consumables_for_world

        water_items = create_consumables_for_world(self.world, "白开水", 1)
        if not water_items:
            return
        self.diningTable.push(water_items[0])
        self.record_event(
            "autoEat",
            "选择「白开水」",
            {
                "name": "白开水",
                "source": "builtin",
                "reason": "hydration",
                "slot": slot,
                "scheduledTick": planned,
            },
        )

    def _recover_intestine_defense(self) -> None:
        if self.DefenseRecoverDays <= 0:
            return
        now = self._absolute_tick()
        if self.IntestineDefense <= 0:
            self.lastDefenseChangeTick = now
            return
        interval = self.DefenseRecoverDays * DAY_TICKS
        elapsed = now - self.lastDefenseChangeTick
        if elapsed < interval:
            return
        steps = math.floor(elapsed / interval)
        before = self.IntestineDefense
        self.IntestineDefense = max(0, self.IntestineDefense - steps)
        self.lastDefenseChangeTick += steps * interval
        if self.IntestineDefense <= 0:
            self.lastDefenseChangeTick = now
        if self.IntestineDefense != before:
            self.record_event(
                "effect",
                f"肠防御自然恢复：{fixed(before, 2)} → {fixed(self.IntestineDefense, 2)}"
                f"（经过 {steps} 个恢复周期）",
                {
                    "action": "defenseRecover",
                    "before": before,
                    "after": self.IntestineDefense,
                    "cycles": steps,
                },
            )

    def tick(self) -> None:
        self.dayTick += 1
        if self.dayTick >= DAY_TICKS:
            self.day_reset()
        self._recover_intestine_defense()
        self._decay_saturation()
        self._auto_select_food()
        self._tick_hydration()
        self._tick_consume()
        self._tick_digest()
        self._enterocinesia()
        self._large_intestine_trim()
        self._check_manure()
        if self.toilet is not None:
            self.toilet.tick()

    def _enterocinesia(self) -> None:
        resistance = self.get_stool_dehydration_resistance()
        for stool in self.largeIntestine:
            if not stool.isGas:
                stool.dehydrationResistance = resistance
            stool.tick()

    def get_stool_dehydration_resistance(self) -> float:
        base = min(1000.0, 10000.0 / max(1.0, self.antiBowelSyndrome))
        factor = (
            max(
                MANURE_DEHYDRATION_FACTOR_MIN,
                min(MANURE_DEHYDRATION_FACTOR_MAX, self.DefaultManureFactor),
            )
            if is_finite_number(self.DefaultManureFactor)
            else 1.0
        )
        # Low manure factor = constipation tendency: retain less water, so
        # speed up loss proportionally (capped at 100x). High factor slows it.
        return base * factor

    def get_vitamin_d_excess_ratio(self) -> float:
        threshold = self.world.settings.vitaminDExcessThreshold
        if threshold <= 0:
            return 0
        excess = self.nutrition.vitaminD - threshold
        return max(0.0, min(90.0, excess / threshold))

    def damage(self, value: float, source: str = "") -> None:
        if value <= 0:
            return
        before_abs = self.antiBowelSyndrome
        before_defense = self.IntestineDefense
        effective = value * 100.0 / (100.0 + self.IntestineDefense)
        self.IntestineDefense += 20.0 / value
        self.lastDefenseChangeTick = self._absolute_tick()
        self.antiBowelSyndrome = max(0.0, self.antiBowelSyndrome - effective)

        resistance = self.get_stool_dehydration_resistance()
        for stool in self.largeIntestine:
            if not stool.isGas:
                stool.dehydrationResistance = resistance

        if self.antiBowelSyndrome < 20.0:
            influx = 30.0 if self.antiBowelSyndrome < 10.0 else 15.0
            for stool in self.largeIntestine:
                if not stool.isGas:
                    stool.fluidP = min(95.0, stool.fluidP + influx)
                    if self.antiBowelSyndrome < 10.0:
                        stool.bristolStoolScale = max(stool.bristolStoolScale, 700)

        prefix = f"{source}起效：" if source else ""
        self.record_event(
            "effect",
            f"{prefix}damage({js_num(value)}) 实际 -{fixed(effective, 2)}，"
            f"抗肠易激 {fixed(before_abs, 1)} → {fixed(self.antiBowelSyndrome, 1)}，"
            f"肠防御 {fixed(before_defense, 2)} → {fixed(self.IntestineDefense, 2)}",
            {
                "action": "damage",
                "source": source,
                "value": value,
                "effective": effective,
                "antiBowelSyndromeBefore": before_abs,
                "antiBowelSyndromeAfter": self.antiBowelSyndrome,
                "intestineDefenseBefore": before_defense,
                "intestineDefenseAfter": self.IntestineDefense,
            },
        )

    def heal(self, value: float, source: str = "") -> None:
        if value <= 0:
            return
        before_abs = self.antiBowelSyndrome
        before_defense = self.IntestineDefense
        effective = value * 100.0 / (100.0 + self.IntestineDefense)
        self.antiBowelSyndrome = min(100.0, self.antiBowelSyndrome + effective)
        resistance = self.get_stool_dehydration_resistance()
        for stool in self.largeIntestine:
            if not stool.isGas:
                stool.dehydrationResistance = resistance
        prefix = f"{source}起效：" if source else ""
        self.record_event(
            "effect",
            f"{prefix}heal({js_num(value)}) 实际 +{fixed(effective, 2)}，"
            f"抗肠易激 {fixed(before_abs, 1)} → {fixed(self.antiBowelSyndrome, 1)}"
            f"（肠防御 {fixed(self.IntestineDefense, 2)} 不变）",
            {
                "action": "heal",
                "source": source,
                "value": value,
                "effective": effective,
                "antiBowelSyndromeBefore": before_abs,
                "antiBowelSyndromeAfter": self.antiBowelSyndrome,
                "intestineDefenseBefore": before_defense,
                "intestineDefenseAfter": self.IntestineDefense,
            },
        )

    @staticmethod
    def get_stool_token_split_mess(bristol_stool_scale: float) -> float:
        # Target chunk mass decreases geometrically with Bristol grade:
        # grade 1 (100) -> 1000g, grade 7 (700) -> 20g.
        grade = max(1, min(7, bristol_stool_scale / 100))
        value = 1000 * math.pow(20 / 1000, (grade - 1) / 6)
        # Keep snapshot parity with the TS reference for integer Bristol
        # values (all simulation-generated tokens use integers).
        if (
            is_finite_number(bristol_stool_scale)
            and float(bristol_stool_scale).is_integer()
        ):
            delta = _TARGET_ULP_DELTAS.get(int(bristol_stool_scale), 0)
            if delta:
                value = math.nextafter(value, math.inf if delta > 0 else -math.inf)
        return value

    def _large_intestine_trim(self) -> None:
        self.trimTick += 1
        if self.trimTick - self.lastTrimmed < self.DefualtTrimTime:
            return
        self.lastTrimmed = self.trimTick

        tokens = self.largeIntestine.to_array()
        for _ in range(len(tokens)):
            swapped = False
            for i in range(len(tokens) - 1):
                left = tokens[i]
                right = tokens[i + 1]
                if left.isGas and not right.isGas:
                    tokens[i] = right
                    tokens[i + 1] = left
                    swapped = True
            if not swapped:
                break

        # Consolidate solid tokens of each nearest Bristol grade into chunks of
        # the grade-dependent target mass. This both merges small pieces and
        # splits large ones, instead of only splitting.
        solids_by_grade: dict[int, list[StoolToken]] = {}
        for token in tokens:
            if token.isGas:
                continue
            grade = bristol_stool_grade(token.bristolStoolScale)
            bucket = solids_by_grade.get(grade)
            if bucket is not None:
                bucket.append(token)
            else:
                solids_by_grade[grade] = [token]

        next_tokens: list[StoolToken] = []
        for bucket in solids_by_grade.values():
            merged = merge_stool_tokens(bucket)
            assert merged is not None
            target_mess = Body.get_stool_token_split_mess(merged.bristolStoolScale)
            total_mess = merged.mess
            count = 0
            while (
                total_mess - target_mess > 1e-9
                and count < self.world.settings.MaxStoolTokensPerSplit
            ):
                piece = merged.clone()
                piece.mess = target_mess
                next_tokens.append(piece)
                total_mess -= target_mess
                count += 1
            merged.mess = total_mess
            next_tokens.append(merged)
        for token in tokens:
            if token.isGas:
                next_tokens.append(token)
        self.largeIntestine.replace_all(next_tokens)

        gas_token = StoolToken()
        gas_token.isGas = True
        gas_token.mess = 0.0
        gas_token.vol = 0.0
        weighted_skatole = 0.0
        weighted_fluid_p = 0.0
        initial_length = len(self.largeIntestine)
        for _ in range(initial_length):
            last = self.largeIntestine.back()
            if last is None or not last.isGas:
                break
            gas = self.largeIntestine.pop()
            assert gas is not None
            gas_token.vol += gas.vol
            gas_token.elapsed = max(gas_token.elapsed, gas.elapsed)
            weighted_skatole += gas.skatole * gas.vol
            weighted_fluid_p += gas.fluidP * gas.vol
        if gas_token.vol > 0:
            gas_token.skatole = weighted_skatole / gas_token.vol
            gas_token.fluidP = weighted_fluid_p / gas_token.vol
            self.largeIntestine.push(gas_token)
            if gas_token.vol >= self.MinGasRelief:
                self.emit_gas()

    def remove_toilet(self) -> None:
        if self.toilet is not None:
            self.toilet.eventSink = None
        self.toilet = None
        self.inToilet = False

    def _has_usable_toilet(self) -> bool:
        return self.toilet is not None and not self.toilet.locked

    def solid_mass(self) -> float:
        total = 0
        for token in self.largeIntestine:
            if not token.isGas:
                total += token.mess
        return total

    def urinate(self) -> None:
        if self.urination <= 0:
            return
        volume = self.urination
        self.urination = 0.0
        in_toilet = self.inToilet and self.toilet is not None
        if in_toilet and self.toilet is not None:
            self.toilet.add_to_stock(volume)
        suffix = "（在厕所，记入马桶）" if in_toilet else ""
        self.record_event(
            "urinate",
            f"排尿 {fixed(volume, 1)}mL{suffix}",
            {"volume": volume, "inToilet": in_toilet},
        )

    def deflate(self, incontinent: bool = False) -> None:
        self.emit_gas(incontinent)

    def emit_gas(self, incontinent: bool = False) -> None:
        last = self.largeIntestine.back()
        if last is None or not last.isGas:
            return
        gas = self.largeIntestine.pop()
        assert gas is not None
        suffix = "（失禁）" if incontinent else ""
        self.record_event(
            "flatulence",
            f"放屁 {fixed(gas.vol, 1)}mL（粪臭素 {fixed(gas.skatole, 2)}）{suffix}",
            {
                "volume": gas.vol,
                "skatole": gas.skatole,
                "incontinent": incontinent,
                "inToilet": self.inToilet,
            },
        )

    def defecate(self) -> None:
        if len(self.largeIntestine) == 0:
            return
        while len(self.largeIntestine) > 0:
            stool = self.largeIntestine.pop()
            assert stool is not None
            if self.inToilet and self.toilet is not None:
                self.toilet.add_to_stock(stool)
            self.emit(stool, stool.defecate_ticks(), False)

    def _check_manure(self) -> None:
        solid_mass = self.solid_mass()

        if self.inToilet:
            if solid_mass >= self.DefecationReflact:
                self.defecate()
            if self.urination >= self.UrinaryBladderReflact:
                self.urinate()
            still_need_defecate = self.solid_mass() >= self.DefecationReflact
            still_need_urinate = self.urination >= self.UrinaryBladderReflact
            if not still_need_defecate and not still_need_urinate:
                self._auto_flush_toilet()
                self.inToilet = False
                leave = self.record_event("toilet", "离开厕所", {"phase": "leave"})
                self._apply_toilet_visit_timing(leave)
            return

        if solid_mass > self.IncontinenceDefecation:
            self.incontinent()
            return
        if self.urination > self.IncontinenceUrinary:
            self.incontinent_urine()
            return

        need_defecate = solid_mass >= self.DefecationReflact
        need_urinate = self.urination >= self.UrinaryBladderReflact
        if not need_defecate and not need_urinate:
            return
        if self.autoGotoToilet and self._has_usable_toilet():
            self.inToilet = True
            reasons: list[str] = []
            if need_defecate:
                reasons.append("排便反射")
            if need_urinate:
                reasons.append("排尿反射")
            enter_data: dict[str, Any] = {"reasons": reasons, "phase": "enter"}
            since_text = ""
            if need_defecate:
                since = self.get_ticks_since_last_defecation()
                enter_data["sinceLastDefecationTicks"] = since
                since_text = (
                    "，尚无排便记录"
                    if since is None
                    else f"，距上次排便 {format_elapsed(since)}"
                )
            self.record_event(
                "toilet",
                f"前往厕所（{'/'.join(reasons)}{since_text}）",
                enter_data,
            )

    def _auto_flush_toilet(self) -> None:
        """Flush after a visit when the body option is enabled. If water is off
        or the toilet is locked, record a failed automatic-flush event and keep
        the contents for a later manual/automatic attempt."""
        if not self.autoFlushToilet:
            return
        toilet = self.toilet
        if toilet is None or len(toilet.stock) == 0:
            return
        if toilet.locked:
            toilet.report_event(
                "flush",
                f"冲水失败：厕所已堵塞（健康值 {fixed(toilet.health, 1)}/100），"
                "需先疏通",
                {"failed": True, "reason": "locked", "health": toilet.health, "auto": True},
            )
            return
        if not toilet.CanFlush:
            toilet.report_event(
                "flush",
                "冲水失败：厕所停水中，桶内 "
                f"{toilet.stored_item_count()} 件内容物滞留，"
                f"臭味 {fixed(toilet.stink, 1)}/100",
                {
                    "failed": True,
                    "reason": "noWater",
                    "stockCount": toilet.stored_item_count(),
                    "stink": toilet.stink,
                    "auto": True,
                },
            )
            return
        if toilet.flush(True) is None:
            toilet.report_event(
                "flush",
                "冲水失败：厕所状态异常",
                {"failed": True, "reason": "unknown", "auto": True},
            )

    def _apply_toilet_visit_timing(self, leave: TimelineEvent) -> None:
        """A toilet visit is simulated in one instant. Once it is over, rewrite
        the visit's event ticks as if the individual actions had taken real time
        and jump the world/body clocks forward once by the missing amount.

        Time budget: 60 ticks from entering to the first excretion, each
        defecate/flatulence event's stored defecateTicks after that, 120 ticks
        immediately before each flush, and 30 ticks immediately after it.
        """
        events = self.timeline.events
        leave_index = next(
            (index for index, event in enumerate(events) if event is leave), -1
        )
        if leave_index < 0:
            return
        enter_index = -1
        for index in range(leave_index - 1, -1, -1):
            event = events[index]
            if event.kind == "toilet" and (
                event.data.get("phase") == "enter" or event.text.startswith("前往厕所")
            ):
                enter_index = index
                break
            if event.kind == "toilet" and (
                event.data.get("phase") == "leave" or event.text.startswith("离开厕所")
            ):
                break
        if enter_index < 0:
            return

        excretion_kinds = ("defecate", "flatulence", "urinate", "overflow")
        cursor = events[enter_index].tick
        first_excretion_seen = False
        for index in range(enter_index + 1, leave_index + 1):
            event = events[index]
            if event.kind == "flush":
                cursor += TOILET_PRE_FLUSH_TICKS
                event.tick = cursor
                cursor += TOILET_POST_FLUSH_TICKS
                continue
            if index == leave_index:
                # Never move the leaving event backwards; unusual short visits
                # keep the already elapsed world ticks as the minimum.
                event.tick = max(cursor, self._absolute_tick())
                cursor = event.tick
                break
            if not first_excretion_seen and event.kind in excretion_kinds:
                cursor += TOILET_FIRST_EXCRETION_TICKS
                first_excretion_seen = True
            event.tick = cursor
            if event.kind == "defecate":
                self.lastDefecationTick = event.tick
            if event.kind in ("defecate", "flatulence"):
                raw = event.data.get("defecateTicks")
                if is_finite_number(raw) and raw > 0:
                    cursor += int(math.trunc(raw))

        delta = cursor - self._absolute_tick()
        if delta > 0:
            self.world.advance_clock_silently(delta)

    def emit(self, stool: StoolToken, defecate_ticks: float = 0, incontinent: bool = False) -> None:
        summary = format_stool_emission(stool, defecate_ticks, incontinent)
        kind = "flatulence" if stool.isGas else "defecate"
        event = self.record_event(
            kind,
            summary,
            {
                "isGas": stool.isGas,
                "mess": stool.mess,
                "vol": stool.vol,
                "bristolStoolScale": stool.bristolStoolScale,
                "fluidP": stool.fluidP,
                "skatole": stool.skatole,
                "elapsed": stool.elapsed,
                "defecateTicks": defecate_ticks,
                "incontinent": incontinent,
                "inToilet": self.inToilet,
            },
        )
        if not stool.isGas:
            self.lastDefecationTick = event.tick

    @staticmethod
    def _merge_tokens(tokens: list[StoolToken]) -> StoolToken:
        if len(tokens) == 0:
            raise ValueError("cannot merge an empty token list")
        merged = StoolToken()
        is_gas = tokens[0].isGas
        merged.isGas = is_gas
        merged.mess = sum(token.mess for token in tokens)
        merged.vol = sum(token.vol for token in tokens)
        merged.elapsed = max(token.elapsed for token in tokens)
        merged.dehydrationResistance = tokens[0].dehydrationResistance
        weight_total = merged.vol if is_gas else merged.mess
        if weight_total > 0:
            weights = [token.vol if is_gas else token.mess for token in tokens]
            merged.fluidP = (
                sum(token.fluidP * weight for token, weight in zip(tokens, weights)) / weight_total
            )
            merged.skatole = (
                sum(token.skatole * weight for token, weight in zip(tokens, weights))
                / weight_total
            )
            if not is_gas:
                merged.bristolStoolScale = js_round(
                    sum(
                        token.bristolStoolScale * weight
                        for token, weight in zip(tokens, weights)
                    )
                    / weight_total
                )
        return merged

    def incontinent(self) -> None:
        if len(self.largeIntestine) == 0:
            return
        count = len(self.largeIntestine)
        solid_mass = self.solid_mass()
        gas_volume = 0.0
        for token in self.largeIntestine:
            if token.isGas:
                gas_volume += token.vol
        since_last_defecation = self.get_ticks_since_last_defecation()
        since_text = (
            "，尚无排便记录"
            if since_last_defecation is None
            else f"，距上次排便 {format_elapsed(since_last_defecation)}"
        )
        self.record_event(
            "incontinence",
            f"大便失禁：排出 {count} 个内容物（固体 {fixed(solid_mass, 1)}g，"
            f"气体 {fixed(gas_volume, 1)}mL）{since_text}",
            {
                "count": count,
                "solidMass": solid_mass,
                "gasVolume": gas_volume,
                "inToilet": self.inToilet,
                "sinceLastDefecationTicks": since_last_defecation,
            },
        )
        while len(self.largeIntestine) > 0:
            stool = self.largeIntestine.pop()
            assert stool is not None
            self.emit(stool, stool.defecate_ticks(), True)
        self.world.advance_clock_silently(INCONTINENCE_TIME_TICKS)

    def incontinent_urine(self) -> None:
        volume = self.urination
        self.urination = 0.0
        since_last_defecation = self.get_ticks_since_last_defecation()
        since_text = (
            "，尚无排便记录"
            if since_last_defecation is None
            else f"，距上次排便 {format_elapsed(since_last_defecation)}"
        )
        self.record_event(
            "incontinence",
            f"尿失禁：排出 {fixed(volume, 1)}mL 尿液{since_text}",
            {
                "volume": volume,
                "inToilet": self.inToilet,
                "sinceLastDefecationTicks": since_last_defecation,
            },
        )
        self.world.advance_clock_silently(INCONTINENCE_TIME_TICKS)

    def to_json(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "name": self.name,
            "description": self.description,
            "nutrition": self.nutrition.to_json(),
            "toilet": self.toilet.to_json() if self.toilet is not None else None,
            "inToilet": self.inToilet,
            "stomach": [item.to_json() for item in self.stomach.to_array()],
            "largeIntestine": [token.to_json() for token in self.largeIntestine.to_array()],
            "antiBowelSyndrome": self.antiBowelSyndrome,
            "IntestineDefense": self.IntestineDefense,
            "DefenseRecoverDays": self.DefenseRecoverDays,
            "lastDefenseChangeTick": self.lastDefenseChangeTick,
            "DefaultManureFactor": self.DefaultManureFactor,
            "diningTable": [item.to_json() for item in self.diningTable.to_array()],
            "urination": self.urination,
            "lastTrimmed": self.lastTrimmed,
            "trimTick": self.trimTick,
            "autoFlushToilet": self.autoFlushToilet,
            "autoGotoToilet": self.autoGotoToilet,
            "autoEatTarget": self.autoEatTarget,
            "waterPlanDay": self.waterPlanDay,
            "waterPlan": list(self.waterPlan),
            "MinGasRelief": self.MinGasRelief,
            "DefualtTrimTime": self.DefualtTrimTime,
            "UrinaryBladderReflact": self.UrinaryBladderReflact,
            "IncontinenceUrinary": self.IncontinenceUrinary,
            "DefecationReflact": self.DefecationReflact,
            "IncontinenceDefecation": self.IncontinenceDefecation,
            "day": self.day,
            "dayTick": self.dayTick,
            "lastDefecationTick": self.lastDefecationTick,
            "lastMessage": self.lastMessage,
            "lastGenerationError": self.lastGenerationError,
            "timeline": self.timeline.to_json(),
            "Menu": [item.to_json() for item in self.Menu],
            "saturation": self.saturation,
            "HungerFactor": self.HungerFactor,
            "ExSaturationDecayRefFactor": self.ExSaturationDecayRefFactor,
            "ExSaturationDecayRefTicks": self.ExSaturationDecayRefTicks,
            "ExSaturationDecayRefFrom": self.ExSaturationDecayRefFrom,
            "ExSaturationDecayRefTo": self.ExSaturationDecayRefTo,
        }

    toJSON = to_json

    @staticmethod
    def from_json(world: "World", raw: Mapping[str, Any]) -> "Body":
        body = Body(
            world,
            raw.get("id") if raw.get("id") is not None else "default",
            raw.get("name") if raw.get("name") is not None else "default",
            raw.get("description") if raw.get("description") is not None else "",
        )

        def pick(key: str, default: Any) -> Any:
            value = raw.get(key)
            return default if value is None else value

        if raw.get("nutrition") is not None:
            body.nutrition = Nutrition.from_data(raw["nutrition"])
        if "toilet" not in raw:
            body.toilet = Toilet()
        elif raw["toilet"] is None:
            body.toilet = None
        else:
            body.toilet = Toilet.from_json(raw["toilet"])
        body._attach_toilet()
        body.inToilet = bool(pick("inToilet", body.inToilet))
        body.stomach = Deque()
        for item in raw.get("stomach") or []:
            body.stomach.push(consumable_from_json(item))
        body.largeIntestine = Deque()
        for item in raw.get("largeIntestine") or []:
            body.largeIntestine.push(StoolToken.from_data(item))
        body.antiBowelSyndrome = pick("antiBowelSyndrome", body.antiBowelSyndrome)
        body.IntestineDefense = pick("IntestineDefense", body.IntestineDefense)
        body.DefenseRecoverDays = pick("DefenseRecoverDays", body.DefenseRecoverDays)
        body.lastDefenseChangeTick = pick("lastDefenseChangeTick", body.lastDefenseChangeTick)
        body.DefaultManureFactor = pick("DefaultManureFactor", body.DefaultManureFactor)
        body.diningTable = Deque()
        for item in raw.get("diningTable") or []:
            body.diningTable.push(consumable_from_json(item))
        body.urination = pick("urination", body.urination)
        body.lastTrimmed = pick("lastTrimmed", body.lastTrimmed)
        body.trimTick = pick("trimTick", body.trimTick)
        body.autoFlushToilet = bool(pick("autoFlushToilet", body.autoFlushToilet))
        body.autoGotoToilet = bool(pick("autoGotoToilet", body.autoGotoToilet))
        raw_eat_target = raw.get("autoEatTarget")
        body.autoEatTarget = (
            raw_eat_target
            if is_finite_number(raw_eat_target)
            else None
        )
        raw_water_plan_day = raw.get("waterPlanDay")
        body.waterPlanDay = (
            raw_water_plan_day if is_finite_number(raw_water_plan_day) else -1
        )
        raw_water_plan = raw.get("waterPlan")
        body.waterPlan = [
            raw_water_plan[index]
            if isinstance(raw_water_plan, list)
            and index < len(raw_water_plan)
            and is_finite_number(raw_water_plan[index])
            else None
            for index in range(AUTO_DRINK_SLOTS)
        ]
        body.MinGasRelief = pick("MinGasRelief", body.MinGasRelief)
        body.DefualtTrimTime = pick("DefualtTrimTime", body.DefualtTrimTime)
        body.UrinaryBladderReflact = pick("UrinaryBladderReflact", body.UrinaryBladderReflact)
        body.IncontinenceUrinary = pick("IncontinenceUrinary", body.IncontinenceUrinary)
        body.DefecationReflact = pick("DefecationReflact", body.DefecationReflact)
        body.IncontinenceDefecation = pick(
            "IncontinenceDefecation", body.IncontinenceDefecation
        )
        body.day = pick("day", body.day)
        body.dayTick = pick("dayTick", body.dayTick)
        body.lastMessage = pick("lastMessage", body.lastMessage)
        body.lastGenerationError = raw.get("lastGenerationError")
        body.timeline = Timeline.from_json(raw.get("timeline"))
        raw_last_defecation = raw.get("lastDefecationTick")
        if is_finite_number(raw_last_defecation):
            body.lastDefecationTick = raw_last_defecation
        else:
            last_defecation: float | None = None
            for event in body.timeline.events:
                if event.kind == "defecate":
                    last_defecation = event.tick
            body.lastDefecationTick = last_defecation
        body.Menu = [consumable_from_json(item) for item in (raw.get("Menu") or [])]
        body.saturation = pick("saturation", body.saturation)
        body.HungerFactor = pick("HungerFactor", body.HungerFactor)
        body.ExSaturationDecayRefFactor = pick(
            "ExSaturationDecayRefFactor", body.ExSaturationDecayRefFactor
        )
        body.ExSaturationDecayRefTicks = pick(
            "ExSaturationDecayRefTicks", body.ExSaturationDecayRefTicks
        )
        body.ExSaturationDecayRefFrom = pick(
            "ExSaturationDecayRefFrom", body.ExSaturationDecayRefFrom
        )
        body.ExSaturationDecayRefTo = pick(
            "ExSaturationDecayRefTo", body.ExSaturationDecayRefTo
        )
        return body

    fromJSON = from_json
