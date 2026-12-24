"""supermanure core — Python port of ``@supermanure/core``.

Framework-agnostic simulation core for 超级肥料插件（SuperManure）: foods enter
the dining table, are eaten bite by bite, digested FIFO in the stomach, produce
gas/water/skatole/stool in the large intestine, then resolve through
toilet/incontinence/flush rules. No file, network, timer, LLM or UI dependency:
hosts drive ``World.tick()``, persist snapshots (``to_json`` / ``from_json``),
call models for lazy narration and render the settings schema.

Field names in snapshots, event ``data`` and settings ids intentionally keep
the TypeScript spelling (for example ``UrinaryBladderReflact``,
``DefualtTrimTime``, ``DefecationReflact``): they are part of the cross-language
compatibility contract. Methods use ``snake_case``; TypeScript-compatible
``camelCase`` aliases are installed for migrating adapters.
"""

from __future__ import annotations

from .body import Body
from .catalog import (
    AutoSelectCandidate,
    CatalogMutationResult,
    auto_select_candidates,
    create_consumables_for_world,
    default_auto_select_preset_names,
    delete_custom_consumable,
    get_custom_consumable,
    is_builtin_preset_name,
    save_custom_consumable,
    set_consumable_auto_select,
)
from .commands import (
    EAppendToDiningTable,
    EMenuSelect,
    EToiletAvailable,
    EUnblock,
    Eflush,
    EgetRegistry,
    EatPreset,
    e_append_to_dining_table,
    e_flush,
    e_get_registry,
    e_menu_select,
    e_toilet_available,
    e_unblock,
    eat_preset,
)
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
    SNAPSHOT_VERSION,
    TOILET_FIRST_EXCRETION_TICKS,
    TOILET_POST_FLUSH_TICKS,
    TOILET_PRE_FLUSH_TICKS,
)
from .consumables import (
    Consumable,
    ConsumableRegistry,
    GlycerinSuppository,
    Lactulose,
    Montmorillonite,
    consumable_from_json,
)
from .creative import (
    ECreativeStatus,
    CreativeResult,
    STAT_SPECS,
    apply_creative,
    e_creative_status,
)
from .defaults import (
    DEFAULT_DESCRIPTION,
    DEFAULT_NAME,
    LEGACY_DEFAULT_DESCRIPTION,
    LEGACY_DEFAULT_NAME,
)
from .narration import build_narration_user_prompt
from .nutrition import (
    NUTRITION_FIELDS,
    Nutrition,
    estimate_bristol_stool_scale,
)
from .operations import OPERATION_NAMES, OperationResult, run_operation
from .presets import (
    BRISTOL_FIRM,
    BRISTOL_LOOSE,
    BRISTOL_TOKEN_DEFAULT,
    PRESET_FACTORIES,
    PRESETS,
    apple,
    banana,
    big_water,
    bomb_fired_chicken,
    braised_pork,
    cabbage,
    chicken_breast,
    cod_liver_oil,
    create_preset,
    create_presets,
    dragon_fruit,
    egg,
    energetic_protein,
    fiber_supplement,
    glycerin_suppository,
    lactulose,
    maximum_carbohydrate,
    maximum_carbonhydrate,
    milk,
    montmorillonite,
    nuclear_cod_liver_oil,
    nuclearcod_liver_oil,
    oatmeal,
    preset_names,
    preview_stool,
    recommended_daily,
    register_presets,
    soy_milk,
    spicy_strips,
    steamed_bun,
    super_fiber_supplement,
    sweet_potato,
    water,
    white_rice,
)
from .prompts import (
    DEFAULT_NARRATION_SYSTEM_PROMPT,
    LEGACY_NARRATION_SYSTEM_PROMPT,
    fecal_incontinence_narration_prompt,
    gas_narration_prompt,
    render_narration_system_prompt,
    stool_narration_prompt,
    urinate_narration_prompt,
    urinary_incontinence_narration_prompt,
)
from .rng import Rng, SeededRng
from .schema import (
    SETTINGS_GROUPS,
    ApplySettingsResult,
    SettingsValidationError,
    all_settings_fields,
    apply_settings_patch,
    get_settings_values,
)
from .settings import WorldSettings, create_default_world_settings
from .status import (
    TIMELINE_KIND_LABELS,
    e_agent_status,
    e_consumable_status,
    e_glycerin_suppository_status,
    e_lactulose_status,
    e_montmorillonite_status,
    e_nutrition_status,
    e_preset_list,
    e_stool_token_status,
    e_ticker_status,
    e_timeline,
    e_toilet_status,
    e_world_setting_status,
)
from .stool import (
    BRISTOL_DESCRIPTIONS,
    StoolToken,
    bristol_stool_grade,
    bristol_stool_scale_from_water_percent,
    bristol_water_percent,
    describe_bristol_stool_scale,
    estimate_defecation_ticks,
    format_stool_emission,
    merge_stool_tokens,
    token_deque_from_array,
    token_deque_to_array,
)
from .summary import (
    build_role_state_report,
    dining_table_item_key,
    get_body_summary,
    get_preset_summaries,
    large_intestine_token_key,
    stomach_item_key,
)
from .timeline import Timeline, TimelineEvent
from .toilet import FlushResult, Toilet
from .util import (
    Deque,
    clamp,
    fixed,
    format_duration,
    format_elapsed,
    format_hms,
    get_by_path,
    is_plain_object,
    js_bool,
    js_num,
    pct,
    round_to,
    set_by_path,
)
from .world import (
    NarrationRequest,
    NarrationRequestResult,
    World,
    upgrade_legacy_defaults,
)

__version__ = "0.1.0"

__all__ = [
    # constants / util / rng
    "DAY_TICKS",
    "SNAPSHOT_VERSION",
    "MEAL_TICKS",
    "AUTO_EAT_HUNGER_THRESHOLD",
    "AUTO_EAT_HUNGER_TARGET",
    "AUTO_EAT_MEAL_TARGET",
    "AUTO_DRINK_START_TICK",
    "AUTO_DRINK_END_TICK",
    "AUTO_DRINK_INTERVAL_TICKS",
    "AUTO_DRINK_SLOTS",
    "TOILET_FIRST_EXCRETION_TICKS",
    "TOILET_PRE_FLUSH_TICKS",
    "TOILET_POST_FLUSH_TICKS",
    "INCONTINENCE_TIME_TICKS",
    "Deque",
    "round_to",
    "clamp",
    "fixed",
    "pct",
    "format_hms",
    "format_duration",
    "format_elapsed",
    "get_by_path",
    "set_by_path",
    "is_plain_object",
    "js_bool",
    "js_num",
    "Rng",
    "SeededRng",
    # nutrition / settings / defaults / prompts
    "Nutrition",
    "NUTRITION_FIELDS",
    "estimate_bristol_stool_scale",
    "WorldSettings",
    "create_default_world_settings",
    "DEFAULT_NAME",
    "DEFAULT_DESCRIPTION",
    "LEGACY_DEFAULT_NAME",
    "LEGACY_DEFAULT_DESCRIPTION",
    "DEFAULT_NARRATION_SYSTEM_PROMPT",
    "LEGACY_NARRATION_SYSTEM_PROMPT",
    "render_narration_system_prompt",
    "gas_narration_prompt",
    "stool_narration_prompt",
    "urinate_narration_prompt",
    "urinary_incontinence_narration_prompt",
    "fecal_incontinence_narration_prompt",
    "build_narration_user_prompt",
    # domain
    "StoolToken",
    "BRISTOL_DESCRIPTIONS",
    "bristol_stool_grade",
    "describe_bristol_stool_scale",
    "bristol_water_percent",
    "bristol_stool_scale_from_water_percent",
    "format_stool_emission",
    "estimate_defecation_ticks",
    "merge_stool_tokens",
    "token_deque_to_array",
    "token_deque_from_array",
    "Timeline",
    "TimelineEvent",
    "Toilet",
    "FlushResult",
    "Consumable",
    "GlycerinSuppository",
    "Lactulose",
    "Montmorillonite",
    "ConsumableRegistry",
    "consumable_from_json",
    "Body",
    "World",
    "NarrationRequest",
    "NarrationRequestResult",
    "upgrade_legacy_defaults",
    # presets
    "BRISTOL_FIRM",
    "BRISTOL_LOOSE",
    "BRISTOL_TOKEN_DEFAULT",
    "PRESET_FACTORIES",
    "PRESETS",
    "white_rice",
    "steamed_bun",
    "sweet_potato",
    "oatmeal",
    "egg",
    "chicken_breast",
    "braised_pork",
    "cabbage",
    "apple",
    "banana",
    "dragon_fruit",
    "soy_milk",
    "milk",
    "water",
    "spicy_strips",
    "cod_liver_oil",
    "fiber_supplement",
    "recommended_daily",
    "maximum_carbohydrate",
    "maximum_carbonhydrate",
    "nuclear_cod_liver_oil",
    "nuclearcod_liver_oil",
    "bomb_fired_chicken",
    "energetic_protein",
    "big_water",
    "super_fiber_supplement",
    "glycerin_suppository",
    "lactulose",
    "montmorillonite",
    "preset_names",
    "create_preset",
    "create_presets",
    "register_presets",
    "preview_stool",
    # catalog
    "AutoSelectCandidate",
    "CatalogMutationResult",
    "is_builtin_preset_name",
    "default_auto_select_preset_names",
    "get_custom_consumable",
    "create_consumables_for_world",
    "auto_select_candidates",
    "save_custom_consumable",
    "delete_custom_consumable",
    "set_consumable_auto_select",
    # schema
    "SETTINGS_GROUPS",
    "SettingsValidationError",
    "ApplySettingsResult",
    "all_settings_fields",
    "get_settings_values",
    "apply_settings_patch",
    # status / commands
    "TIMELINE_KIND_LABELS",
    "e_nutrition_status",
    "e_world_setting_status",
    "e_ticker_status",
    "e_stool_token_status",
    "e_toilet_status",
    "e_glycerin_suppository_status",
    "e_lactulose_status",
    "e_montmorillonite_status",
    "e_consumable_status",
    "e_agent_status",
    "e_timeline",
    "e_preset_list",
    "e_toilet_available",
    "e_append_to_dining_table",
    "e_get_registry",
    "e_flush",
    "e_unblock",
    "eat_preset",
    "e_menu_select",
    # operations / summary / creative
    "OPERATION_NAMES",
    "OperationResult",
    "run_operation",
    "dining_table_item_key",
    "stomach_item_key",
    "large_intestine_token_key",
    "get_body_summary",
    "get_preset_summaries",
    "build_role_state_report",
    "STAT_SPECS",
    "CreativeResult",
    "apply_creative",
    "e_creative_status",
]

# ---------------------------------------------------------------------------
# TypeScript-compatible aliases
# ---------------------------------------------------------------------------
# Module-level aliases use the exact names from ``@supermanure/core`` so code
# or documentation written against the TypeScript API keeps working.

import inspect as _inspect  # noqa: E402

runOperation = run_operation
getBodySummary = get_body_summary
getPresetSummaries = get_preset_summaries
buildRoleStateReport = build_role_state_report
isBuiltinPresetName = is_builtin_preset_name
defaultAutoSelectPresetNames = default_auto_select_preset_names
getCustomConsumable = get_custom_consumable
createConsumablesForWorld = create_consumables_for_world
autoSelectCandidates = auto_select_candidates
saveCustomConsumable = save_custom_consumable
deleteCustomConsumable = delete_custom_consumable
setConsumableAutoSelect = set_consumable_auto_select
applySettingsPatch = apply_settings_patch
getSettingsValues = get_settings_values
allSettingsFields = all_settings_fields
applyCreative = apply_creative
upgradeLegacyDefaults = upgrade_legacy_defaults
createDefaultWorldSettings = create_default_world_settings
createPreset = create_preset
createPresets = create_presets
registerPresets = register_presets
previewStool = preview_stool
EpreviewStool = preview_stool
presetNames = preset_names
consumableFromJSON = consumable_from_json
mergeStoolTokens = merge_stool_tokens
tokenDequeToArray = token_deque_to_array
tokenDequeFromArray = token_deque_from_array
formatHMS = format_hms
formatDuration = format_duration
formatElapsed = format_elapsed
estimateBristolStoolScale = estimate_bristol_stool_scale
bristolStoolGrade = bristol_stool_grade
describeBristolStoolScale = describe_bristol_stool_scale
bristolWaterPercent = bristol_water_percent
bristolStoolScaleFromWaterPercent = bristol_stool_scale_from_water_percent
formatStoolEmission = format_stool_emission
estimateDefecationTicks = estimate_defecation_ticks
roundTo = round_to
getByPath = get_by_path
setByPath = set_by_path
isPlainObject = is_plain_object
renderNarrationSystemPrompt = render_narration_system_prompt
buildNarrationUserPrompt = build_narration_user_prompt
gasNarrationPrompt = gas_narration_prompt
stoolNarrationPrompt = stool_narration_prompt
urinateNarrationPrompt = urinate_narration_prompt
urinaryIncontinenceNarrationPrompt = urinary_incontinence_narration_prompt
fecalIncontinenceNarrationPrompt = fecal_incontinence_narration_prompt
whiteRice = white_rice
steamedBun = steamed_bun
sweetPotato = sweet_potato
chickenBreast = chicken_breast
braisedPork = braised_pork
dragonFruit = dragon_fruit
soyMilk = soy_milk
spicyStrips = spicy_strips
codLiverOil = cod_liver_oil
fiberSupplement = fiber_supplement
recommendedDaily = recommended_daily
maximumCarbohydrate = maximum_carbohydrate
maximumCarbonhydrate = maximum_carbohydrate
nuclearCodLiverOil = nuclear_cod_liver_oil
nuclearcodLiverOil = nuclear_cod_liver_oil
bombFiredChicken = bomb_fired_chicken
energeticProtein = energetic_protein
bigWater = big_water
superFiberSupplement = super_fiber_supplement
glycerinSuppository = glycerin_suppository
EatPreset = eat_preset
EMenuSelect = e_menu_select
ENutritionstatus = e_nutrition_status
EWorldSettingstatus = e_world_setting_status
ETickerstatus = e_ticker_status
EStoolTokenstatus = e_stool_token_status
EToiletstatus = e_toilet_status
EGlycerinSuppositorystatus = e_glycerin_suppository_status
ELactuloseStatus = e_lactulose_status
EMontmorillonitestatus = e_montmorillonite_status
EConsumablestatus = e_consumable_status
EAgentstatus = e_agent_status
ETimeline = e_timeline
EPresetList = e_preset_list

_CLASS_ALIASES: dict[type, dict[str, str]] = {
    World: {
        "create_body": "createBody",
        "ensure_body": "ensureBody",
        "get_body": "getBody",
        "record_event": "recordEvent",
        "advance_clock_silently": "advanceClockSilently",
        "request_narration_for_event": "requestNarrationForEvent",
        "take_narration_requests": "takeNarrationRequests",
        "complete_narration": "completeNarration",
        "fail_narration": "failNarration",
        "fail_all_pending_narrations": "failAllPendingNarrations",
        "fail_interrupted_narrations": "failInterruptedNarrations",
        "to_json": "toJSON",
        "from_json": "fromJSON",
    },
    Body: {
        "record_event": "recordEvent",
        "_absolute_tick": "_absoluteTick",
        "advance_clock_silently": "advanceClockSilently",
        "add_consumables_to_dining_table": "addConsumablesToDiningTable",
        "add_consumables_to_menu": "addConsumablesToMenu",
        "day_reset": "DayReset",
        "get_stool_dehydration_resistance": "getStoolDehydrationResistance",
        "get_ticks_since_last_defecation": "getTicksSinceLastDefecation",
        "get_vitamin_d_excess_ratio": "getVitaminDExcessRatio",
        "get_stool_token_split_mess": "getStoolTokenSplitMess",
        "remove_toilet": "removeToilet",
        "solid_mass": "solidMass",
        "emit_gas": "emitGas",
        "incontinent_urine": "incontinentUrine",
        "_decay_saturation": "_decaySaturation",
        "_recover_intestine_defense": "_recoverIntestineDefense",
        "to_json": "toJSON",
        "from_json": "fromJSON",
    },
    Consumable: {"to_json": "toJSON"},
    ConsumableRegistry: {"clone_all": "cloneAll"},
    StoolToken: {
        "to_json": "toJSON",
        "defecate_ticks": "defecateTicks",
        "from_data": "fromJSON",
    },
    TimelineEvent: {
        "to_dict": "toDict",
        "to_json": "toJSON",
        "from_json": "fromJSON",
    },
    Timeline: {
        "set_max_events": "setMaxEvents",
        "to_json": "toJSON",
        "from_json": "fromJSON",
    },
    Toilet: {
        "report_event": "reportEvent",
        "add_to_stock": "addToStock",
        "stored_item_count": "storedItemCount",
        "odor_load": "odorLoad",
        "to_json": "toJSON",
        "from_json": "fromJSON",
    },
    Nutrition: {
        "to_json": "toJSON",
        "to_string": "toString",
        "stool_mess_factor": "stoolMessFactor",
        "saturation_factor": "saturationFactor",
        "from_data": "fromJSON",
    },
    WorldSettings: {"to_json": "toJSON"},
}


def _install_class_aliases() -> None:
    for cls, mapping in _CLASS_ALIASES.items():
        for snake, camel in mapping.items():
            if camel in cls.__dict__ or hasattr(cls, camel):
                continue
            raw = _inspect.getattr_static(cls, snake)
            setattr(cls, camel, raw)


_install_class_aliases()
del _install_class_aliases
