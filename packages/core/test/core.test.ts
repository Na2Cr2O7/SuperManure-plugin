import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  Body,
  AUTO_DRINK_END_TICK,
  AUTO_DRINK_INTERVAL_TICKS,
  AUTO_DRINK_SLOTS,
  AUTO_DRINK_START_TICK,
  Consumable,
  DEFAULT_DESCRIPTION,
  DEFAULT_NAME,
  DEFAULT_NARRATION_SYSTEM_PROMPT,
  EAgentstatus,
  LEGACY_NARRATION_SYSTEM_PROMPT,
  MEAL_TICKS,
  Nutrition,
  StoolToken,
  Timeline,
  Toilet,
  World,
  applyCreative,
  applySettingsPatch,
  bristolStoolGrade,
  bristolStoolScaleFromWaterPercent,
  bristolWaterPercent,
  buildRoleStateReport,
  consumableFromJSON,
  createPreset,
  describeBristolStoolScale,
  estimateDefecationTicks,
  estimateBristolStoolScale,
  formatDuration,
  formatElapsed,
  getBodySummary,
  getPresetSummaries,
  getSettingsValues,
  runOperation,
  upgradeLegacyDefaults,
} from '../src/index.js';

function newWorld(seed = 1): World {
  return new World({ seed });
}

function newBody(world: World): Body {
  return world.ensureBody('default', 'N', '');
}

test('New worlds start with the bundled persona and untouched legacy defaults upgrade', () => {
  const fresh = new World();
  const freshBody = fresh.ensureBody();
  assert.equal(freshBody.name, DEFAULT_NAME);
  assert.equal(freshBody.description, DEFAULT_DESCRIPTION);
  assert.ok(DEFAULT_DESCRIPTION.includes('【外貌特征】'));
  assert.ok(DEFAULT_DESCRIPTION.includes('【性格与行为模式】'));
  assert.ok(DEFAULT_NARRATION_SYSTEM_PROMPT.includes('不应当随意给出数值'));

  const legacy = new World();
  const legacyBody = legacy.ensureBody('default', 'N', '');
  legacyBody.recordEvent('text', '旧时间线事件');
  legacy.settings.narrationSystemPrompt = LEGACY_NARRATION_SYSTEM_PROMPT;
  const restored = World.fromJSON(JSON.parse(JSON.stringify(legacy.toJSON())));
  assert.equal(upgradeLegacyDefaults(restored), true);
  const restoredBody = restored.getBody('default');
  assert.equal(restoredBody.name, DEFAULT_NAME);
  assert.equal(restoredBody.description, DEFAULT_DESCRIPTION);
  assert.equal(restored.settings.narrationSystemPrompt, DEFAULT_NARRATION_SYSTEM_PROMPT);
  assert.ok(restoredBody.timeline.events.some((event) => event.text === '旧时间线事件'));

  const customized = new World();
  const customBody = customized.ensureBody('default', 'N', '保留我的人设');
  customBody.recordEvent('text', '自定义世界');
  customized.settings.narrationSystemPrompt = '我的叙事提示词';
  const kept = World.fromJSON(JSON.parse(JSON.stringify(customized.toJSON())));
  assert.equal(upgradeLegacyDefaults(kept), false);
  assert.equal(kept.getBody('default').name, 'N');
  assert.equal(kept.getBody('default').description, '保留我的人设');
  assert.equal(kept.settings.narrationSystemPrompt, '我的叙事提示词');
});

test('Custom consumables support CRUD, eating, switches, and snapshots', () => {
  const world = newWorld();
  const body = newBody(world);
  const initial = getPresetSummaries(world);
  assert.equal(initial.length, 27);
  assert.equal(initial.find((preset) => preset.name === '白米饭')?.autoSelect, true);
  assert.equal(initial.find((preset) => preset.name === '开塞露')?.autoSelect, false);
  assert.equal(initial.find((preset) => preset.name === '轰炸大炸鸡')?.autoSelect, false);

  const custom = {
    displayName: '测试饭团',
    nutrition: {
      carbohydrate: 20, protein: 5, fat: 3, vitaminD: 0, hydrogenoxide: 80, fiber: 2,
    },
    defaultSlice: 4,
    takeInterval: 5,
    digestElapse: 7,
    bristol: 4.5,
    gasPoss: 12,
    gasVol: 130,
    urineRatio: 0.3,
    autoSelect: true,
  };
  let result = runOperation(world, body.id, 'save_custom_consumable', { custom });
  assert.equal(result.ok, true);
  let summaries = getPresetSummaries(world);
  let added = summaries.find((preset) => preset.name === '测试饭团');
  assert.equal(added?.source, 'custom');
  assert.equal(added?.autoSelect, true);
  // A legacy bristol input is ignored; Bristol is derived from nutrition.
  assert.equal(added?.bristolStoolScale, 444);
  assert.equal(added?.slice, 4);
  assert.equal(added?.takeInterval, 5);
  assert.equal(added?.digestElapse, 7);
  assert.ok(added?.nutritionText.includes('糖类:20g'));
  assert.equal(added?.solidMass, 9.89);

  result = runOperation(world, body.id, 'eat', { preset: '测试饭团', count: 1 });
  assert.equal(result.ok, true);
  assert.equal(body.diningTable.back()?.displayName, '测试饭团');
  result = runOperation(world, body.id, 'preview_stool', { preset: '测试饭团' });
  assert.equal(result.ok, true);
  result = runOperation(world, body.id, 'creative', {
    creative: { type: 'add', target: 'stomach', preset: '测试饭团', count: 1 },
  });
  assert.equal(result.ok, true);
  assert.equal(body.stomach.back()?.displayName, '测试饭团');

  assert.equal(runOperation(world, body.id, 'set_auto_select', {
    name: '测试饭团', enabled: false,
  }).ok, true);
  assert.equal(runOperation(world, body.id, 'set_auto_select', {
    name: '白米饭', enabled: false,
  }).ok, true);
  assert.equal(runOperation(world, body.id, 'set_auto_select', {
    name: '不存在', enabled: true,
  }).ok, false);
  summaries = getPresetSummaries(world);
  assert.equal(summaries.find((preset) => preset.name === '测试饭团')?.autoSelect, false);
  assert.equal(summaries.find((preset) => preset.name === '白米饭')?.autoSelect, false);

  const snapshot = JSON.parse(JSON.stringify(world.toJSON()));
  const restored = World.fromJSON(snapshot);
  assert.deepEqual(restored.toJSON(), world.toJSON());
  assert.equal(
    getPresetSummaries(restored).find((preset) => preset.name === '测试饭团')?.autoSelect,
    false,
  );
  assert.equal(
    getPresetSummaries(restored).find((preset) => preset.name === '白米饭')?.autoSelect,
    false,
  );

  assert.equal(runOperation(world, body.id, 'save_custom_consumable', {
    custom: { ...custom, displayName: '白米饭' },
  }).ok, false);
  assert.equal(runOperation(world, body.id, 'save_custom_consumable', {
    custom: { ...custom, displayName: '测试饭团' },
  }).ok, false);
  result = runOperation(world, body.id, 'save_custom_consumable', {
    custom: { ...custom, displayName: '升级饭团', originalName: '测试饭团', autoSelect: true },
  });
  assert.equal(result.ok, true);
  summaries = getPresetSummaries(world);
  assert.equal(summaries.some((preset) => preset.name === '测试饭团'), false);
  assert.equal(summaries.find((preset) => preset.name === '升级饭团')?.autoSelect, true);

  result = runOperation(world, body.id, 'delete_custom_consumable', { name: '升级饭团' });
  assert.equal(result.ok, true);
  assert.equal(getPresetSummaries(world).some((preset) => preset.name === '升级饭团'), false);
  assert.equal(runOperation(world, body.id, 'delete_custom_consumable', { name: '升级饭团' }).ok, false);
});

test('Auto-select follows hunger and meal targets and only uses enabled foods', () => {
  const world = newWorld(7);
  const body = newBody(world);
  world.autoSelectPresets.clear();
  const add = runOperation(world, body.id, 'save_custom_consumable', {
    custom: {
      displayName: '小饼干',
      nutrition: {
        carbohydrate: 100, protein: 0, fat: 0, vitaminD: 0, hydrogenoxide: 0, fiber: 0,
      },
      defaultSlice: 1,
      takeInterval: 1,
      digestElapse: 100,
      bristol: 4,
      gasPoss: 0,
      gasVol: 0,
      urineRatio: 0,
      autoSelect: true,
    },
  });
  assert.equal(add.ok, true);

  body.saturation = 19;
  world.tick(1);
  assert.equal(body.autoEatTarget, 30);
  assert.equal(
    World.fromJSON(JSON.parse(JSON.stringify(world.toJSON()))).getBody('default').autoEatTarget,
    30,
  );
  assert.ok(body.saturation >= 30);
  assert.ok(body.timeline.events.some((event) => (
    event.kind === 'autoEat' && event.data.reason === 'hunger' && event.data.target === 30
  )));
  world.tick(1);
  assert.equal(body.autoEatTarget, null);

  body.saturation = 29;
  body.diningTable.clear();
  world.tick(1);
  assert.equal(body.autoEatTarget, null);
  assert.equal(body.diningTable.length, 0);

  body.saturation = 25;
  body.day = 0;
  body.dayTick = MEAL_TICKS[1] - 1;
  body.diningTable.clear();
  world.tick(1);
  assert.equal(body.autoEatTarget, 90);
  assert.ok(body.timeline.events.some((event) => (
    event.kind === 'autoEat' && event.data.reason === 'meal' && event.data.target === 90
  )));
  for (let attempts = 0; attempts < 12 && body.autoEatTarget !== null; attempts += 1) world.tick(1);
  assert.equal(body.autoEatTarget, null);
  assert.ok(body.saturation >= 90);

  body.saturation = 10;
  world.autoSelectPresets.clear();
  world.customConsumables[0]!.autoSelect = false;
  body.diningTable.clear();
  world.tick(1);
  assert.equal(body.autoEatTarget, 30);
  assert.equal(body.diningTable.length, 0);
  world.customConsumables[0]!.autoSelect = true;
  world.tick(1);
  assert.ok(body.timeline.events.some((event) => event.kind === 'autoEat' && event.data.name === '小饼干'));
  assert.ok(buildRoleStateReport(world, body.id).includes('角色：N'));
  const roleReport = buildRoleStateReport(world, body.id);
  assert.ok(roleReport.includes('进餐：'));
  assert.ok(!roleReport.includes('自动'));

  const autoEatCount = body.timeline.events.filter((event) => event.kind === 'autoEat').length;
  body.saturation = 10;
  body.diningTable.clear();
  world.settings.autoEatEnabled = false;
  world.tick(1);
  assert.equal(body.autoEatTarget, null);
  assert.equal(body.diningTable.length, 0);
  assert.equal(
    body.timeline.events.filter((event) => event.kind === 'autoEat').length,
    autoEatCount,
  );
  assert.ok(buildRoleStateReport(world, body.id).includes('总开关关闭'));
  world.settings.autoEatEnabled = true;
  world.tick(1);
  assert.equal(body.autoEatTarget, 30);
  assert.ok(
    body.timeline.events.filter((event) => event.kind === 'autoEat').length > autoEatCount,
  );
});

test('Scheduled hydration serves four randomly timed white-water portions per day', () => {
  const world = newWorld(1);
  const body = newBody(world);
  body.saturation = 100;
  body.HungerFactor = 0;
  body.UrinaryBladderReflact = 1_000_000_000;
  body.IncontinenceUrinary = 1_000_000_000;
  assert.equal(world.autoSelectPresets.has('白开水'), true);
  world.tick(AUTO_DRINK_END_TICK);
  const events = body.timeline.events.filter((event) => (
    event.kind === 'autoEat' && event.data.reason === 'hydration'
  ));
  assert.equal(events.length, AUTO_DRINK_SLOTS);
  assert.deepEqual(events.map((event) => event.data.slot), [0, 1, 2, 3]);
  for (let slot = 0; slot < AUTO_DRINK_SLOTS; slot += 1) {
    const start = AUTO_DRINK_START_TICK + slot * AUTO_DRINK_INTERVAL_TICKS;
    const event = events[slot]!;
    assert.ok(event.tick >= start);
    assert.ok(event.tick < start + AUTO_DRINK_INTERVAL_TICKS);
    assert.equal(event.data.scheduledTick, event.tick);
    assert.equal(event.data.name, '白开水');
    assert.equal(event.data.source, 'builtin');
    assert.equal(event.text, '选择「白开水」');
  }
  assert.deepEqual(body.waterPlan, [-1, -1, -1, -1]);
  assert.ok(Math.abs(body.nutrition.hydrogenoxide - 2000) < 1e-9);
});

test('Scheduled hydration respects both switches and persists its random plan', () => {
  const world = newWorld(1);
  const body = newBody(world);
  body.saturation = 100;
  body.HungerFactor = 0;
  body.UrinaryBladderReflact = 1_000_000_000;
  body.IncontinenceUrinary = 1_000_000_000;
  world.elapsed = AUTO_DRINK_START_TICK - 1;
  body.dayTick = AUTO_DRINK_START_TICK - 1;
  world.tick(1);
  const target = body.waterPlan[0] as number;
  assert.equal(body.waterPlanDay, 0);
  assert.ok(target >= AUTO_DRINK_START_TICK);
  assert.ok(target < AUTO_DRINK_START_TICK + AUTO_DRINK_INTERVAL_TICKS);
  const restored = World.fromJSON(JSON.parse(JSON.stringify(world.toJSON())));
  const restoredBody = restored.getBody('default');
  assert.equal(restoredBody.waterPlanDay, body.waterPlanDay);
  assert.deepEqual(restoredBody.waterPlan, body.waterPlan);

  // Turning the master switch off before the chosen time skips that slot.
  world.settings.autoEatEnabled = false;
  world.tick(target - body.dayTick + 1);
  assert.equal(body.timeline.events.filter((event) => event.kind === 'autoEat').length, 0);
  assert.equal(body.waterPlan[0], -1);
  world.settings.autoEatEnabled = true;
  world.tick(1);
  assert.equal(body.timeline.events.filter((event) => event.kind === 'autoEat').length, 0);

  // White water disabled at the next window start: no plan is drawn.
  const nextWindow = AUTO_DRINK_START_TICK + AUTO_DRINK_INTERVAL_TICKS;
  world.elapsed = nextWindow - 1;
  body.dayTick = nextWindow - 1;
  world.autoSelectPresets.delete('白开水');
  world.tick(1);
  assert.equal(body.waterPlan[1], null);
  assert.equal(body.timeline.events.filter((event) => event.kind === 'autoEat').length, 0);

  // Re-enabled inside that window: one new random time is chosen and served.
  world.autoSelectPresets.add('白开水');
  world.tick(AUTO_DRINK_INTERVAL_TICKS - 1);
  const hydration = body.timeline.events.filter((event) => (
    event.kind === 'autoEat' && event.data.reason === 'hydration'
  ));
  assert.equal(hydration.length, 1);
  assert.equal(hydration[0]!.data.slot, 1);
  assert.ok(hydration[0]!.tick >= nextWindow);
  assert.ok(hydration[0]!.tick < nextWindow + AUTO_DRINK_INTERVAL_TICKS);
  assert.equal(body.waterPlan[1], -1);
});

test('Nutrition factors keep the calibrated prototype values', () => {
  const daily = new Nutrition();
  assert.equal(daily.stoolMessFactor(), 2.9368);
  assert.ok(Math.abs(daily.saturationFactor() - 72.48) < 1e-9);
  const testFood = new Nutrition({
    carbohydrate: 20, protein: 2, fat: 15, vitaminD: 30, hydrogenoxide: 200, fiber: 3,
  });
  assert.equal(testFood.stoolMessFactor(), 0.2826);
  assert.ok(Math.abs(testFood.saturationFactor() - 9.16) < 1e-9);
  const rice = new Nutrition({
    carbohydrate: 56, protein: 5, fat: 0.6, vitaminD: 0, hydrogenoxide: 230, fiber: 0.6,
  });
  const riceFood = new Consumable('白米饭', rice);
  assert.ok(Math.abs(riceFood.saturation - 10.024) < 1e-9);
  const staleFood = consumableFromJSON({ ...riceFood.toJSON(), saturation: 100.24 });
  assert.ok(Math.abs(staleFood.saturation - 10.024) < 1e-9);
});

test('Vitamin D excess uses the configurable 1250μg threshold', () => {
  const world = newWorld();
  const body = newBody(world);
  assert.equal(world.settings.vitaminDExcessThreshold, 1250);
  body.nutrition.vitaminD = 1250;
  assert.equal(body.getVitaminDExcessRatio(), 0);
  body.nutrition.vitaminD = 1875;
  assert.equal(body.getVitaminDExcessRatio(), 0.5);
  body.nutrition.vitaminD = 2500;
  assert.equal(body.getVitaminDExcessRatio(), 1);
  const restored = World.fromJSON(JSON.parse(JSON.stringify(world.toJSON())));
  assert.equal(restored.settings.vitaminDExcessThreshold, 1250);
  assert.equal(restored.getBody('default').getVitaminDExcessRatio(), 1);
  const patch = applySettingsPatch(world, body.id, { 'world.vitaminDExcessThreshold': 625 });
  assert.equal(patch.ok, true);
  assert.equal(body.getVitaminDExcessRatio(), 3);
  assert.equal(createPreset('鱼肝油', 1, world.settings)[0]!.nutrition.vitaminD, 1);
});

test('Bristol classification is computed from nutrition rather than food configuration', () => {
  const base = {
    carbohydrate: 20, protein: 5, fat: 3, vitaminD: 0, hydrogenoxide: 80, fiber: 2,
  };
  assert.equal(estimateBristolStoolScale(base), 444);
  const waterier = { ...base, hydrogenoxide: 280 };
  assert.ok(estimateBristolStoolScale(waterier) > estimateBristolStoolScale(base));
  const fattier = { ...base, protein: 35, fat: 40 };
  assert.ok(estimateBristolStoolScale(fattier) < estimateBristolStoolScale(base));
  const dryFiber = {
    carbohydrate: 0, protein: 0, fat: 0, vitaminD: 0, hydrogenoxide: 0, fiber: 30,
  };
  const supportedFiber = { ...dryFiber, hydrogenoxide: 1500, fat: 20 };
  assert.ok(estimateBristolStoolScale(supportedFiber) > estimateBristolStoolScale(dryFiber));
  assert.equal(bristolWaterPercent(100), 55);
  assert.equal(bristolWaterPercent(400), 75);
  assert.equal(bristolWaterPercent(700), 92);
  assert.equal(bristolStoolScaleFromWaterPercent(55), 100);
  assert.equal(bristolStoolScaleFromWaterPercent(75), 400);
  assert.equal(bristolStoolScaleFromWaterPercent(92), 700);

  const food = new Consumable('营养计算测试', new Nutrition(base));
  assert.equal(food.bristolStoolScale, 444);
  food.nutrition.hydrogenoxide = 280;
  assert.equal(food.bristolStoolScale, estimateBristolStoolScale(waterier));
  const restored = consumableFromJSON({ ...food.toJSON(), bristolStoolScale: 700 });
  assert.equal(restored.bristolStoolScale, food.bristolStoolScale);
});

test('StoolToken ticks, merges by mass, and rejects mixed phases', () => {
  const token = new StoolToken();
  for (let i = 0; i < 1000; i += 1) token.tick();
  assert.ok(Math.abs(token.fluidP - 69.7) < 1e-9);
  assert.ok(token.skatole > 0);

  const left = new StoolToken({
    mess: 100, fluidP: 70, skatole: 10, bristolStoolScale: 400, elapsed: 3,
  });
  const right = new StoolToken({
    mess: 300, fluidP: 50, skatole: 30, bristolStoolScale: 600, elapsed: 5,
  });
  const merged = left.merge(right);
  assert.equal(merged.mess, 400);
  assert.equal(merged.fluidP, 55);
  assert.equal(merged.skatole, 25);
  assert.equal(merged.bristolStoolScale, 550);
  assert.equal(merged.elapsed, 5);
  assert.throws(() => left.merge(new StoolToken({ isGas: true, mess: 0, vol: 50 })));
});

test('StoolToken dehydration gradually hardens its Bristol grade', () => {
  const stool = new StoolToken({
    mess: 100,
    fluidP: bristolWaterPercent(500),
    bristolStoolScale: 500,
    dehydrationResistance: 100,
  });
  for (let i = 0; i < 1000; i += 1) stool.tick();
  assert.ok(Math.abs(stool.fluidP - 80.36666666667092) < 1e-9);
  assert.ok(Math.abs(stool.bristolStoolScale - 494.7058823530162) < 1e-9);
  assert.ok(stool.bristolStoolScale < 500);

  const crossing = new StoolToken({
    mess: 100,
    fluidP: bristolWaterPercent(420),
    bristolStoolScale: 420,
    dehydrationResistance: 100,
  });
  for (let i = 0; i < 4000; i += 1) crossing.tick();
  assert.ok(crossing.bristolStoolScale < 400);
  assert.ok(crossing.bristolStoolScale > 100);
  assert.ok(Math.abs(crossing.bristolStoolScale - 399.0000000002551) < 1e-9);

  const gas = new StoolToken({
    isGas: true, mess: 0, vol: 200, fluidP: 92, bristolStoolScale: 700,
  });
  gas.tick();
  assert.equal(gas.fluidP, 92);
  assert.equal(gas.bristolStoolScale, 700);
});

test('Individual manure factor scales stool dehydration resistance', () => {
  const world = newWorld();
  const body = newBody(world);
  body.antiBowelSyndrome = 100;
  assert.equal(body.getStoolDehydrationResistance(), 100);
  body.DefaultManureFactor = 0.5;
  assert.equal(body.getStoolDehydrationResistance(), 50);
  body.DefaultManureFactor = 0;
  assert.equal(body.getStoolDehydrationResistance(), 1);
  body.DefaultManureFactor = 2;
  assert.equal(body.getStoolDehydrationResistance(), 200);
  body.DefaultManureFactor = 1000;
  assert.equal(body.getStoolDehydrationResistance(), 10000);

  body.DefaultManureFactor = 0.5;
  const stool = new StoolToken({
    mess: 100,
    fluidP: 80,
    bristolStoolScale: bristolStoolScaleFromWaterPercent(80),
  });
  body.largeIntestine.push(stool);
  const enterocinesia = (body as unknown as { _enterocinesia(): void })._enterocinesia.bind(body);
  enterocinesia();
  assert.equal(stool.dehydrationResistance, 50);
  assert.ok(Math.abs(stool.fluidP - (80 - 0.0003 * 100 / 50)) < 1e-9);

  body.DefaultManureFactor = 2;
  const before = stool.fluidP;
  enterocinesia();
  assert.equal(stool.dehydrationResistance, 200);
  assert.ok(Math.abs(stool.fluidP - (before - 0.0003 * 100 / 200)) < 1e-9);
});

test('Last-defecation elapsed time is persisted and included in status and toilet entry', () => {
  const world = newWorld(1);
  const body = newBody(world);
  world.settings.autoEatEnabled = false;
  assert.equal(body.lastDefecationTick, null);
  assert.equal(body.getTicksSinceLastDefecation(), null);
  assert.ok(EAgentstatus(world, body).includes('距上次排便：尚无排便记录'));
  assert.ok(buildRoleStateReport(world, body.id).includes('距上次排便：尚无排便记录'));

  body.largeIntestine.push(new StoolToken({
    mess: 400, fluidP: bristolWaterPercent(500), bristolStoolScale: 500,
  }));
  world.tick(1);
  const firstEnter = body.timeline.events.filter((event) => (
    event.kind === 'toilet' && event.data.phase === 'enter'
  )).at(-1)!;
  assert.equal(firstEnter.text, '前往厕所（排便反射，尚无排便记录）');
  assert.equal(firstEnter.data.sinceLastDefecationTicks, null);
  world.tick(1);
  const defecations = body.timeline.events.filter((event) => event.kind === 'defecate');
  assert.ok(defecations.length > 0);
  assert.equal(body.lastDefecationTick, defecations.at(-1)!.tick);
  const since = body.getTicksSinceLastDefecation()!;
  assert.equal(since, 229);
  assert.ok(EAgentstatus(world, body).includes(`距上次排便：${formatElapsed(since)}`));
  assert.ok(buildRoleStateReport(world, body.id).includes(`距上次排便：${formatElapsed(since)}`));

  const restored = World.fromJSON(JSON.parse(JSON.stringify(world.toJSON())));
  assert.equal(restored.getBody('default').lastDefecationTick, body.lastDefecationTick);
  assert.equal(restored.getBody('default').getTicksSinceLastDefecation(), since);
  const legacy = JSON.parse(JSON.stringify(world.toJSON())) as { bodies: Record<string, unknown>[] };
  delete legacy.bodies[0]!.lastDefecationTick;
  assert.equal(World.fromJSON(legacy).getBody('default').lastDefecationTick, body.lastDefecationTick);

  world.tick(100);
  const beforeSecondReflex = body.getTicksSinceLastDefecation()!;
  body.largeIntestine.push(new StoolToken({
    mess: 400, fluidP: bristolWaterPercent(500), bristolStoolScale: 500,
  }));
  world.tick(1);
  const secondEnter = body.timeline.events.filter((event) => (
    event.kind === 'toilet' && event.data.phase === 'enter'
  )).at(-1)!;
  const sinceAtSecondEntry = body.getTicksSinceLastDefecation()!;
  assert.equal(sinceAtSecondEntry, beforeSecondReflex + 1);
  assert.equal(
    secondEnter.text,
    `前往厕所（排便反射，距上次排便 ${formatElapsed(sinceAtSecondEntry)}）`,
  );
  assert.equal(secondEnter.data.sinceLastDefecationTicks, sinceAtSecondEntry);
  assert.equal(world.requestNarrationForEvent(body.id, secondEnter.id).ok, true);
  const [enterRequest] = world.takeNarrationRequests();
  assert.ok(enterRequest!.prompt.includes(
    `距上次排便 ${formatElapsed(sinceAtSecondEntry)}`,
  ));
  world.tick(1);
  const leave = body.timeline.events.filter((event) => (
    event.kind === 'toilet' && event.data.phase === 'leave'
  )).at(-1)!;
  assert.equal(world.requestNarrationForEvent(body.id, leave.id).ok, true);
  const [leaveRequest] = world.takeNarrationRequests();
  assert.ok(leaveRequest!.prompt.includes(
    `前往厕所（排便反射，距上次排便 ${formatElapsed(sinceAtSecondEntry)}）`,
  ));
  assert.ok(leaveRequest!.prompt.includes('截至离开厕所时，距上次排便：'));
});

test('Bristol grades have readable explanations and duration formatting', () => {
  assert.equal(formatDuration(0), '0秒');
  assert.equal(formatDuration(60), '1分钟');
  assert.equal(formatDuration(387), '6分钟27秒');
  assert.equal(formatDuration(3600), '1小时');
  assert.equal(formatDuration(3650), '1小时50秒');
  assert.equal(formatElapsed(86400), '1天');
  assert.equal(formatElapsed(90061), '1天1小时1分钟1秒');
  assert.equal(bristolStoolGrade(700), 7);
  assert.equal(bristolStoolGrade(570), 6);
  assert.equal(describeBristolStoolScale(700), '7 型：水样，完全液体，不含固态物');
  assert.equal(describeBristolStoolScale(570), '接近 6 型：蓬松的糊状，边缘不规则，无固定外形');
  assert.equal(estimateDefecationTicks(450, 100), 7200);
  assert.ok(Math.abs(estimateDefecationTicks(500, 700) - 250 / 28) < 1e-9);
  assert.ok(Math.abs(
    estimateDefecationTicks(450, 400) - (250 + 6950 * (1 - Math.sqrt(0.5)) - 25) / 14.5,
  ) < 1e-9);
  assert.equal(new StoolToken({ mess: 450, bristolStoolScale: 100 }).defecateTicks(), 7200);
  assert.equal(new StoolToken({ mess: 500, bristolStoolScale: 700 }).defecateTicks(), 9);
  assert.equal(new StoolToken({ mess: 100, bristolStoolScale: 700 }).defecateTicks(), 8);
});

test('Toilet health, clogging, urine overflow, and unblock', () => {
  const light = new Toilet();
  light.addToStock(new StoolToken({ mess: 300, vol: 0, bristolStoolScale: 570 }));
  const result = light.flush();
  assert.ok(result);
  assert.ok(Math.abs(result!.healthLoss - 1.714285714) < 1e-6);
  assert.equal(light.locked, false);

  const heavy = new Toilet();
  heavy.addToStock(new StoolToken({ mess: 4000, vol: 0, bristolStoolScale: 300 }));
  const clogged = heavy.flush();
  assert.ok(clogged?.clogged);
  assert.equal(heavy.health, 0);
  assert.equal(heavy.locked, true);
  assert.equal(heavy.stock.length, 0);
  assert.ok(clogged!.overflow);
  assert.equal(heavy.flush(), null);
  heavy.unBlock();
  assert.equal(heavy.locked, false);
  assert.equal(heavy.health, 90);

  const urine = new Toilet();
  urine.addToStock(3000);
  urine.addToStock(1500);
  const stored = urine.stock.toArray();
  assert.deepEqual(stored, [3000, 1000]);
  assert.deepEqual(urine.overflow, [500]);
});

test('Gas in the toilet is not counted toward capacity or stored-content count', () => {
  const toilet = new Toilet();
  toilet.MaxStockStool = 1000;
  toilet.addToStock(new StoolToken({ isGas: true, vol: 5000, skatole: 10 }));
  assert.equal(toilet.overflow.length, 0);
  assert.equal(toilet.storedItemCount(), 0);
  toilet.addToStock(new StoolToken({ mess: 1000, vol: 0, bristolStoolScale: 570 }));
  assert.equal(toilet.overflow.length, 0);
  assert.equal(toilet.storedItemCount(), 1);
  toilet.addToStock(new StoolToken({ mess: 1, vol: 0, bristolStoolScale: 570 }));
  assert.equal(toilet.overflow.length, 1);
  assert.equal(toilet.storedItemCount(), 1);
  assert.ok(toilet.odorLoad() > 0);
  const flushed = toilet.flush();
  assert.ok(flushed);
  assert.equal(flushed?.gasVolume, 5000);
  assert.equal(flushed?.solidMass, 1000);

  const world = newWorld();
  const body = newBody(world);
  body.toilet!.addToStock(new StoolToken({ isGas: true, vol: 5000, skatole: 10 }));
  body.toilet!.addToStock(new StoolToken({ mess: 100, vol: 0, bristolStoolScale: 570 }));
  const summary = getBodySummary(world, body.id);
  assert.equal(summary.toilet?.stockCount, 1);
  assert.equal(summary.toilet?.gasCount, 1);
  assert.equal(summary.toilet?.gasVolume, 5000);
});

test('Status summarizes overflow instead of dumping every overflow token', () => {
  const world = newWorld();
  const body = newBody(world);
  const toilet = body.toilet!;
  toilet.MaxStockStool = 10;
  for (let index = 0; index < 100; index += 1) {
    toilet.addToStock(new StoolToken({ mess: 21, vol: 0, bristolStoolScale: 570 }));
    toilet.addToStock(15);
  }
  assert.equal(toilet.overflow.length, 200);
  const status = runOperation(world, body.id, 'status');
  assert.equal(status.ok, true);
  assert.ok(status.text.includes('溢出：共 200 项'));
  assert.ok(status.text.includes('固体 100 个 / 2100.0g'));
  assert.ok(status.text.includes('尿液 100 次 / 1490.0mL'));
  assert.ok(status.text.includes('最近 3 项：'));
  assert.ok(!status.text.includes('已停留'));
  assert.ok(status.text.length < 3500, `status text is too long: ${status.text.length}`);
});

test('Consumable.digest applies Duplication and vitamin D excess', () => {
  const world = newWorld();
  world.settings.Duplication = 2;
  const body = newBody(world);
  const nutrition = new Nutrition({
    carbohydrate: 20, protein: 2, fat: 15, vitaminD: 30, hydrogenoxide: 200, fiber: 3,
  });
  const food = new Consumable('测试食物', nutrition);
  food.DigestElapse = 0;
  food.GasPoss = 0;
  food.digest(body);
  assert.equal(body.largeIntestine.length, 1);
  const solid = body.largeIntestine.at(0)!;
  assert.equal(solid.bristolStoolScale, food.bristolStoolScale);
  assert.equal(solid.fluidP, bristolWaterPercent(food.bristolStoolScale));
  assert.ok(Math.abs(solid.mess - (food.DefectateMess / 20) * 2) < 1e-9);
  assert.ok(Math.abs(body.urination - (50 / 20) * 2 - 50) < 1e-9);

  const looseWorld = newWorld();
  const looseBody = newBody(looseWorld);
  looseBody.nutrition.vitaminD = looseWorld.settings.vitaminDExcessThreshold * 2; // excess ratio = 1
  const looseFood = new Consumable('测试食物', nutrition);
  looseFood.DigestElapse = 0;
  looseFood.GasPoss = 0;
  looseFood.digest(looseBody);
  const loose = looseBody.largeIntestine.at(0)!;
  assert.ok(Math.abs(loose.mess - (looseFood.DefectateMess / 20) * 1.5) < 1e-9);
  assert.equal(loose.fluidP, 95);
  assert.equal(loose.bristolStoolScale, Math.min(700, food.bristolStoolScale + 130));

  const firmWorld = newWorld();
  const firmBody = newBody(firmWorld);
  firmBody.nutrition.vitaminD = firmWorld.settings.vitaminDExcessThreshold * 2; // excess ratio = 1
  firmBody.DefaultManureFactor = 0.5;
  const firmFood = new Consumable('测试食物', nutrition);
  firmFood.DigestElapse = 0;
  firmFood.GasPoss = 0;
  firmFood.digest(firmBody);
  const firm = firmBody.largeIntestine.at(0)!;
  assert.ok(Math.abs(firm.mess - (firmFood.DefectateMess / 20) * 0.25) < 1e-9);
  assert.equal(firm.fluidP, Math.max(40, bristolWaterPercent(food.bristolStoolScale) - 20));
  assert.equal(firm.bristolStoolScale, Math.max(100, food.bristolStoolScale - 300));
});

test('Eating a full preset accrues its nutrition and clears the stomach', () => {
  const world = newWorld();
  const body = newBody(world);
  const rice = createPreset('白米饭', 1, world.settings)[0]!;
  body.addConsumablesToDiningTable(rice);
  world.tick(2000);
  assert.equal(body.diningTable.length, 0);
  assert.equal(body.stomach.length, 0);
  assert.ok(Math.abs(body.nutrition.carbohydrate - 56) < 1e-9);
  assert.ok(Math.abs(body.nutrition.protein - 5) < 1e-9);
  assert.ok(Math.abs(body.nutrition.fat - 0.6) < 1e-9);
  assert.ok(Math.abs(body.nutrition.hydrogenoxide - 230) < 1e-9);
  assert.ok(Math.abs(body.nutrition.fiber - 0.6) < 1e-9);
  assert.ok(body.largeIntestine.length > 0);
});

test('Defecation reflex enters the toilet and emits per-token events', () => {
  const world = newWorld();
  const body = newBody(world);
  body.autoFlushToilet = false;
  body.urination = 0;
  body.largeIntestine.push(new StoolToken({
    mess: 350, vol: 0, fluidP: 70, bristolStoolScale: 570,
  }));
  world.tick(1);
  assert.equal(body.inToilet, true);
  assert.equal(body.timeline.events.at(-1)!.kind, 'toilet');
  world.tick(1);
  assert.equal(body.inToilet, false);
  assert.equal(body.toilet!.stock.length, 1);
  const defecateEvent = body.timeline.events.find((event) => event.kind === 'defecate');
  assert.ok(defecateEvent);
  assert.ok(defecateEvent.text.includes('接近 6 型：'));
  assert.ok(defecateEvent.text.includes('预计用时约'));
  assert.ok(!defecateEvent.text.includes('365 tick'));
  assert.ok(body.timeline.events.some((event) => event.kind === 'defecate'));
  assert.ok(body.timeline.events.some((event) => event.text.includes('排出大便')));

  assert.equal(world.requestNarrationForEvent(body.id, defecateEvent.id).ok, true);
  const [defecateRequest] = world.takeNarrationRequests();
  assert.ok(defecateRequest?.prompt.includes('接近 6 型：蓬松的糊状'));
  assert.ok(defecateRequest?.prompt.includes('本次排出预计用时约'));
  // Leaving-toilet prompts rebuild readable lines from data, even for old events.
  defecateEvent.text = '排出大便 350.0g（布里斯托 5.70 级，含水率 70.0%，粪臭素 0.33），预计用时 365 tick';
  const leave = body.timeline.events.find((event) => (
    event.kind === 'toilet' && event.text === '离开厕所'
  ));
  assert.ok(leave);
  assert.equal(world.requestNarrationForEvent(body.id, leave.id).ok, true);
  const [visitRequest] = world.takeNarrationRequests();
  assert.ok(visitRequest?.prompt.includes('接近 6 型：蓬松的糊状'));
  assert.ok(visitRequest?.prompt.includes('预计用时约'));
  assert.ok(!visitRequest?.prompt.includes('预计用时 365 tick'));
  assert.ok(visitRequest?.prompt.includes('不要照抄 tick 或精确数字'));
});

test('Auto-flush clears the toilet after leaving and reports blocked attempts', () => {
  const world = newWorld();
  const body = newBody(world);
  assert.equal(body.autoFlushToilet, true);
  body.urination = 150;
  body.UrinaryBladderReflact = 100;
  world.tick(1);
  assert.equal(body.inToilet, true);
  world.tick(1);
  assert.equal(body.inToilet, false);
  assert.equal(body.toilet!.stock.length, 0);
  const firstAutoFlush = body.timeline.events.find((event) => (
    event.kind === 'flush' && event.data.auto === true && event.data.failed !== true
  ));
  assert.ok(firstAutoFlush?.text.startsWith('冲水：'));

  const beforeDisabled = body.timeline.events.filter((event) => event.kind === 'flush').length;
  body.autoFlushToilet = false;
  body.urination = 150;
  world.tick(2);
  assert.equal(body.inToilet, false);
  assert.equal(body.toilet!.stock.length, 1);
  assert.equal(
    body.timeline.events.filter((event) => event.kind === 'flush').length,
    beforeDisabled,
  );

  body.autoFlushToilet = true;
  body.toilet!.CanFlush = false;
  body.urination = 150;
  world.tick(2);
  assert.equal(body.inToilet, false);
  assert.equal(body.toilet!.stock.length, 2);
  const failed = body.timeline.events.filter((event) => (
    event.kind === 'flush' && event.data.auto === true && event.data.failed === true
  ));
  assert.equal(failed.length, 1);
  assert.equal(failed[0]!.data.reason, 'noWater');
  assert.ok(failed[0]!.text.startsWith('冲水失败：'));
});

test('Toilet visit time is applied after leaving and visit events are retimed', () => {
  const world = newWorld();
  const body = newBody(world);
  body.urination = 0;
  for (let index = 0; index < 2; index += 1) {
    body.largeIntestine.push(new StoolToken({
      mess: 150, vol: 0, bristolStoolScale: 700,
    }));
  }
  world.tick(1);
  assert.equal(world.elapsed, 1);
  assert.equal(body.inToilet, true);
  world.tick(1);
  const events = body.timeline.events;
  assert.deepEqual(events.map((event) => event.kind), [
    'toilet', 'defecate', 'defecate', 'flush', 'toilet',
  ]);
  assert.deepEqual(events.map((event) => event.tick), [1, 61, 69, 197, 227]);
  assert.deepEqual(events.slice(1, 3).map((event) => event.data.defecateTicks), [8, 8]);
  assert.ok(events[2]!.timestamp.endsWith('00:01:09'));
  assert.equal(world.elapsed, 227);
  assert.equal(body.dayTick, 227);
  assert.equal(body._absoluteTick(), 227);
  world.tick(1);
  assert.equal(world.elapsed, 228);
  assert.equal(body.dayTick, 228);
});

test('Toilet timing includes the supplied defecation duration before the flush wait', () => {
  const world = newWorld();
  const body = newBody(world);
  body.urination = 0;
  body.largeIntestine.push(new StoolToken({
    mess: 450, vol: 0, bristolStoolScale: 100,
  }));
  world.tick(2);
  assert.deepEqual(body.timeline.events.map((event) => [event.kind, event.tick]), [
    ['toilet', 1],
    ['defecate', 61],
    ['flush', 7381],
    ['toilet', 7411],
  ]);
  assert.equal(world.elapsed, 7411);
  assert.equal(body.dayTick, 7411);
});

test('Urination-only visits take entry time and only add flush time when a flush occurs', () => {
  const autoWorld = newWorld();
  const autoBody = newBody(autoWorld);
  autoBody.lastDefecationTick = 0;
  autoBody.UrinaryBladderReflact = 100;
  autoBody.urination = 150;
  autoWorld.tick(2);
  assert.deepEqual(autoBody.timeline.events.map((event) => [event.kind, event.tick]), [
    ['toilet', 1],
    ['urinate', 61],
    ['flush', 181],
    ['toilet', 211],
  ]);
  assert.equal(autoWorld.elapsed, 211);
  const autoLeave = autoBody.timeline.events.at(-1)!;
  assert.equal(autoWorld.requestNarrationForEvent(autoBody.id, autoLeave.id).ok, true);
  const [autoLeaveRequest] = autoWorld.takeNarrationRequests();
  assert.ok(autoLeaveRequest!.prompt.includes('截至离开厕所时，距上次排便：3分钟31秒。'));

  const manualWorld = newWorld();
  const manualBody = newBody(manualWorld);
  manualBody.autoFlushToilet = false;
  manualBody.UrinaryBladderReflact = 100;
  manualBody.urination = 150;
  manualWorld.tick(2);
  assert.deepEqual(manualBody.timeline.events.map((event) => [event.kind, event.tick]), [
    ['toilet', 1],
    ['urinate', 61],
    ['toilet', 61],
  ]);
  assert.equal(manualWorld.elapsed, 61);
});

test('Fecal and urinary incontinence each jump the clock by 600 ticks after the episode', () => {
  const fecalWorld = newWorld();
  const fecalBody = newBody(fecalWorld);
  fecalBody.urination = 0;
  fecalBody.lastDefecationTick = 0;
  fecalBody.largeIntestine.push(new StoolToken({
    mess: 900, vol: 0, bristolStoolScale: 700,
  }));
  fecalWorld.tick(1);
  assert.equal(fecalWorld.elapsed, 601);
  assert.equal(fecalBody.dayTick, 601);
  assert.deepEqual(fecalBody.timeline.events.map((event) => [event.kind, event.tick]), [
    ['incontinence', 1],
    ['defecate', 1],
  ]);
  const fecalIncontinence = fecalBody.timeline.events[0]!;
  assert.ok(fecalIncontinence.text.includes('距上次排便 1秒'));
  assert.equal(fecalIncontinence.data.sinceLastDefecationTicks, 1);
  assert.equal(fecalBody.lastDefecationTick, 1);
  assert.equal(fecalBody.getTicksSinceLastDefecation(), 600);
  assert.equal(fecalWorld.requestNarrationForEvent(fecalBody.id, fecalIncontinence.id).ok, true);
  const [fecalRequest] = fecalWorld.takeNarrationRequests();
  assert.ok(fecalRequest!.prompt.includes('距上次排便：1秒。'));
  fecalWorld.tick(1);
  assert.equal(fecalWorld.elapsed, 602);

  const urineWorld = newWorld();
  const urineBody = newBody(urineWorld);
  urineBody.lastDefecationTick = 0;
  urineBody.urination = 900;
  urineWorld.tick(1);
  assert.equal(urineWorld.elapsed, 601);
  assert.equal(urineBody.dayTick, 601);
  assert.deepEqual(urineBody.timeline.events.map((event) => [event.kind, event.tick]), [
    ['incontinence', 1],
  ]);
  assert.ok(urineBody.timeline.events[0]!.text.includes('距上次排便 1秒'));
  assert.equal(urineBody.timeline.events[0]!.data.sinceLastDefecationTicks, 1);
  assert.equal(urineBody.lastDefecationTick, 0);
  assert.equal(urineBody.getTicksSinceLastDefecation(), 601);
  assert.equal(urineWorld.requestNarrationForEvent(urineBody.id, urineBody.timeline.events[0]!.id).ok, true);
  const [urineRequest] = urineWorld.takeNarrationRequests();
  assert.ok(urineRequest!.prompt.includes('距上次排便：1秒。'));
});

test('Toilet time crossing midnight triggers nutrition settlement and day insertion', () => {
  const world = newWorld();
  const body = newBody(world);
  world.elapsed = 86380;
  body.dayTick = 86380;
  body.nutrition = new Nutrition({
    carbohydrate: 400,
    protein: 100,
    fat: 50,
    vitaminD: 20,
    hydrogenoxide: 2000,
    fiber: 40,
  });
  body.urination = 0;
  body.largeIntestine.push(new StoolToken({
    mess: 450, vol: 0, bristolStoolScale: 100,
  }));
  world.tick(2);
  assert.deepEqual(body.timeline.events.slice(0, 5).map((event) => [event.kind, event.tick]), [
    ['toilet', 86381],
    ['day', 86400],
    ['defecate', 86441],
    ['flush', 93761],
    ['toilet', 93791],
  ]);
  assert.equal(body.timeline.events[1]!.timestamp, '第2天 00:00:00');
  assert.equal(body.timeline.events.filter((event) => event.kind === 'day').length, 1);
  assert.equal(world.elapsed, 93791);
  assert.equal(body.day, 1);
  assert.equal(body.dayTick, 7391);
  const need = world.settings.oneDayNutrition;
  assert.equal(body.nutrition.carbohydrate, Math.max(0, 400 - need.carbohydrate));
  assert.equal(body.nutrition.protein, Math.max(0, 100 - need.protein));
  assert.equal(body.nutrition.fat, Math.max(0, 50 - need.fat));
  assert.equal(body.nutrition.vitaminD, Math.max(0, 20 - need.vitaminD));
  assert.equal(body.nutrition.hydrogenoxide, Math.max(0, 2000 - need.hydrogenoxide));
  assert.equal(body.nutrition.fiber, Math.max(0, 40 - need.fiber));
});

test('Large-intestine trimming preserves mass', () => {
  const world = newWorld();
  const body = newBody(world);
  body.DefualtTrimTime = 1;
  body.urination = 0;
  body.largeIntestine.push(new StoolToken({
    mess: 200, vol: 0, bristolStoolScale: 570,
  }));
  world.tick(1);
  const tokens = body.largeIntestine.toArray();
  const total = tokens.reduce((sum, token) => sum + token.mess, 0);
  assert.ok(Math.abs(total - 200) < 1e-9);
  assert.ok(tokens.length >= 3);
});

test('Large-intestine trim merges and splits solids to Bristol-dependent chunk masses', () => {
  assert.equal(Body.getStoolTokenSplitMess(100), 1000);
  assert.ok(Math.abs(Body.getStoolTokenSplitMess(700) - 20) < 1e-9);

  const firmWorld = newWorld();
  const firmBody = newBody(firmWorld);
  firmBody.DefualtTrimTime = 1;
  firmBody.urination = 0;
  for (let index = 0; index < 4; index += 1) {
    firmBody.largeIntestine.push(new StoolToken({
      mess: 200, vol: 0, bristolStoolScale: 100,
    }));
  }
  firmWorld.tick(1);
  const firmTokens = firmBody.largeIntestine.toArray();
  assert.equal(firmTokens.length, 1);
  assert.equal(firmTokens[0]!.mess, 800);
  assert.equal(firmTokens[0]!.bristolStoolScale, 100);

  const looseWorld = newWorld();
  const looseBody = newBody(looseWorld);
  looseBody.DefualtTrimTime = 1;
  looseBody.urination = 0;
  for (let index = 0; index < 2; index += 1) {
    looseBody.largeIntestine.push(new StoolToken({
      mess: 30, vol: 0, bristolStoolScale: 700,
    }));
  }
  looseWorld.tick(1);
  const looseTokens = looseBody.largeIntestine.toArray();
  assert.equal(looseTokens.length, 3);
  assert.ok(looseTokens.every((token) => Math.abs(token.mess - 20) < 1e-9));
  assert.ok(looseTokens.every((token) => token.bristolStoolScale === 700));
  assert.ok(Math.abs(looseTokens.reduce((sum, token) => sum + token.mess, 0) - 60) < 1e-9);
});

test('Saturation decay and intestine-defense recovery match the calibrations', () => {
  const world = newWorld();
  const body = newBody(world);
  body.saturation = 80;
  const decay = (body as unknown as { _decaySaturation(): void })._decaySaturation.bind(body);
  for (let i = 0; i < 14400; i += 1) decay();
  assert.ok(Math.abs(body.saturation - 18) < 0.1);

  body.IntestineDefense = 2;
  body.lastDefenseChangeTick = 0;
  body.day = 80;
  body.dayTick = 0;
  (body as unknown as { _recoverIntestineDefense(): void })._recoverIntestineDefense();
  assert.equal(body.IntestineDefense, 0);
});

test('Timeline drops oldest events beyond its cap', () => {
  const timeline = new Timeline(3);
  for (let i = 1; i <= 5; i += 1) timeline.record(i, i, 'text', `event-${i}`);
  assert.equal(timeline.length, 3);
  assert.equal(timeline.dropped, 2);
  assert.equal(timeline.at(0)!.id, 3);
  assert.deepEqual(timeline.recent({ limit: 2 }).map((event) => event.id), [4, 5]);
  assert.deepEqual(timeline.recent({ offset: 1, limit: 1 }).map((event) => event.id), [4]);
});

test('Lazy narration builds prompts on request, renders the system prompt, and gathers a toilet visit', () => {
  const world = newWorld();
  const body = newBody(world);
  body.urination = 100;
  body.urinate();
  const first = body.timeline.events.at(-1)!;
  assert.equal(first.kind, 'urinate');
  assert.equal(first.llmPrompt, null);
  assert.equal(world.takeNarrationRequests().length, 0);

  body.description = '测试人设';
  assert.equal(world.requestNarrationForEvent(body.id, first.id).ok, true);
  assert.equal(first.llmPending, true);
  assert.ok((first.llmPrompt as string | null)?.includes('排尿'));
  const [request] = world.takeNarrationRequests();
  assert.equal(request?.kind, 'urinate');
  assert.ok(request?.system.includes('N'));
  assert.ok(request?.system.includes('测试人设'));
  assert.equal(world.requestNarrationForEvent(body.id, first.id).ok, false);
  assert.equal(world.completeNarration(body.id, first.id, '这段是叙事。'), true);
  assert.equal(first.llmText, '这段是叙事。');
  assert.equal(first.llmPending, false);

  world.settings.narrationSystemPrompt = 'SYSTEM {{name}} / {{description}}';
  body.description = '新描述';
  assert.equal(world.requestNarrationForEvent(body.id, first.id).ok, true);
  const [again] = world.takeNarrationRequests();
  assert.equal(again?.system, 'SYSTEM N / 新描述');
  assert.equal(again?.prompt.includes('排尿'), true);

  const generic = body.recordEvent('eat', '开始吃白米饭', { phase: 'start' });
  assert.equal(world.requestNarrationForEvent(body.id, generic.id).ok, true);
  const [genericRequest] = world.takeNarrationRequests();
  assert.ok(genericRequest?.prompt.includes('开始吃白米饭'));
  assert.equal(world.completeNarration(body.id, generic.id, '好吃。'), true);

  body.autoGotoToilet = true;
  body.UrinaryBladderReflact = 100;
  body.IncontinenceUrinary = 5000;
  body.urination = 150;
  world.tick(2);
  const toiletEvents = body.timeline.events.filter((event) => event.kind === 'toilet'
    && (event.data.phase === 'enter' || event.data.phase === 'leave'));
  const enter = toiletEvents.find((event) => event.data.phase === 'enter');
  const leave = toiletEvents.find((event) => event.data.phase === 'leave');
  assert.ok(enter);
  assert.ok(leave);
  const visitUrinations = body.timeline.events.filter((event) => event.kind === 'urinate'
    && event.tick >= enter.tick && event.tick <= leave.tick);
  assert.ok(visitUrinations.length >= 1);
  assert.equal(world.requestNarrationForEvent(body.id, leave.id).ok, true);
  const [leaveRequest] = world.takeNarrationRequests();
  assert.ok(leaveRequest?.prompt.includes('前往厕所'));
  assert.ok(leaveRequest?.prompt.includes('排尿'));
  assert.ok(leaveRequest?.prompt.includes('离开厕所'));
});

test('Narration prompts strip legacy auto wording from existing events', () => {
  const world = newWorld();
  const body = newBody(world);
  const oldAutoEat = body.recordEvent(
    'autoEat',
    '自动选择「白米饭」（饥饿，目标饱腹 ≥30）',
    { name: '白米饭', reason: 'hunger' },
  );
  assert.equal(world.requestNarrationForEvent(body.id, oldAutoEat.id).ok, true);
  const [autoRequest] = world.takeNarrationRequests();
  assert.ok(autoRequest?.prompt.includes('类型：选食'));
  assert.ok(autoRequest?.prompt.includes('事件：选择「白米饭」'));
  assert.ok(!autoRequest?.prompt.includes('自动'));

  const oldFlush = body.recordEvent(
    'flush',
    '自动冲水：冲走尿液 100.0mL；健康值 90.0 → 90.0（未消耗）',
    { auto: true },
  );
  assert.equal(world.requestNarrationForEvent(body.id, oldFlush.id).ok, true);
  const [flushRequest] = world.takeNarrationRequests();
  assert.ok(flushRequest?.prompt.includes('事件：冲水：冲走尿液'));
  assert.ok(!flushRequest?.prompt.includes('自动'));

  body.recordEvent('toilet', '前往厕所（排尿反射）', { phase: 'enter' });
  body.recordEvent('flush', '自动冲水失败：厕所停水中', { auto: true, failed: true });
  const leave = body.recordEvent('toilet', '离开厕所', { phase: 'leave' });
  assert.equal(world.requestNarrationForEvent(body.id, leave.id).ok, true);
  const [visitRequest] = world.takeNarrationRequests();
  assert.ok(visitRequest?.prompt.includes('冲水失败：厕所停水中'));
  assert.ok(!visitRequest?.prompt.includes('自动'));
});

test('World snapshots restore deterministically and continue identically', () => {
  const world = new World({ seed: 12345 });
  const body = newBody(world);
  body.addConsumablesToDiningTable(createPreset('红薯', 2, world.settings));
  body.addConsumablesToDiningTable(createPreset('白开水', 1, world.settings));
  world.tick(3000);

  const snapshot = world.toJSON();
  const restored = World.fromJSON(JSON.parse(JSON.stringify(snapshot)));
  assert.deepEqual(restored.toJSON(), snapshot);

  world.tick(1000);
  restored.tick(1000);
  assert.deepEqual(restored.toJSON(), world.toJSON());
});

test('Settings schema reads and patches live values with validation', () => {
  const world = newWorld();
  const body = newBody(world);
  const values = getSettingsValues(world, body.id);
  assert.equal(values['world.tps'], 20);
  assert.equal(values['world.autoEatEnabled'], true);
  assert.equal(values['body.UrinaryBladderReflact'], 500);
  assert.equal(values['toilet.MaxStockStool'], 4000);
  assert.equal(values['toilet.locked'], false);

  const ok = applySettingsPatch(world, body.id, {
    'world.tps': 30,
    'world.Duplication': 2.5,
    'body.DefecationReflact': 250,
    'toilet.CanFlush': false,
    'toilet.locked': true,
  });
  assert.equal(ok.ok, true);
  assert.equal(world.settings.tps, 30);
  assert.equal(world.settings.Duplication, 2.5);
  assert.equal(body.DefecationReflact, 250);
  assert.equal(body.toilet!.CanFlush, false);
  assert.equal(body.toilet!.locked, true);

  const bad = applySettingsPatch(world, body.id, {
    'world.tps': 0,
    'body.name': '',
    'no.such.field': 1,
  });
  assert.equal(bad.ok, false);
  assert.equal(bad.errors.length, 3);
  assert.equal(world.settings.tps, 30);
  assert.equal(body.name, 'N');

  const unlock = applySettingsPatch(world, body.id, { 'toilet.locked': false });
  assert.equal(unlock.ok, true);
  assert.equal(body.toilet!.locked, false);
});

test('Body summary exposes dining table and stomach queue details', () => {
  const world = newWorld();
  const body = newBody(world);
  body.addConsumablesToDiningTable(createPreset('白米饭', 1, world.settings));
  body.addConsumablesToDiningTable(createPreset('鸡蛋', 1, world.settings));
  world.tick(25);

  const summary = getBodySummary(world, body.id);
  assert.equal(summary.diningTable.length, 2);
  assert.equal(summary.diningTable[0]!.displayName, '白米饭');
  assert.equal(summary.diningTable[0]!.active, true);
  assert.equal(summary.diningTable[0]!.defaultSlice, 20);
  assert.ok(summary.diningTable[0]!.slice < summary.diningTable[0]!.defaultSlice);
  assert.ok((summary.diningTable[0]!.nextBiteIn ?? -1) >= 0);
  assert.equal(summary.diningTable[1]!.displayName, '鸡蛋');
  assert.equal(summary.diningTable[1]!.active, false);
  assert.equal(summary.diningTable[1]!.nextBiteIn, null);

  assert.ok(summary.stomach.length >= 1);
  assert.equal(summary.stomach[0]!.displayName, '白米饭');
  assert.equal(summary.stomach[0]!.active, true);
  assert.equal(summary.stomach[0]!.bite, 1);
  assert.ok(summary.stomach[0]!.digestProgress > 0);
  assert.ok((summary.stomach[0]!.digestRemainingTicks ?? -1) >= 0);
});

test('Creative mode edits body values and queue contents with stale-key protection', () => {
  const world = newWorld();
  const body = newBody(world);

  const set = applyCreative(world, body.id, {
    type: 'set',
    values: {
      saturation: 33,
      bladderCapacity: 750,
      antiBowelSyndrome: 42,
      intestineDefense: 12.5,
      toiletHealth: 88,
      carbohydrate: 123.5,
      protein: 45.6,
      fat: 12.3,
      vitaminD: 7.8,
      hydrogenoxide: 900,
      fiber: 21.2,
    },
  });
  assert.equal(set.ok, true);
  assert.ok(set.text.includes('碳水化合物=123.5 g'));
  assert.ok(set.text.includes('水=900.0 mL'));
  assert.equal(body.saturation, 33);
  assert.equal(body.UrinaryBladderReflact, 750);
  assert.equal(body.antiBowelSyndrome, 42);
  assert.equal(body.IntestineDefense, 12.5);
  assert.equal(body.toilet!.health, 88);
  assert.equal(body.nutrition.carbohydrate, 123.5);
  assert.equal(body.nutrition.protein, 45.6);
  assert.equal(body.nutrition.fat, 12.3);
  assert.equal(body.nutrition.vitaminD, 7.8);
  assert.equal(body.nutrition.hydrogenoxide, 900);
  assert.equal(body.nutrition.fiber, 21.2);

  const invalid = applyCreative(world, body.id, {
    type: 'set',
    values: { saturation: -1, antiBowelSyndrome: 200, protein: 99 },
  });
  assert.equal(invalid.ok, false);
  assert.equal(body.saturation, 33);
  assert.equal(body.antiBowelSyndrome, 42);
  assert.equal(body.nutrition.protein, 45.6);

  assert.equal(applyCreative(world, body.id, {
    type: 'add', target: 'diningTable', preset: '白米饭', count: 2,
  }).ok, true);
  assert.equal(body.diningTable.length, 2);
  assert.equal(applyCreative(world, body.id, {
    type: 'add', target: 'stomach', preset: '白米饭', count: 2,
  }).ok, true);
  assert.equal(body.stomach.length, 2);
  assert.equal(body.stomach.at(0)!.slice, body.stomach.at(0)!.DefaultSlice - 1);
  assert.equal(body.stomach.at(1)!.slice, body.stomach.at(1)!.DefaultSlice - 2);

  assert.equal(applyCreative(world, body.id, {
    type: 'addToken', kind: 'solid', mass: 120, bristol: 4.2, fluidP: 65, skatole: 3,
  }).ok, true);
  assert.equal(applyCreative(world, body.id, {
    type: 'addToken', kind: 'gas', volume: 300, skatole: 5,
  }).ok, true);
  let summary = getBodySummary(world, body.id);
  assert.equal(summary.largeIntestine.length, 2);
  assert.equal(summary.largeIntestine.some((token) => token.isGas), true);
  assert.ok(summary.diningTable.every((item) => typeof item.key === 'string' && item.key.length > 0));

  const wrongKey = applyCreative(world, body.id, {
    type: 'remove', target: 'largeIntestine', index: 0, expected: 'not-the-key',
  });
  assert.equal(wrongKey.ok, false);
  assert.equal(body.largeIntestine.length, 2);

  summary = getBodySummary(world, body.id);
  assert.equal(applyCreative(world, body.id, {
    type: 'remove',
    target: 'largeIntestine',
    index: 0,
    expected: summary.largeIntestine[0]!.key,
  }).ok, true);
  assert.equal(body.largeIntestine.length, 1);

  summary = getBodySummary(world, body.id);
  assert.equal(applyCreative(world, body.id, {
    type: 'remove',
    target: 'diningTable',
    index: 1,
    expected: summary.diningTable[1]!.key,
  }).ok, true);
  assert.equal(body.diningTable.length, 1);

  assert.equal(applyCreative(world, body.id, { type: 'clear', target: 'stomach' }).ok, true);
  assert.equal(body.stomach.length, 0);
  assert.equal(applyCreative(world, body.id, { type: 'clear', target: 'largeIntestine' }).ok, true);
  assert.equal(body.largeIntestine.length, 0);

  const viaOperation = runOperation(world, body.id, 'creative', {
    creative: { type: 'set', values: { saturation: 44 } },
  });
  assert.equal(viaOperation.ok, true);
  assert.equal(body.saturation, 44);
  const state = runOperation(world, body.id, 'creative');
  assert.equal(state.ok, true);
  assert.ok(state.text.includes('创造模式'));
  assert.ok(state.text.includes('营养素：碳水化合物 123.5g'));
});

test('Operations eat, preview, append, flush, and registry are coordinated', () => {
  const world = newWorld();
  const body = newBody(world);
  const eat = runOperation(world, body.id, 'eat', { preset: '白米饭', count: 2 });
  assert.equal(eat.ok, true);
  assert.equal(body.diningTable.length, 2);
  const preview = runOperation(world, body.id, 'preview_stool', { preset: '白米饭' });
  assert.equal(preview.ok, true);
  assert.ok(preview.text.includes('StoolToken'));

  body.toilet!.addToStock(new StoolToken({ mess: 500, vol: 0, bristolStoolScale: 570 }));
  const flush = runOperation(world, body.id, 'flush');
  assert.equal(flush.ok, true);
  assert.ok(flush.text.includes('冲厕所完成'));
  assert.equal(body.toilet!.stock.length, 0);

  world.registry.register(createPreset('鸡蛋', 1, world.settings)[0]!);
  const append = runOperation(world, body.id, 'append_registry');
  assert.equal(append.ok, true);
  assert.equal(body.diningTable.length, 3);
  const unknown = runOperation(world, body.id, 'preview_stool', { preset: '不存在' });
  assert.equal(unknown.ok, false);
});
