"""Behavior and regression tests ported from ``packages/core/test/core.test.ts``.

Run from the repository root:
    ProjectPython/python.exe -m unittest discover -s core_py/tests -t .
"""

from __future__ import annotations

import copy
import json
import math
import unittest

import core_py as core


def new_world(seed: int = 1) -> core.World:
    return core.World(seed=seed)


def new_body(world: core.World) -> core.Body:
    return world.ensure_body("default", "N", "")


class PersonaAndLegacyDefaultsTest(unittest.TestCase):
    def test_new_worlds_start_with_bundled_persona_and_untouched_legacy_defaults_upgrade(self) -> None:
        fresh = core.World()
        fresh_body = fresh.ensure_body()
        self.assertEqual(fresh_body.name, core.DEFAULT_NAME)
        self.assertEqual(fresh_body.description, core.DEFAULT_DESCRIPTION)
        self.assertIn("【外貌特征】", core.DEFAULT_DESCRIPTION)
        self.assertIn("【性格与行为模式】", core.DEFAULT_DESCRIPTION)
        self.assertIn("不应当随意给出数值", core.DEFAULT_NARRATION_SYSTEM_PROMPT)

        legacy = core.World()
        legacy_body = legacy.ensure_body("default", "N", "")
        legacy_body.record_event("text", "旧时间线事件")
        legacy.settings.narrationSystemPrompt = core.LEGACY_NARRATION_SYSTEM_PROMPT
        restored = core.World.from_json(json.loads(json.dumps(legacy.to_json())))
        self.assertTrue(core.upgrade_legacy_defaults(restored))
        restored_body = restored.get_body("default")
        self.assertEqual(restored_body.name, core.DEFAULT_NAME)
        self.assertEqual(restored_body.description, core.DEFAULT_DESCRIPTION)
        self.assertEqual(
            restored.settings.narrationSystemPrompt, core.DEFAULT_NARRATION_SYSTEM_PROMPT
        )
        self.assertTrue(
            any(event.text == "旧时间线事件" for event in restored_body.timeline.events)
        )

        customized = core.World()
        custom_body = customized.ensure_body("default", "N", "保留我的人设")
        custom_body.record_event("text", "自定义世界")
        customized.settings.narrationSystemPrompt = "我的叙事提示词"
        kept = core.World.from_json(json.loads(json.dumps(customized.to_json())))
        self.assertFalse(core.upgrade_legacy_defaults(kept))
        self.assertEqual(kept.get_body("default").name, "N")
        self.assertEqual(kept.get_body("default").description, "保留我的人设")
        self.assertEqual(kept.settings.narrationSystemPrompt, "我的叙事提示词")


class NutritionAndTokenTest(unittest.TestCase):
    def test_nutrition_factors_keep_calibrated_prototype_values(self) -> None:
        daily = core.Nutrition()
        self.assertEqual(daily.stool_mess_factor(), 2.9368)
        self.assertAlmostEqual(daily.saturation_factor(), 72.48, places=9)
        test_food = core.Nutrition(
            {
                "carbohydrate": 20,
                "protein": 2,
                "fat": 15,
                "vitaminD": 30,
                "hydrogenoxide": 200,
                "fiber": 3,
            }
        )
        self.assertEqual(test_food.stool_mess_factor(), 0.2826)
        self.assertAlmostEqual(test_food.saturation_factor(), 9.16, places=9)
        rice = core.Nutrition(
            {
                "carbohydrate": 56,
                "protein": 5,
                "fat": 0.6,
                "vitaminD": 0,
                "hydrogenoxide": 230,
                "fiber": 0.6,
            }
        )
        rice_food = core.Consumable("白米饭", rice)
        self.assertAlmostEqual(rice_food.saturation, 10.024, places=9)
        stale_food = core.consumable_from_json(
            {**rice_food.to_json(), "saturation": 100.24}
        )
        self.assertAlmostEqual(stale_food.saturation, 10.024, places=9)

    def test_bristol_classification_is_computed_from_nutrition(self) -> None:
        base = {
            "carbohydrate": 20,
            "protein": 5,
            "fat": 3,
            "vitaminD": 0,
            "hydrogenoxide": 80,
            "fiber": 2,
        }
        self.assertEqual(core.estimate_bristol_stool_scale(core.Nutrition(base)), 444)
        waterier = {**base, "hydrogenoxide": 280}
        self.assertGreater(
            core.estimate_bristol_stool_scale(core.Nutrition(waterier)),
            core.estimate_bristol_stool_scale(core.Nutrition(base)),
        )
        fattier = {**base, "protein": 35, "fat": 40}
        self.assertLess(
            core.estimate_bristol_stool_scale(core.Nutrition(fattier)),
            core.estimate_bristol_stool_scale(core.Nutrition(base)),
        )
        dry_fiber = {
            "carbohydrate": 0,
            "protein": 0,
            "fat": 0,
            "vitaminD": 0,
            "hydrogenoxide": 0,
            "fiber": 30,
        }
        supported_fiber = {**dry_fiber, "hydrogenoxide": 1500, "fat": 20}
        self.assertGreater(
            core.estimate_bristol_stool_scale(core.Nutrition(supported_fiber)),
            core.estimate_bristol_stool_scale(core.Nutrition(dry_fiber)),
        )
        self.assertEqual(core.bristol_water_percent(100), 55)
        self.assertEqual(core.bristol_water_percent(400), 75)
        self.assertEqual(core.bristol_water_percent(700), 92)
        self.assertEqual(core.bristol_stool_scale_from_water_percent(55), 100)
        self.assertEqual(core.bristol_stool_scale_from_water_percent(75), 400)
        self.assertEqual(core.bristol_stool_scale_from_water_percent(92), 700)

        food = core.Consumable("营养计算测试", core.Nutrition(base))
        self.assertEqual(food.bristolStoolScale, 444)
        food.nutrition.hydrogenoxide = 280
        self.assertEqual(
            food.bristolStoolScale,
            core.estimate_bristol_stool_scale(core.Nutrition(waterier)),
        )
        restored = core.consumable_from_json({**food.to_json(), "bristolStoolScale": 700})
        self.assertEqual(restored.bristolStoolScale, food.bristolStoolScale)

    def test_bristol_grades_have_readable_explanations_and_duration_formatting(self) -> None:
        self.assertEqual(core.format_duration(0), "0秒")
        self.assertEqual(core.format_duration(60), "1分钟")
        self.assertEqual(core.format_duration(387), "6分钟27秒")
        self.assertEqual(core.format_duration(3600), "1小时")
        self.assertEqual(core.format_duration(3650), "1小时50秒")
        self.assertEqual(core.format_elapsed(86400), "1天")
        self.assertEqual(core.format_elapsed(90061), "1天1小时1分钟1秒")
        self.assertEqual(core.bristol_stool_grade(700), 7)
        self.assertEqual(core.bristol_stool_grade(570), 6)
        self.assertEqual(
            core.describe_bristol_stool_scale(700),
            "7 型：水样，完全液体，不含固态物",
        )
        self.assertEqual(
            core.describe_bristol_stool_scale(570),
            "接近 6 型：蓬松的糊状，边缘不规则，无固定外形",
        )
        self.assertAlmostEqual(core.estimate_defecation_ticks(450, 100), 7200, places=9)
        # Current core formula divides the model by (700 - 9*y) / -200.
        self.assertAlmostEqual(
            core.estimate_defecation_ticks(500, 700), 250 / 28, places=12
        )
        expected_400 = (
            250 + 6950 * (1 - math.sqrt(0.5)) - 25
        ) / ((700 - 9 * 400) / -200)
        self.assertAlmostEqual(
            core.estimate_defecation_ticks(450, 400), expected_400, places=12
        )
        self.assertEqual(
            core.StoolToken({"mess": 450, "bristolStoolScale": 100}).defecate_ticks(),
            7200,
        )
        self.assertEqual(
            core.StoolToken({"mess": 500, "bristolStoolScale": 700}).defecate_ticks(),
            9,
        )
        self.assertEqual(
            core.StoolToken({"mess": 100, "bristolStoolScale": 700}).defecate_ticks(),
            8,
        )

    def test_stool_token_ticks_merges_by_mass_and_rejects_mixed_phases(self) -> None:
        token = core.StoolToken()
        for _ in range(1000):
            token.tick()
        self.assertAlmostEqual(token.fluidP, 69.7, places=9)
        self.assertGreater(token.skatole, 0)

        left = core.StoolToken(
            {"mess": 100, "fluidP": 70, "skatole": 10, "bristolStoolScale": 400, "elapsed": 3}
        )
        right = core.StoolToken(
            {"mess": 300, "fluidP": 50, "skatole": 30, "bristolStoolScale": 600, "elapsed": 5}
        )
        merged = left.merge(right)
        self.assertEqual(merged.mess, 400)
        self.assertEqual(merged.fluidP, 55)
        self.assertEqual(merged.skatole, 25)
        self.assertEqual(merged.bristolStoolScale, 550)
        self.assertEqual(merged.elapsed, 5)
        with self.assertRaises(ValueError):
            left.merge(core.StoolToken({"isGas": True, "mess": 0, "vol": 50}))

    def test_stool_token_dehydration_gradually_hardens_its_bristol_grade(self) -> None:
        stool = core.StoolToken(
            {
                "mess": 100,
                "fluidP": core.bristol_water_percent(500),
                "bristolStoolScale": 500,
                "dehydrationResistance": 100,
            }
        )
        for _ in range(1000):
            stool.tick()
        self.assertAlmostEqual(stool.fluidP, 80.36666666667092, places=9)
        self.assertAlmostEqual(stool.bristolStoolScale, 494.7058823530162, places=9)
        self.assertLess(stool.bristolStoolScale, 500)

        crossing = core.StoolToken(
            {
                "mess": 100,
                "fluidP": core.bristol_water_percent(420),
                "bristolStoolScale": 420,
                "dehydrationResistance": 100,
            }
        )
        for _ in range(4000):
            crossing.tick()
        self.assertLess(crossing.bristolStoolScale, 400)
        self.assertGreater(crossing.bristolStoolScale, 100)
        self.assertAlmostEqual(
            crossing.bristolStoolScale, 399.0000000002551, places=9
        )

        gas = core.StoolToken(
            {
                "isGas": True,
                "mess": 0,
                "vol": 200,
                "fluidP": 92,
                "bristolStoolScale": 700,
            }
        )
        gas.tick()
        self.assertEqual(gas.fluidP, 92)
        self.assertEqual(gas.bristolStoolScale, 700)

    def test_individual_manure_factor_scales_stool_dehydration_resistance(self) -> None:
        world = new_world()
        body = new_body(world)
        body.antiBowelSyndrome = 100
        self.assertEqual(body.get_stool_dehydration_resistance(), 100)
        body.DefaultManureFactor = 0.5
        self.assertEqual(body.get_stool_dehydration_resistance(), 50)
        body.DefaultManureFactor = 0
        self.assertEqual(body.get_stool_dehydration_resistance(), 1)
        body.DefaultManureFactor = 2
        self.assertEqual(body.get_stool_dehydration_resistance(), 200)
        body.DefaultManureFactor = 1000
        self.assertEqual(body.get_stool_dehydration_resistance(), 10000)

        body.DefaultManureFactor = 0.5
        stool = core.StoolToken(
            {
                "mess": 100,
                "fluidP": 80,
                "bristolStoolScale": core.bristol_stool_scale_from_water_percent(80),
            }
        )
        body.largeIntestine.push(stool)
        body._enterocinesia()
        self.assertEqual(stool.dehydrationResistance, 50)
        self.assertAlmostEqual(
            stool.fluidP, 80 - 0.0003 * 100 / 50, places=9
        )

        body.DefaultManureFactor = 2
        before = stool.fluidP
        body._enterocinesia()
        self.assertEqual(stool.dehydrationResistance, 200)
        self.assertAlmostEqual(
            stool.fluidP, before - 0.0003 * 100 / 200, places=9
        )

    def test_vitamin_d_excess_uses_the_configurable_1250_threshold(self) -> None:
        world = new_world()
        body = new_body(world)
        self.assertEqual(world.settings.vitaminDExcessThreshold, 1250)
        body.nutrition.vitaminD = 1250
        self.assertEqual(body.get_vitamin_d_excess_ratio(), 0)
        body.nutrition.vitaminD = 1875
        self.assertEqual(body.get_vitamin_d_excess_ratio(), 0.5)
        body.nutrition.vitaminD = 2500
        self.assertEqual(body.get_vitamin_d_excess_ratio(), 1)
        restored = core.World.from_json(json.loads(json.dumps(world.to_json())))
        self.assertEqual(restored.settings.vitaminDExcessThreshold, 1250)
        self.assertEqual(restored.get_body("default").get_vitamin_d_excess_ratio(), 1)
        patch = core.apply_settings_patch(
            world, body.id, {"world.vitaminDExcessThreshold": 625}
        )
        self.assertTrue(patch.ok)
        self.assertEqual(body.get_vitamin_d_excess_ratio(), 3)
        fish = core.create_preset("鱼肝油", 1, world.settings)[0]
        self.assertEqual(fish.nutrition.vitaminD, 1)

    def test_last_defecation_elapsed_time_is_persisted_and_included_in_status_and_toilet_entry(self) -> None:
        world = new_world(1)
        body = new_body(world)
        world.settings.autoEatEnabled = False
        self.assertIsNone(body.lastDefecationTick)
        self.assertIsNone(body.get_ticks_since_last_defecation())
        self.assertIn("距上次排便：尚无排便记录", core.EAgentstatus(world, body))
        self.assertIn(
            "距上次排便：尚无排便记录",
            core.build_role_state_report(world, body.id),
        )

        body.largeIntestine.push(
            core.StoolToken(
                {
                    "mess": 400,
                    "fluidP": core.bristol_water_percent(500),
                    "bristolStoolScale": 500,
                }
            )
        )
        world.tick(1)
        enters = [
            event for event in body.timeline.events
            if event.kind == "toilet" and event.data.get("phase") == "enter"
        ]
        self.assertEqual(enters[-1].text, "前往厕所（排便反射，尚无排便记录）")
        self.assertIsNone(enters[-1].data.get("sinceLastDefecationTicks"))
        world.tick(1)
        defecations = [
            event for event in body.timeline.events if event.kind == "defecate"
        ]
        self.assertGreater(len(defecations), 0)
        self.assertEqual(body.lastDefecationTick, defecations[-1].tick)
        since = body.get_ticks_since_last_defecation()
        self.assertEqual(since, 229)
        self.assertIn(
            f"距上次排便：{core.format_elapsed(since)}", core.EAgentstatus(world, body)
        )
        self.assertIn(
            f"距上次排便：{core.format_elapsed(since)}",
            core.build_role_state_report(world, body.id),
        )

        restored = core.World.from_json(json.loads(json.dumps(world.to_json())))
        self.assertEqual(
            restored.get_body("default").lastDefecationTick, body.lastDefecationTick
        )
        self.assertEqual(
            restored.get_body("default").get_ticks_since_last_defecation(), since
        )
        legacy = json.loads(json.dumps(world.to_json()))
        del legacy["bodies"][0]["lastDefecationTick"]
        self.assertEqual(
            core.World.from_json(legacy).get_body("default").lastDefecationTick,
            body.lastDefecationTick,
        )

        world.tick(100)
        before_second_reflex = body.get_ticks_since_last_defecation()
        body.largeIntestine.push(
            core.StoolToken(
                {
                    "mess": 400,
                    "fluidP": core.bristol_water_percent(500),
                    "bristolStoolScale": 500,
                }
            )
        )
        world.tick(1)
        enters = [
            event for event in body.timeline.events
            if event.kind == "toilet" and event.data.get("phase") == "enter"
        ]
        since_at_second_entry = body.get_ticks_since_last_defecation()
        self.assertEqual(since_at_second_entry, before_second_reflex + 1)
        self.assertEqual(
            enters[-1].text,
            f"前往厕所（排便反射，距上次排便 {core.format_elapsed(since_at_second_entry)}）",
        )
        self.assertEqual(
            enters[-1].data.get("sinceLastDefecationTicks"), since_at_second_entry
        )
        self.assertTrue(
            world.request_narration_for_event(body.id, enters[-1].id).ok
        )
        enter_request = world.take_narration_requests()[0]
        self.assertIn(
            f"距上次排便 {core.format_elapsed(since_at_second_entry)}",
            enter_request.prompt,
        )
        world.tick(1)
        leave = [
            event for event in body.timeline.events
            if event.kind == "toilet" and event.data.get("phase") == "leave"
        ][-1]
        self.assertTrue(world.request_narration_for_event(body.id, leave.id).ok)
        leave_request = world.take_narration_requests()[0]
        self.assertIn(
            f"前往厕所（排便反射，距上次排便 {core.format_elapsed(since_at_second_entry)}）",
            leave_request.prompt,
        )
        self.assertIn("截至离开厕所时，距上次排便：", leave_request.prompt)


class ToiletTest(unittest.TestCase):
    def test_toilet_health_clogging_urine_overflow_and_unblock(self) -> None:
        light = core.Toilet()
        light.add_to_stock(core.StoolToken({"mess": 300, "vol": 0, "bristolStoolScale": 570}))
        result = light.flush()
        self.assertIsNotNone(result)
        assert result is not None
        self.assertAlmostEqual(result.healthLoss, 1.714285714, places=6)
        self.assertFalse(light.locked)

        heavy = core.Toilet()
        heavy.add_to_stock(core.StoolToken({"mess": 4000, "vol": 0, "bristolStoolScale": 300}))
        clogged = heavy.flush()
        self.assertIsNotNone(clogged)
        assert clogged is not None
        self.assertTrue(clogged.clogged)
        self.assertEqual(heavy.health, 0)
        self.assertTrue(heavy.locked)
        self.assertEqual(len(heavy.stock), 0)
        self.assertIsNotNone(clogged.overflow)
        self.assertIsNone(heavy.flush())
        heavy.un_block()
        self.assertFalse(heavy.locked)
        self.assertEqual(heavy.health, 90)

        urine = core.Toilet()
        urine.add_to_stock(3000)
        urine.add_to_stock(1500)
        self.assertEqual(urine.stock.to_array(), [3000, 1000])
        self.assertEqual(urine.overflow, [500])


class ConsumableTest(unittest.TestCase):
    def test_consumable_digest_applies_duplication_and_vitamin_d_excess(self) -> None:
        world = new_world()
        world.settings.Duplication = 2
        body = new_body(world)
        nutrition = core.Nutrition(
            {
                "carbohydrate": 20,
                "protein": 2,
                "fat": 15,
                "vitaminD": 30,
                "hydrogenoxide": 200,
                "fiber": 3,
            }
        )
        food = core.Consumable("测试食物", nutrition)
        food.DigestElapse = 0
        food.GasPoss = 0
        food.digest(body)
        self.assertEqual(len(body.largeIntestine), 1)
        solid = body.largeIntestine.at(0)
        assert solid is not None
        self.assertEqual(solid.bristolStoolScale, food.bristolStoolScale)
        self.assertEqual(solid.fluidP, core.bristol_water_percent(food.bristolStoolScale))
        self.assertAlmostEqual(solid.mess, (food.DefectateMess / 20) * 2, places=9)
        self.assertAlmostEqual(body.urination, (50 / 20) * 2 + 50, places=9)

        loose_world = new_world()
        loose_body = new_body(loose_world)
        loose_body.nutrition.vitaminD = loose_world.settings.vitaminDExcessThreshold * 2  # excess ratio = 1
        loose_food = core.Consumable("测试食物", nutrition)
        loose_food.DigestElapse = 0
        loose_food.GasPoss = 0
        loose_food.digest(loose_body)
        loose = loose_body.largeIntestine.at(0)
        assert loose is not None
        self.assertAlmostEqual(loose.mess, (loose_food.DefectateMess / 20) * 1.5, places=9)
        self.assertEqual(loose.fluidP, 95)
        self.assertEqual(
            loose.bristolStoolScale, min(700, food.bristolStoolScale + 130)
        )

        firm_world = new_world()
        firm_body = new_body(firm_world)
        firm_body.nutrition.vitaminD = firm_world.settings.vitaminDExcessThreshold * 2  # excess ratio = 1
        firm_body.DefaultManureFactor = 0.5
        firm_food = core.Consumable("测试食物", nutrition)
        firm_food.DigestElapse = 0
        firm_food.GasPoss = 0
        firm_food.digest(firm_body)
        firm = firm_body.largeIntestine.at(0)
        assert firm is not None
        self.assertAlmostEqual(firm.mess, (firm_food.DefectateMess / 20) * 0.25, places=9)
        self.assertEqual(
            firm.fluidP,
            max(40, core.bristol_water_percent(food.bristolStoolScale) - 20),
        )
        self.assertEqual(
            firm.bristolStoolScale, max(100, food.bristolStoolScale - 300)
        )

    def test_eating_full_preset_accrues_nutrition_and_clears_stomach(self) -> None:
        world = new_world()
        body = new_body(world)
        rice = core.create_preset("白米饭", 1, world.settings)[0]
        body.add_consumables_to_dining_table(rice)
        world.tick(2000)
        self.assertEqual(len(body.diningTable), 0)
        self.assertEqual(len(body.stomach), 0)
        self.assertAlmostEqual(body.nutrition.carbohydrate, 56, places=9)
        self.assertAlmostEqual(body.nutrition.protein, 5, places=9)
        self.assertAlmostEqual(body.nutrition.fat, 0.6, places=9)
        self.assertAlmostEqual(body.nutrition.hydrogenoxide, 230, places=9)
        self.assertAlmostEqual(body.nutrition.fiber, 0.6, places=9)
        self.assertGreater(len(body.largeIntestine), 0)


class BodyTickTest(unittest.TestCase):
    def test_defecation_reflex_enters_toilet_and_emits_per_token_events(self) -> None:
        world = new_world()
        body = new_body(world)
        body.autoFlushToilet = False
        body.urination = 0
        body.largeIntestine.push(
            core.StoolToken({"mess": 350, "vol": 0, "fluidP": 70, "bristolStoolScale": 570})
        )
        world.tick(1)
        self.assertTrue(body.inToilet)
        self.assertEqual(body.timeline.events[-1].kind, "toilet")
        world.tick(1)
        self.assertFalse(body.inToilet)
        assert body.toilet is not None
        self.assertEqual(len(body.toilet.stock), 1)
        defecate_event = next(
            event for event in body.timeline.events if event.kind == "defecate"
        )
        self.assertIn("接近 6 型：", defecate_event.text)
        self.assertIn("预计用时约", defecate_event.text)
        self.assertNotIn("365 tick", defecate_event.text)
        self.assertTrue(any(event.kind == "defecate" for event in body.timeline.events))
        self.assertTrue(any("排出大便" in event.text for event in body.timeline.events))

        self.assertTrue(world.request_narration_for_event(body.id, defecate_event.id).ok)
        defecate_request = world.take_narration_requests()[0]
        self.assertIn("接近 6 型：蓬松的糊状", defecate_request.prompt)
        self.assertIn("本次排出预计用时约", defecate_request.prompt)
        # Leaving-toilet prompts rebuild readable lines from data, even for old events.
        defecate_event.text = (
            "排出大便 350.0g（布里斯托 5.70 级，含水率 70.0%，粪臭素 0.33），"
            "预计用时 365 tick"
        )
        leave = next(
            event
            for event in body.timeline.events
            if event.kind == "toilet" and event.text == "离开厕所"
        )
        self.assertTrue(world.request_narration_for_event(body.id, leave.id).ok)
        visit_request = world.take_narration_requests()[0]
        self.assertIn("接近 6 型：蓬松的糊状", visit_request.prompt)
        self.assertIn("预计用时约", visit_request.prompt)
        self.assertNotIn("预计用时 365 tick", visit_request.prompt)
        self.assertIn("不要照抄 tick 或精确数字", visit_request.prompt)

    def test_auto_flush_can_be_disabled(self) -> None:
        world = new_world()
        body = new_body(world)
        body.autoFlushToilet = False
        body.urination = 0
        body.largeIntestine.push(
            core.StoolToken({"mess": 350, "vol": 0, "fluidP": 70, "bristolStoolScale": 570})
        )
        world.tick(1)
        world.tick(1)
        self.assertFalse(body.inToilet)
        assert body.toilet is not None
        self.assertEqual(len(body.toilet.stock), 1)
        self.assertFalse(
            any(event.kind == "flush" for event in body.timeline.events)
        )

    def test_status_summarizes_overflow_instead_of_dumping_every_token(self) -> None:
        world = new_world()
        body = new_body(world)
        toilet = body.toilet
        assert toilet is not None
        toilet.MaxStockStool = 10
        for _ in range(100):
            toilet.add_to_stock(
                core.StoolToken({"mess": 21, "vol": 0, "bristolStoolScale": 570})
            )
            toilet.add_to_stock(15)
        self.assertEqual(len(toilet.overflow), 200)
        status = core.run_operation(world, body.id, "status")
        self.assertTrue(status.ok)
        self.assertIn("溢出：共 200 项", status.text)
        self.assertIn("固体 100 个 / 2100.0g", status.text)
        self.assertIn("尿液 100 次 / 1490.0mL", status.text)
        self.assertIn("最近 3 项：", status.text)
        self.assertNotIn("已停留", status.text)
        self.assertLess(len(status.text), 3500)

    def test_toilet_visit_time_is_applied_after_leaving_and_events_are_retimed(self) -> None:
        world = new_world()
        body = new_body(world)
        body.urination = 0
        for _ in range(2):
            body.largeIntestine.push(
                core.StoolToken({"mess": 150, "vol": 0, "bristolStoolScale": 700})
            )
        world.tick(1)
        self.assertEqual(world.elapsed, 1)
        self.assertTrue(body.inToilet)
        world.tick(1)
        events = body.timeline.events
        self.assertEqual(
            [event.kind for event in events],
            ["toilet", "defecate", "defecate", "flush", "toilet"],
        )
        # This build's defecation formula yields 8 ticks for 150g at grade 7.
        self.assertEqual([event.tick for event in events], [1, 61, 69, 197, 227])
        self.assertEqual(
            [event.data.get("defecateTicks") for event in events[1:3]], [8, 8]
        )
        self.assertTrue(events[2].timestamp.endswith("00:01:09"))
        self.assertEqual(world.elapsed, 227)
        self.assertEqual(body.dayTick, 227)
        self.assertEqual(body._absolute_tick(), 227)
        world.tick(1)
        self.assertEqual(world.elapsed, 228)
        self.assertEqual(body.dayTick, 228)

    def test_toilet_timing_includes_supplied_defecation_duration_before_flush_wait(self) -> None:
        world = new_world()
        body = new_body(world)
        body.urination = 0
        body.largeIntestine.push(
            core.StoolToken({"mess": 450, "vol": 0, "bristolStoolScale": 100})
        )
        world.tick(2)
        self.assertEqual(
            [(event.kind, event.tick) for event in body.timeline.events],
            [("toilet", 1), ("defecate", 61), ("flush", 7381), ("toilet", 7411)],
        )
        self.assertEqual(world.elapsed, 7411)
        self.assertEqual(body.dayTick, 7411)

    def test_urination_only_visits_take_entry_time_and_only_add_flush_time_when_flushed(self) -> None:
        auto_world = new_world()
        auto_body = new_body(auto_world)
        auto_body.lastDefecationTick = 0
        auto_body.UrinaryBladderReflact = 100
        auto_body.urination = 150
        auto_world.tick(2)
        self.assertEqual(
            [(event.kind, event.tick) for event in auto_body.timeline.events],
            [("toilet", 1), ("urinate", 61), ("flush", 181), ("toilet", 211)],
        )
        self.assertEqual(auto_world.elapsed, 211)
        auto_leave = auto_body.timeline.events[-1]
        self.assertTrue(auto_world.request_narration_for_event(auto_body.id, auto_leave.id).ok)
        auto_leave_request = auto_world.take_narration_requests()[0]
        self.assertIn("截至离开厕所时，距上次排便：3分钟31秒。", auto_leave_request.prompt)

        manual_world = new_world()
        manual_body = new_body(manual_world)
        manual_body.autoFlushToilet = False
        manual_body.UrinaryBladderReflact = 100
        manual_body.urination = 150
        manual_world.tick(2)
        self.assertEqual(
            [(event.kind, event.tick) for event in manual_body.timeline.events],
            [("toilet", 1), ("urinate", 61), ("toilet", 61)],
        )
        self.assertEqual(manual_world.elapsed, 61)

    def test_fecal_and_urinary_incontinence_each_jump_the_clock_by_600_ticks(self) -> None:
        fecal_world = new_world()
        fecal_body = new_body(fecal_world)
        fecal_body.urination = 0
        fecal_body.lastDefecationTick = 0
        fecal_body.largeIntestine.push(
            core.StoolToken({"mess": 900, "vol": 0, "bristolStoolScale": 700})
        )
        fecal_world.tick(1)
        self.assertEqual(fecal_world.elapsed, 601)
        self.assertEqual(fecal_body.dayTick, 601)
        self.assertEqual(
            [(event.kind, event.tick) for event in fecal_body.timeline.events],
            [("incontinence", 1), ("defecate", 1)],
        )
        fecal_incontinence = fecal_body.timeline.events[0]
        self.assertIn("距上次排便 1秒", fecal_incontinence.text)
        self.assertEqual(fecal_incontinence.data.get("sinceLastDefecationTicks"), 1)
        self.assertEqual(fecal_body.lastDefecationTick, 1)
        self.assertEqual(fecal_body.get_ticks_since_last_defecation(), 600)
        self.assertTrue(
            fecal_world.request_narration_for_event(fecal_body.id, fecal_incontinence.id).ok
        )
        fecal_request = fecal_world.take_narration_requests()[0]
        self.assertIn("距上次排便：1秒。", fecal_request.prompt)
        fecal_world.tick(1)
        self.assertEqual(fecal_world.elapsed, 602)

        urine_world = new_world()
        urine_body = new_body(urine_world)
        urine_body.lastDefecationTick = 0
        urine_body.urination = 900
        urine_world.tick(1)
        self.assertEqual(urine_world.elapsed, 601)
        self.assertEqual(urine_body.dayTick, 601)
        self.assertEqual(
            [(event.kind, event.tick) for event in urine_body.timeline.events],
            [("incontinence", 1)],
        )
        self.assertIn("距上次排便 1秒", urine_body.timeline.events[0].text)
        self.assertEqual(
            urine_body.timeline.events[0].data.get("sinceLastDefecationTicks"), 1
        )
        self.assertEqual(urine_body.lastDefecationTick, 0)
        self.assertEqual(urine_body.get_ticks_since_last_defecation(), 601)
        self.assertTrue(
            urine_world.request_narration_for_event(
                urine_body.id, urine_body.timeline.events[0].id
            ).ok
        )
        urine_request = urine_world.take_narration_requests()[0]
        self.assertIn("距上次排便：1秒。", urine_request.prompt)

    def test_toilet_time_crossing_midnight_triggers_nutrition_settlement_and_day_insertion(self) -> None:
        world = new_world()
        body = new_body(world)
        world.elapsed = 86380
        body.dayTick = 86380
        body.nutrition = core.Nutrition(
            carbohydrate=400,
            protein=100,
            fat=50,
            vitaminD=20,
            hydrogenoxide=2000,
            fiber=40,
        )
        body.urination = 0
        body.largeIntestine.push(
            core.StoolToken({"mess": 450, "vol": 0, "bristolStoolScale": 100})
        )
        world.tick(2)
        self.assertEqual(
            [(event.kind, event.tick) for event in body.timeline.events[:5]],
            [
                ("toilet", 86381),
                ("day", 86400),
                ("defecate", 86441),
                ("flush", 93761),
                ("toilet", 93791),
            ],
        )
        self.assertEqual(body.timeline.events[1].timestamp, "第2天 00:00:00")
        self.assertEqual(
            sum(1 for event in body.timeline.events if event.kind == "day"), 1
        )
        self.assertEqual(world.elapsed, 93791)
        self.assertEqual(body.day, 1)
        self.assertEqual(body.dayTick, 7391)
        need = world.settings.oneDayNutrition
        for field, before in (
            ("carbohydrate", 400),
            ("protein", 100),
            ("fat", 50),
            ("vitaminD", 20),
            ("hydrogenoxide", 2000),
            ("fiber", 40),
        ):
            self.assertEqual(getattr(body.nutrition, field), max(0, before - getattr(need, field)))

    def test_large_intestine_trim_merges_and_splits_solids_by_bristol_grade(self) -> None:
        self.assertEqual(core.Body.get_stool_token_split_mess(100), 1000)
        self.assertAlmostEqual(core.Body.get_stool_token_split_mess(700), 20, places=9)

        firm_world = new_world()
        firm_body = new_body(firm_world)
        firm_body.DefualtTrimTime = 1
        firm_body.urination = 0
        for _ in range(4):
            firm_body.largeIntestine.push(
                core.StoolToken({"mess": 200, "vol": 0, "bristolStoolScale": 100})
            )
        firm_world.tick(1)
        firm_tokens = firm_body.largeIntestine.to_array()
        self.assertEqual(len(firm_tokens), 1)
        self.assertEqual(firm_tokens[0].mess, 800)
        self.assertEqual(firm_tokens[0].bristolStoolScale, 100)

        loose_world = new_world()
        loose_body = new_body(loose_world)
        loose_body.DefualtTrimTime = 1
        loose_body.urination = 0
        for _ in range(2):
            loose_body.largeIntestine.push(
                core.StoolToken({"mess": 30, "vol": 0, "bristolStoolScale": 700})
            )
        loose_world.tick(1)
        loose_tokens = loose_body.largeIntestine.to_array()
        self.assertEqual(len(loose_tokens), 3)
        self.assertTrue(all(abs(token.mess - 20) < 1e-9 for token in loose_tokens))
        self.assertTrue(all(token.bristolStoolScale == 700 for token in loose_tokens))
        self.assertAlmostEqual(
            sum(token.mess for token in loose_tokens), 60, places=9
        )

    def test_large_intestine_trimming_preserves_mass(self) -> None:
        world = new_world()
        body = new_body(world)
        body.DefualtTrimTime = 1
        body.urination = 0
        body.largeIntestine.push(
            core.StoolToken({"mess": 200, "vol": 0, "bristolStoolScale": 570})
        )
        world.tick(1)
        tokens = body.largeIntestine.to_array()
        self.assertAlmostEqual(sum(token.mess for token in tokens), 200, places=9)
        self.assertGreaterEqual(len(tokens), 3)

    def test_saturation_decay_and_intestine_defense_recovery_match_calibrations(self) -> None:
        world = new_world()
        body = new_body(world)
        body.saturation = 80
        for _ in range(14400):
            body._decay_saturation()
        self.assertLess(abs(body.saturation - 18), 0.1)

        body.IntestineDefense = 2
        body.lastDefenseChangeTick = 0
        body.day = 80
        body.dayTick = 0
        body._recover_intestine_defense()
        self.assertEqual(body.IntestineDefense, 0)


class TimelineNarrationTest(unittest.TestCase):
    def test_timeline_drops_oldest_events_beyond_its_cap(self) -> None:
        timeline = core.Timeline(3)
        for i in range(1, 6):
            timeline.record(i, i, "text", f"event-{i}")
        self.assertEqual(len(timeline), 3)
        self.assertEqual(timeline.dropped, 2)
        self.assertEqual(timeline.at(0).id, 3)
        self.assertEqual([event.id for event in timeline.recent(limit=2)], [4, 5])
        self.assertEqual([event.id for event in timeline.recent(offset=1, limit=1)], [4])

    def test_lazy_narration_builds_prompts_on_request_and_gathers_toilet_visit(self) -> None:
        world = new_world()
        body = new_body(world)
        body.urination = 100
        body.urinate()
        first = body.timeline.events[-1]
        self.assertEqual(first.kind, "urinate")
        self.assertIsNone(first.llmPrompt)
        self.assertEqual(len(world.take_narration_requests()), 0)

        body.description = "测试人设"
        self.assertTrue(world.request_narration_for_event(body.id, first.id).ok)
        self.assertTrue(first.llm_pending)
        self.assertIn("排尿", first.llmPrompt or "")
        requests = world.take_narration_requests()
        request = requests[0]
        self.assertEqual(request.kind, "urinate")
        self.assertIn("N", request.system)
        self.assertIn("测试人设", request.system)
        self.assertFalse(world.request_narration_for_event(body.id, first.id).ok)
        self.assertTrue(world.complete_narration(body.id, first.id, "这段是叙事。"))
        self.assertEqual(first.llmText, "这段是叙事。")
        self.assertFalse(first.llm_pending)

        world.settings.narrationSystemPrompt = "SYSTEM {{name}} / {{description}}"
        body.description = "新描述"
        self.assertTrue(world.request_narration_for_event(body.id, first.id).ok)
        again = world.take_narration_requests()[0]
        self.assertEqual(again.system, "SYSTEM N / 新描述")
        self.assertIn("排尿", again.prompt)

        generic = body.record_event("eat", "开始吃白米饭", {"phase": "start"})
        self.assertTrue(world.request_narration_for_event(body.id, generic.id).ok)
        generic_request = world.take_narration_requests()[0]
        self.assertIn("开始吃白米饭", generic_request.prompt)
        self.assertTrue(world.complete_narration(body.id, generic.id, "好吃。"))

        body.autoGotoToilet = True
        body.UrinaryBladderReflact = 100
        body.IncontinenceUrinary = 5000
        body.urination = 150
        world.tick(2)
        toilet_events = [
            event
            for event in body.timeline.events
            if event.kind == "toilet"
            and (event.data.get("phase") == "enter" or event.data.get("phase") == "leave")
        ]
        enter = next(event for event in toilet_events if event.data.get("phase") == "enter")
        leave = next(event for event in toilet_events if event.data.get("phase") == "leave")
        visit_urinations = [
            event
            for event in body.timeline.events
            if event.kind == "urinate" and enter.tick <= event.tick <= leave.tick
        ]
        self.assertGreaterEqual(len(visit_urinations), 1)
        self.assertTrue(world.request_narration_for_event(body.id, leave.id).ok)
        leave_request = world.take_narration_requests()[0]
        self.assertIn("前往厕所", leave_request.prompt)
        self.assertIn("排尿", leave_request.prompt)
        self.assertIn("离开厕所", leave_request.prompt)

    def test_narration_prompts_strip_legacy_auto_wording_from_existing_events(self) -> None:
        world = new_world()
        body = new_body(world)
        old_auto_eat = body.record_event(
            "autoEat",
            "自动选择「白米饭」（饥饿，目标饱腹 ≥30）",
            {"name": "白米饭", "reason": "hunger"},
        )
        self.assertTrue(world.request_narration_for_event(body.id, old_auto_eat.id).ok)
        auto_request = world.take_narration_requests()[0]
        self.assertIn("类型：选食", auto_request.prompt)
        self.assertIn("事件：选择「白米饭」", auto_request.prompt)
        self.assertNotIn("自动", auto_request.prompt)

        old_flush = body.record_event(
            "flush",
            "自动冲水：冲走尿液 100.0mL；健康值 90.0 → 90.0（未消耗）",
            {"auto": True},
        )
        self.assertTrue(world.request_narration_for_event(body.id, old_flush.id).ok)
        flush_request = world.take_narration_requests()[0]
        self.assertIn("事件：冲水：冲走尿液", flush_request.prompt)
        self.assertNotIn("自动", flush_request.prompt)

        body.record_event("toilet", "前往厕所（排尿反射）", {"phase": "enter"})
        body.record_event(
            "flush", "自动冲水失败：厕所停水中", {"auto": True, "failed": True}
        )
        leave = body.record_event("toilet", "离开厕所", {"phase": "leave"})
        self.assertTrue(world.request_narration_for_event(body.id, leave.id).ok)
        visit_request = world.take_narration_requests()[0]
        self.assertIn("冲水失败：厕所停水中", visit_request.prompt)
        self.assertNotIn("自动", visit_request.prompt)


class SnapshotTest(unittest.TestCase):
    def test_world_snapshots_restore_deterministically_and_continue_identically(self) -> None:
        world = core.World(seed=12345)
        body = new_body(world)
        body.add_consumables_to_dining_table(core.create_preset("红薯", 2, world.settings))
        body.add_consumables_to_dining_table(core.create_preset("白开水", 1, world.settings))
        world.tick(3000)

        snapshot = world.to_json()
        restored = core.World.from_json(json.loads(json.dumps(snapshot)))
        self.assertEqual(restored.to_json(), snapshot)

        world.tick(1000)
        restored.tick(1000)
        self.assertEqual(restored.to_json(), world.to_json())

    def test_invalid_snapshots_and_missing_fields_are_handled(self) -> None:
        with self.assertRaises(ValueError):
            core.World.from_json(None)
        with self.assertRaises(ValueError):
            core.World.from_json({"version": 2})
        minimal = core.World.from_json({"version": 1})
        self.assertEqual(len(minimal.bodies), 1)
        self.assertEqual(minimal.get_body().name, core.DEFAULT_NAME)
        self.assertEqual(minimal.nextEventId, 1)


class SettingsTest(unittest.TestCase):
    def test_settings_schema_reads_and_patches_live_values_with_validation(self) -> None:
        world = new_world()
        body = new_body(world)
        values = core.get_settings_values(world, body.id)
        self.assertEqual(values["world.tps"], 20)
        self.assertEqual(values["body.UrinaryBladderReflact"], 500)
        self.assertEqual(values["toilet.MaxStockStool"], 4000)
        self.assertEqual(values["toilet.locked"], False)

        ok = core.apply_settings_patch(
            world,
            body.id,
            {
                "world.tps": 30,
                "world.Duplication": 2.5,
                "body.DefecationReflact": 250,
                "toilet.CanFlush": False,
                "toilet.locked": True,
            },
        )
        self.assertTrue(ok.ok)
        self.assertEqual(world.settings.tps, 30)
        self.assertEqual(world.settings.Duplication, 2.5)
        self.assertEqual(body.DefecationReflact, 250)
        assert body.toilet is not None
        self.assertEqual(body.toilet.CanFlush, False)
        self.assertEqual(body.toilet.locked, True)

        bad = core.apply_settings_patch(
            world,
            body.id,
            {
                "world.tps": 0,
                "body.name": "",
                "no.such.field": 1,
            },
        )
        self.assertFalse(bad.ok)
        self.assertEqual(len(bad.errors), 3)
        self.assertEqual(world.settings.tps, 30)
        self.assertEqual(body.name, "N")

        unlock = core.apply_settings_patch(world, body.id, {"toilet.locked": False})
        self.assertTrue(unlock.ok)
        self.assertFalse(body.toilet.locked)

    def test_settings_patch_rejects_non_object_and_applies_nothing_on_error(self) -> None:
        world = new_world()
        body = new_body(world)
        result = core.apply_settings_patch(world, body.id, ["x"])  # type: ignore[arg-type]
        self.assertFalse(result.ok)
        self.assertEqual(result.errors[0]["message"], "patch 必须是对象")

        result = core.apply_settings_patch(
            world,
            body.id,
            {"world.tps": 45, "toilet.locked": "yes"},
        )
        self.assertFalse(result.ok)
        self.assertEqual(world.settings.tps, 20)

        for item in core.SETTINGS_GROUPS:
            self.assertIn("fields", item)
        ids = {field["id"] for field in core.all_settings_fields()}
        self.assertIn("world.narrationSystemPrompt", ids)


class SummaryCreativeOpsTest(unittest.TestCase):
    def test_body_summary_exposes_dining_table_and_stomach_queue_details(self) -> None:
        world = new_world()
        body = new_body(world)
        body.add_consumables_to_dining_table(core.create_preset("白米饭", 1, world.settings))
        body.add_consumables_to_dining_table(core.create_preset("鸡蛋", 1, world.settings))
        world.tick(25)

        summary = core.get_body_summary(world, body.id)
        self.assertEqual(len(summary["diningTable"]), 2)
        first = summary["diningTable"][0]
        self.assertEqual(first["displayName"], "白米饭")
        self.assertTrue(first["active"])
        self.assertEqual(first["defaultSlice"], 20)
        self.assertLess(first["slice"], first["defaultSlice"])
        self.assertGreaterEqual(first["nextBiteIn"], 0)
        second = summary["diningTable"][1]
        self.assertEqual(second["displayName"], "鸡蛋")
        self.assertFalse(second["active"])
        self.assertIsNone(second["nextBiteIn"])

        self.assertGreaterEqual(len(summary["stomach"]), 1)
        stomach_item = summary["stomach"][0]
        self.assertEqual(stomach_item["displayName"], "白米饭")
        self.assertTrue(stomach_item["active"])
        self.assertEqual(stomach_item["bite"], 1)
        self.assertGreater(stomach_item["digestProgress"], 0)
        self.assertGreaterEqual(stomach_item["digestRemainingTicks"], 0)

    def test_creative_mode_edits_values_and_queue_contents_with_stale_key_protection(self) -> None:
        world = new_world()
        body = new_body(world)

        result = core.apply_creative(
            world,
            body.id,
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
            },
        )
        self.assertTrue(result.ok)
        self.assertIn("碳水化合物=123.5 g", result.text)
        self.assertIn("水=900.0 mL", result.text)
        self.assertEqual(body.saturation, 33)
        self.assertEqual(body.UrinaryBladderReflact, 750)
        self.assertEqual(body.antiBowelSyndrome, 42)
        self.assertEqual(body.IntestineDefense, 12.5)
        assert body.toilet is not None
        self.assertEqual(body.toilet.health, 88)
        self.assertEqual(body.nutrition.carbohydrate, 123.5)
        self.assertEqual(body.nutrition.protein, 45.6)
        self.assertEqual(body.nutrition.fat, 12.3)
        self.assertEqual(body.nutrition.vitaminD, 7.8)
        self.assertEqual(body.nutrition.hydrogenoxide, 900)
        self.assertEqual(body.nutrition.fiber, 21.2)

        invalid = core.apply_creative(
            world,
            body.id,
            {
                "type": "set",
                "values": {"saturation": -1, "antiBowelSyndrome": 200, "protein": 99},
            },
        )
        self.assertFalse(invalid.ok)
        self.assertEqual(body.saturation, 33)
        self.assertEqual(body.antiBowelSyndrome, 42)
        self.assertEqual(body.nutrition.protein, 45.6)

        self.assertTrue(
            core.apply_creative(
                world,
                body.id,
                {"type": "add", "target": "diningTable", "preset": "白米饭", "count": 2},
            ).ok
        )
        self.assertEqual(len(body.diningTable), 2)
        self.assertTrue(
            core.apply_creative(
                world,
                body.id,
                {"type": "add", "target": "stomach", "preset": "白米饭", "count": 2},
            ).ok
        )
        self.assertEqual(len(body.stomach), 2)
        first_stomach = body.stomach.at(0)
        second_stomach = body.stomach.at(1)
        assert first_stomach is not None and second_stomach is not None
        self.assertEqual(first_stomach.slice, first_stomach.DefaultSlice - 1)
        self.assertEqual(second_stomach.slice, second_stomach.DefaultSlice - 2)

        self.assertTrue(
            core.apply_creative(
                world,
                body.id,
                {
                    "type": "addToken",
                    "kind": "solid",
                    "mass": 120,
                    "bristol": 4.2,
                    "fluidP": 65,
                    "skatole": 3,
                },
            ).ok
        )
        self.assertTrue(
            core.apply_creative(
                world,
                body.id,
                {"type": "addToken", "kind": "gas", "volume": 300, "skatole": 5},
            ).ok
        )
        summary = core.get_body_summary(world, body.id)
        self.assertEqual(len(summary["largeIntestine"]), 2)
        self.assertTrue(any(token["isGas"] for token in summary["largeIntestine"]))
        self.assertTrue(all(isinstance(item["key"], str) and item["key"] for item in summary["diningTable"]))

        wrong_key = core.apply_creative(
            world,
            body.id,
            {"type": "remove", "target": "largeIntestine", "index": 0, "expected": "not-the-key"},
        )
        self.assertFalse(wrong_key.ok)
        self.assertEqual(len(body.largeIntestine), 2)

        summary = core.get_body_summary(world, body.id)
        self.assertTrue(
            core.apply_creative(
                world,
                body.id,
                {
                    "type": "remove",
                    "target": "largeIntestine",
                    "index": 0,
                    "expected": summary["largeIntestine"][0]["key"],
                },
            ).ok
        )
        self.assertEqual(len(body.largeIntestine), 1)

        summary = core.get_body_summary(world, body.id)
        self.assertTrue(
            core.apply_creative(
                world,
                body.id,
                {
                    "type": "remove",
                    "target": "diningTable",
                    "index": 1,
                    "expected": summary["diningTable"][1]["key"],
                },
            ).ok
        )
        self.assertEqual(len(body.diningTable), 1)

        self.assertTrue(
            core.apply_creative(world, body.id, {"type": "clear", "target": "stomach"}).ok
        )
        self.assertEqual(len(body.stomach), 0)
        self.assertTrue(
            core.apply_creative(world, body.id, {"type": "clear", "target": "largeIntestine"}).ok
        )
        self.assertEqual(len(body.largeIntestine), 0)

        via_operation = core.run_operation(
            world, body.id, "creative", {"creative": {"type": "set", "values": {"saturation": 44}}}
        )
        self.assertTrue(via_operation.ok)
        self.assertEqual(body.saturation, 44)
        state = core.run_operation(world, body.id, "creative")
        self.assertTrue(state.ok)
        self.assertIn("创造模式", state.text)
        self.assertIn("营养素：碳水化合物 123.5g", state.text)

    def test_operations_eat_preview_append_flush_and_registry_are_coordinated(self) -> None:
        world = new_world()
        body = new_body(world)
        eat = core.run_operation(world, body.id, "eat", {"preset": "白米饭", "count": 2})
        self.assertTrue(eat.ok)
        self.assertEqual(len(body.diningTable), 2)
        preview = core.run_operation(world, body.id, "preview_stool", {"preset": "白米饭"})
        self.assertTrue(preview.ok)
        self.assertIn("StoolToken", preview.text)
        self.assertIsInstance(preview.data, dict)

        assert body.toilet is not None
        body.toilet.add_to_stock(
            core.StoolToken({"mess": 500, "vol": 0, "bristolStoolScale": 570})
        )
        flush = core.run_operation(world, body.id, "flush")
        self.assertTrue(flush.ok)
        self.assertIn("冲厕所完成", flush.text)
        self.assertEqual(len(body.toilet.stock), 0)

        world.registry.register(core.create_preset("鸡蛋", 1, world.settings)[0])
        append = core.run_operation(world, body.id, "append_registry")
        self.assertTrue(append.ok)
        self.assertEqual(len(body.diningTable), 3)
        unknown = core.run_operation(world, body.id, "preview_stool", {"preset": "不存在"})
        self.assertFalse(unknown.ok)

    def test_operation_dispatch_reports_failures_as_results(self) -> None:
        world = new_world()
        body = new_body(world)
        missing = core.run_operation(world, "nope", "status")
        self.assertFalse(missing.ok)
        self.assertEqual(missing.text, "操作失败：身体不存在：nope")
        unknown = core.run_operation(world, body.id, "nope")
        self.assertFalse(unknown.ok)
        self.assertIn("未知操作：nope", unknown.text)
        self.assertIn("creative", unknown.text)
        missing_name = core.run_operation(world, body.id, "eat")
        self.assertFalse(missing_name.ok)
        self.assertEqual(missing_name.text, "缺少预设名（preset）。")
        bad_count = core.run_operation(world, body.id, "eat", {"preset": "白米饭", "count": 0})
        self.assertFalse(bad_count.ok)
        self.assertIn("操作失败", bad_count.text)
        bad_preset = core.run_operation(world, body.id, "eat", {"preset": "不存在"})
        self.assertFalse(bad_preset.ok)
        self.assertIn("未知预设", bad_preset.text)

    def test_epreset_list_and_preset_summaries_cover_all_presets(self) -> None:
        world = new_world()
        summaries = core.get_preset_summaries(world)
        self.assertEqual(len(summaries), len(core.PRESET_FACTORIES))
        self.assertEqual(len(summaries), 27)
        names = [summary["name"] for summary in summaries]
        self.assertEqual(names, core.preset_names())
        self.assertIn("白米饭", names)
        self.assertIn("开塞露", names)
        text = core.run_operation(world, "default", "presets").text
        self.assertIn("预设消耗物（27 种", text)
        for name in names:
            self.assertIn(name, text)


class CatalogAndAutoEatTest(unittest.TestCase):
    def test_custom_consumables_support_crud_eating_switches_and_snapshots(self) -> None:
        world = new_world()
        body = new_body(world)
        initial = core.get_preset_summaries(world)
        self.assertEqual(len(initial), 27)
        self.assertTrue(next(p for p in initial if p["name"] == "白米饭")["autoSelect"])
        self.assertFalse(next(p for p in initial if p["name"] == "开塞露")["autoSelect"])
        self.assertFalse(next(p for p in initial if p["name"] == "轰炸大炸鸡")["autoSelect"])

        custom = {
            "displayName": "测试饭团",
            "nutrition": {
                "carbohydrate": 20, "protein": 5, "fat": 3,
                "vitaminD": 0, "hydrogenoxide": 80, "fiber": 2,
            },
            "defaultSlice": 4, "takeInterval": 5, "digestElapse": 7,
            "bristol": 4.5, "gasPoss": 12, "gasVol": 130,
            "urineRatio": 0.3, "autoSelect": True,
        }
        result = core.run_operation(world, body.id, "save_custom_consumable", {"custom": custom})
        self.assertTrue(result.ok)
        summaries = core.get_preset_summaries(world)
        added = next(p for p in summaries if p["name"] == "测试饭团")
        self.assertEqual(added["source"], "custom")
        self.assertTrue(added["autoSelect"])
        # A legacy bristol input is ignored; Bristol is derived from nutrition.
        self.assertEqual(added["bristolStoolScale"], 444)
        self.assertEqual(added["slice"], 4)
        self.assertEqual(added["takeInterval"], 5)
        self.assertEqual(added["digestElapse"], 7)
        self.assertIn("糖类:20g", added["nutritionText"])
        self.assertAlmostEqual(added["solidMass"], 9.89, places=9)

        self.assertTrue(core.run_operation(world, body.id, "eat", {"preset": "测试饭团", "count": 1}).ok)
        self.assertEqual(body.diningTable.back().displayName, "测试饭团")
        self.assertTrue(core.run_operation(world, body.id, "preview_stool", {"preset": "测试饭团"}).ok)
        self.assertTrue(
            core.run_operation(
                world, body.id, "creative",
                {"creative": {"type": "add", "target": "stomach", "preset": "测试饭团", "count": 1}},
            ).ok
        )
        self.assertEqual(body.stomach.back().displayName, "测试饭团")

        self.assertTrue(core.run_operation(world, body.id, "set_auto_select", {"name": "测试饭团", "enabled": False}).ok)
        self.assertTrue(core.run_operation(world, body.id, "set_auto_select", {"name": "白米饭", "enabled": False}).ok)
        self.assertFalse(core.run_operation(world, body.id, "set_auto_select", {"name": "不存在", "enabled": True}).ok)
        summaries = core.get_preset_summaries(world)
        self.assertFalse(next(p for p in summaries if p["name"] == "测试饭团")["autoSelect"])
        self.assertFalse(next(p for p in summaries if p["name"] == "白米饭")["autoSelect"])

        snapshot = json.loads(json.dumps(world.to_json()))
        restored = core.World.from_json(snapshot)
        self.assertEqual(restored.to_json(), world.to_json())
        restored_summaries = core.get_preset_summaries(restored)
        self.assertFalse(next(p for p in restored_summaries if p["name"] == "测试饭团")["autoSelect"])
        self.assertFalse(next(p for p in restored_summaries if p["name"] == "白米饭")["autoSelect"])

        self.assertFalse(
            core.run_operation(
                world, body.id, "save_custom_consumable",
                {"custom": {**custom, "displayName": "白米饭"}},
            ).ok
        )
        self.assertFalse(
            core.run_operation(
                world, body.id, "save_custom_consumable",
                {"custom": {**custom, "displayName": "测试饭团"}},
            ).ok
        )
        self.assertTrue(
            core.run_operation(
                world, body.id, "save_custom_consumable",
                {"custom": {**custom, "displayName": "升级饭团", "originalName": "测试饭团", "autoSelect": True}},
            ).ok
        )
        summaries = core.get_preset_summaries(world)
        self.assertFalse(any(p["name"] == "测试饭团" for p in summaries))
        self.assertTrue(next(p for p in summaries if p["name"] == "升级饭团")["autoSelect"])
        self.assertTrue(core.run_operation(world, body.id, "delete_custom_consumable", {"name": "升级饭团"}).ok)
        self.assertFalse(any(p["name"] == "升级饭团" for p in core.get_preset_summaries(world)))
        self.assertFalse(core.run_operation(world, body.id, "delete_custom_consumable", {"name": "升级饭团"}).ok)

    def test_auto_select_follows_hunger_and_meal_targets_and_only_uses_enabled_foods(self) -> None:
        world = new_world(7)
        body = new_body(world)
        world.autoSelectPresets.clear()
        add = core.run_operation(
            world, body.id, "save_custom_consumable",
            {
                "custom": {
                    "displayName": "小饼干",
                    "nutrition": {
                "carbohydrate": 100, "protein": 0, "fat": 0,
                        "vitaminD": 0, "hydrogenoxide": 0, "fiber": 0,
                    },
                    "defaultSlice": 1, "takeInterval": 1, "digestElapse": 100,
                    "bristol": 4, "gasPoss": 0, "gasVol": 0,
                    "urineRatio": 0, "autoSelect": True,
                }
            },
        )
        self.assertTrue(add.ok)

        body.saturation = 19
        world.tick(1)
        self.assertEqual(body.autoEatTarget, 30)
        restored = core.World.from_json(json.loads(json.dumps(world.to_json())))
        self.assertEqual(restored.bodies["default"].autoEatTarget, 30)
        self.assertGreaterEqual(body.saturation, 30)
        self.assertTrue(
            any(
                event.kind == "autoEat" and event.data.get("reason") == "hunger"
                and event.data.get("target") == 30
                for event in body.timeline.events
            )
        )
        world.tick(1)
        self.assertIsNone(body.autoEatTarget)

        body.saturation = 29
        body.diningTable.clear()
        world.tick(1)
        self.assertIsNone(body.autoEatTarget)
        self.assertEqual(len(body.diningTable), 0)

        body.saturation = 25
        body.day = 0
        body.dayTick = core.MEAL_TICKS[1] - 1
        body.diningTable.clear()
        world.tick(1)
        self.assertEqual(body.autoEatTarget, 90)
        self.assertTrue(
            any(
                event.kind == "autoEat" and event.data.get("reason") == "meal"
                and event.data.get("target") == 90
                for event in body.timeline.events
            )
        )
        for _ in range(12):
            if body.autoEatTarget is None:
                break
            world.tick(1)
        self.assertIsNone(body.autoEatTarget)
        self.assertGreaterEqual(body.saturation, 90)

        body.saturation = 10
        world.autoSelectPresets.clear()
        world.customConsumables[0].autoSelect = False
        body.diningTable.clear()
        world.tick(1)
        self.assertEqual(body.autoEatTarget, 30)
        self.assertEqual(len(body.diningTable), 0)
        world.customConsumables[0].autoSelect = True
        world.tick(1)
        self.assertTrue(
            any(
                event.kind == "autoEat" and event.data.get("name") == "小饼干"
                for event in body.timeline.events
            )
        )
        report = core.build_role_state_report(world, body.id)
        self.assertIn("角色：N", report)
        self.assertIn("进餐", report)
        self.assertNotIn("自动", report)

        auto_eat_count = sum(1 for event in body.timeline.events if event.kind == "autoEat")
        body.saturation = 10
        body.diningTable.clear()
        world.settings.autoEatEnabled = False
        world.tick(1)
        self.assertIsNone(body.autoEatTarget)
        self.assertEqual(len(body.diningTable), 0)
        self.assertEqual(
            sum(1 for event in body.timeline.events if event.kind == "autoEat"),
            auto_eat_count,
        )
        self.assertIn("总开关关闭", core.build_role_state_report(world, body.id))
        world.settings.autoEatEnabled = True
        world.tick(1)
        self.assertEqual(body.autoEatTarget, 30)
        self.assertGreater(
            sum(1 for event in body.timeline.events if event.kind == "autoEat"),
            auto_eat_count,
        )

    def test_scheduled_hydration_serves_four_randomly_timed_white_water_portions_per_day(self) -> None:
        world = new_world(1)
        body = new_body(world)
        body.saturation = 100
        body.HungerFactor = 0
        body.UrinaryBladderReflact = 1_000_000_000
        body.IncontinenceUrinary = 1_000_000_000
        self.assertIn("白开水", world.autoSelectPresets)
        world.tick(core.AUTO_DRINK_END_TICK)
        events = [
            event for event in body.timeline.events
            if event.kind == "autoEat" and event.data.get("reason") == "hydration"
        ]
        self.assertEqual(len(events), core.AUTO_DRINK_SLOTS)
        self.assertEqual([event.data["slot"] for event in events], [0, 1, 2, 3])
        for slot, event in enumerate(events):
            start = core.AUTO_DRINK_START_TICK + slot * core.AUTO_DRINK_INTERVAL_TICKS
            self.assertGreaterEqual(event.tick, start)
            self.assertLess(event.tick, start + core.AUTO_DRINK_INTERVAL_TICKS)
            self.assertEqual(event.data["scheduledTick"], event.tick)
            self.assertEqual(event.data["name"], "白开水")
            self.assertEqual(event.data["source"], "builtin")
            self.assertEqual(event.text, "选择「白开水」")
        self.assertEqual(body.waterPlan, [-1, -1, -1, -1])
        self.assertAlmostEqual(body.nutrition.hydrogenoxide, 2000, places=9)

    def test_scheduled_hydration_respects_both_switches_and_persists_its_random_plan(self) -> None:
        world = new_world(1)
        body = new_body(world)
        body.saturation = 100
        body.HungerFactor = 0
        body.UrinaryBladderReflact = 1_000_000_000
        body.IncontinenceUrinary = 1_000_000_000
        world.elapsed = core.AUTO_DRINK_START_TICK - 1
        body.dayTick = core.AUTO_DRINK_START_TICK - 1
        world.tick(1)
        target = body.waterPlan[0]
        self.assertEqual(body.waterPlanDay, 0)
        self.assertIsInstance(target, int)
        self.assertGreaterEqual(target, core.AUTO_DRINK_START_TICK)
        self.assertLess(target, core.AUTO_DRINK_START_TICK + core.AUTO_DRINK_INTERVAL_TICKS)
        restored = core.World.from_json(json.loads(json.dumps(world.to_json())))
        restored_body = restored.get_body("default")
        self.assertEqual(restored_body.waterPlanDay, body.waterPlanDay)
        self.assertEqual(restored_body.waterPlan, body.waterPlan)

        world.settings.autoEatEnabled = False
        world.tick(target - body.dayTick + 1)
        self.assertEqual(
            sum(1 for event in body.timeline.events if event.kind == "autoEat"), 0
        )
        self.assertEqual(body.waterPlan[0], -1)
        world.settings.autoEatEnabled = True
        world.tick(1)
        self.assertEqual(
            sum(1 for event in body.timeline.events if event.kind == "autoEat"), 0
        )

        next_window = core.AUTO_DRINK_START_TICK + core.AUTO_DRINK_INTERVAL_TICKS
        world.elapsed = next_window - 1
        body.dayTick = next_window - 1
        world.autoSelectPresets.pop("白开水", None)
        world.tick(1)
        self.assertIsNone(body.waterPlan[1])
        self.assertEqual(
            sum(1 for event in body.timeline.events if event.kind == "autoEat"), 0
        )
        world.autoSelectPresets["白开水"] = None
        world.tick(core.AUTO_DRINK_INTERVAL_TICKS - 1)
        hydration = [
            event for event in body.timeline.events
            if event.kind == "autoEat" and event.data.get("reason") == "hydration"
        ]
        self.assertEqual(len(hydration), 1)
        self.assertEqual(hydration[0].data["slot"], 1)
        self.assertGreaterEqual(hydration[0].tick, next_window)
        self.assertLess(
            hydration[0].tick, next_window + core.AUTO_DRINK_INTERVAL_TICKS
        )
        self.assertEqual(body.waterPlan[1], -1)

    def test_gas_in_the_toilet_is_not_counted_toward_capacity_or_stored_content_count(self) -> None:
        toilet = core.Toilet()
        toilet.MaxStockStool = 1000
        toilet.add_to_stock(core.StoolToken({"isGas": True, "vol": 5000, "skatole": 10}))
        self.assertEqual(len(toilet.overflow), 0)
        self.assertEqual(toilet.stored_item_count(), 0)
        toilet.add_to_stock(
            core.StoolToken({"mess": 1000, "vol": 0, "bristolStoolScale": 570})
        )
        self.assertEqual(len(toilet.overflow), 0)
        self.assertEqual(toilet.stored_item_count(), 1)
        toilet.add_to_stock(core.StoolToken({"mess": 1, "vol": 0, "bristolStoolScale": 570}))
        self.assertEqual(len(toilet.overflow), 1)
        self.assertEqual(toilet.stored_item_count(), 1)
        self.assertGreater(toilet.odor_load(), 0)
        flushed = toilet.flush()
        self.assertIsNotNone(flushed)
        assert flushed is not None
        self.assertEqual(flushed.gasVolume, 5000)
        self.assertEqual(flushed.solidMass, 1000)

        world = new_world()
        body = new_body(world)
        assert body.toilet is not None
        body.toilet.add_to_stock(core.StoolToken({"isGas": True, "vol": 5000, "skatole": 10}))
        body.toilet.add_to_stock(
            core.StoolToken({"mess": 100, "vol": 0, "bristolStoolScale": 570})
        )
        summary = core.get_body_summary(world, body.id)
        self.assertEqual(summary["toilet"]["stockCount"], 1)
        self.assertEqual(summary["toilet"]["gasCount"], 1)
        self.assertEqual(summary["toilet"]["gasVolume"], 5000)

    def test_auto_flush_clears_the_toilet_after_leaving_and_reports_blocked_attempts(self) -> None:
        world = new_world()
        body = new_body(world)
        self.assertTrue(body.autoFlushToilet)
        body.urination = 150
        body.UrinaryBladderReflact = 100
        world.tick(1)
        self.assertTrue(body.inToilet)
        world.tick(1)
        self.assertFalse(body.inToilet)
        assert body.toilet is not None
        self.assertEqual(len(body.toilet.stock), 0)
        first_auto_flush = next(
            (
                event
                for event in body.timeline.events
                if event.kind == "flush"
                and event.data.get("auto") is True
                and event.data.get("failed") is not True
            ),
            None,
        )
        self.assertIsNotNone(first_auto_flush)
        assert first_auto_flush is not None
        self.assertTrue(first_auto_flush.text.startswith("冲水："))

        before_disabled = sum(
            1 for event in body.timeline.events if event.kind == "flush"
        )
        body.autoFlushToilet = False
        body.urination = 150
        world.tick(2)
        self.assertFalse(body.inToilet)
        self.assertEqual(len(body.toilet.stock), 1)
        self.assertEqual(
            sum(1 for event in body.timeline.events if event.kind == "flush"),
            before_disabled,
        )

        body.autoFlushToilet = True
        body.toilet.CanFlush = False
        body.urination = 150
        world.tick(2)
        self.assertFalse(body.inToilet)
        self.assertEqual(len(body.toilet.stock), 2)
        failed = [
            event
            for event in body.timeline.events
            if event.kind == "flush"
            and event.data.get("auto") is True
            and event.data.get("failed") is True
        ]
        self.assertEqual(len(failed), 1)
        self.assertEqual(failed[0].data.get("reason"), "noWater")
        self.assertTrue(failed[0].text.startswith("冲水失败："))


class CompatAliasTest(unittest.TestCase):
    def test_typescript_style_aliases_still_work(self) -> None:
        world = core.World(seed=1)
        body = world.ensureBody()
        body.addConsumablesToDiningTable(core.createPreset("白米饭", 1, world.settings))
        world.tick(20)
        self.assertEqual(world.toJSON(), world.to_json())
        self.assertEqual(body.toJSON(), body.to_json())
        snapshot = copy.deepcopy(world.toJSON())
        restored = core.World.fromJSON(snapshot)
        self.assertEqual(restored.toJSON(), snapshot)
        full = core.runOperation(world, body.id, "status")
        self.assertTrue(full.ok)
        summary = core.getBodySummary(world, body.id)
        self.assertEqual(summary["name"], core.DEFAULT_NAME)
        creative = core.applyCreative(world, body.id, {"type": "set", "values": {"saturation": 50}})
        self.assertTrue(creative.ok)
        self.assertEqual(body.saturation, 50)
        self.assertIn("创造模式", core.ECreativeStatus(world, body.id))


if __name__ == "__main__":
    unittest.main()
