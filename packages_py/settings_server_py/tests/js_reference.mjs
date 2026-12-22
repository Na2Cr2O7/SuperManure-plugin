// Generates the cross-language parity fixture for settings_server_py from the
// TypeScript settings server. Run from the repo root:
//   node packages_py/settings_server_py/tests/js_reference.mjs > packages_py/settings_server_py/tests/fixtures/backend_reference.json
import { World } from '../../../packages/core/dist/src/index.js';
import { WorldSettingsBackend } from '../../../packages/settings-server/dist/src/index.js';

const clone = (value) => (value === undefined ? null : JSON.parse(JSON.stringify(value)));
const out = {};

// ------------------------------------------------------------------ main backend
{
  const world = new World({ rng: { random: () => 0.5 } });
  const body = world.ensureBody('default', 'N', '');
  const first = body.recordEvent('text', '时间线测试事件 A');
  first.llmPrompt = '测试提示词';
  first.llmText = '生成的文本';
  const second = body.recordEvent('eat', '时间线测试事件 B');
  second.llmPrompt = '等待生成';
  const third = body.recordEvent('urinate', '第三层事件');
  third.llmPrompt = '提示 3';
  third.llmError = '生成失败';

  const state = { saved: 0, paused: false, narrated: 0, appliedLog: [] };
  const hooks = {
    title: 'Parity settings',
    description: 'Settings parity description',
    isPaused: () => state.paused,
    pause: () => {
      state.paused = true;
    },
    resume: () => {
      state.paused = false;
    },
    reset: () => {
      world.failAllPendingNarrations('世界已重制');
      world.reset();
      world.ensureBody('default', 'N', '');
    },
    onSettingsApplied: (applied) => {
      state.appliedLog.push([...applied]);
    },
    save: () => {
      state.saved += 1;
    },
    adapterInfo: () => ({ runtime: 'parity', version: '0.1.0' }),
    extraStatus: () => ({
      saved: state.saved,
      paused: state.paused,
      narrated: state.narrated,
      appliedCalls: state.appliedLog.length,
    }),
    onNarrationRequested: () => {
      state.narrated += 1;
    },
  };

  const backend = new WorldSettingsBackend(world, { bodyId: 'default', hooks });

  out.bootstrap = clone(await backend.getBootstrap());
  out.statusBefore = clone(await backend.getStatus());

  out.timelineDefault = clone(await backend.getTimeline());
  out.timelineLimited = clone(await backend.getTimeline({ limit: 2, offset: 1 }));
  out.timelineKind = clone(await backend.getTimeline({ kind: 'eat' }));
  out.timelineKindNoLLM = clone(
    await backend.getTimeline({ kind: 'eat', includeLLM: false }),
  );
  out.timelineEmptyKind = clone(await backend.getTimeline({ kind: '' }));
  out.timelineOffsetPastEnd = clone(await backend.getTimeline({ offset: 100 }));
  out.timelineZeroLimit = clone(await backend.getTimeline({ limit: 0 }));
  out.timelineNegativeLimit = clone(await backend.getTimeline({ limit: -5 }));
  out.timelineHugeLimit = clone(await backend.getTimeline({ limit: 100000 }));

  out.settingsPatch = clone(
    await backend.updateSettings({ 'world.Duplication': 2.5, 'world.tps': 30 }),
  );
  out.settingsInvalid = clone(
    await backend.updateSettings({ 'world.tps': 0, 'body.name': '', 'world.unknown': 1 }),
  );
  out.statusAfterSettings = clone(await backend.getStatus());

  out.pause = clone(await backend.action('pause', {}));
  out.resume = clone(await backend.action('resume', {}));
  out.saveAction = clone(await backend.action('save', {}));

  out.eat = clone(await backend.action('eat', { preset: '白米饭', count: 2 }));
  out.unblock = clone(await backend.action('unblock', {}));
  out.appendRegistry = clone(await backend.action('append_registry', {}));
  out.eatMissingPreset = clone(await backend.action('eat', {}));
  out.eatBadCount = clone(
    await backend.action('eat', { preset: '白米饭', count: true }),
  );

  out.creativeSet = clone(
    await backend.action('creative', {
      type: 'set',
      values: {
        saturation: 42,
        bladderCapacity: 700,
        antiBowelSyndrome: 50,
        intestineDefense: 12.5,
        toiletHealth: 88,
        protein: 77.5,
        fiber: 18,
      },
    }),
  );
  out.creativeInvalid = clone(
    await backend.action('creative', { type: 'set', values: { unknownStat: 1 } }),
  );
  out.creativeAddToken = clone(
    await backend.action('creative', {
      type: 'addToken',
      kind: 'solid',
      mass: 120,
      bristol: 4.2,
      fluidP: 70,
      skatole: 5,
    }),
  );

  out.catalogSave = clone(
    await backend.action('save_custom_consumable', {
      custom: {
        displayName: '测试饭团',
        nutrition: {
          carbohydrate: 20, protein: 5, fat: 3,
          vitaminD: 0, hydrogenoxide: 80, fiber: 2,
        },
        defaultSlice: 4, takeInterval: 5, digestElapse: 7,
        bristol: 4.5, gasPoss: 12, gasVol: 130,
        urineRatio: 0.3, autoSelect: true,
      },
    }),
  );
  out.catalogSetAuto = clone(
    await backend.action('set_auto_select', { name: '白米饭', enabled: false }),
  );
  out.catalogSetCustomAuto = clone(
    await backend.action('set_auto_select', { name: '测试饭团', enabled: false }),
  );
  out.catalogInvalidSave = clone(
    await backend.action('save_custom_consumable', { custom: { displayName: '白米饭' } }),
  );
  out.bootstrapAfterCatalog = clone(await backend.getBootstrap());
  out.catalogDelete = clone(
    await backend.action('delete_custom_consumable', { name: '测试饭团' }),
  );
  out.catalogDeleteMissing = clone(
    await backend.action('delete_custom_consumable', { name: '测试饭团' }),
  );

  out.narrateMissingId = clone(await backend.action('narrate', {}));
  out.narrateNullId = clone(await backend.action('narrate', { eventId: null }));
  out.narrateStringId = clone(await backend.action('narrate', { eventId: '1' }));
  out.narrateAgain = clone(await backend.action('narrate', { eventId: '1' }));
  out.narrateInvalidId = clone(await backend.action('narrate', { eventId: 1.5 }));
  out.unknownAction = clone(await backend.action('teleport', {}));

  out.timelineAfterNarration = clone(await backend.getTimeline({ limit: 10 }));
  out.statusAfterActions = clone(await backend.getStatus());

  out.reset = clone(await backend.action('reset', {}));
  out.timelineAfterReset = clone(await backend.getTimeline());
  out.statusAfterReset = clone(await backend.getStatus());
  out.state = clone(state);
}

// ------------------------------------------------------------------ adapter settings
{
  const world = new World({ rng: { random: () => 0.5 } });
  world.ensureBody('default', 'N', '');
  const adapterSchema = [
    {
      id: 'adapter.narration',
      title: '叙事模型',
      description: '宿主适配器提供的设置',
      fields: [
        { id: 'adapter.model', label: '叙事模型', type: 'string' },
        {
          id: 'adapter.reasoning',
          label: '推理强度',
          type: 'enum',
          options: [
            { value: 'low', label: '低' },
            { value: 'high', label: '高' },
          ],
        },
      ],
    },
  ];
  const adapterValues = { 'adapter.model': 'model-a', 'adapter.reasoning': 'low' };
  const adapterAppliedCalls = [];
  let failSilently = false;
  const adapter = {
    async read() {
      return { schema: adapterSchema, values: { ...adapterValues } };
    },
    async apply(patch) {
      adapterAppliedCalls.push({ ...patch });
      if (failSilently) {
        return { ok: false, applied: [], errors: [], values: { ...adapterValues } };
      }
      const errors = [];
      for (const [key, value] of Object.entries(patch)) {
        if (key === 'adapter.model' && value === 'forbidden') {
          errors.push({ field: key, message: '模型被禁用' });
        }
      }
      if (errors.length > 0) {
        return { ok: false, applied: [], errors, values: { ...adapterValues } };
      }
      for (const [key, value] of Object.entries(patch)) {
        adapterValues[key] = value;
      }
      return {
        ok: true,
        applied: Object.keys(patch),
        errors: [],
        values: { ...adapterValues },
      };
    },
  };
  const notifications = [];
  const backend = new WorldSettingsBackend(world, {
    bodyId: 'default',
    hooks: {
      adapterSettings: adapter,
      onSettingsApplied: (applied) => notifications.push([...applied]),
    },
  });

  out.adapterBootstrap = clone(await backend.getBootstrap());
  out.adapterPatch = clone(
    await backend.updateSettings({
      'world.tps': 45,
      'adapter.model': 'model-b',
      'adapter.reasoning': 'high',
    }),
  );
  out.adapterCoreInvalid = clone(
    await backend.updateSettings({ 'world.tps': 0, 'adapter.model': 'model-c' }),
  );
  out.adapterRejected = clone(
    await backend.updateSettings({ 'adapter.model': 'forbidden' }),
  );
  failSilently = true;
  out.adapterSilentFailure = clone(
    await backend.updateSettings({ 'adapter.model': 'model-x' }),
  );
  failSilently = false;
  out.adapterOnly = clone(
    await backend.updateSettings({ 'adapter.model': 'model-d' }),
  );
  out.adapterNotifications = clone(notifications);
  out.adapterAppliedCalls = clone(adapterAppliedCalls);
  out.adapterStatus = clone(await backend.getStatus());
}

console.log(JSON.stringify(out));
