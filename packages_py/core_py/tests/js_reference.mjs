// Generates the cross-language parity fixture from the TypeScript core.
// Usage (from repo root): node packages_py/core_py/tests/js_reference.mjs > packages_py/core_py/tests/fixtures/reference.json
import {
  World,
  SeededRng,
  Nutrition,
  StoolToken,
  Toilet,
  createPreset,
  getBodySummary,
  getPresetSummaries,
  getSettingsValues,
  applySettingsPatch,
  applyCreative,
  ECreativeStatus,
  runOperation,
  buildRoleStateReport,
  upgradeLegacyDefaults,
  presetNames,
  DEFAULT_NAME,
  DEFAULT_DESCRIPTION,
  LEGACY_NARRATION_SYSTEM_PROMPT,
  DEFAULT_NARRATION_SYSTEM_PROMPT,
  SETTINGS_GROUPS,
} from '../../../packages/core/dist/src/index.js';

const clone = (x) => JSON.parse(JSON.stringify(x));
const out = {};

// ------------------------------------------------------------------ RNG + schema
{
  const rng = new SeededRng(42);
  out.rng = Array.from({ length: 8 }, () => rng.random());
  out.rngState = rng.snapshot();
  out.rngZero = new SeededRng(0).random();
  out.rngStateSeeded = SeededRng.fromState(0x12345678).random();
  out.settingsGroups = SETTINGS_GROUPS;
  out.defaults = { DEFAULT_NAME, DEFAULT_DESCRIPTION };
}

// ------------------------------------------------------------------ presets
{
  const w = new World({ seed: 1 });
  out.presetNames = presetNames();
  out.presetSummaries = getPresetSummaries(w);
  out.presetsText = runOperation(w, 'default', 'presets').text;
  out.worldSettingsText = runOperation(w, 'default', 'world_settings').text;
  out.previewRice = runOperation(w, 'default', 'preview_stool', { preset: '白米饭' });
  out.previewLactulose = runOperation(w, 'default', 'preview_stool', { preset: '乳果糖' });
  out.previewUnknown = runOperation(w, 'default', 'preview_stool', { preset: '不存在' });
}

// ------------------------------------------------------------------ main trajectory
{
  const w = new World({ seed: 12345 });
  const b = w.ensureBody();
  const ops = [];
  const note = (name, value) => ops.push([name, value]);

  const eat = (name, count = 1) => b.addConsumablesToDiningTable(createPreset(name, count, w.settings));

  eat('红薯', 2);
  eat('白开水', 1);
  eat('白米饭', 1);
  w.tick(2500);
  note('status@2500', runOperation(w, b.id, 'status').text);
  note('timeline@2500', runOperation(w, b.id, 'timeline').text);
  out.snapA = clone(w.toJSON());

  eat('燕麦粥', 2);
  eat('牛奶', 1);
  eat('辣条', 2);
  w.tick(5000);
  out.snapB = clone(w.toJSON());
  out.summaryB = clone(getBodySummary(w, b.id));
  note('timelineB', runOperation(w, b.id, 'timeline', { limit: 12 }).text);
  note('timelineB-filtered', runOperation(w, b.id, 'timeline', { limit: 5, kind: 'flatulence' }).text);
  note('timelineB-offset', runOperation(w, b.id, 'timeline', { limit: 3, offset: 3, includeLLM: false }).text);
  note('timelineB-flat', runOperation(w, b.id, 'timeline', { limit: 8, groupConsecutive: false }).text);
  note('timelineB-allLen', String(runOperation(w, b.id, 'timeline', { limit: 'all' }).text.length));
  note('tickerB', runOperation(w, b.id, 'ticker').text);
  note('registryEmpty', runOperation(w, b.id, 'registry').text);
  w.registry.register(createPreset('鸡蛋', 1, w.settings)[0]);
  w.registry.register(createPreset('香蕉', 1, w.settings)[0]);
  note('registry', runOperation(w, b.id, 'registry').text);
  note('append', runOperation(w, b.id, 'append_registry').text);
  note('appendEmpty', (() => {
    const w2 = new World({ seed: 3 });
    w2.ensureBody();
    return runOperation(w2, 'default', 'append_registry').text;
  })());

  // narration over assorted events
  const kindsSeen = new Set();
  const targets = [];
  for (const event of b.timeline.events) {
    if (kindsSeen.has(event.kind)) continue;
    if (['eat', 'urinate', 'flatulence', 'defecate', 'toilet', 'day', 'command', 'incontinence', 'effect'].includes(event.kind)) {
      kindsSeen.add(event.kind);
      targets.push(event);
    }
  }
  out.narration = [];
  for (const [index, event] of targets.entries()) {
    const before = { prompt: event.llmPrompt, text: event.llmText, error: event.llmError };
    const req = w.requestNarrationForEvent(b.id, event.id);
    const pendingAgain = w.requestNarrationForEvent(b.id, event.id);
    const requests = w.takeNarrationRequests();
    if (index % 3 === 2) {
      w.failNarration(b.id, event.id, '模拟失败');
    } else {
      w.completeNarration(b.id, event.id, `叙事-${event.id}`);
    }
    out.narration.push({ eventId: event.id, kind: event.kind, before, req, pendingAgain, requests });
  }
  note('narrationMissingBody', JSON.stringify(w.requestNarrationForEvent('nope', 1)));
  note('narrationMissingEvent', JSON.stringify(w.requestNarrationForEvent(b.id, 999999)));
  note('timelineWithLLM', runOperation(w, b.id, 'timeline', { limit: 6 }).text);

  // medicine + flush path
  eat('开塞露', 1);
  eat('蒙脱石散', 1);
  w.tick(2000);
  out.snapMedicine = clone(w.toJSON());
  note('statusMedicine', runOperation(w, b.id, 'status').text);
  note('toiletMedicine', runOperation(w, b.id, 'toilet').text);
  note('toiletAvailableMedicine', runOperation(w, b.id, 'toilet_available').text);
  note('flushMedicine', runOperation(w, b.id, 'flush').text);
  note('flushAgain', runOperation(w, b.id, 'flush').text);

  // creative mode
  const creativeResults = [];
  const doCreative = (req) => {
    const result = applyCreative(w, b.id, req);
    creativeResults.push({ req, result });
    return result;
  };
  doCreative({ type: 'set', values: {
    saturation: 33, bladderCapacity: 750, antiBowelSyndrome: 42, intestineDefense: 12.5, toiletHealth: 88,
    carbohydrate: 123.5, protein: 45.6, fat: 12.3, vitaminD: 7.8, hydrogenoxide: 900, fiber: 21.2,
  } });
  doCreative({ type: 'set', values: { saturation: -1, antiBowelSyndrome: 200, protein: 99 } });
  doCreative({ type: 'set', values: {} });
  doCreative({ type: 'set', values: { unknownStat: 1 } });
  doCreative({ type: 'add', target: 'diningTable', preset: '白米饭', count: 2 });
  doCreative({ type: 'add', target: 'stomach', preset: '白米饭', count: 2 });
  doCreative({ type: 'add', target: 'stomach', preset: '白米饭', count: 0 });
  doCreative({ type: 'addToken', kind: 'solid', mass: 120, bristol: 4.2, fluidP: 65, skatole: 3 });
  doCreative({ type: 'addToken', kind: 'gas', volume: 300, skatole: 5 });
  doCreative({ type: 'addToken', kind: 'liquid', mass: 1 });
  out.creativeStatus = ECreativeStatus(w, b.id);
  let summary = getBodySummary(w, b.id);
  doCreative({ type: 'remove', target: 'largeIntestine', index: 0, expected: 'not-the-key' });
  doCreative({ type: 'remove', target: 'largeIntestine', index: 0, expected: summary.largeIntestine[0].key });
  summary = getBodySummary(w, b.id);
  doCreative({ type: 'remove', target: 'diningTable', index: 1, expected: summary.diningTable[1].key });
  doCreative({ type: 'remove', target: 'stomach', index: 0, expected: summary.stomach[0].key });
  doCreative({ type: 'clear', target: 'stomach' });
  doCreative({ type: 'clear', target: 'largeIntestine' });
  doCreative({ type: 'unknown' });
  out.creativeResults = creativeResults;
  out.creativeStatusAfter = ECreativeStatus(w, b.id);
  note('creativeViaOperation', JSON.stringify(runOperation(w, b.id, 'creative', { creative: { type: 'set', values: { saturation: 44 } } })));
  note('creativeReadViaOperation', runOperation(w, b.id, 'creative').text);
  out.snapCreative = clone(w.toJSON());

  // settings
  out.settingsValues = getSettingsValues(w, b.id);
  out.settingsPatchOk = applySettingsPatch(w, b.id, {
    'world.tps': 30,
    'world.Duplication': 2.5,
    'body.DefecationReflact': 250,
    'toilet.CanFlush': false,
    'toilet.locked': true,
    'body.name': '新名字',
    'world.oneDayNutrition.fiber': 32,
  });
  out.settingsPatchBad = applySettingsPatch(w, b.id, {
    'world.tps': 0,
    'body.name': '',
    'no.such.field': 1,
    'body.autoGotoToilet': 'yes',
    'body.DefenseRecoverDays': 1.5,
  });
  out.settingsPatchNotObject = applySettingsPatch(w, b.id, [1, 2]);
  note('flushLocked', runOperation(w, b.id, 'flush').text);
  note('unblock', runOperation(w, b.id, 'unblock').text);
  note('statusAfterSettings', runOperation(w, b.id, 'status').text);
  out.snapSettings = clone(w.toJSON());

  // day boundary + defense recovery
  b.day = 0;
  b.dayTick = 86395;
  b.IntestineDefense = 3.4;
  b.lastDefenseChangeTick = 0;
  b.DefenseRecoverDays = 1;
  w.tick(10);
  note('statusDayBoundary', runOperation(w, b.id, 'status').text);
  note('timelineDayBoundary', runOperation(w, b.id, 'timeline', { limit: 10 }).text);
  out.snapDayBoundary = clone(w.toJSON());

  // toilet Clogged scenario & incontinence scenario in separate worlds
  {
    const w2 = new World({ seed: 7 });
    const b2 = w2.ensureBody('default', '测试员', '简短的描述');
    b2.autoGotoToilet = false;
    b2.urination = 2000;
    b2.UrinaryBladderReflact = 5000;
    b2.IncontinenceUrinary = 800;
    b2.largeIntestine.push(new StoolToken({ mess: 1200, vol: 0, fluidP: 70, bristolStoolScale: 300, skatole: 12 }));
    b2.largeIntestine.push(new StoolToken({ isGas: true, mess: 0.2, vol: 140, skatole: 8, fluidP: 70, bristolStoolScale: 420 }));
    b2.MinGasRelief = 100000;
    w2.tick(2);
    note('incontinenceStatus', runOperation(w2, b2.id, 'status').text);
    note('incontinenceTimeline', runOperation(w2, b2.id, 'timeline', { limit: 20 }).text);
    out.snapIncontinence = clone(w2.toJSON());

    const w3 = new World({ seed: 9 });
    const b3 = w3.ensureBody();
    b3.saturation = 0;
    b3.HungerFactor = 0;
    for (let i = 0; i < 2; i += 1) {
      b3.largeIntestine.push(new StoolToken({ mess: 3500, vol: 0, fluidP: 70, bristolStoolScale: 300, skatole: 1 }));
    }
    b3.toilet.addToStock(new StoolToken({ mess: 4000, vol: 0, fluidP: 70, bristolStoolScale: 300, skatole: 1 }));
    b3.toilet.addToStock(5000);
    out.snapToiletOverflow = clone(w3.toJSON());
    note('statusOverflowClog', runOperation(w3, b3.id, 'status').text);
    note('flushClog', runOperation(w3, b3.id, 'flush').text);
    note('toiletLocked', runOperation(w3, b3.id, 'toilet').text);
    out.snapClog = clone(w3.toJSON());
    note('unblockClog', runOperation(w3, b3.id, 'unblock').text);

    // no toilet body + settings patch error
    const w4 = new World({ seed: 11 });
    const b4 = w4.ensureBody();
    b4.removeToilet();
    note('noToiletStatus', runOperation(w4, b4.id, 'status').text);
    note('noToiletAvailable', runOperation(w4, b4.id, 'toilet_available').text);
    note('noToiletFlush', runOperation(w4, b4.id, 'flush').text);
    note('noToiletUnblock', runOperation(w4, b4.id, 'unblock').text);
    out.settingsNoToilet = getSettingsValues(w4, b4.id);
    try {
      out.settingsNoToiletPatch = applySettingsPatch(w4, b4.id, { 'toilet.locked': true }).ok;
    } catch (error) {
      out.settingsNoToiletPatch = `threw:${error.message}`;
    }
    out.creativeNoToilet = applyCreative(w4, b4.id, { type: 'set', values: { toiletHealth: 10 } });
  }

  // legacy default upgrade
  {
    const legacy = new World({ seed: 2 });
    const legacyBody = legacy.ensureBody('default', 'N', '');
    legacyBody.recordEvent('text', '旧时间线事件');
    legacy.settings.narrationSystemPrompt = LEGACY_NARRATION_SYSTEM_PROMPT;
    const restored = World.fromJSON(clone(legacy.toJSON()));
    out.legacyChanged = upgradeLegacyDefaults(restored);
    out.legacyAgain = upgradeLegacyDefaults(restored);
    out.legacySnap = clone(restored.toJSON());
    out.legacyPromptIsDefault = restored.settings.narrationSystemPrompt === DEFAULT_NARRATION_SYSTEM_PROMPT;
    const custom = new World({ seed: 2 });
    custom.ensureBody('default', 'N', '保留我的人设');
    custom.settings.narrationSystemPrompt = '我的叙事提示词';
    const kept = World.fromJSON(clone(custom.toJSON()));
    out.customChanged = upgradeLegacyDefaults(kept);
    out.customSnap = clone(kept.toJSON());
  }

  // misc direct API checks
  {
    const w5 = new World({ seed: 5 });
    const b5 = w5.ensureBody();
    b5.description = '叙事测试人设';
    b5.urination = 100;
    b5.urinate();
    const urinateEvent = b5.timeline.events.at(-1);
    w5.settings.narrationSystemPrompt = 'SYSTEM {{name}} / {{description}}';
    out.narrationCustom = w5.requestNarrationForEvent(b5.id, urinateEvent.id);
    out.narrationCustomRequests = w5.takeNarrationRequests();
    out.timelineEventJson = b5.timeline.events.at(-1).toDict();
    out.timelineEventTimestamp = b5.timeline.events.at(-1).timestamp;

    // Toilet standalone
    const toilet = new Toilet();
    toilet.addToStock(new StoolToken({ mess: 300, vol: 0, bristolStoolScale: 570 }));
    const r = toilet.flush();
    out.toiletFlush = r;
    const urineToilet = new Toilet();
    urineToilet.addToStock(3000);
    urineToilet.addToStock(1500);
    out.toiletUrineStock = urineToilet.stock.toArray();
    out.toiletUrineOverflow = urineToilet.overflow;
    out.toiletUrineJson = urineToilet.toJSON();

    // StoolToken merge vs Body static merge
    const left = new StoolToken({ mess: 100, fluidP: 70, skatole: 10, bristolStoolScale: 400, elapsed: 3 });
    const right = new StoolToken({ mess: 300, fluidP: 50, skatole: 30, bristolStoolScale: 600, elapsed: 5 });
    out.tokenMerge = { merge: left.merge(right).toJSON(), static: (await import('../../../packages/core/dist/src/index.js')).Body._mergeTokens([left, right]).toJSON() };

    // normalization of event timestamps after day change
    b5.day = 1;
    b5.dayTick = 3661;
    const ev = b5.recordEvent('text', '跨天事件');
    out.crossDayEvent = ev.toJSON();
    worldResetCheck(w5, b5);
  }

  // ------------------------------------------------------------ auto eat / flush
  {
    const wa = new World({ seed: 7 });
    const ba = wa.ensureBody();
    ba.saturation = 10;
    ba.dayTick = 44999; // next tick is 12:30, a meal opportunity
    wa.tick(1);
    out.autoEatSnap = clone(wa.toJSON());
    out.autoEatReport = buildRoleStateReport(wa, ba.id);
    out.autoEatStatus = runOperation(wa, ba.id, 'status').text;
    out.autoEatPresets = runOperation(wa, ba.id, 'presets').text;

    const wf = new World({ seed: 8 });
    const bf = wf.ensureBody();
    bf.inToilet = true;
    bf.toilet.addToStock(new StoolToken({ mess: 100, vol: 0, bristolStoolScale: 570, fluidP: 70, skatole: 5 }));
    wf.tick(1);
    out.autoFlushSnap = clone(wf.toJSON());
    out.autoFlushStatus = runOperation(wf, bf.id, 'toilet').text;

    // Disabled master switch must not auto-select.
    const wd = new World({ seed: 7 });
    const bd = wd.ensureBody();
    wd.settings.autoEatEnabled = false;
    bd.saturation = 10;
    bd.dayTick = 44999;
    wd.tick(1);
    out.autoEatDisabledSnap = clone(wd.toJSON());
    out.autoEatDisabledReport = buildRoleStateReport(wd, bd.id);
  }

  // ------------------------------------------------------------ catalog
  {
    const wc = new World({ seed: 21 });
    const bc = wc.ensureBody();
    const custom = {
      displayName: '测试蜂蜜吐司',
      nutrition: { carbohydrate: 30, protein: 6, fat: 4, vitaminD: 0, hydrogenoxide: 100, fiber: 2 },
      defaultSlice: 10, takeInterval: 8, digestElapse: 20,
      bristol: 5.5, gasPoss: 10, gasVol: 80, urineRatio: 0.3, autoSelect: true,
    };
    out.catalogSave = runOperation(wc, bc.id, 'save_custom_consumable', { custom });
    out.catalogPresetSummary = getPresetSummaries(wc).at(-1);
    out.catalogList = runOperation(wc, bc.id, 'presets').text;
    out.catalogEat = runOperation(wc, bc.id, 'eat', { preset: '测试蜂蜜吐司', count: 2 });
    out.catalogPreview = runOperation(wc, bc.id, 'preview_stool', { preset: '测试蜂蜜吐司' }).text;
    out.catalogToggle = runOperation(wc, bc.id, 'set_auto_select', { name: '白米饭', enabled: false });
    out.catalogToggle2 = runOperation(wc, bc.id, 'set_auto_select', { name: '测试蜂蜜吐司', enabled: false });
    out.catalogSnap = clone(wc.toJSON());
    out.catalogRoles = buildRoleStateReport(wc, bc.id);
    out.catalogErrors = [
      runOperation(wc, bc.id, 'save_custom_consumable', { custom: { displayName: '白米饭' } }),
      runOperation(wc, bc.id, 'save_custom_consumable', { custom: { displayName: '测试蜂蜜吐司', nutrition: custom.nutrition } }),
      runOperation(wc, bc.id, 'save_custom_consumable', { custom: { displayName: 'x', nutrition: { carbohydrate: 1 } } }),
      runOperation(wc, bc.id, 'save_custom_consumable', { custom: { ...custom, displayName: '新名字', originalName: '不存在' } }),
      runOperation(wc, bc.id, 'delete_custom_consumable', { name: '不存在' }),
      runOperation(wc, bc.id, 'set_auto_select', { name: '不存在', enabled: true }),
    ];
    const wc2 = World.fromJSON(clone(wc.toJSON()));
    out.catalogRestored = {
      presets: getPresetSummaries(wc2).at(-1),
      autoSelectPresets: Array.from(wc2.autoSelectPresets),
      customCount: wc2.customConsumables.length,
      eat: runOperation(wc2, bc.id, 'eat', { preset: '测试蜂蜜吐司' }).text,
    };
    const edited = runOperation(wc, bc.id, 'save_custom_consumable', {
      custom: { ...custom, displayName: '测试蜂蜜吐司改', originalName: '测试蜂蜜吐司' },
    });
    out.catalogEdit = edited;
    out.catalogAfterEdit = getPresetSummaries(wc).slice(-2);
    out.catalogDelete = runOperation(wc, bc.id, 'delete_custom_consumable', { name: '测试蜂蜜吐司改' });
    out.catalogAfterDelete = getPresetSummaries(wc).slice(-2);
  }

  out.mainOps = ops;
}

// World.reset keeps settings and nextEventId
function worldResetCheck(w5, b5) {
  const settingsBefore = JSON.stringify(w5.settings);
  const nextIdBefore = w5.nextEventId;
  w5.reset(99);
  out.resetCheck = {
    settingsPreserved: settingsBefore === JSON.stringify(w5.settings),
    bodies: w5.bodies.size,
    nextEventIdKept: w5.nextEventId === nextIdBefore,
    elapsed: w5.elapsed,
  };
}

console.log(JSON.stringify(out));
