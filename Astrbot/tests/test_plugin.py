"""Unit, integration and HTTP tests for the AstrBot SuperManure adapter.

Run from the repository root::

    ProjectPython/python.exe -m unittest discover -s AstrBot/tests -t .

The tests load the plugin exactly like AstrBot does (as a package with
``runtime.py`` / ``main.py``) against a fake AstrBot context and the real
``core_py`` / ``settings_server_py`` packages.
"""

from __future__ import annotations

import asyncio
import contextlib
import importlib.util
import json
import os
import sys
import tempfile
import time
import types
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest import mock
from urllib.parse import parse_qs, urlsplit

PLUGIN_DIR = Path(__file__).resolve().parent.parent
ASTRBOT_SRC = PLUGIN_DIR / "AstrBot"
WORKSPACE = PLUGIN_DIR.parent
PACKAGES_PY = WORKSPACE / "packages_py"

for _entry in (str(ASTRBOT_SRC), str(PACKAGES_PY)):
    if _entry not in sys.path:
        sys.path.insert(0, _entry)

TEST_PACKAGE = "supermanure_astrbot_test"


def _load_plugin_modules() -> tuple[Any, Any]:
    if f"{TEST_PACKAGE}.main" in sys.modules:
        return sys.modules[f"{TEST_PACKAGE}.main"], sys.modules[f"{TEST_PACKAGE}.runtime"]
    package = types.ModuleType(TEST_PACKAGE)
    package.__path__ = [str(PLUGIN_DIR)]
    package.__package__ = TEST_PACKAGE
    sys.modules[TEST_PACKAGE] = package
    for module_name in ("runtime", "main"):
        spec = importlib.util.spec_from_file_location(
            f"{TEST_PACKAGE}.{module_name}", PLUGIN_DIR / f"{module_name}.py"
        )
        assert spec is not None and spec.loader is not None
        module = importlib.util.module_from_spec(spec)
        sys.modules[spec.name] = module
        spec.loader.exec_module(module)
    return sys.modules[f"{TEST_PACKAGE}.main"], sys.modules[f"{TEST_PACKAGE}.runtime"]


# Importing astrbot takes a while; do it once at module import.
main_mod, runtime_mod = _load_plugin_modules()
core = runtime_mod.load_packages(PACKAGES_PY)[0]

from astrbot.api.web import PluginRequest, bind_request_context  # noqa: E402
from starlette.datastructures import Headers, QueryParams  # noqa: E402


class SilentLogger:
    def __init__(self) -> None:
        self.records: list[tuple[str, str]] = []

    def info(self, message: str) -> None:
        self.records.append(("info", message))

    def warn(self, message: str) -> None:
        self.records.append(("warn", message))

    def warning(self, message: str) -> None:
        self.records.append(("warn", message))

    def error(self, message: str) -> None:
        self.records.append(("error", message))


class FakeConfig(dict):
    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self.save_calls = 0
        self.fail_save = False

    def save_config(self) -> None:
        if self.fail_save:
            raise OSError("disk full")
        self.save_calls += 1


class FakeProvider:
    def __init__(
        self,
        provider_id: str,
        model: str = "model-x",
        reply: str | Any = "这是一段测试叙事文本。",
        provider_config: dict[str, Any] | None = None,
    ) -> None:
        self.id = provider_id
        self.model = model
        self.reply = reply
        if provider_config is not None:
            self.provider_config = provider_config
        self.calls: list[dict[str, Any]] = []
        self.scripted: list[Any] = []
        self.error: BaseException | None = None
        self.started: asyncio.Event | None = None
        self.release: asyncio.Event | None = None

    def meta(self) -> SimpleNamespace:
        return SimpleNamespace(
            id=self.id,
            model=self.model,
            type=(
                self.provider_config.get("type", "openai_chat_completion")
                if hasattr(self, "provider_config")
                else "openai_chat_completion"
            ),
            provider_type="chat_completion",
        )

    async def text_chat(
        self,
        prompt: str | None = None,
        system_prompt: str | None = None,
        **kwargs: Any,
    ) -> Any:
        provider_config = getattr(self, "provider_config", None)
        self.calls.append(
            {
                "prompt": prompt,
                "system_prompt": system_prompt,
                "kwargs": kwargs,
                "provider_config": (
                    json.loads(json.dumps(provider_config))
                    if isinstance(provider_config, dict)
                    else None
                ),
            }
        )
        if self.started is not None:
            self.started.set()
        if self.release is not None:
            await self.release.wait()
        if self.error is not None:
            raise self.error
        if self.scripted:
            item = self.scripted.pop(0)
            if isinstance(item, BaseException):
                raise item
            if isinstance(item, dict):
                response: dict[str, Any] = {"completion_text": item.get("text", "")}
                if "finish_reason" in item:
                    response["finish_reason"] = item["finish_reason"]
                if "raw_completion" in item:
                    response["raw_completion"] = item["raw_completion"]
                if "reasoning_content" in item:
                    response["reasoning_content"] = item["reasoning_content"]
                return SimpleNamespace(**response)
            return item
        text = self.reply(prompt) if callable(self.reply) else self.reply
        return SimpleNamespace(completion_text=text)


class FakeHost:
    """Runtime-level ``SettingsHost`` implementation used by runtime tests."""

    def __init__(
        self,
        providers: list[FakeProvider],
        persona_prompts: dict[str, str] | None = None,
        default_provider_id: str | None = None,
        default_persona: str | None = None,
    ) -> None:
        self.providers = providers
        self.persona_prompts = persona_prompts or {
            "人格甲": "你是人格甲，说话温柔。",
            "人格乙": "你是人格乙，说话活泼。",
        }
        self.default_provider_id_value = default_provider_id or (
            providers[0].id if providers else None
        )
        self.default_persona = default_persona or next(iter(self.persona_prompts))
        self.saved = 0
        self.fail_save = False
        self.provider_requests: list[str] = []
        self.persona_requests: list[str] = []

    def provider_options(self) -> list[tuple[str, str]]:
        return [
            (provider.id, f"{provider.id}（{provider.model}）")
            for provider in self.providers
        ]

    def default_provider_id(self) -> str | None:
        return self.default_provider_id_value

    def default_provider_label(self) -> str | None:
        provider = self._find(self.default_provider_id_value)
        if provider is None:
            return None
        return f"{provider.id}（{provider.model}）"

    def persona_options(self) -> list[tuple[str, str]]:
        return [(name, name) for name in self.persona_prompts]

    def default_persona_name(self) -> str | None:
        return self.default_persona

    def save_config(self) -> None:
        if self.fail_save:
            raise OSError("disk full")
        self.saved += 1

    def _find(self, provider_id: str | None) -> FakeProvider | None:
        return next((p for p in self.providers if p.id == provider_id), None)

    async def resolve_narration_provider(
        self, umo: str | None, configured_id: str
    ) -> Any:
        self.provider_requests.append(configured_id)
        if configured_id:
            found = self._find(configured_id)
            if found is not None:
                return found
        return self._find(self.default_provider_id_value) or (
            self.providers[0] if self.providers else None
        )

    async def resolve_narration_persona_prompt(
        self, umo: str | None, configured_id: str
    ) -> str:
        self.persona_requests.append(configured_id)
        name = configured_id if configured_id in self.persona_prompts else self.default_persona
        return self.persona_prompts.get(name, "")


class FakePersonaManager:
    def __init__(self, personas: list[dict[str, str]], default_name: str) -> None:
        self.personas_v3 = [dict(item) for item in personas]
        self.default_persona = default_name
        self.selected_default_persona_v3 = next(
            (item for item in self.personas_v3 if item["name"] == default_name),
            self.personas_v3[0] if self.personas_v3 else None,
        )

    def get_persona_v3_by_id(self, persona_id: str | None) -> dict[str, str] | None:
        if not persona_id:
            return None
        return next(
            (item for item in self.personas_v3 if item["name"] == persona_id), None
        )

    async def get_default_persona_v3(
        self, umo: str | None = None
    ) -> dict[str, str] | None:
        return self.get_persona_v3_by_id(self.default_persona) or (
            self.personas_v3[0] if self.personas_v3 else None
        )


class FakeContext:
    """Minimal stand-in for ``astrbot.core.star.Context``."""

    def __init__(
        self,
        providers: list[FakeProvider] | None = None,
        personas: list[dict[str, str]] | None = None,
        default_provider_id: str = "p1",
        default_persona: str = "人格甲",
    ) -> None:
        self.providers = providers or [
            FakeProvider("p1", "model-one"),
            FakeProvider("p2", "model-two"),
        ]
        self.persona_manager = FakePersonaManager(
            personas
            or [
                {"name": "人格甲", "prompt": "你是人格甲，说话温柔。"},
                {"name": "人格乙", "prompt": "你是人格乙，说话活泼。"},
            ],
            default_persona,
        )
        self.web_apis: list[tuple[str, Any, list[str], str]] = []
        self.tools: list[Any] = []
        self.config: dict[str, Any] = {
            "agent": {
                "runtime": "astrbot",
                "config": {
                    "model": {"provider_id": default_provider_id},
                    "persona": {"persona_id": default_persona},
                },
            }
        }

    def register_web_api(
        self, route: str, view_handler: Any, methods: list[str], desc: str
    ) -> None:
        for index, existing in enumerate(self.web_apis):
            if existing[0] == route and existing[2] == methods:
                self.web_apis[index] = (route, view_handler, methods, desc)
                return
        self.web_apis.append((route, view_handler, methods, desc))

    def add_llm_tools(self, *tools: Any) -> None:
        self.tools.extend(tools)

    def get_all_providers(self) -> list[FakeProvider]:
        return list(self.providers)

    def get_provider_by_id(self, provider_id: str) -> FakeProvider | None:
        return next((p for p in self.providers if p.id == provider_id), None)

    async def get_using_provider_async(self, umo: str | None = None) -> FakeProvider | None:
        configured = (
            self.config.get("agent", {})
            .get("config", {})
            .get("model", {})
            .get("provider_id")
        )
        return self.get_provider_by_id(configured) or (
            self.providers[0] if self.providers else None
        )

    def get_config(self, umo: str | None = None) -> dict[str, Any]:
        return self.config


class FakeEvent:
    def __init__(self) -> None:
        self.call_llm = True
        self.unified_msg_origin = "fake:FriendMessage:1"
        self.results: list[Any] = []

    def should_call_llm(self, value: bool) -> None:
        self.call_llm = bool(value)

    def plain_result(self, text: str) -> Any:
        result = SimpleNamespace(text=text)
        self.results.append(result)
        return result


class FakeUnderlyingRequest:
    def __init__(self, payload: Any) -> None:
        self._payload = payload
        self.method = "POST"
        self.url = SimpleNamespace(path="/api/v1/plugins/extensions/supermanure/action")
        self.headers = Headers({"content-type": "application/json"})
        self.cookies: dict[str, str] = {}
        self.client = None
        self.query_params = QueryParams()

    async def json(self) -> Any:
        if isinstance(self._payload, Exception):
            raise self._payload
        return self._payload


async def collect(agen: Any) -> list[Any]:
    items: list[Any] = []
    async for item in agen:
        items.append(item)
    return items


async def wait_until(predicate: Any, timeout: float = 5.0, interval: float = 0.02) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return
        await asyncio.sleep(interval)
    raise AssertionError("condition was not satisfied before timeout")


def http_json(
    url: str,
    *,
    method: str = "GET",
    body: Any = None,
    token: str | None = None,
    mutation: bool = False,
) -> tuple[int, Any]:
    data = None if body is None else json.dumps(body, ensure_ascii=False).encode("utf-8")
    request = urllib.request.Request(url, data=data, method=method)
    if body is not None:
        request.add_header("Content-Type", "application/json")
    if token:
        request.add_header("Authorization", f"Bearer {token}")
    if mutation:
        request.add_header("X-Supermanure-Request", "1")
    try:
        with urllib.request.urlopen(request, timeout=5) as response:
            return response.status, json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as error:
        raw = error.read().decode("utf-8")
        try:
            parsed = json.loads(raw)
        except ValueError:
            parsed = {"raw": raw}
        return error.code, parsed


def link_base_and_token(link_url: str) -> tuple[str, str, int]:
    parsed = urlsplit(link_url)
    token = parse_qs(parsed.query)["token"][0]
    return f"{parsed.scheme}://{parsed.netloc}", token, int(parsed.port or 0)


class RuntimeTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.env = mock.patch.dict(
            os.environ,
            {
                "SUPERMANURE_DATA_DIR": self.tmp.name,
                "SUPERMANURE_SETTINGS_PORT": "0",
            },
        )
        self.env.start()
        self.addCleanup(self.env.stop)
        self.logger = SilentLogger()

    def make_runtime(self, host: FakeHost | None = None, config: Any = None) -> Any:
        host = host or FakeHost([FakeProvider("p1", "model-one")])
        config = config if config is not None else {"enabled": True, "settingsPort": 0}
        return runtime_mod.SuperManureRuntime(
            data_dir=self.tmp.name,
            config=config,
            host=host,
            logger=self.logger,
            packages_dir=PACKAGES_PY,
        )

    async def test_persistence_and_corrupt_recovery(self) -> None:
        host = FakeHost([FakeProvider("p1", "model-one")])
        runtime = self.make_runtime(host)
        token = runtime.token
        self.assertGreaterEqual(len(token), 32)
        self.assertEqual(runtime.token_file.read_text(encoding="utf-8").strip(), token)
        self.assertTrue(runtime.world_file.is_file())
        self.assertIn("default", runtime.world.bodies)

        result = runtime.run_operation("eat", {"preset": "白米饭", "count": 1})
        self.assertTrue(result.ok, result.text)
        with runtime.lock:
            runtime.world.tick(40)
            runtime.save_now()
            saved_elapsed = runtime.world.elapsed
            saved_timeline = runtime.world.bodies["default"].timeline.length
        self.assertGreater(saved_elapsed, 0)

        # A second runtime on the same directory restores world and token.
        await runtime.shutdown()
        runtime2 = self.make_runtime(host)
        self.assertEqual(runtime2.token, token)
        self.assertEqual(runtime2.world.elapsed, saved_elapsed)
        self.assertEqual(runtime2.world.bodies["default"].timeline.length, saved_timeline)
        await runtime2.shutdown()

        # A corrupt snapshot is backed up and the world starts fresh.
        runtime2.world_file.write_text("{not valid json", encoding="utf-8")
        runtime3 = self.make_runtime(host)
        backups = list(Path(self.tmp.name).glob("world.json.corrupt-*"))
        self.assertEqual(len(backups), 1)
        self.assertEqual(runtime3.world.elapsed, 0)
        self.assertEqual(runtime3.token, token)
        await runtime3.shutdown()

    async def test_tick_pause_resume_and_save(self) -> None:
        host = FakeHost([FakeProvider("p1", "model-one")])
        runtime = self.make_runtime(host)
        await runtime.start()
        try:
            await wait_until(lambda: runtime.world.elapsed >= 3)
            runtime.pause()
            await asyncio.sleep(0.08)
            paused_elapsed = runtime.world.elapsed
            await asyncio.sleep(0.15)
            self.assertEqual(runtime.world.elapsed, paused_elapsed)
            self.assertTrue(runtime.paused)

            runtime.resume()
            await wait_until(lambda: runtime.world.elapsed > paused_elapsed)
            result = runtime.run_operation("eat", {"preset": "白米饭", "count": 2})
            self.assertTrue(result.ok, result.text)
            self.assertIn("白米饭", result.text)
            summary = runtime.summary_payload()
            self.assertTrue(summary["ok"])
            self.assertFalse(summary["paused"])
            self.assertEqual(summary["body"]["diningCount"], 2)
            self.assertEqual(summary["body"]["name"], "缄钥铃")
            self.assertIn("sinceLastDefecationTicks", summary["body"])
            self.assertIn("lastDefecationTick", summary["body"])
            self.assertIn("linkUrl", summary)
            self.assertEqual(summary["narration"], {"provider": None, "persona": None})
        finally:
            await runtime.shutdown()
        self.assertTrue(runtime.world_file.is_file())
        persisted = json.loads(runtime.world_file.read_text(encoding="utf-8"))
        body_ids = [
            item.get("id") if isinstance(item, dict) else item
            for item in persisted["bodies"]
        ]
        self.assertIn("default", body_ids)

    async def test_narration_uses_provider_and_persona(self) -> None:
        provider1 = FakeProvider("p1", "model-one", reply="默认模型叙事")
        provider2 = FakeProvider("p2", "model-two", reply="二号模型叙事")
        host = FakeHost([provider1, provider2])
        config = FakeConfig({"enabled": True, "settingsPort": 0})
        runtime = self.make_runtime(host, config)
        await runtime.start()
        try:
            eat = runtime.run_operation("eat", {"preset": "白米饭", "count": 1})
            self.assertTrue(eat.ok, eat.text)
            body = runtime.world.bodies["default"]
            await wait_until(lambda: body.timeline.length > 0, timeout=6.0)
            event = body.timeline.events[-1]
            event_id = event.id

            narrated = await runtime.backend.action("narrate", {"eventId": event_id})
            self.assertTrue(narrated["ok"], narrated)
            await wait_until(
                lambda: next(
                    (item for item in body.timeline.events if item.id == event_id),
                    None,
                ).llmText
                is not None
            )
            narrated_event = next(
                item for item in body.timeline.events if item.id == event_id
            )
            self.assertEqual(narrated_event.llmText, "默认模型叙事")
            self.assertEqual(len(provider1.calls), 1)
            call = provider1.calls[0]
            self.assertEqual(call["prompt"], narrated_event.llmPrompt)
            # Default persona prompt is combined with the core narration prompt.
            self.assertIn("你是人格甲，说话温柔。", call["system_prompt"])
            self.assertGreater(len(call["system_prompt"]), len("你是人格甲，说话温柔。"))
            self.assertEqual(host.provider_requests[-1], "")
            self.assertEqual(host.persona_requests[-1], "")
            self.assertEqual(runtime.pending_narration_count(), 0)
            self.assertIn("默认模型叙事", runtime.world_file.read_text(encoding="utf-8"))

            # Configured provider + configured persona are used for the next request.
            config["narrationProviderId"] = "p2"
            config["narrationPersonaId"] = "人格乙"
            provider2.reply = "二号模型与人格乙叙事"
            narrated = await runtime.backend.action("narrate", {"eventId": event_id})
            self.assertTrue(narrated["ok"], narrated)
            await wait_until(
                lambda: next(
                    item for item in body.timeline.events if item.id == event_id
                ).llmText
                == "二号模型与人格乙叙事"
            )
            self.assertEqual(len(provider2.calls), 1)
            self.assertEqual(len(provider1.calls), 1)
            self.assertIn("你是人格乙，说话活泼。", provider2.calls[0]["system_prompt"])
            self.assertNotIn("你是人格甲", provider2.calls[0]["system_prompt"])
            self.assertEqual(host.provider_requests[-1], "p2")
            self.assertEqual(host.persona_requests[-1], "人格乙")

            # Provider failures are recorded on the event, not raised.
            provider2.error = RuntimeError("模型炸了")
            narrated = await runtime.backend.action("narrate", {"eventId": event_id})
            self.assertTrue(narrated["ok"], narrated)
            await wait_until(
                lambda: next(
                    item for item in body.timeline.events if item.id == event_id
                ).llmError
                == "模型炸了"
            )
            self.assertEqual(body.lastGenerationError, "模型炸了")
            self.assertEqual(runtime.pending_narration_count(), 0)
        finally:
            await runtime.shutdown()

    async def test_narration_max_tokens_and_truncation_retry(self) -> None:
        provider = FakeProvider("p1", "model-one")
        host = FakeHost([provider])
        config = FakeConfig(
            {"enabled": True, "settingsPort": 0, "narrationMaxTokens": 128}
        )
        runtime = self.make_runtime(host, config)
        await runtime.start()
        try:
            eat = runtime.run_operation("eat", {"preset": "白米饭", "count": 1})
            self.assertTrue(eat.ok, eat.text)
            body = runtime.world.bodies["default"]
            await wait_until(lambda: body.timeline.length > 0, timeout=6.0)
            event = body.timeline.events[-1]

            # Truncated responses double the limit and retry (up to 3 retries).
            provider.scripted = [
                {
                    "text": "半截一",
                    "raw_completion": {
                        "choices": [{"finish_reason": "length"}],
                    },
                },
                {"text": "", "finish_reason": "MAX_TOKENS", "reasoning_content": "思考中"},
                {"text": "完整叙事", "finish_reason": "stop"},
            ]
            narrated = await runtime.backend.action("narrate", {"eventId": event.id})
            self.assertTrue(narrated["ok"], narrated)
            await wait_until(lambda: event.llmText == "完整叙事", timeout=5.0)
            self.assertEqual(
                [call["kwargs"]["max_tokens"] for call in provider.calls],
                [128, 256, 512],
            )
            self.assertEqual(event.llmText, "完整叙事")
            self.assertIsNone(event.llmError)
            warnings = [
                message
                for level, message in self.logger.records
                if level == "warn" and "max-tokens" in message
            ]
            self.assertEqual(len(warnings), 2)
            self.assertIn("128", warnings[0])
            self.assertIn("256", warnings[0])
            self.assertIn("512", warnings[1])

            # Empty text reports the finish reason and reasoning size.
            provider.calls.clear()
            provider.scripted = [
                {"text": "   ", "finish_reason": "stop", "reasoning_content": "思考了"}
            ]
            narrated = await runtime.backend.action("narrate", {"eventId": event.id})
            self.assertTrue(narrated["ok"], narrated)
            await wait_until(
                lambda: event.llmError
                == "模型返回空文本（finish=stop，含推理片段 3 字符）",
                timeout=5.0,
            )
            self.assertIsNone(event.llmText)

            # Exhausted truncation retries fail without saving partial text.
            provider.calls.clear()
            provider.scripted = [
                {"text": "半截", "finish_reason": "length"} for _ in range(4)
            ]
            narrated = await runtime.backend.action("narrate", {"eventId": event.id})
            self.assertTrue(narrated["ok"], narrated)
            expected_error = (
                "叙事文本达到最大输出上限（1024 tokens），仍被截断。"
                "请在叙事设置中提高“叙事最大输出”后重试。"
            )
            await wait_until(lambda: event.llmError == expected_error, timeout=5.0)
            self.assertIsNone(event.llmText)
            self.assertEqual(
                [call["kwargs"]["max_tokens"] for call in provider.calls],
                [128, 256, 512, 1024],
            )

            # Reaching the hard cap stops retrying immediately.
            config["narrationMaxTokens"] = 20000
            provider.calls.clear()
            provider.scripted = [
                {"text": "半截", "finish_reason": "length"},
                {"text": "半截", "finish_reason": "length"},
            ]
            narrated = await runtime.backend.action("narrate", {"eventId": event.id})
            self.assertTrue(narrated["ok"], narrated)
            expected_cap_error = (
                "叙事文本达到最大输出上限（32768 tokens），仍被截断。"
                "请在叙事设置中提高“叙事最大输出”后重试。"
            )
            await wait_until(
                lambda: event.llmError == expected_cap_error, timeout=5.0
            )
            self.assertEqual(
                [call["kwargs"]["max_tokens"] for call in provider.calls],
                [20000, 32768],
            )

            # Invalid persisted config falls back to the default limit.
            config["narrationMaxTokens"] = 999999
            self.assertEqual(runtime.narration_max_tokens(), 1024)
        finally:
            await runtime.shutdown()

    async def test_narration_max_tokens_in_provider_config(self) -> None:
        original_config = {
            "type": "openai_chat_completion",
            "custom_extra_body": {"temperature": 0.5},
        }
        provider = FakeProvider(
            "p1", "model-one", provider_config=original_config
        )
        host = FakeHost([provider])
        config = FakeConfig(
            {"enabled": True, "settingsPort": 0, "narrationMaxTokens": 512}
        )
        runtime = self.make_runtime(host, config)
        await runtime.start()
        try:
            eat = runtime.run_operation("eat", {"preset": "白米饭", "count": 1})
            self.assertTrue(eat.ok, eat.text)
            body = runtime.world.bodies["default"]
            await wait_until(lambda: body.timeline.length > 0, timeout=6.0)
            event = body.timeline.events[-1]

            provider.scripted = [{"text": "注入测试叙事", "finish_reason": "stop"}]
            narrated = await runtime.backend.action("narrate", {"eventId": event.id})
            self.assertTrue(narrated["ok"], narrated)
            await wait_until(lambda: event.llmText == "注入测试叙事", timeout=5.0)
            call = provider.calls[-1]
            self.assertEqual(call["kwargs"]["max_tokens"], 512)
            self.assertEqual(
                call["provider_config"]["custom_extra_body"],
                {"temperature": 0.5, "max_tokens": 512},
            )
            # The shared provider instance is not mutated.
            self.assertEqual(
                original_config["custom_extra_body"], {"temperature": 0.5}
            )
            self.assertNotIn("max_tokens", provider.provider_config["custom_extra_body"])

            # Responses API adapters use max_output_tokens instead.
            provider.provider_config = {
                "type": "openai_responses",
                "custom_extra_body": {"temperature": 1, "max_tokens": 99},
            }
            provider.scripted = [{"text": "Responses 叙事", "finish_reason": "stop"}]
            narrated = await runtime.backend.action("narrate", {"eventId": event.id})
            self.assertTrue(narrated["ok"], narrated)
            await wait_until(lambda: event.llmText == "Responses 叙事", timeout=5.0)
            call = provider.calls[-1]
            self.assertEqual(
                call["provider_config"]["custom_extra_body"],
                {"temperature": 1, "max_output_tokens": 512},
            )
            self.assertEqual(
                provider.provider_config["custom_extra_body"],
                {"temperature": 1, "max_tokens": 99},
            )
        finally:
            await runtime.shutdown()

    async def test_empty_narration_and_shutdown_interrupt(self) -> None:
        provider = FakeProvider("p1", "model-one", reply="   ")
        host = FakeHost([provider])
        runtime = self.make_runtime(host)
        await runtime.start()
        try:
            eat = runtime.run_operation("eat", {"preset": "白米饭", "count": 1})
            self.assertTrue(eat.ok, eat.text)
            body = runtime.world.bodies["default"]
            await wait_until(lambda: body.timeline.length > 0, timeout=6.0)
            event = body.timeline.events[-1]
            narrated = await runtime.backend.action("narrate", {"eventId": event.id})
            self.assertTrue(narrated["ok"], narrated)
            await wait_until(lambda: event.llmError == "模型返回空文本")

            # Blocking provider: shutdown interrupts the current narration.
            provider.reply = "恢复后的文本"
            provider.error = None
            provider.started = asyncio.Event()
            provider.release = asyncio.Event()
            narrated = await runtime.backend.action("narrate", {"eventId": event.id})
            self.assertTrue(narrated["ok"], narrated)
            await asyncio.wait_for(provider.started.wait(), timeout=3.0)
            await asyncio.wait_for(runtime.shutdown(), timeout=5.0)
            self.assertEqual(event.llmError, "生成被中断（插件卸载）")
            self.assertEqual(runtime.pending_narration_count(), 0)
        finally:
            with contextlib.suppress(Exception):
                await runtime.shutdown()

    async def test_adapter_settings_validation(self) -> None:
        provider1 = FakeProvider("p1", "model-one")
        provider2 = FakeProvider("p2", "model-two")
        host = FakeHost([provider1, provider2])
        config = FakeConfig({"enabled": True, "settingsPort": 0})
        runtime = self.make_runtime(host, config)
        try:
            read = runtime.adapter_settings.read()
            self.assertEqual(read["values"], {
                "astrbot.narrationProvider": "",
                "astrbot.narrationPersona": "",
                "astrbot.narrationMaxTokens": 1024,
            })
            groups = read["schema"]
            fields = {field["id"]: field for field in groups[0]["fields"]}
            provider_field = fields["astrbot.narrationProvider"]
            persona_field = fields["astrbot.narrationPersona"]
            max_tokens_field = fields["astrbot.narrationMaxTokens"]
            self.assertEqual(provider_field["type"], "enum")
            self.assertEqual(provider_field["options"][0]["value"], "")
            self.assertIn("p1（model-one）", provider_field["options"][0]["label"])
            self.assertEqual(
                [item["value"] for item in provider_field["options"][1:]],
                ["p1", "p2"],
            )
            self.assertEqual(persona_field["options"][0]["value"], "")
            # Follow-default label must not surface any persona name.
            self.assertEqual(persona_field["options"][0]["label"], "跟随 AstrBot 默认人格")
            self.assertEqual(
                [item["value"] for item in persona_field["options"][1:]],
                ["人格甲", "人格乙"],
            )
            self.assertEqual(max_tokens_field["type"], "number")
            self.assertEqual(max_tokens_field["min"], 64)
            self.assertEqual(max_tokens_field["max"], 32768)
            self.assertEqual(max_tokens_field["step"], 64)
            self.assertTrue(max_tokens_field["integer"])

            result = runtime.adapter_settings.apply(
                {
                    "astrbot.narrationProvider": "p2",
                    "astrbot.narrationPersona": "人格乙",
                    "astrbot.narrationMaxTokens": 2048,
                }
            )
            self.assertTrue(result["ok"], result)
            self.assertEqual(
                set(result["applied"]),
                {
                    "astrbot.narrationProvider",
                    "astrbot.narrationPersona",
                    "astrbot.narrationMaxTokens",
                },
            )
            self.assertEqual(config["narrationProviderId"], "p2")
            self.assertEqual(config["narrationPersonaId"], "人格乙")
            self.assertEqual(config["narrationMaxTokens"], 2048)
            self.assertEqual(result["values"]["astrbot.narrationProvider"], "p2")
            self.assertEqual(result["values"]["astrbot.narrationMaxTokens"], 2048)
            self.assertEqual(runtime._adapter_info()["narrationMaxTokens"], 2048)
            self.assertGreaterEqual(host.saved, 1)

            for bad_tokens in (63, 32769, 100.5, True, "2048", None):
                bad_max_tokens = runtime.adapter_settings.apply(
                    {"astrbot.narrationMaxTokens": bad_tokens}
                )
                self.assertFalse(bad_max_tokens["ok"], bad_tokens)
                self.assertEqual(
                    bad_max_tokens["errors"][0]["field"],
                    "astrbot.narrationMaxTokens",
                )
                self.assertIn("64–32768 的整数", bad_max_tokens["errors"][0]["message"])
                self.assertEqual(config["narrationMaxTokens"], 2048)

            # Integral floats are accepted and normalized to int.
            float_tokens = runtime.adapter_settings.apply(
                {"astrbot.narrationMaxTokens": 4096.0}
            )
            self.assertTrue(float_tokens["ok"], float_tokens)
            self.assertEqual(config["narrationMaxTokens"], 4096)
            self.assertIsInstance(config["narrationMaxTokens"], int)

            bad_provider = runtime.adapter_settings.apply(
                {"astrbot.narrationProvider": "missing"}
            )
            self.assertFalse(bad_provider["ok"])
            self.assertEqual(bad_provider["errors"][0]["field"], "astrbot.narrationProvider")
            self.assertEqual(config["narrationProviderId"], "p2")

            bad_persona = runtime.adapter_settings.apply(
                {"astrbot.narrationPersona": "不存在"}
            )
            self.assertFalse(bad_persona["ok"])
            self.assertEqual(bad_persona["errors"][0]["field"], "astrbot.narrationPersona")
            self.assertEqual(config["narrationPersonaId"], "人格乙")

            unknown = runtime.adapter_settings.apply({"x": "y"})
            self.assertFalse(unknown["ok"])
            self.assertEqual(unknown["errors"][0]["message"], "未知设置项")

            # Saving failure rolls the config back.
            host.fail_save = True
            failed = runtime.adapter_settings.apply(
                {"astrbot.narrationPersona": "人格甲"}
            )
            host.fail_save = False
            self.assertFalse(failed["ok"])
            self.assertIn("disk full", failed["errors"][0]["message"])
            self.assertEqual(config["narrationPersonaId"], "人格乙")
            self.assertEqual(failed["values"]["astrbot.narrationPersona"], "人格乙")

            host.fail_save = True
            failed_tokens = runtime.adapter_settings.apply(
                {"astrbot.narrationMaxTokens": 1024}
            )
            host.fail_save = False
            self.assertFalse(failed_tokens["ok"])
            self.assertIn("disk full", failed_tokens["errors"][0]["message"])
            self.assertEqual(config["narrationMaxTokens"], 4096)
            self.assertEqual(failed_tokens["values"]["astrbot.narrationMaxTokens"], 4096)

            reset = runtime.adapter_settings.apply(
                {
                    "astrbot.narrationProvider": "",
                    "astrbot.narrationPersona": "",
                    "astrbot.narrationMaxTokens": 1024,
                }
            )
            self.assertTrue(reset["ok"], reset)
            self.assertEqual(config["narrationProviderId"], "")
            self.assertEqual(config["narrationPersonaId"], "")
            self.assertEqual(config["narrationMaxTokens"], 1024)
        finally:
            await runtime.shutdown()


class PluginTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.env = mock.patch.dict(
            os.environ,
            {
                "SUPERMANURE_DATA_DIR": self.tmp.name,
                "SUPERMANURE_SETTINGS_PORT": "0",
            },
        )
        self.env.start()
        self.addCleanup(self.env.stop)

    def make_plugin(self, **config_overrides: Any) -> tuple[Any, FakeContext, FakeConfig]:
        context = FakeContext()
        config = FakeConfig(
            {
                "enabled": True,
                "narrationProviderId": "",
                "narrationPersonaId": "",
                "narrationMaxTokens": 1024,
                "settingsPort": 0,
                "dataDir": "",
                **config_overrides,
            }
        )
        plugin = main_mod.SuperManurePlugin(context, config)
        self.assertIsNotNone(plugin.runtime, plugin._runtime_error)
        return plugin, context, config

    async def test_registration_commands_and_tool(self) -> None:
        plugin, context, config = self.make_plugin()
        try:
            routes = {route: methods for route, _handler, methods, _desc in context.web_apis}
            self.assertEqual(routes["/supermanure/summary"], ["GET"])
            self.assertEqual(routes["/supermanure/settings-link"], ["GET"])
            self.assertEqual(routes["/supermanure/action"], ["POST"])
            self.assertEqual(len(context.tools), 1)
            tool = context.tools[0]
            self.assertEqual(tool.name, "supermanure")
            self.assertEqual(tool.parameters["required"], ["action"])
            self.assertFalse(tool.parameters["additionalProperties"])
            self.assertEqual(
                tool.parameters["properties"]["action"]["enum"],
                list(core.OPERATION_NAMES),
            )
            for action in (
                "save_custom_consumable",
                "delete_custom_consumable",
                "set_auto_select",
            ):
                self.assertIn(action, tool.parameters["properties"]["action"]["enum"])
            for prop in ("custom", "enabled", "name"):
                self.assertIn(prop, tool.parameters["properties"])
            self.assertIs(tool.runtime, plugin.runtime)

            # parse_timeline_args mirrors the Node adapters.
            parse = main_mod.parse_timeline_args
            self.assertEqual(parse(""), {"limit": 20})
            self.assertEqual(
                parse("5 --kind eat --no-llm --flat --offset 2"),
                {
                    "limit": "5",
                    "kind": "eat",
                    "includeLLM": False,
                    "groupConsecutive": False,
                    "offset": "2",
                },
            )
            self.assertEqual(parse("-n all -k defecate")["limit"], None)
            self.assertEqual(parse("-n all -k defecate")["kind"], "defecate")
            self.assertIsNone(parse("--kind")["kind"])

            # Chat commands yield a plain reply and suppress the default LLM call.
            event = FakeEvent()
            results = await collect(plugin.supermanure_status(event))
            self.assertFalse(event.call_llm)
            self.assertEqual(len(results), 1)
            self.assertEqual(results[0].text, plugin.runtime.run_operation("status").text)

            event = FakeEvent()
            results = await collect(plugin.supermanure_eat(event, "白米饭", 2))
            self.assertFalse(event.call_llm)
            self.assertIn("白米饭", results[0].text)
            self.assertIn("2", results[0].text)

            event = FakeEvent()
            results = await collect(plugin.supermanure_timeline(event, "--limit 3 --no-llm"))
            self.assertFalse(event.call_llm)
            self.assertIn("时间线", results[0].text)

            event = FakeEvent()
            results = await collect(plugin.supermanure_preview(event, "苹果"))
            self.assertIn("苹果", results[0].text)

            event = FakeEvent()
            results = await collect(plugin.supermanure_settings(event))
            self.assertFalse(event.call_llm)
            self.assertIn("http://127.0.0.1:", results[0].text)
            self.assertIn("token=", results[0].text)

            # LLM tool: schema-driven calls run core operations.
            self.assertIn(
                "白米饭", await tool.call(None, action="eat", preset="白米饭", count=1)
            )
            self.assertIn("缄钥铃", await tool.call(None, action="status"))
            self.assertIn(
                "白米饭",
                await tool.call(
                    None, action="preview_stool", preset="白米饭", ignored="x"
                ),
            )
            self.assertTrue(
                (await tool.call(None, action="nope")).startswith("未知操作")
            )
            self.assertTrue((await tool.call(None)).startswith("error:"))
            # Creative read and write through the tool.
            creative_state = await tool.call(None, action="creative")
            self.assertIn("creative", creative_state.lower() + "creative")
            creative_write = await tool.call(
                None,
                action="creative",
                creative={
                    "type": "set",
                    "values": {"saturation": 42, "protein": 77.5, "fiber": 18},
                },
            )
            self.assertNotIn("error:", creative_write.lower()[:7])
            summary = plugin.runtime.summary_payload()
            self.assertAlmostEqual(summary["body"]["saturation"], 42.0, places=3)
            creative_state = await tool.call(None, action="creative")
            self.assertIn("营养素：碳水化合物", creative_state)
            self.assertIn("蛋白质 77.5g", creative_state)
            self.assertIn("膳食纤维 18.0g", creative_state)

            # New core catalog operations through the tool.
            saved = await tool.call(
                None,
                action="save_custom_consumable",
                custom={
                    "displayName": "测试饭团",
                    "nutrition": {
                        "carbohydrate": 20,
                        "protein": 5,
                        "fat": 3,
                        "vitaminD": 0,
                        "hydrogenoxide": 80,
                        "fiber": 2,
                    },
                    "defaultSlice": 4,
                    "takeInterval": 5,
                    "digestElapse": 7,
                    "bristol": 4.5,
                    "gasPoss": 12,
                    "gasVol": 130,
                    "urineRatio": 0.3,
                    "autoSelect": True,
                },
            )
            self.assertIn("已添加自定义消耗物", saved)
            self.assertIn("测试饭团", await tool.call(None, action="presets"))
            self.assertIn(
                "测试饭团",
                await tool.call(None, action="eat", preset="测试饭团", count=1),
            )
            toggled = await tool.call(
                None, action="set_auto_select", name="测试饭团", enabled=False
            )
            self.assertIn("移出选择范围", toggled)
            re_enabled = await tool.call(
                None, action="set_auto_select", name="测试饭团", enabled=True
            )
            self.assertIn("列入选择范围", re_enabled)
            self.assertIn(
                "已删除自定义消耗物",
                await tool.call(None, action="delete_custom_consumable", name="测试饭团"),
            )

            # Per-turn role state prompt injection (mirrors the DSH adapter).
            req = SimpleNamespace(system_prompt="BASE PROMPT")
            await plugin.inject_role_state(FakeEvent(), req)
            self.assertIn("BASE PROMPT", req.system_prompt)
            self.assertIn("[supermanure:role-guidance]", req.system_prompt)
            self.assertIn("[supermanure:role-state]", req.system_prompt)
            self.assertIn("角色：", req.system_prompt)
            self.assertIn("进餐：", req.system_prompt)
            self.assertIn("冲水：", req.system_prompt)
            self.assertIn("距上次排便：", req.system_prompt)
            self.assertIn("抗肠易激", req.system_prompt)
            self.assertIn("supermanure 工具", req.system_prompt)
            first_prompt = req.system_prompt
            await plugin.inject_role_state(FakeEvent(), req)
            self.assertEqual(req.system_prompt, first_prompt)

            # The snapshot reflects live world state (creative set saturation=42).
            self.assertIn("饱腹度 42.0/100", plugin.runtime.role_state_prompt())
        finally:
            await plugin.terminate()

    async def test_adapter_settings_in_plugin_and_failure(self) -> None:
        plugin, context, config = self.make_plugin()
        try:
            read = plugin.runtime.adapter_settings.read()
            provider_field = next(
                field
                for field in read["schema"][0]["fields"]
                if field["id"] == "astrbot.narrationProvider"
            )
            self.assertIn("p1（model-one）", provider_field["options"][0]["label"])
            persona_field = next(
                field
                for field in read["schema"][0]["fields"]
                if field["id"] == "astrbot.narrationPersona"
            )
            self.assertEqual(persona_field["options"][0]["label"], "跟随 AstrBot 默认人格")

            result = plugin.runtime.adapter_settings.apply(
                {
                    "astrbot.narrationProvider": "p2",
                    "astrbot.narrationPersona": "人格乙",
                }
            )
            self.assertTrue(result["ok"], result)
            self.assertEqual(config["narrationProviderId"], "p2")
            self.assertEqual(config["narrationPersonaId"], "人格乙")
            self.assertGreaterEqual(config.save_calls, 1)
            self.assertEqual(
                plugin.runtime.summary_payload()["narration"],
                {"provider": "p2", "persona": "人格乙"},
            )

            # Removing a provider leaves a persisted-but-unavailable option.
            context.providers.pop()
            read = plugin.runtime.adapter_settings.read()
            provider_field = next(
                field
                for field in read["schema"][0]["fields"]
                if field["id"] == "astrbot.narrationProvider"
            )
            labels = {item["value"]: item["label"] for item in provider_field["options"]}
            self.assertIn("不可用", labels["p2"])
            info = plugin.runtime._adapter_info()
            self.assertEqual(info["runtime"], "AstrBot")
            self.assertEqual(info["narrationModel"]["provider"], "p2")
            self.assertEqual(info["narrationModel"]["source"], "configured")

            # Host resolution falls back to the default persona/provider.
            self.assertEqual(
                await plugin._host.resolve_narration_persona_prompt(None, "人格乙"),
                context.persona_manager.personas_v3[1]["prompt"],
            )
            self.assertEqual(
                await plugin._host.resolve_narration_persona_prompt(None, "已删除"),
                context.persona_manager.personas_v3[0]["prompt"],
            )
            fallback = await plugin._host.resolve_narration_provider(None, "已删除")
            self.assertEqual(fallback.id, "p1")

            # Disabled config / missing runtime paths are reported, not raised.
            plugin.runtime.config["enabled"] = False
            self.assertFalse(plugin.runtime.summary_payload()["enabled"])
            with mock.patch.object(
                main_mod,
                "SuperManureRuntime",
                side_effect=RuntimeError("缺少 packages_py"),
            ):
                empty = main_mod.SuperManurePlugin(
                    FakeContext(), FakeConfig({"enabled": True})
                )
            self.assertIsNone(empty.runtime)
            self.assertIn("缺少 packages_py", empty._runtime_error)
            event = FakeEvent()
            results = await collect(empty.supermanure_status(event))
            self.assertIn("尚未就绪", results[0].text)
            self.assertEqual((await empty.api_summary()).status_code, 503)
            await empty.terminate()
        finally:
            await plugin.terminate()

    async def test_web_api_handlers_and_http(self) -> None:
        plugin, context, config = self.make_plugin()
        await plugin.initialize()
        plugin.runtime.pause()
        try:
            summary_response = await plugin.api_summary()
            self.assertEqual(summary_response.status_code, 200)
            summary = json.loads(summary_response.body)
            self.assertTrue(summary["ok"])
            self.assertTrue(summary["paused"])
            self.assertEqual(summary["body"]["name"], "缄钥铃")

            link_response = await plugin.api_settings_link()
            self.assertEqual(link_response.status_code, 200)
            link_payload = json.loads(link_response.body)
            self.assertEqual(link_payload["linkUrl"], link_payload["url"])
            base, token, port = link_base_and_token(link_payload["linkUrl"])
            self.assertGreater(port, 0)
            self.assertEqual(link_payload["port"], port)

            # JSON action endpoint through the plugin Web API request context.
            async def call_action(payload: Any) -> tuple[int, dict[str, Any]]:
                starlette_request = FakeUnderlyingRequest(payload)
                plugin_request = PluginRequest(
                    starlette_request,
                    plugin_name="supermanure",
                    username="astrbot",
                )
                with bind_request_context(plugin_request):
                    response = await plugin.api_action()
                return response.status_code, json.loads(response.body)

            status, body = await call_action({"action": "resume"})
            self.assertEqual(status, 200)
            self.assertEqual(body, {"ok": True, "action": "resume", "paused": False})
            status, body = await call_action({"action": "pause"})
            self.assertEqual(status, 200)
            self.assertTrue(body["paused"])
            status, body = await call_action({"action": "save"})
            self.assertEqual(status, 200)
            status, body = await call_action({"action": "reset"})
            self.assertEqual(status, 400)
            self.assertIn("confirm", body["message"])
            status, body = await call_action({"action": "fly"})
            self.assertEqual(status, 400)
            self.assertIn("未知操作", body["message"])
            status, body = await call_action(["not", "an", "object"])
            self.assertEqual(status, 400)
            status, body = await call_action(RuntimeError("bad json"))
            self.assertEqual(status, 400)

            # Reset clears the world after an explicit confirmation.
            plugin.runtime.run_operation("eat", {"preset": "白米饭", "count": 1})
            with plugin.runtime.lock:
                plugin.runtime.world.tick(80)
            self.assertGreater(plugin.runtime.world.elapsed, 0)
            status, body = await call_action({"action": "reset", "confirm": True})
            self.assertEqual(status, 200)
            self.assertEqual(plugin.runtime.world.elapsed, 0)
            self.assertEqual(
                plugin.runtime.world.bodies["default"].timeline.length, 0
            )

            # HTTP: authenticated settings server endpoints.
            status, bootstrap = http_json(
                f"{base}/api/bootstrap", token=token
            )
            self.assertEqual(status, 200)
            self.assertEqual(bootstrap["info"]["adapter"]["runtime"], "AstrBot")
            self.assertEqual(bootstrap["info"]["adapter"]["narrationModel"]["source"], "astrbot-default")
            adapter_ids = [
                field["id"]
                for group in bootstrap["adapterSchema"]
                for field in group["fields"]
            ]
            self.assertEqual(
                adapter_ids,
                [
                    "astrbot.narrationProvider",
                    "astrbot.narrationPersona",
                    "astrbot.narrationMaxTokens",
                ],
            )
            self.assertEqual(bootstrap["adapterValues"], {
                "astrbot.narrationProvider": "",
                "astrbot.narrationPersona": "",
                "astrbot.narrationMaxTokens": 1024,
            })
            self.assertEqual(
                bootstrap["info"]["adapter"]["narrationMaxTokens"], 1024
            )
            # Unauthenticated requests are rejected.
            status, unauthorized = http_json(f"{base}/api/status")
            self.assertEqual(status, 401)
            self.assertFalse(unauthorized["ok"])

            # Mutations require the custom request marker.
            status, missing_marker = http_json(
                f"{base}/api/settings",
                method="PATCH",
                body={"patch": {"astrbot.narrationPersona": "人格乙"}},
                token=token,
            )
            self.assertEqual(status, 400)
            self.assertIn("X-Supermanure-Request", missing_marker["error"])

            status, patched = http_json(
                f"{base}/api/settings",
                method="PATCH",
                body={
                    "patch": {
                        "astrbot.narrationPersona": "人格乙",
                        "astrbot.narrationProvider": "p2",
                        "astrbot.narrationMaxTokens": 2048,
                    }
                },
                token=token,
                mutation=True,
            )
            self.assertEqual(status, 200, patched)
            self.assertTrue(patched["ok"])
            self.assertEqual(config["narrationPersonaId"], "人格乙")
            self.assertEqual(config["narrationProviderId"], "p2")
            self.assertEqual(config["narrationMaxTokens"], 2048)
            self.assertGreaterEqual(config.save_calls, 1)

            status, invalid = http_json(
                f"{base}/api/settings",
                method="PATCH",
                body={"patch": {"astrbot.narrationPersona": "不存在"}},
                token=token,
                mutation=True,
            )
            self.assertEqual(status, 400)
            self.assertFalse(invalid["ok"])
            self.assertEqual(config["narrationPersonaId"], "人格乙")

            status, invalid_tokens = http_json(
                f"{base}/api/settings",
                method="PATCH",
                body={"patch": {"astrbot.narrationMaxTokens": 8}},
                token=token,
                mutation=True,
            )
            self.assertEqual(status, 400)
            self.assertFalse(invalid_tokens["ok"])
            self.assertEqual(config["narrationMaxTokens"], 2048)

            status, bootstrap = http_json(f"{base}/api/bootstrap", token=token)
            self.assertEqual(bootstrap["adapterValues"], {
                "astrbot.narrationProvider": "p2",
                "astrbot.narrationPersona": "人格乙",
                "astrbot.narrationMaxTokens": 2048,
            })

            # HTTP narrate action triggers the real narration pump with p2 + 人格乙.
            plugin.runtime.run_operation("eat", {"preset": "白米饭", "count": 1})
            with plugin.runtime.lock:
                plugin.runtime.world.tick(120)
            body_state = plugin.runtime.world.bodies["default"]
            self.assertGreater(len(body_state.timeline.events), 0)
            event = body_state.timeline.events[-1]
            provider2 = context.get_provider_by_id("p2")
            provider2.reply = "HTTP 触发的叙事"
            status, narrated = http_json(
                f"{base}/api/action",
                method="POST",
                body={"action": "narrate", "eventId": event.id},
                token=token,
                mutation=True,
            )
            self.assertEqual(status, 200, narrated)
            self.assertTrue(narrated["ok"])
            await wait_until(lambda: event.llmText == "HTTP 触发的叙事", timeout=5.0)
            self.assertEqual(len(provider2.calls), 1)
            self.assertIn("你是人格乙，说话活泼。", provider2.calls[0]["system_prompt"])
            self.assertEqual(provider2.calls[0]["prompt"], event.llmPrompt)
            self.assertEqual(provider2.calls[0]["kwargs"]["max_tokens"], 2048)
            self.assertEqual(plugin.runtime.pending_narration_count(), 0)

            # Pause / resume via HTTP.
            status, paused = http_json(
                f"{base}/api/action",
                method="POST",
                body={"action": "pause"},
                token=token,
                mutation=True,
            )
            self.assertEqual(status, 200, paused)
            self.assertTrue(paused["status"]["paused"])
            status, resumed = http_json(
                f"{base}/api/action",
                method="POST",
                body={"action": "resume"},
                token=token,
                mutation=True,
            )
            self.assertEqual(status, 200, resumed)
            self.assertFalse(resumed["status"]["paused"])
        finally:
            await plugin.terminate()


if __name__ == "__main__":
    unittest.main()
