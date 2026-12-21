"""Preset consumable factories (mirrors ``presets.ts``)."""

from __future__ import annotations

import json
from typing import Any, Callable

from .consumables import (
    Consumable,
    ConsumableRegistry,
    GlycerinSuppository,
    Lactulose,
    Montmorillonite,
)
from .nutrition import Nutrition
from .settings import WorldSettings, create_default_world_settings
from .stool import StoolToken
from .util import js_trunc, is_number

BRISTOL_FIRM = 300
BRISTOL_LOOSE = 650
BRISTOL_TOKEN_DEFAULT = 420

PresetFactory = Callable[..., Consumable]


def _make(
    display_name: str,
    nutrition: Nutrition,
    *,
    DefaultSlice: int | None = None,
    TakeInterval: int | None = None,
    DigestElapse: int | None = None,
    GasPoss: float | None = None,
    GasVol: float | None = None,
    bristolStoolScale: float | None = None,
    UrineRatio: float | None = None,
    urination: float | None = None,
    autoSelect: bool | None = None,
) -> Consumable:
    c = Consumable(display_name, nutrition, urination)
    c.DefaultSlice = 20 if DefaultSlice is None else DefaultSlice
    c.slice = c.DefaultSlice
    c.TakeInterval = 12 if TakeInterval is None else TakeInterval
    c.DigestElapse = 30 if DigestElapse is None else DigestElapse
    c.GasPoss = 25.0 if GasPoss is None else GasPoss
    c.GasVol = 200.0 if GasVol is None else GasVol
    c.bristolStoolScale = 570 if bristolStoolScale is None else bristolStoolScale
    c.UrineRatio = 0.25 if UrineRatio is None else UrineRatio
    c.autoSelect = True if autoSelect is None else autoSelect
    if urination is None:
        c.urination = nutrition.hydrogenoxide * c.UrineRatio
    return c


DEFAULT_SETTINGS = create_default_world_settings()


# ---------------------------------------------------------------- 主食
def white_rice(settings: WorldSettings | None = None) -> Consumable:
    return _make(
        "白米饭",
        Nutrition(
            {
                "carbohydrate": 56,
                "protein": 5,
                "fat": 0.6,
                "vitaminD": 0,
                "hydrogenoxide": 230,
                "fiber": 0.6,
            }
        ),
        GasPoss=10,
        GasVol=120,
    )


def steamed_bun(settings: WorldSettings | None = None) -> Consumable:
    return _make(
        "馒头",
        Nutrition(
            {
                "carbohydrate": 47,
                "protein": 7,
                "fat": 1,
                "vitaminD": 0,
                "hydrogenoxide": 47,
                "fiber": 1.3,
            }
        ),
        GasPoss=12,
        GasVol=150,
    )


def sweet_potato(settings: WorldSettings | None = None) -> Consumable:
    return _make(
        "红薯",
        Nutrition(
            {
                "carbohydrate": 41,
                "protein": 2.4,
                "fat": 0.2,
                "vitaminD": 0,
                "hydrogenoxide": 154,
                "fiber": 3,
            }
        ),
        GasPoss=50,
        GasVol=350,
        bristolStoolScale=600,
    )


def oatmeal(settings: WorldSettings | None = None) -> Consumable:
    return _make(
        "燕麦粥",
        Nutrition(
            {
                "carbohydrate": 20,
                "protein": 4,
                "fat": 2,
                "vitaminD": 0,
                "hydrogenoxide": 255,
                "fiber": 3,
            }
        ),
        TakeInterval=8,
        DigestElapse=20,
        GasPoss=30,
        GasVol=220,
    )


# ---------------------------------------------------------------- 蛋白
def egg(settings: WorldSettings | None = None) -> Consumable:
    return _make(
        "鸡蛋",
        Nutrition(
            {
                "carbohydrate": 1,
                "protein": 13,
                "fat": 9,
                "vitaminD": 2,
                "hydrogenoxide": 75,
                "fiber": 0,
            }
        ),
        GasPoss=8,
        GasVol=100,
        bristolStoolScale=420,
    )


def chicken_breast(settings: WorldSettings | None = None) -> Consumable:
    return _make(
        "鸡胸肉",
        Nutrition(
            {
                "carbohydrate": 0,
                "protein": 30,
                "fat": 5,
                "vitaminD": 0,
                "hydrogenoxide": 90,
                "fiber": 0,
            }
        ),
        GasPoss=8,
        GasVol=100,
        bristolStoolScale=400,
    )


def braised_pork(settings: WorldSettings | None = None) -> Consumable:
    return _make(
        "红烧肉",
        Nutrition(
            {
                "carbohydrate": 5,
                "protein": 15,
                "fat": 40,
                "vitaminD": 0,
                "hydrogenoxide": 60,
                "fiber": 0,
            }
        ),
        DigestElapse=45,
        GasPoss=15,
        GasVol=180,
        bristolStoolScale=BRISTOL_LOOSE - 30,
    )


# ---------------------------------------------------------------- 蔬果
def cabbage(settings: WorldSettings | None = None) -> Consumable:
    return _make(
        "白菜",
        Nutrition(
            {
                "carbohydrate": 6,
                "protein": 3,
                "fat": 0.2,
                "vitaminD": 0,
                "hydrogenoxide": 285,
                "fiber": 3,
            }
        ),
        TakeInterval=8,
        GasPoss=35,
        GasVol=250,
        bristolStoolScale=520,
    )


def apple(settings: WorldSettings | None = None) -> Consumable:
    return _make(
        "苹果",
        Nutrition(
            {
                "carbohydrate": 27,
                "protein": 0.5,
                "fat": 0.3,
                "vitaminD": 0,
                "hydrogenoxide": 170,
                "fiber": 4,
            }
        ),
        GasPoss=20,
        GasVol=180,
        bristolStoolScale=550,
    )


def banana(settings: WorldSettings | None = None) -> Consumable:
    return _make(
        "香蕉",
        Nutrition(
            {
                "carbohydrate": 27,
                "protein": 1.3,
                "fat": 0.4,
                "vitaminD": 0,
                "hydrogenoxide": 90,
                "fiber": 3,
            }
        ),
        GasPoss=12,
        GasVol=120,
        bristolStoolScale=350,
    )


def dragon_fruit(settings: WorldSettings | None = None) -> Consumable:
    return _make(
        "火龙果",
        Nutrition(
            {
                "carbohydrate": 26,
                "protein": 2,
                "fat": 0.4,
                "vitaminD": 0,
                "hydrogenoxide": 170,
                "fiber": 3.4,
            }
        ),
        GasPoss=28,
        GasVol=220,
        bristolStoolScale=BRISTOL_LOOSE,
    )


# ---------------------------------------------------------------- 饮品
def soy_milk(settings: WorldSettings | None = None) -> Consumable:
    return _make(
        "豆浆",
        Nutrition(
            {
                "carbohydrate": 6,
                "protein": 9,
                "fat": 5,
                "vitaminD": 0,
                "hydrogenoxide": 290,
                "fiber": 1,
            }
        ),
        TakeInterval=8,
        DigestElapse=20,
        GasPoss=45,
        GasVol=300,
        bristolStoolScale=540,
    )


def milk(settings: WorldSettings | None = None) -> Consumable:
    return _make(
        "牛奶",
        Nutrition(
            {
                "carbohydrate": 12,
                "protein": 8,
                "fat": 8,
                "vitaminD": 2.5,
                "hydrogenoxide": 220,
                "fiber": 0,
            }
        ),
        TakeInterval=8,
        DigestElapse=20,
        GasPoss=18,
        GasVol=160,
        bristolStoolScale=550,
    )


def water(settings: WorldSettings | None = None) -> Consumable:
    return _make(
        "白开水",
        Nutrition(
            {
                "carbohydrate": 0,
                "protein": 0,
                "fat": 0,
                "vitaminD": 0,
                "hydrogenoxide": 500,
                "fiber": 0,
            }
        ),
        DefaultSlice=10,
        TakeInterval=6,
        DigestElapse=10,
        GasPoss=0,
        GasVol=0,
    )


# ---------------------------------------------------------------- 刺激 / 保健
def spicy_strips(settings: WorldSettings | None = None) -> Consumable:
    return _make(
        "辣条",
        Nutrition(
            {
                "carbohydrate": 45,
                "protein": 8,
                "fat": 20,
                "vitaminD": 0,
                "hydrogenoxide": 20,
                "fiber": 3,
            }
        ),
        DigestElapse=40,
        GasPoss=35,
        GasVol=260,
        bristolStoolScale=BRISTOL_LOOSE - 30,
    )


def cod_liver_oil(settings: WorldSettings | None = None) -> Consumable:
    return _make(
        "鱼肝油",
        Nutrition(
            {
                "carbohydrate": 0,
                "protein": 0,
                "fat": 10,
                "vitaminD": 20,
                "hydrogenoxide": 0,
                "fiber": 0,
            }
        ),
        DefaultSlice=10,
        TakeInterval=4,
        DigestElapse=20,
        GasPoss=0,
        GasVol=0,
        bristolStoolScale=BRISTOL_TOKEN_DEFAULT,
    )


def fiber_supplement(settings: WorldSettings | None = None) -> Consumable:
    return _make(
        "膳食纤维补剂",
        Nutrition(
            {
                "carbohydrate": 1,
                "protein": 0,
                "fat": 0,
                "vitaminD": 0,
                "hydrogenoxide": 2,
                "fiber": 6,
            }
        ),
        DefaultSlice=2,
        TakeInterval=8,
        DigestElapse=25,
    )


# ---------------------------------------------------------------- 创造模式
def recommended_daily(settings: WorldSettings | None = None) -> Consumable:
    active = DEFAULT_SETTINGS if settings is None else settings
    need = active.oneDayNutrition
    return _make(
        "推荐一日膳食",
        Nutrition(
            {
                "carbohydrate": need.carbohydrate,
                "protein": need.protein,
                "fat": need.fat,
                "vitaminD": need.vitaminD,
                "hydrogenoxide": need.hydrogenoxide,
                "fiber": need.fiber,
            }
        ),
        autoSelect=False,
    )


def maximum_carbohydrate(settings: WorldSettings | None = None) -> Consumable:
    return _make(
        "超级碳水大炸弹",
        Nutrition(
            {
                "carbohydrate": 542,
                "protein": 0,
                "fat": 0,
                "vitaminD": 0,
                "hydrogenoxide": 0,
                "fiber": 0,
            }
        ),
        GasPoss=10,
        GasVol=120,
        autoSelect=False,
    )


def nuclear_cod_liver_oil(settings: WorldSettings | None = None) -> Consumable:
    return _make(
        "核能鱼肝油",
        Nutrition(
            {
                "carbohydrate": 0,
                "protein": 0,
                "fat": 0,
                "vitaminD": 100,
                "hydrogenoxide": 0,
                "fiber": 0,
            }
        ),
        DefaultSlice=10,
        TakeInterval=4,
        DigestElapse=20,
        GasPoss=0,
        GasVol=0,
        bristolStoolScale=BRISTOL_TOKEN_DEFAULT,
        autoSelect=False,
    )


def bomb_fired_chicken(settings: WorldSettings | None = None) -> Consumable:
    return _make(
        "轰炸大炸鸡",
        Nutrition(
            {
                "carbohydrate": 0,
                "protein": 0,
                "fat": 350,
                "vitaminD": 0,
                "hydrogenoxide": 0,
                "fiber": 0,
            }
        ),
        GasPoss=8,
        GasVol=100,
        bristolStoolScale=400,
        autoSelect=False,
    )


def energetic_protein(settings: WorldSettings | None = None) -> Consumable:
    return _make(
        "聚能大蛋白糕",
        Nutrition(
            {
                "carbohydrate": 0,
                "protein": 400,
                "fat": 0,
                "vitaminD": 0,
                "hydrogenoxide": 0,
                "fiber": 0,
            }
        ),
        GasPoss=8,
        GasVol=100,
        bristolStoolScale=400,
        autoSelect=False,
    )


def big_water(settings: WorldSettings | None = None) -> Consumable:
    return _make(
        "白开水(大容量)",
        Nutrition(
            {
                "carbohydrate": 0,
                "protein": 0,
                "fat": 0,
                "vitaminD": 0,
                "hydrogenoxide": 4000,
                "fiber": 0,
            }
        ),
        DefaultSlice=20,
        TakeInterval=1,
        DigestElapse=10,
        GasPoss=0,
        GasVol=0,
        autoSelect=False,
    )


def super_fiber_supplement(settings: WorldSettings | None = None) -> Consumable:
    return _make(
        "超级膳食纤维补剂",
        Nutrition(
            {
                "carbohydrate": 0,
                "protein": 0,
                "fat": 0,
                "vitaminD": 0,
                "hydrogenoxide": 0,
                "fiber": 700,
            }
        ),
        autoSelect=False,
    )


# Old spellings kept as aliases.
maximum_carbonhydrate = maximum_carbohydrate
nuclearcod_liver_oil = nuclear_cod_liver_oil


# ---------------------------------------------------------------- 药品
def glycerin_suppository(settings: WorldSettings | None = None) -> Consumable:
    return GlycerinSuppository()


def lactulose(settings: WorldSettings | None = None) -> Consumable:
    return Lactulose()


def montmorillonite(settings: WorldSettings | None = None) -> Consumable:
    return Montmorillonite()


# ---------------------------------------------------------------- 目录
PRESET_FACTORIES: dict[str, PresetFactory] = {
    white_rice().displayName: white_rice,
    steamed_bun().displayName: steamed_bun,
    sweet_potato().displayName: sweet_potato,
    oatmeal().displayName: oatmeal,
    egg().displayName: egg,
    chicken_breast().displayName: chicken_breast,
    braised_pork().displayName: braised_pork,
    cabbage().displayName: cabbage,
    apple().displayName: apple,
    banana().displayName: banana,
    dragon_fruit().displayName: dragon_fruit,
    soy_milk().displayName: soy_milk,
    milk().displayName: milk,
    water().displayName: water,
    spicy_strips().displayName: spicy_strips,
    cod_liver_oil().displayName: cod_liver_oil,
    fiber_supplement().displayName: fiber_supplement,
    recommended_daily().displayName: recommended_daily,
    maximum_carbohydrate().displayName: maximum_carbohydrate,
    nuclear_cod_liver_oil().displayName: nuclear_cod_liver_oil,
    energetic_protein().displayName: energetic_protein,
    bomb_fired_chicken().displayName: bomb_fired_chicken,
    big_water().displayName: big_water,
    super_fiber_supplement().displayName: super_fiber_supplement,
    glycerin_suppository().displayName: glycerin_suppository,
    lactulose().displayName: lactulose,
    montmorillonite().displayName: montmorillonite,
}

PRESETS = PRESET_FACTORIES


def preset_names() -> list[str]:
    return list(PRESET_FACTORIES.keys())


def create_preset(
    name: str,
    count: float = 1,
    settings: WorldSettings | None = None,
) -> list[Consumable]:
    factory = PRESET_FACTORIES.get(name)
    if factory is None:
        raise ValueError(
            f"未知预设 {json.dumps(name, ensure_ascii=False)}；可选：{'、'.join(preset_names())}"
        )
    active = DEFAULT_SETTINGS if settings is None else settings
    n = max(0, js_trunc(count)) if is_number(count) else 0
    return [factory(active) for _ in range(n)]


def create_presets(
    count: float = 1,
    settings: WorldSettings | None = None,
) -> list[Consumable]:
    active = DEFAULT_SETTINGS if settings is None else settings
    n = max(0, js_trunc(count)) if is_number(count) else 0
    out: list[Consumable] = []
    for _ in range(n):
        for factory in PRESET_FACTORIES.values():
            out.append(factory(active))
    return out


def register_presets(target: Any) -> list[Consumable]:
    items = create_presets(1, target.settings)
    for item in items:
        target.registry.register(item)
    return items


def preview_stool(
    consumable: Consumable,
    settings: WorldSettings | None = None,
) -> StoolToken:
    active = DEFAULT_SETTINGS if settings is None else settings
    token = StoolToken()
    token.mess = consumable.DefectateMess * active.Duplication
    token.vol = 0.0
    token.bristolStoolScale = consumable.bristolStoolScale
    return token


e_preview_stool = preview_stool
EpreviewStool = preview_stool
