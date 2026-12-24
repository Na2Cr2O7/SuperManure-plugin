"""World container, clock, RNG, lazy narration and snapshots (mirrors ``world.ts``)."""

from __future__ import annotations

import math
import random as _random
from dataclasses import dataclass
from typing import Any

from .body import Body
from .catalog import default_auto_select_preset_names, is_builtin_preset_name
from .constants import SNAPSHOT_VERSION
from .consumables import Consumable, ConsumableRegistry, consumable_from_json
from .defaults import (
    DEFAULT_DESCRIPTION,
    DEFAULT_NAME,
    LEGACY_DEFAULT_DESCRIPTION,
    LEGACY_DEFAULT_NAME,
)
from .narration import build_narration_user_prompt
from .nutrition import Nutrition
from .prompts import (
    DEFAULT_NARRATION_SYSTEM_PROMPT,
    LEGACY_NARRATION_SYSTEM_PROMPT,
    render_narration_system_prompt,
)
from .rng import Rng, SeededRng
from .settings import WorldSettings, create_default_world_settings
from .timeline import TimelineEvent
from .util import is_number, js_num, js_trunc


@dataclass
class NarrationRequest:
    eventId: int
    bodyId: str
    prompt: str
    system: str
    kind: str

    @property
    def event_id(self) -> int:
        return self.eventId

    @property
    def body_id(self) -> str:
        return self.bodyId

    def to_dict(self) -> dict[str, Any]:
        return {
            "eventId": self.eventId,
            "bodyId": self.bodyId,
            "prompt": self.prompt,
            "system": self.system,
            "kind": self.kind,
        }


@dataclass
class NarrationRequestResult:
    ok: bool
    text: str

    def to_dict(self) -> dict[str, Any]:
        return {"ok": self.ok, "text": self.text}


class World:
    def __init__(
        self,
        options: Any = None,
        *,
        seed: int | None = None,
        rng: Rng | None = None,
        settings: WorldSettings | dict[str, Any] | None = None,
    ) -> None:
        if is_number(options):
            if seed is None:
                seed = options
            options = None
        if isinstance(options, dict):
            if seed is None:
                seed = options.get("seed")
            if rng is None:
                rng = options.get("rng")
            if settings is None:
                settings = options.get("settings")

        self.settings: WorldSettings = create_default_world_settings()
        if settings is not None:
            self._apply_settings(settings)
        self.bodies: dict[str, Body] = {}
        self.rng: Rng = rng if rng is not None else SeededRng(seed)
        self.registry = ConsumableRegistry()
        self.elapsed = 0
        self.nextEventId = 1
        #: Insertion-ordered set of built-in names allowed for auto-selection.
        self.autoSelectPresets: dict[str, None] = dict.fromkeys(
            default_auto_select_preset_names(), None
        )
        self.customConsumables: list[Consumable] = []
        self._pendingNarrations: list[NarrationRequest] = []

    def _apply_settings(self, incoming: WorldSettings | dict[str, Any]) -> None:
        if isinstance(incoming, WorldSettings):
            values: dict[str, Any] = {
                "tps": incoming.tps,
                "autoEatEnabled": incoming.autoEatEnabled,
                "Duplication": incoming.Duplication,
                "oneDayNutrition": incoming.oneDayNutrition,
                "vitaminDExcessThreshold": incoming.vitaminDExcessThreshold,
                "MaxStoolTokensPerSplit": incoming.MaxStoolTokensPerSplit,
                "TimelineMaxEvents": incoming.TimelineMaxEvents,
                "narrationSystemPrompt": incoming.narrationSystemPrompt,
            }
        else:
            values = dict(incoming)
        need = values.get("oneDayNutrition")
        if need is not None:
            self.settings.oneDayNutrition = (
                need if isinstance(need, Nutrition) else Nutrition.from_data(need)
            )
        for key, value in values.items():
            if key == "oneDayNutrition":
                continue
            setattr(self.settings, key, value)

    def create_body(
        self,
        id: str = "default",
        name: str = DEFAULT_NAME,
        description: str = DEFAULT_DESCRIPTION,
    ) -> Body:
        if id in self.bodies:
            raise ValueError(f"body already exists: {id}")
        body = Body(self, id, name, description)
        self.bodies[id] = body
        return body

    def ensure_body(
        self,
        id: str = "default",
        name: str = DEFAULT_NAME,
        description: str = DEFAULT_DESCRIPTION,
    ) -> Body:
        existing = self.bodies.get(id)
        return existing if existing is not None else self.create_body(id, name, description)

    def get_body(self, id: str = "default") -> Body:
        body = self.bodies.get(id)
        if body is None:
            raise ValueError(f"body not found: {id}")
        return body

    def reset(self, seed: int | None = None) -> None:
        """Clear the simulated world while keeping the tuned world settings.
        Event ids stay monotonic so an in-flight narration can never resolve
        against an unrelated event created after the reset."""
        self.bodies.clear()
        self.registry = ConsumableRegistry()
        self.rng = SeededRng(seed)
        self.elapsed = 0
        self._pendingNarrations = []

    def record_event(
        self,
        body: Body,
        kind: str,
        text: str,
        data: dict[str, Any] | None = None,
    ) -> TimelineEvent:
        event_id = self.nextEventId
        self.nextEventId += 1
        return body.timeline.record(
            event_id,
            body._absolute_tick(),
            kind,
            text,
            {} if data is None else data,
        )

    def tick(self, ticks: float = 1) -> None:
        n = max(0, js_trunc(ticks))
        for _ in range(n):
            self.elapsed += 1
            for body in list(self.bodies.values()):
                body.tick()

    def advance_clock_silently(self, ticks: float) -> None:
        """Jump the shared clock without running any per-tick simulation (used
        for toilet visit and incontinence time costs). Every body clock is
        advanced by the same amount so their absolute ticks stay aligned with
        elapsed."""
        delta = max(0, js_trunc(ticks))
        if delta == 0:
            return
        self.elapsed += delta
        for body in self.bodies.values():
            body.advance_clock_silently(delta)

    def request_narration_for_event(
        self,
        body_id: str,
        event_id: int,
    ) -> NarrationRequestResult:
        """Lazy narration: only an explicit request for one timeline event queues
        an LLM call. The user prompt is rebuilt from stored event data at request
        time."""
        body = self.bodies.get(body_id)
        if body is None:
            return NarrationRequestResult(False, f"身体不存在：{body_id}")
        event = next((item for item in body.timeline.events if item.id == event_id), None)
        if event is None:
            return NarrationRequestResult(False, f"事件 #{event_id} 不存在或已被时间线丢弃。")
        if event.llm_pending:
            return NarrationRequestResult(False, f"事件 #{event_id} 的叙事文本正在生成中。")
        prompt = build_narration_user_prompt(body, event)
        system = render_narration_system_prompt(
            self.settings.narrationSystemPrompt,
            body.name,
            body.description,
        )
        event.llmPrompt = prompt
        event.llmText = None
        event.llmError = None
        body.lastGenerationError = None
        self._pendingNarrations.append(
            NarrationRequest(
                eventId=event.id,
                bodyId=body.id,
                prompt=prompt,
                system=system,
                kind=event.kind,
            )
        )
        return NarrationRequestResult(True, f"已请求为事件 #{event_id} 生成叙事文本。")

    def take_narration_requests(self) -> list[NarrationRequest]:
        if not self._pendingNarrations:
            return []
        pending = self._pendingNarrations
        self._pendingNarrations = []
        return pending

    def _locate_event(
        self,
        body_id: str,
        event_id: int,
    ) -> tuple[Body, TimelineEvent | None] | None:
        body = self.bodies.get(body_id)
        if body is None:
            return None
        event = next((item for item in body.timeline.events if item.id == event_id), None)
        return body, event

    def complete_narration(self, body_id: str, event_id: int, text: str) -> bool:
        found = self._locate_event(body_id, event_id)
        if found is None:
            return False
        body, event = found
        body.lastMessage = text
        body.lastGenerationError = None
        if event is not None:
            event.llmText = text
            event.llmError = None
        return event is not None

    def fail_narration(self, body_id: str, event_id: int, error: str) -> None:
        found = self._locate_event(body_id, event_id)
        if found is None:
            return
        body, event = found
        body.lastGenerationError = error
        if event is not None:
            event.llmError = error

    def fail_all_pending_narrations(self, reason: str) -> None:
        pending = self._pendingNarrations
        self._pendingNarrations = []
        for request in pending:
            self.fail_narration(request.bodyId, request.eventId, reason)

    def fail_interrupted_narrations(self) -> None:
        for body in self.bodies.values():
            for event in body.timeline.events:
                if event.llm_pending:
                    event.llmError = "生成被中断（宿主重启）"

    def to_json(self) -> dict[str, Any]:
        rng_state = (
            self.rng.snapshot()
            if isinstance(self.rng, SeededRng)
            else math.floor(_random.random() * 0xFFFFFFFF)
        )
        return {
            "version": SNAPSHOT_VERSION,
            "settings": {
                "tps": self.settings.tps,
                "autoEatEnabled": self.settings.autoEatEnabled,
                "Duplication": self.settings.Duplication,
                "oneDayNutrition": self.settings.oneDayNutrition.to_json(),
                "vitaminDExcessThreshold": self.settings.vitaminDExcessThreshold,
                "MaxStoolTokensPerSplit": self.settings.MaxStoolTokensPerSplit,
                "TimelineMaxEvents": self.settings.TimelineMaxEvents,
                "narrationSystemPrompt": self.settings.narrationSystemPrompt,
            },
            "bodies": [body.to_json() for body in self.bodies.values()],
            "registry": [item.to_json() for item in self.registry.list()],
            "rngState": rng_state,
            "elapsed": self.elapsed,
            "nextEventId": self.nextEventId,
            "autoSelectPresets": list(self.autoSelectPresets.keys()),
            "customConsumables": [item.to_json() for item in self.customConsumables],
        }

    toJSON = to_json

    @staticmethod
    def from_json(raw: Any) -> "World":
        if not isinstance(raw, dict):
            raise ValueError("invalid world snapshot")
        data = raw
        version = data.get("version")
        if version is not None and version != SNAPSHOT_VERSION:
            raise ValueError(f"unsupported world snapshot version: {js_num(version)}")
        settings = create_default_world_settings()
        raw_settings = data.get("settings")
        if isinstance(raw_settings, dict):
            st = raw_settings
            settings.tps = st["tps"] if st.get("tps") is not None else settings.tps
            settings.autoEatEnabled = (
                st["autoEatEnabled"]
                if st.get("autoEatEnabled") is not None
                else settings.autoEatEnabled
            )
            settings.Duplication = (
                st["Duplication"] if st.get("Duplication") is not None else settings.Duplication
            )
            settings.oneDayNutrition = (
                Nutrition.from_data(st["oneDayNutrition"])
                if st.get("oneDayNutrition") is not None
                else settings.oneDayNutrition
            )
            settings.vitaminDExcessThreshold = (
                st["vitaminDExcessThreshold"]
                if st.get("vitaminDExcessThreshold") is not None
                else settings.vitaminDExcessThreshold
            )
            settings.MaxStoolTokensPerSplit = (
                st["MaxStoolTokensPerSplit"]
                if st.get("MaxStoolTokensPerSplit") is not None
                else settings.MaxStoolTokensPerSplit
            )
            settings.TimelineMaxEvents = (
                st["TimelineMaxEvents"]
                if st.get("TimelineMaxEvents") is not None
                else settings.TimelineMaxEvents
            )
            settings.narrationSystemPrompt = (
                st["narrationSystemPrompt"]
                if st.get("narrationSystemPrompt") is not None
                else settings.narrationSystemPrompt
            )
        world = World(settings=settings)
        rng_state = data.get("rngState")
        world.rng = SeededRng.from_state(1 if rng_state is None else rng_state)
        elapsed = data.get("elapsed")
        world.elapsed = 0 if elapsed is None else elapsed
        next_event_id = data.get("nextEventId")
        world.nextEventId = 1 if next_event_id is None else next_event_id
        raw_presets = data.get("autoSelectPresets")
        if isinstance(raw_presets, list):
            world.autoSelectPresets = dict.fromkeys(
                name
                for name in raw_presets
                if isinstance(name, str) and is_builtin_preset_name(name)
            )
        else:
            world.autoSelectPresets = dict.fromkeys(
                default_auto_select_preset_names(), None
            )
        for raw_item in data.get("customConsumables") or []:
            if not isinstance(raw_item, dict):
                continue
            item = consumable_from_json(raw_item)
            if item.kind != "consumable" or item.displayName.strip() == "":
                continue
            if is_builtin_preset_name(item.displayName):
                continue
            if any(
                existing.displayName == item.displayName
                for existing in world.customConsumables
            ):
                continue
            world.customConsumables.append(item)
        for raw_body in data.get("bodies") or []:
            body = Body.from_json(world, raw_body)
            world.bodies[body.id] = body
        if not world.bodies:
            world.create_body()
        for item in data.get("registry") or []:
            world.registry.register(consumable_from_json(item))
        world.fail_interrupted_narrations()
        return world

    fromJSON = from_json


def upgrade_legacy_defaults(world: World) -> bool:
    """Upgrade snapshots made before the bundled persona and number-averse
    narration prompt. Only untouched legacy defaults are changed; custom names,
    descriptions, and prompts are left exactly as stored. Call this explicitly
    after loading a user's snapshot so plain JSON round-trips stay deterministic."""
    changed = False
    if world.settings.narrationSystemPrompt == LEGACY_NARRATION_SYSTEM_PROMPT:
        world.settings.narrationSystemPrompt = DEFAULT_NARRATION_SYSTEM_PROMPT
        changed = True
    for body in world.bodies.values():
        if (
            body.name == LEGACY_DEFAULT_NAME
            and body.description.strip() == LEGACY_DEFAULT_DESCRIPTION
        ):
            body.name = DEFAULT_NAME
            body.description = DEFAULT_DESCRIPTION
            changed = True
    return changed


upgradeLegacyDefaults = upgrade_legacy_defaults
