"""Timeline events and bounded event log (mirrors ``timeline.ts``)."""

from __future__ import annotations

import math
from typing import Any, Iterator, Mapping

from .constants import DAY_TICKS
from .util import format_hms


class TimelineEvent:
    id: int
    tick: int
    kind: str
    text: str
    data: dict[str, Any]
    llmPrompt: str | None
    llmText: str | None
    llmError: str | None

    def __init__(
        self,
        init: Mapping[str, Any] | None = None,
        **overrides: Any,
    ) -> None:
        data: dict[str, Any] = {}
        if init is not None:
            data.update(init)
        data.update(overrides)

        def pick(key: str, default: Any) -> Any:
            value = data.get(key)
            return default if value is None else value

        self.id = pick("id", 0)
        self.tick = pick("tick", 0)
        self.kind = pick("kind", "text")
        self.text = pick("text", "")
        raw_data = data.get("data")
        self.data = dict(raw_data) if isinstance(raw_data, Mapping) else {}
        self.llmPrompt = data.get("llmPrompt")
        self.llmText = data.get("llmText")
        self.llmError = data.get("llmError")

    @property
    def day(self) -> int:
        return int(math.floor(self.tick / DAY_TICKS)) + 1

    @property
    def timestamp(self) -> str:
        return f"第{self.day}天 {format_hms(self.tick % DAY_TICKS)}"

    @property
    def llm_pending(self) -> bool:
        return self.llmPrompt is not None and self.llmText is None and self.llmError is None

    @property
    def llmPending(self) -> bool:
        return self.llm_pending

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "tick": self.tick,
            "kind": self.kind,
            "text": self.text,
            "data": dict(self.data),
            "llmPrompt": self.llmPrompt,
            "llmText": self.llmText,
            "llmError": self.llmError,
        }

    toDict = to_dict

    def to_json(self) -> dict[str, Any]:
        return self.to_dict()

    toJSON = to_json

    @staticmethod
    def from_json(raw: Mapping[str, Any] | None) -> "TimelineEvent":
        raw = raw or {}
        return TimelineEvent(
            {
                "id": raw.get("id") if raw.get("id") is not None else 0,
                "tick": raw.get("tick") if raw.get("tick") is not None else 0,
                "kind": raw.get("kind") if raw.get("kind") is not None else "text",
                "text": raw.get("text") if raw.get("text") is not None else "",
                "data": raw.get("data") if raw.get("data") is not None else {},
                "llmPrompt": raw.get("llmPrompt"),
                "llmText": raw.get("llmText"),
                "llmError": raw.get("llmError"),
            }
        )

    fromJSON = from_json


class Timeline:
    events: list[TimelineEvent]
    maxEvents: int
    dropped: int

    def __init__(self, max_events: int = 1000) -> None:
        self.events = []
        self.maxEvents = max_events
        self.dropped = 0

    def add(self, event: TimelineEvent) -> TimelineEvent:
        self.events.append(event)
        self._trim()
        return event

    def _trim(self) -> None:
        if self.maxEvents > 0 and len(self.events) > self.maxEvents:
            excess = len(self.events) - self.maxEvents
            del self.events[:excess]
            self.dropped += excess

    def set_max_events(self, max_events: int) -> None:
        self.maxEvents = max_events
        self._trim()

    def record(
        self,
        event_id: int,
        tick: int,
        kind: str,
        text: str,
        data: dict[str, Any] | None = None,
    ) -> TimelineEvent:
        return self.add(
            TimelineEvent(
                {
                    "id": event_id,
                    "tick": tick,
                    "kind": kind,
                    "text": text,
                    "data": {} if data is None else data,
                    "llmPrompt": None,
                    "llmText": None,
                    "llmError": None,
                }
            )
        )

    def recent(
        self,
        limit: int | None = None,
        kind: str | None = None,
        since_tick: int | None = None,
        offset: int = 0,
    ) -> list[TimelineEvent]:
        events = list(self.events)
        if kind is not None:
            events = [event for event in events if event.kind == kind]
        if since_tick is not None:
            events = [event for event in events if event.tick >= since_tick]
        if offset > 0:
            events = events[: len(events) - offset] if offset < len(events) else []
        if limit is not None:
            events = events[-int(limit):] if limit > 0 else []
        return list(events)

    def clear(self) -> None:
        self.events = []

    def __len__(self) -> int:
        return len(self.events)

    @property
    def length(self) -> int:
        return len(self.events)

    def at(self, index: int) -> TimelineEvent | None:
        try:
            return self.events[index]
        except IndexError:
            return None

    def __iter__(self) -> Iterator[TimelineEvent]:
        return iter(self.events)

    def to_json(self) -> dict[str, Any]:
        return {
            "events": [event.to_json() for event in self.events],
            "maxEvents": self.maxEvents,
            "dropped": self.dropped,
        }

    toJSON = to_json

    @staticmethod
    def from_json(raw: Mapping[str, Any] | None) -> "Timeline":
        raw = raw or {}
        max_events = raw.get("maxEvents")
        timeline = Timeline(1000 if max_events is None else max_events)
        timeline.events = [TimelineEvent.from_json(e) for e in (raw.get("events") or [])]
        dropped = raw.get("dropped")
        timeline.dropped = 0 if dropped is None else dropped
        return timeline

    fromJSON = from_json
