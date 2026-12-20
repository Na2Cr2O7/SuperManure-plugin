"""Cross-language parity test against the TypeScript reference fixture.

``fixtures/reference.json`` is produced by ``core_py/tests/js_reference.mjs``
running on ``@supermanure/core`` (built from ``packages/core``).  Comparing the
entire scenario output guards RNG sequences, tick math, snapshots, prompts,
text rendering, settings schema and creative mode against the canonical TS
implementation without requiring Node.js at test time.

Regenerate the fixture after changing ``packages/core`` (from repo root):
    node core_py/tests/js_reference.mjs > core_py/tests/fixtures/reference.json
"""

from __future__ import annotations

import json
import math
import pathlib
import unittest
from typing import Any

from core_py.tests.scenario import build_reference

FIXTURE_PATH = pathlib.Path(__file__).with_name("fixtures") / "reference.json"


def _diff_paths(reference: Any, actual: Any, path: str = "$", out: list[str] | None = None) -> list[str]:
    if out is None:
        out = []
    if len(out) >= 20:
        return out
    if isinstance(reference, bool) or isinstance(actual, bool):
        if type(reference) is not type(actual) or reference != actual:
            out.append(f"{path}: {reference!r} != {actual!r}")
        return out
    if isinstance(reference, (int, float)) and isinstance(actual, (int, float)):
        if math.isnan(reference) and math.isnan(actual):
            return out
        if reference != actual:
            out.append(f"{path}: {reference!r} != {actual!r}")
        return out
    if type(reference) is not type(actual):
        out.append(f"{path}: type {type(reference).__name__} != {type(actual).__name__}")
        return out
    if isinstance(reference, dict):
        reference_keys = list(reference.keys())
        actual_keys = list(actual.keys())
        if reference_keys != actual_keys:
            out.append(f"{path} keys: {reference_keys!r} != {actual_keys!r}")
        for key in reference_keys:
            if key in actual:
                _diff_paths(reference[key], actual[key], f"{path}.{key}", out)
        return out
    if isinstance(reference, list):
        if len(reference) != len(actual):
            out.append(f"{path} length: {len(reference)} != {len(actual)}")
        for index in range(min(len(reference), len(actual))):
            _diff_paths(reference[index], actual[index], f"{path}[{index}]", out)
        return out
    if reference != actual:
        out.append(f"{path}: {reference!r} != {actual!r}")
    return out


class JsParityTest(unittest.TestCase):
    maxDiff = None

    def test_python_core_matches_typescript_reference_fixture(self) -> None:
        if not FIXTURE_PATH.exists():
            self.skipTest("reference fixture not generated")
        reference = json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))
        actual = build_reference()
        # Ensure everything is JSON-serializable just like the TS snapshot.
        actual = json.loads(json.dumps(actual, ensure_ascii=False))
        problems = _diff_paths(reference, actual)
        self.assertEqual(problems, [], "\n".join(problems))


if __name__ == "__main__":
    unittest.main()
