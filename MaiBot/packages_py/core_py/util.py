"""Small numeric/text utilities and Deque ported from ``util.ts``.

Field names and snapshot formats in this package follow the TypeScript core
verbatim; helper names follow Python conventions.  Where JavaScript's number
formatting differs from Python's (``Math.round``, ``toFixed``, ``String(n)``,
booleans), the helpers here reproduce the JavaScript behaviour so text output
stays comparable across ports.
"""

from __future__ import annotations

import math
from collections import deque as _deque
from decimal import Decimal, ROUND_HALF_DOWN, ROUND_HALF_UP, localcontext
from typing import Any, Callable, Generic, Iterable, Iterator, TypeVar

T = TypeVar("T")

# JavaScript Number.EPSILON
JS_EPSILON = 2.220446049250313e-16


class Deque(Generic[T]):
    """Generic FIFO deque mirroring the TypeScript ``Deque`` interface."""

    def __init__(self, values: Iterable[T] | None = None) -> None:
        self._items: _deque[T] = _deque(() if values is None else values)

    @property
    def length(self) -> int:
        return len(self._items)

    def __len__(self) -> int:
        return len(self._items)

    def __bool__(self) -> bool:
        return bool(self._items)

    def __iter__(self) -> Iterator[T]:
        return iter(self._items)

    def push(self, value: T) -> None:
        self._items.append(value)

    def pop(self) -> T | None:
        if not self._items:
            return None
        return self._items.pop()

    def unshift(self, value: T) -> None:
        self._items.appendleft(value)

    def shift(self) -> T | None:
        if not self._items:
            return None
        return self._items.popleft()

    def at(self, index: int) -> T | None:
        if index < 0 or index >= len(self._items):
            return None
        return self._items[index]

    def set(self, index: int, value: T) -> None:
        if 0 <= index < len(self._items):
            self._items[index] = value

    def front(self) -> T | None:
        return self._items[0] if self._items else None

    def back(self) -> T | None:
        return self._items[-1] if self._items else None

    def to_array(self) -> list[T]:
        return list(self._items)

    def replace_all(self, values: Iterable[T]) -> None:
        self._items = _deque(values)

    def clear(self) -> None:
        self._items.clear()

    def find(self, predicate: Callable[[T, int], bool]) -> T | None:
        for index, value in enumerate(self._items):
            if predicate(value, index):
                return value
        return None

    def filter(self, predicate: Callable[[T, int], bool]) -> list[T]:
        return [value for index, value in enumerate(self._items) if predicate(value, index)]

    def some(self, predicate: Callable[[T, int], bool]) -> bool:
        return any(predicate(value, index) for index, value in enumerate(self._items))


def is_number(value: Any) -> bool:
    """True for int/float but not bool (JavaScript ``typeof x === 'number'``)."""
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def is_finite_number(value: Any) -> bool:
    return is_number(value) and math.isfinite(value)


def js_trunc(value: Any) -> int:
    """Truncate toward zero; non-finite or invalid values become 0."""
    if not is_number(value) or not math.isfinite(value):
        return 0
    return int(math.trunc(value))


def js_round(value: float) -> int:
    """``Math.round``: round half toward +infinity."""
    return int(math.floor(value + 0.5))


def round_to(value: float, digits: int) -> float:
    factor = 10 ** digits
    return js_round((value + JS_EPSILON) * factor) / factor


def clamp(value: float, minimum: float, maximum: float) -> float:
    return min(maximum, max(minimum, value))


def fixed(value: float, digits: int) -> str:
    """JavaScript ``Number.prototype.toFixed`` (ties away from zero for the
    positive values used here, exact binary value, fixed notation)."""
    if isinstance(value, bool):
        value = int(value)
    if isinstance(value, float):
        if math.isnan(value):
            return "NaN"
        if math.isinf(value):
            return "Infinity" if value > 0 else "-Infinity"
    with localcontext() as ctx:
        ctx.prec = 80
        quantum = Decimal(1).scaleb(-digits)
        if value == 0:
            rounded = Decimal(0).quantize(quantum)
        else:
            rounding = ROUND_HALF_UP if value > 0 else ROUND_HALF_DOWN
            rounded = Decimal(value).quantize(quantum, rounding=rounding)
        return format(rounded, "f")


def pct(value: float, limit: float) -> float:
    return (value / limit) * 100 if limit > 0 else 0


def format_hms(seconds: float) -> str:
    total = max(0, js_trunc(seconds))
    hours = total // 3600
    minutes = (total % 3600) // 60
    secs = total % 60
    return f"{hours:02d}:{minutes:02d}:{secs:02d}"


def format_duration(seconds: float) -> str:
    """Readable Chinese span, e.g. 3650 seconds -> ``"1小时50秒"``."""
    total = max(0, js_trunc(seconds))
    hours = total // 3600
    minutes = (total % 3600) // 60
    secs = total % 60
    parts: list[str] = []
    if hours > 0:
        parts.append(f"{hours}小时")
    if minutes > 0:
        parts.append(f"{minutes}分钟")
    if secs > 0 or not parts:
        parts.append(f"{secs}秒")
    return "".join(parts)


def format_elapsed(seconds: float) -> str:
    """Readable elapsed span including days, e.g. 90061 -> "1天1小时1分钟1秒"."""
    total = max(0, js_trunc(seconds))
    days = total // 86400
    if days <= 0:
        return format_duration(total)
    rest = total % 86400
    hours = rest // 3600
    minutes = (rest % 3600) // 60
    secs = rest % 60
    parts = [f"{days}天"]
    if hours > 0:
        parts.append(f"{hours}小时")
    if minutes > 0:
        parts.append(f"{minutes}分钟")
    if secs > 0:
        parts.append(f"{secs}秒")
    return "".join(parts)


def js_bool(value: bool) -> str:
    """JavaScript boolean stringification (``true`` / ``false``)."""
    return "true" if value else "false"


def js_num(value: Any) -> str:
    """Approximate JavaScript ``String(number)`` for interpolated numbers."""
    if isinstance(value, bool):
        return js_bool(value)
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        if math.isnan(value):
            return "NaN"
        if math.isinf(value):
            return "Infinity" if value > 0 else "-Infinity"
        if value == 0:
            return "0"
        if value.is_integer() and abs(value) < 1e21:
            return str(int(value))
        return repr(value)
    return str(value)


def get_by_path(target: Any, path: str) -> Any:
    """Read a dotted path from nested dicts/objects; missing -> None."""
    cursor = target
    for part in path.split("."):
        if cursor is None:
            return None
        if isinstance(cursor, dict):
            if part not in cursor:
                return None
            cursor = cursor[part]
        else:
            if not hasattr(cursor, part):
                return None
            cursor = getattr(cursor, part)
    return cursor


def set_by_path(target: Any, path: str, value: Any) -> None:
    """Write a dotted path into nested dicts/objects."""
    parts = path.split(".")
    cursor = target
    for index in range(len(parts) - 1):
        part = parts[index]
        nxt = cursor.get(part) if isinstance(cursor, dict) else getattr(cursor, part, None)
        if (
            nxt is None
            or isinstance(nxt, (bool, int, float, str, bytes, list, tuple))
            or not (isinstance(nxt, dict) or hasattr(nxt, "__dict__"))
        ):
            raise ValueError(
                f"Cannot set {path}: {'.'.join(parts[: index + 1])} is not an object"
            )
        cursor = nxt
    last = parts[-1]
    if isinstance(cursor, dict):
        cursor[last] = value
    else:
        setattr(cursor, last, value)


def is_plain_object(value: Any) -> bool:
    return isinstance(value, dict)
