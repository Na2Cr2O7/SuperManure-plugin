"""Unit and HTTP tests for ``settings_server_py``.

Ports ``packages/settings-server/test/server.test.ts`` and adds coverage for
adapter settings, mutation guards, error handling, port fallback, packaging
aliases and the bundled UI asset copy.
"""

from __future__ import annotations

import asyncio
import http.client
import json
import socket
import tempfile
import unittest
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import core_py as core
import settings_server_py as ss

TOKEN = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"


class _ConstantRng:
    def __init__(self, value: float = 0.5) -> None:
        self.value = value

    def random(self) -> float:
        return self.value


class _SilentLogger:
    def __init__(self) -> None:
        self.info_messages: list[str] = []
        self.warn_messages: list[str] = []
        self.error_messages: list[str] = []

    def info(self, message: str) -> None:
        self.info_messages.append(message)

    def warn(self, message: str) -> None:
        self.warn_messages.append(message)

    def error(self, message: str) -> None:
        self.error_messages.append(message)


def _request(
    port: int,
    method: str,
    target: str,
    *,
    headers: dict[str, str] | None = None,
    body: Any = None,
) -> tuple[int, dict[str, str], bytes]:
    """Send one HTTP request without following redirects."""
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    request_headers = dict(headers or {})
    payload: bytes | None = None
    if body is not None:
        if isinstance(body, (dict, list)):
            payload = json.dumps(body, ensure_ascii=False).encode("utf-8")
            request_headers.setdefault("Content-Type", "application/json")
        elif isinstance(body, str):
            payload = body.encode("utf-8")
        else:
            payload = body
    try:
        connection.request(method, target, body=payload, headers=request_headers)
        response = connection.getresponse()
        data = response.read()
        response_headers = {key.lower(): value for key, value in response.getheaders()}
        return response.status, response_headers, data
    finally:
        connection.close()


def _json_request(
    port: int,
    method: str,
    target: str,
    **kwargs: Any,
) -> tuple[int, dict[str, str], Any]:
    status, headers, data = _request(port, method, target, **kwargs)
    return status, headers, json.loads(data.decode("utf-8"))


def _relative_target(url: str) -> str:
    split = urlsplit(url)
    return split.path + (f"?{split.query}" if split.query else "")


class _FakeAdapterSettings:
    def __init__(self) -> None:
        self.schema = [
            {
                "id": "adapter.narration",
                "title": "叙事模型",
                "fields": [
                    {"id": "adapter.model", "label": "模型", "type": "string"},
                ],
            }
        ]
        self.values: dict[str, Any] = {"adapter.model": "default-model"}
        self.applied: list[dict[str, Any]] = []
        self.fail_errors: list[dict[str, str]] | None = None

    def read(self) -> dict[str, Any]:
        return {"schema": self.schema, "values": dict(self.values)}

    def apply(self, patch: dict[str, Any]) -> dict[str, Any]:
        self.applied.append(dict(patch))
        if self.fail_errors is not None:
            return {
                "ok": False,
                "applied": [],
                "errors": list(self.fail_errors),
                "values": dict(self.values),
            }
        self.values.update(patch)
        return {
            "ok": True,
            "applied": list(patch.keys()),
            "errors": [],
            "values": dict(self.values),
        }


class SettingsServerFlowTest(unittest.TestCase):
    def test_settings_server_bootstraps_authenticates_mutates_and_closes(self) -> None:
        world = core.World(rng=_ConstantRng(0.5))
        body = world.ensure_body("default", "N", "")
        first_event = body.record_event("text", "时间线测试事件 A")
        first_event.llmPrompt = "测试提示词"
        first_event.llmText = "生成的文本"
        second_event = body.record_event("eat", "时间线测试事件 B")
        second_event.llmPrompt = "等待生成"

        closed = {"saved": 0, "paused": False}

        def save_hook() -> None:
            closed["saved"] += 1

        def set_paused(value: bool) -> None:
            closed["paused"] = value

        def reset_hook() -> None:
            world.reset()
            world.ensure_body("default", "N", "")

        def applied_hook(applied: list[str]) -> None:
            closed["saved"] += 1

        hooks = ss.WorldBackendHooks(
            title="Test settings",
            isPaused=lambda: closed["paused"],
            pause=lambda: set_paused(True),
            resume=lambda: set_paused(False),
            reset=reset_hook,
            save=save_hook,
            adapterInfo=lambda: {"runtime": "test", "version": "0.1.0"},
            onSettingsApplied=applied_hook,
        )
        backend = ss.WorldSettingsBackend(world, {"bodyId": "default", "hooks": hooks})
        logger = _SilentLogger()
        server = ss.create_settings_server(
            backend=backend,
            token=TOKEN,
            port=0,
            logger=logger,
        )
        self.addCleanup(server.close)
        port = server.port
        self.assertEqual(server.port, int(urlsplit(server.url).port or 0))
        self.assertEqual(server.linkUrl, server.link_url)
        self.assertTrue(server.url.endswith("/"))
        self.assertEqual(server.token, TOKEN)

        auth = {"Authorization": f"Bearer {TOKEN}"}

        # -- authentication --------------------------------------------------
        status, _, payload = _json_request(port, "GET", "/api/bootstrap")
        self.assertEqual(status, 401)
        self.assertTrue(payload["ok"] is False)

        status, headers, bootstrap = _json_request(
            port, "GET", "/api/bootstrap", headers=auth
        )
        self.assertEqual(status, 200)
        self.assertEqual(len(bootstrap["schema"]), 5)
        self.assertEqual(bootstrap["values"]["world.tps"], 20)
        self.assertEqual(bootstrap["status"]["body"]["name"], "N")
        self.assertEqual(len(bootstrap["presets"]), 27)
        self.assertIsInstance(bootstrap["timelineKinds"], list)
        self.assertTrue(
            any(
                item["value"] == "text" and item["label"] == "文本"
                for item in bootstrap["timelineKinds"]
            )
        )
        self.assertEqual(bootstrap["info"]["title"], "Test settings")
        self.assertEqual(
            bootstrap["info"]["adapter"], {"runtime": "test", "version": "0.1.0"}
        )
        self.assertNotIn("adapterSchema", bootstrap)
        self.assertNotIn("adapterValues", bootstrap)

        # -- link token -> HttpOnly cookie redirect --------------------------
        status, headers, _ = _request(port, "GET", _relative_target(server.link_url))
        self.assertEqual(status, 302)
        set_cookie = headers.get("set-cookie")
        self.assertIsNotNone(set_cookie)
        assert set_cookie is not None
        self.assertIn("HttpOnly", set_cookie)
        self.assertIn("SameSite=Strict", set_cookie)
        self.assertEqual(headers.get("location"), "/")
        cookie = set_cookie.split(";")[0]
        self.assertTrue(cookie.startswith("supermanure_settings_token="))

        status, _, html = _request(port, "GET", "/", headers={"cookie": cookie})
        self.assertEqual(status, 200)
        page = html.decode("utf-8")
        self.assertIn("超级肥料插件", page)
        self.assertIn("时间线", page)
        self.assertIn("/7.css", page)

        status, headers, css = _request(
            port, "GET", "/7.css", headers={"cookie": cookie}
        )
        self.assertEqual(status, 200)
        self.assertIn("text/css", headers.get("content-type", ""))
        self.assertIn(".window", css.decode("utf-8"))

        status, headers, app_js = _request(
            port, "GET", "/app.js", headers={"cookie": cookie}
        )
        self.assertEqual(status, 200)
        self.assertIn("text/javascript", headers.get("content-type", ""))
        self.assertTrue(app_js)

        status, headers, style_css = _request(
            port, "GET", "/style.css", headers={"cookie": cookie}
        )
        self.assertEqual(status, 200)
        self.assertIn("text/css", headers.get("content-type", ""))

        # -- timeline --------------------------------------------------------
        status, _, timeline = _json_request(
            port, "GET", "/api/timeline", headers=auth
        )
        self.assertEqual(status, 200)
        self.assertEqual(timeline["total"], 2)
        self.assertEqual(len(timeline["events"]), 2)
        self.assertEqual(timeline["events"][0]["kind"], "text")
        self.assertEqual(timeline["events"][0]["label"], "文本")
        self.assertEqual(timeline["events"][0]["llmText"], "生成的文本")
        self.assertEqual(timeline["events"][1]["kind"], "eat")
        self.assertIs(timeline["events"][1]["llmPending"], True)
        self.assertIsInstance(timeline["events"][0]["timestamp"], str)
        self.assertEqual(timeline["kindLabels"]["text"], "文本")
        self.assertEqual(timeline["maxEvents"], world.settings.TimelineMaxEvents)
        self.assertEqual(timeline["dropped"], 0)

        status, _, timeline = _json_request(
            port, "GET", "/api/timeline?limit=1&offset=1", headers=auth
        )
        self.assertEqual(status, 200)
        self.assertEqual(len(timeline["events"]), 1)
        self.assertEqual(timeline["events"][0]["kind"], "text")

        status, _, timeline = _json_request(
            port, "GET", "/api/timeline?kind=eat&includeLLM=0", headers=auth
        )
        self.assertEqual(status, 200)
        self.assertEqual(len(timeline["events"]), 1)
        self.assertEqual(timeline["events"][0]["kind"], "eat")
        self.assertIsNone(timeline["events"][0]["llmPrompt"])
        self.assertIsNone(timeline["events"][0]["llmText"])
        self.assertIsNone(timeline["events"][0]["llmError"])
        self.assertIs(timeline["events"][0]["llmPending"], True)

        status, _, timeline = _json_request(
            port, "GET", "/api/timeline?kind=not-a-kind", headers=auth
        )
        self.assertEqual(status, 200)
        self.assertEqual(len(timeline["events"]), 0)
        self.assertEqual(timeline["filteredTotal"], 0)
        self.assertEqual(timeline["total"], 2)

        status, _, _ = _json_request(port, "GET", "/api/timeline")
        self.assertEqual(status, 401)

        # -- settings PATCH --------------------------------------------------
        mutation_headers = {
            "Content-Type": "application/json",
            "X-Supermanure-Request": "1",
            "cookie": cookie,
        }
        status, _, patched = _json_request(
            port,
            "PATCH",
            "/api/settings",
            headers=mutation_headers,
            body={"patch": {"world.Duplication": 3, "world.tps": 40}},
        )
        self.assertEqual(status, 200)
        self.assertIs(patched["ok"], True)
        self.assertEqual(patched["applied"], ["world.Duplication", "world.tps"])
        self.assertEqual(world.settings.Duplication, 3)
        self.assertEqual(world.settings.tps, 40)
        self.assertGreater(closed["saved"], 0)

        status, _, invalid = _json_request(
            port,
            "PATCH",
            "/api/settings",
            headers=mutation_headers,
            body={"patch": {"world.tps": 0}},
        )
        self.assertEqual(status, 400)
        self.assertIs(invalid["ok"], False)
        self.assertEqual(invalid["errors"][0]["field"], "world.tps")
        self.assertEqual(world.settings.tps, 40)

        # -- actions ---------------------------------------------------------
        status, _, eaten = _json_request(
            port,
            "POST",
            "/api/action",
            headers=mutation_headers,
            body={"action": "eat", "preset": "白米饭", "count": 2},
        )
        self.assertEqual(status, 200)
        self.assertIs(eaten["ok"], True)
        self.assertIn("已向餐桌加入 2 份「白米饭」", eaten["message"])
        self.assertEqual(len(body.diningTable), 2)

        status, _, timeline = _json_request(
            port, "GET", "/api/timeline?kind=command", headers=auth
        )
        self.assertEqual(status, 200)
        self.assertGreaterEqual(len(timeline["events"]), 1)
        self.assertTrue(
            all(event["kind"] == "command" for event in timeline["events"])
        )

        status, _, creative = _json_request(
            port,
            "POST",
            "/api/action",
            headers=mutation_headers,
            body={
                "action": "creative",
                "type": "set",
                "values": {
                    "saturation": 42,
                    "bladderCapacity": 700,
                    "protein": 77.5,
                    "fiber": 18,
                },
            },
        )
        self.assertEqual(status, 200)
        self.assertIs(creative["ok"], True)
        self.assertEqual(world.get_body("default").saturation, 42)
        self.assertEqual(world.get_body("default").UrinaryBladderReflact, 700)
        self.assertEqual(world.get_body("default").nutrition.protein, 77.5)
        self.assertEqual(world.get_body("default").nutrition.fiber, 18)
        self.assertEqual(creative["status"]["body"]["saturation"], 42)
        self.assertEqual(creative["status"]["body"]["nutrition"]["protein"], 77.5)
        self.assertIsInstance(creative["status"]["body"]["diningTable"], list)
        self.assertIsInstance(creative["status"]["body"]["largeIntestine"], list)

        status, _, paused = _json_request(
            port,
            "POST",
            "/api/action",
            headers=mutation_headers,
            body={"action": "pause"},
        )
        self.assertEqual(status, 200)
        self.assertIs(paused["ok"], True)
        self.assertEqual(paused["message"], "已暂停推进。")
        self.assertIs(closed["paused"], True)
        self.assertIs(paused["status"]["paused"], True)

        # Missing X-Supermanure-Request is rejected before the backend runs.
        status, _, rejected = _json_request(
            port,
            "PATCH",
            "/api/settings",
            headers={"Content-Type": "application/json", "cookie": cookie},
            body={"patch": {"world.target": 1}},
        )
        self.assertEqual(status, 400)
        self.assertIs(rejected["ok"], False)
        self.assertEqual(rejected["error"], "缺少 X-Supermanure-Request 请求头")

        status, _, reset_result = _json_request(
            port,
            "POST",
            "/api/action",
            headers=mutation_headers,
            body={"action": "reset"},
        )
        self.assertEqual(status, 200)
        self.assertIs(reset_result["ok"], True)
        self.assertEqual(len(world.get_body("default").diningTable), 0)
        self.assertGreater(closed["saved"], 0)
        self.assertEqual(world.get_body("default").saturation, 90)

        status, _, timeline = _json_request(
            port, "GET", "/api/timeline", headers=auth
        )
        self.assertEqual(timeline["total"], 0)

        status, _, missing = _request(
            port, "GET", "/missing", headers={"cookie": cookie}
        )
        self.assertEqual(status, 404)
        self.assertEqual(missing.decode("utf-8"), "Not found")
        self.assertEqual(logger.warn_messages, [])

        server.close()

    def test_world_settings_backend_rejects_unknown_actions_without_touching_state(self) -> None:
        world = core.World()
        body = world.ensure_body("default", "N", "")
        backend = ss.WorldSettingsBackend(world)
        body.add_consumables_to_dining_table(
            core.create_preset("白米饭", 1, world.settings)
        )
        result = asyncio.run(backend.action("not-an-action", {}))
        self.assertIs(result["ok"], False)
        self.assertEqual(result["message"], "未知操作：not-an-action")
        self.assertNotIn("status", result)
        self.assertEqual(len(body.diningTable), 1)


class WorldSettingsBackendTest(unittest.TestCase):
    def test_status_bootstrap_and_option_variants(self) -> None:
        world = core.World(rng=_ConstantRng(0.5))
        world.ensure_body("default", "N", "")
        backend_default = ss.WorldSettingsBackend(
            world,
            ss.WorldBackendOptions(
                body_id="missing-id",  # falls back to the first body
                hooks=ss.WorldBackendHooks(),
            ),
        )
        status = backend_default.get_status()
        self.assertEqual(
            status,
            {
                "paused": False,
                "world": {
                    "elapsed": 0,
                    "tps": 20,
                    "Duplication": 1,
                    "bodies": 1,
                    "registryCount": 0,
                },
                "body": core.get_body_summary(world, "default"),
            },
        )
        self.assertNotIn("extra", status)

        bootstrap = asyncio.run(backend_default.get_bootstrap())
        self.assertEqual(bootstrap["info"], {"title": "超级肥料插件"})
        self.assertEqual(bootstrap["schema"], core.SETTINGS_GROUPS)
        self.assertEqual(
            bootstrap["values"], core.get_settings_values(world, "default")
        )
        self.assertEqual(
            bootstrap["presets"], core.get_preset_summaries(world)
        )
        self.assertEqual(
            [item["value"] for item in bootstrap["timelineKinds"]],
            list(core.TIMELINE_KIND_LABELS.keys()),
        )

        # Hooks can also be a plain mapping (camelCase keys from the TS API).
        backend_dict = ss.WorldSettingsBackend(
            world,
            {
                "hooks": {
                    "title": "Dict hooks",
                    "description": "desc",
                    "isPaused": lambda: True,
                    "extraStatus": lambda: {"pendingNarration": 0},
                    "adapterInfo": lambda: {"runtime": "dict"},
                }
            },
        )
        boot = asyncio.run(backend_dict.get_bootstrap())
        self.assertEqual(
            boot["info"],
            {"title": "Dict hooks", "description": "desc", "adapter": {"runtime": "dict"}},
        )
        self.assertIs(boot["status"]["paused"], True)
        self.assertEqual(boot["status"]["extra"], {"pendingNarration": 0})

        empty_world = core.World()
        empty_backend = ss.WorldSettingsBackend(empty_world)
        with self.assertRaisesRegex(ValueError, "世界中没有任何身体"):
            empty_backend.get_status()
        with self.assertRaisesRegex(ValueError, "世界中没有任何身体"):
            asyncio.run(empty_backend.get_bootstrap())
        with self.assertRaisesRegex(ValueError, "世界中没有任何身体"):
            empty_backend.get_timeline()

    def test_get_timeline_argument_clamping_and_filtering(self) -> None:
        world = core.World(rng=_ConstantRng(0.5))
        body = world.ensure_body("default", "N", "")
        for index in range(5):
            event = body.record_event("text" if index % 2 == 0 else "eat", f"事件 {index}")
            event.llmPrompt = "提示"
        body.timeline.events[0].llmText = "已生成"
        body.timeline.events[1].llmError = "失败"
        backend = ss.WorldSettingsBackend(world)

        response = backend.get_timeline()
        self.assertEqual(response["total"], 5)
        self.assertEqual([event["text"] for event in response["events"]],
                         [f"事件 {i}" for i in range(5)])
        self.assertEqual(response["maxEvents"], world.settings.TimelineMaxEvents)
        self.assertEqual(response["dropped"], 0)
        self.assertEqual(response["kindLabels"], core.TIMELINE_KIND_LABELS)
        self.assertIs(response["events"][0]["llmPending"], False)
        self.assertIs(response["events"][1]["llmPending"], False)  # llmError set
        self.assertIs(response["events"][2]["llmPending"], True)  # prompt only

        response = backend.get_timeline({"limit": 2, "offset": 1})
        # offset skips the newest events (mirrors timeline.ts recent()).
        self.assertEqual(
            [event["text"] for event in response["events"]], ["事件 2", "事件 3"]
        )
        self.assertEqual(response["filteredTotal"], 5)

        response = backend.get_timeline({"limit": 0})
        self.assertEqual(len(response["events"]), 5)  # fallback to 50

        response = backend.get_timeline({"limit": -3})
        self.assertEqual(len(response["events"]), 1)  # clamp to >= 1

        response = backend.get_timeline({"limit": 10_000})
        self.assertEqual(len(response["events"]), 5)  # clamp to <= 1000

        response = backend.get_timeline({"offset": 100})
        self.assertEqual(response["events"], [])

        response = backend.get_timeline({"kind": "eat"})
        self.assertEqual(
            [event["text"] for event in response["events"]], ["事件 1", "事件 3"]
        )
        self.assertEqual(response["filteredTotal"], 2)
        self.assertEqual(response["total"], 5)

        response = backend.get_timeline({"kind": ""})
        self.assertEqual(len(response["events"]), 5)

        response = backend.get_timeline({"includeLLM": False})
        for event in response["events"]:
            self.assertIsNone(event["llmPrompt"])
            self.assertIsNone(event["llmText"])
            self.assertIsNone(event["llmError"])
        self.assertIs(response["events"][0]["llmPending"], False)
        self.assertIs(response["events"][1]["llmPending"], False)

        response = backend.get_timeline({"limit": 2, "kind": "text", "offset": 1})
        self.assertEqual(
            [event["text"] for event in response["events"]], ["事件 0", "事件 2"]
        )

    def test_adapter_settings_split_merge_errors_and_notifications(self) -> None:
        world = core.World()
        world.ensure_body("default", "N", "")
        adapter = _FakeAdapterSettings()
        notifications: list[list[str]] = []
        backend = ss.WorldSettingsBackend(
            world,
            hooks=ss.WorldBackendHooks(
                title="Adapter test",
                adapter_settings=adapter,
                on_settings_applied=lambda applied: notifications.append(list(applied)),
                extra_status=lambda: {"pendingNarration": 0},
            ),
        )

        bootstrap = asyncio.run(backend.get_bootstrap())
        self.assertEqual(bootstrap["info"]["title"], "Adapter test")
        self.assertEqual(bootstrap["adapterSchema"], adapter.schema)
        self.assertEqual(bootstrap["adapterValues"], {"adapter.model": "default-model"})
        self.assertEqual(bootstrap["status"]["extra"], {"pendingNarration": 0})

        # Mixed patch: core keys go to core, the rest to the adapter.
        result = asyncio.run(
            backend.update_settings({"world.tps": 30, "adapter.model": "model-b"})
        )
        self.assertIs(result["ok"], True)
        self.assertEqual(result["applied"], ["world.tps", "adapter.model"])
        self.assertEqual(result["errors"], [])
        self.assertEqual(world.settings.tps, 30)
        self.assertEqual(adapter.values["adapter.model"], "model-b")
        self.assertEqual(adapter.applied, [{"adapter.model": "model-b"}])
        self.assertEqual(result["values"]["world.tps"], 30)
        self.assertEqual(result["values"]["adapter.model"], "model-b")
        self.assertIn("world.Duplication", result["values"])
        self.assertEqual(notifications, [["world.tps", "adapter.model"]])

        # Adapter-only patch still returns merged core + adapter values.
        result = asyncio.run(backend.update_settings({"adapter.model": "model-c"}))
        self.assertIs(result["ok"], True)
        self.assertEqual(result["applied"], ["adapter.model"])
        self.assertEqual(result["values"]["world.tps"], 30)
        self.assertEqual(result["values"]["adapter.model"], "model-c")
        self.assertEqual(len(notifications), 2)

        # Invalid core key aborts before the adapter is touched.
        applied_before = len(adapter.applied)
        result = asyncio.run(
            backend.update_settings({"world.tps": 0, "adapter.model": "bad"})
        )
        self.assertIs(result["ok"], False)
        self.assertEqual(result["applied"], [])
        self.assertEqual(result["errors"][0]["field"], "world.tps")
        self.assertEqual(len(adapter.applied), applied_before)
        self.assertEqual(world.settings.tps, 30)
        self.assertEqual(result["values"]["adapter.model"], "model-c")
        self.assertEqual(len(notifications), 2)

        # Adapter-reported errors are passed through; no notification fires.
        adapter.fail_errors = [{"field": "adapter.model", "message": "模型不可用"}]
        result = asyncio.run(backend.update_settings({"adapter.model": "bad"}))
        self.assertIs(result["ok"], False)
        self.assertEqual(result["applied"], [])
        self.assertEqual(
            result["errors"], [{"field": "adapter.model", "message": "模型不可用"}]
        )
        self.assertEqual(adapter.values["adapter.model"], "model-c")
        self.assertEqual(len(notifications), 2)

        # ok=false with no error detail gets the generic message.
        adapter.fail_errors = []
        result = asyncio.run(backend.update_settings({"adapter.model": "bad"}))
        self.assertIs(result["ok"], False)
        self.assertEqual(result["errors"], [{"field": "*", "message": "适配器设置保存失败"}])

        # Unknown keys are handed to the adapter when one is configured.
        adapter.fail_errors = None
        result = asyncio.run(backend.update_settings({"world.unknown": 1}))
        self.assertIs(result["ok"], True)
        self.assertEqual(result["applied"], ["world.unknown"])
        self.assertEqual(adapter.applied[-1], {"world.unknown": 1})
        self.assertEqual(result["values"]["world.unknown"], 1)
        self.assertEqual(len(notifications), 3)

        # Without an adapter, unknown keys are rejected by core validation.
        plain_backend = ss.WorldSettingsBackend(world)
        plain_result = asyncio.run(plain_backend.update_settings({"world.unknown": 1}))
        self.assertIs(plain_result["ok"], False)
        self.assertEqual(plain_result["errors"][0]["field"], "world.unknown")

    def test_adapter_settings_dataclass_results_are_supported(self) -> None:
        world = core.World()
        world.ensure_body("default", "N", "")

        class Adapter:
            def read(self) -> Any:
                return {
                    "schema": [{"id": "adapter", "title": "适配器", "fields": []}],
                    "values": {"adapter.flag": False},
                }

            def apply(self, patch: dict[str, Any]) -> Any:
                self.last = patch
                return {
                    "ok": True,
                    "applied": ["adapter.flag"],
                    "errors": [core.SettingsValidationError("adapter.flag", "warn")],
                    "values": {"adapter.flag": True},
                }

        adapter = Adapter()
        notifications: list[list[str]] = []
        backend = ss.WorldSettingsBackend(
            world,
            hooks=ss.WorldBackendHooks(
                adapterSettings=adapter,
                onSettingsApplied=lambda applied: notifications.append(list(applied)),
            ),
        )
        result = asyncio.run(backend.update_settings({"adapter.flag": True}))
        self.assertEqual(adapter.last, {"adapter.flag": True})
        self.assertIs(result["ok"], True)
        self.assertEqual(result["applied"], ["adapter.flag"])
        self.assertEqual(result["errors"], [{"field": "adapter.flag", "message": "warn"}])
        self.assertEqual(result["values"]["adapter.flag"], True)
        self.assertEqual(notifications, [["adapter.flag"]])

    def test_action_branches_messages_and_narration(self) -> None:
        world = core.World()
        body = world.ensure_body("default", "N", "")
        backend = ss.WorldSettingsBackend(world)

        self.assertEqual(
            asyncio.run(backend.action("pause", {})),
            {"ok": False, "message": "此适配器不支持暂停。"},
        )
        self.assertEqual(
            asyncio.run(backend.action("resume", {})),
            {"ok": False, "message": "此适配器不支持继续。"},
        )
        self.assertEqual(
            asyncio.run(backend.action("reset", {})),
            {"ok": False, "message": "此适配器不支持重置。"},
        )
        saved = asyncio.run(backend.action("save", {}))
        self.assertIs(saved["ok"], True)
        self.assertEqual(saved["message"], "已保存。")
        self.assertEqual(saved["status"]["body"]["id"], "default")

        # Missing eventId is not an integer, but an explicit None becomes 0
        # (JavaScript Number semantics in the TS implementation).
        missing = asyncio.run(backend.action("narrate", {}))
        self.assertIs(missing["ok"], False)
        self.assertEqual(missing["message"], "eventId 必须是整数。")
        self.assertIn("status", missing)
        null_id = asyncio.run(backend.action("narrate", {"eventId": None}))
        self.assertIs(null_id["ok"], False)
        self.assertEqual(null_id["message"], "事件 #0 不存在或已被时间线丢弃。")
        self.assertIn("status", null_id)

        event = body.record_event("text", "叙事测试事件")
        calls: list[str] = []

        async def record_wake() -> None:
            await asyncio.sleep(0)
            calls.append("wake")

        async def record_save() -> None:
            await asyncio.sleep(0)
            calls.append("save")

        backend_with_hooks = ss.WorldSettingsBackend(
            world,
            hooks=ss.WorldBackendHooks(
                on_narration_requested=record_wake,
                save=record_save,
            ),
        )
        requested = asyncio.run(
            backend_with_hooks.action("narrate", {"eventId": str(event.id)})
        )
        self.assertIs(requested["ok"], True)
        self.assertEqual(requested["message"], f"已请求为事件 #{event.id} 生成叙事文本。")
        self.assertEqual(calls, ["wake", "save"])
        requests = world.take_narration_requests()
        self.assertEqual(len(requests), 1)
        self.assertEqual(requests[0].eventId, event.id)

        pending = asyncio.run(
            backend_with_hooks.action("narrate", {"eventId": event.id})
        )
        self.assertIs(pending["ok"], False)
        self.assertEqual(pending["message"], f"事件 #{event.id} 的叙事文本正在生成中。")
        self.assertEqual(calls, ["wake", "save"])

        unknown = asyncio.run(backend.action("teleport", {}))
        self.assertEqual(unknown, {"ok": False, "message": "未知操作：teleport"})

        missing_preset = asyncio.run(backend.action("eat", {}))
        self.assertIs(missing_preset["ok"], False)
        self.assertEqual(missing_preset["message"], "缺少预设名（preset）。")
        self.assertIn("status", missing_preset)

        # Parameters that are not strings/numbers are ignored like TS undefined.
        ignored_count = asyncio.run(
            backend.action("eat", {"preset": "白米饭", "count": True})
        )
        self.assertIs(ignored_count["ok"], True)
        self.assertEqual(len(body.diningTable), 1)

        unblock = asyncio.run(backend.action("unblock", {}))
        self.assertIs(unblock["ok"], True)
        self.assertIn("已疏通厕所", unblock["message"])

        appended = asyncio.run(backend.action("append_registry", {}))
        self.assertIs(appended["ok"], True)
        self.assertEqual(appended["message"], "注册表为空，未向餐桌加入任何消耗物。")

    def test_async_and_sync_hooks_are_awaited(self) -> None:
        world = core.World()
        body = world.ensure_body("default", "N", "")
        state = {"paused": False, "saved": 0, "applied": []}
        event = body.record_event("text", "事件")

        async def pause() -> None:
            await asyncio.sleep(0)
            state["paused"] = True

        async def resume() -> None:
            await asyncio.sleep(0)
            state["paused"] = False

        async def save() -> None:
            await asyncio.sleep(0)
            state["saved"] += 1

        async def on_applied(applied: list[str]) -> None:
            await asyncio.sleep(0)
            state["applied"].append(list(applied))

        async def wake() -> None:
            await asyncio.sleep(0)
            state["woke"] = True

        backend = ss.WorldSettingsBackend(
            world,
            hooks=ss.WorldBackendHooks(
                isPaused=lambda: state["paused"],
                pause=pause,
                resume=resume,
                save=save,
                onSettingsApplied=on_applied,
                onNarrationRequested=wake,
            ),
        )
        paused = asyncio.run(backend.action("pause", {}))
        self.assertIs(paused["ok"], True)
        self.assertIs(paused["status"]["paused"], True)
        resumed = asyncio.run(backend.action("resume", {}))
        self.assertIs(resumed["status"]["paused"], False)

        updated = asyncio.run(backend.update_settings({"world.tps": 25}))
        self.assertIs(updated["ok"], True)
        self.assertEqual(state["applied"], [["world.tps"]])
        self.assertEqual(world.settings.tps, 25)
        # update_settings notifies onSettingsApplied; the host saves there.
        self.assertEqual(state["saved"], 0)

        narrated = asyncio.run(backend.action("narrate", {"eventId": event.id}))
        self.assertIs(narrated["ok"], True)
        self.assertIs(state["woke"], True)
        self.assertEqual(state["saved"], 1)

        saved = asyncio.run(backend.action("save", {}))
        self.assertIs(saved["ok"], True)
        self.assertEqual(state["saved"], 2)


class SettingsServerHttpTest(unittest.TestCase):
    def setUp(self) -> None:
        self.world = core.World(rng=_ConstantRng(0.5))
        self.body = self.world.ensure_body("default", "N", "")
        self.event = self.body.record_event("text", "事件 A")
        self.logger = _SilentLogger()
        self.server = ss.create_settings_server(
            backend=ss.WorldSettingsBackend(self.world),
            token=TOKEN,
            port=0,
            logger=self.logger,
        )
        self.port = self.server.port
        self.auth = {"Authorization": f"Bearer {TOKEN}"}
        status, headers, _ = _request(
            self.port, "GET", f"/?token={TOKEN}"
        )
        self.assertEqual(status, 302)
        set_cookie = headers.get("set-cookie", "")
        self.cookie = set_cookie.split(";")[0]
        self.mutation_headers = {
            "Content-Type": "application/json",
            "X-Supermanure-Request": "1",
            "cookie": self.cookie,
        }

    def tearDown(self) -> None:
        self.server.close()

    def test_auth_failures_and_cookie_variants(self) -> None:
        status, headers, payload = _json_request(self.port, "GET", "/api/status")
        self.assertEqual(status, 401)
        self.assertEqual(
            payload, {"ok": False, "error": "未授权：请从插件中的链接打开设置页"}
        )
        self.assertIn("application/json", headers.get("content-type", ""))

        status, headers, text = _request(self.port, "GET", "/")
        self.assertEqual(status, 401)
        self.assertIn("未授权。请从 DSH 插件设置中的链接打开", text.decode("utf-8"))
        self.assertIn("text/plain", headers.get("content-type", ""))

        status, _, text = _request(self.port, "GET", "/?token=wrong-token")
        self.assertEqual(status, 401)
        self.assertIn("未授权。", text.decode("utf-8"))

        status, _, payload = _json_request(
            self.port,
            "GET",
            "/api/status",
            headers={"cookie": "supermanure_settings_token=wrong"},
        )
        self.assertEqual(status, 401)
        self.assertIs(payload["ok"], False)

        # Bearer auth and cookie auth both reach the status endpoint.
        status, _, status_payload = _json_request(
            self.port, "GET", "/api/status", headers=self.auth
        )
        self.assertEqual(status, 200)
        self.assertEqual(status_payload["body"]["name"], "N")
        self.assertIs(status_payload["paused"], False)
        self.assertNotIn("extra", status_payload)

        status, _, status_payload = _json_request(
            self.port, "GET", "/api/status", headers={"cookie": self.cookie}
        )
        self.assertEqual(status, 200)
        self.assertEqual(status_payload["world"]["bodies"], 1)

        # An authenticated request with a valid query token still redirects and
        # refreshes the cookie.
        status, _, _ = _request(
            self.port, "GET", f"/index.html?token={TOKEN}", headers=self.auth
        )
        self.assertEqual(status, 302)

        status, _, html = _request(self.port, "GET", "/", headers=self.auth)
        self.assertEqual(status, 200)
        page = html.decode("utf-8")
        self.assertIn("超级肥料插件", page)
        self.assertIn("/app.js", page)

        # Malformed cookie escapes raise URIError in TS -> 500 JSON error.
        status, _, payload = _json_request(
            self.port, "GET", "/api/status", headers={"cookie": "x=%zz"}
        )
        self.assertEqual(status, 500)
        self.assertEqual(payload, {"ok": False, "error": "URI malformed"})
        self.assertEqual(len(self.logger.warn_messages), 1)
        self.assertIn("[supermanure-settings]", self.logger.warn_messages[0])

    def test_methods_mutation_guards_and_error_bodies(self) -> None:
        status, _, payload = _json_request(
            self.port, "PUT", "/api/bootstrap", headers=self.auth
        )
        self.assertEqual(status, 405)
        self.assertEqual(payload, {"ok": False, "error": "Method not allowed"})

        status, _, payload = _json_request(
            self.port, "POST", "/api/status", headers=self.auth
        )
        self.assertEqual(status, 405)

        status, _, payload = _json_request(
            self.port, "GET", "/api/settings", headers=self.auth
        )
        self.assertEqual(status, 405)

        status, _, payload = _json_request(
            self.port, "GET", "/api/action", headers=self.auth
        )
        self.assertEqual(status, 405)

        # Marker header missing.
        status, _, payload = _json_request(
            self.port,
            "POST",
            "/api/action",
            headers={"Content-Type": "application/json", "cookie": self.cookie},
            body={"action": "save"},
        )
        self.assertEqual(status, 400)
        self.assertEqual(payload, {"ok": False, "error": "缺少 X-Supermanure-Request 请求头"})

        # Disallowed and allowed Origin values.
        status, _, payload = _json_request(
            self.port,
            "POST",
            "/api/action",
            headers={**self.mutation_headers, "Origin": "http://evil.example"},
            body={"action": "save"},
        )
        self.assertEqual(status, 403)
        self.assertEqual(payload, {"ok": False, "error": "Origin 不被允许"})

        for origin in (
            f"http://127.0.0.1:{self.port}",
            f"http://localhost:{self.port}",
        ):
            status, _, payload = _json_request(
                self.port,
                "POST",
                "/api/action",
                headers={**self.mutation_headers, "Origin": origin},
                body={"action": "save"},
            )
            self.assertEqual(status, 200)
            self.assertIs(payload["ok"], True)

        # Malformed JSON body.
        status, _, payload = _json_request(
            self.port,
            "PATCH",
            "/api/settings",
            headers=self.mutation_headers,
            body="{",
        )
        self.assertEqual(status, 500)
        self.assertEqual(payload, {"ok": False, "error": "请求体不是合法 JSON"})

        # JSON.parse rejects NaN/Infinity; Python json does too here.
        status, _, payload = _json_request(
            self.port,
            "PATCH",
            "/api/settings",
            headers=self.mutation_headers,
            body='{"patch": {"world.tps": NaN}}',
        )
        self.assertEqual(status, 500)
        self.assertEqual(payload, {"ok": False, "error": "请求体不是合法 JSON"})

        # Shape validation.
        status, _, payload = _json_request(
            self.port,
            "PATCH",
            "/api/settings",
            headers=self.mutation_headers,
            body={"patch": []},
        )
        self.assertEqual(status, 400)
        self.assertEqual(payload, {"ok": False, "error": "请求体应为 { patch: { ... } }"})

        status, _, payload = _json_request(
            self.port,
            "PATCH",
            "/api/settings",
            headers=self.mutation_headers,
            body=None,
        )
        self.assertEqual(status, 400)
        self.assertEqual(payload["error"], "请求体应为 { patch: { ... } }")

        status, _, payload = _json_request(
            self.port,
            "POST",
            "/api/action",
            headers=self.mutation_headers,
            body=[],
        )
        self.assertEqual(status, 400)
        self.assertEqual(payload, {"ok": False, "error": "请求体应为 { action: string, ... }"})

        status, _, payload = _json_request(
            self.port,
            "POST",
            "/api/action",
            headers=self.mutation_headers,
            body={"action": 3},
        )
        self.assertEqual(status, 400)
        self.assertEqual(payload["error"], "请求体应为 { action: string, ... }")

        # Chunked request bodies are accepted too.
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        try:
            body = json.dumps(
                {"action": "creative", "type": "set", "values": {"saturation": 33}}
            ).encode("utf-8")
            connection.putrequest("POST", "/api/action")
            connection.putheader("Transfer-Encoding", "chunked")
            connection.putheader("Content-Type", "application/json")
            connection.putheader("X-Supermanure-Request", "1")
            connection.putheader("cookie", self.cookie)
            connection.endheaders()
            midpoint = len(body) // 2
            for chunk in (body[:midpoint], body[midpoint:]):
                connection.send(f"{len(chunk):x}\r\n".encode("ascii") + chunk + b"\r\n")
            connection.send(b"0\r\n\r\n")
            response = connection.getresponse()
            payload = json.loads(response.read().decode("utf-8"))
            self.assertEqual(response.status, 200)
            self.assertIs(payload["ok"], True)
            self.assertEqual(self.world.get_body("default").saturation, 33)
        finally:
            connection.close()

        # Unknown API paths are JSON 404; other paths are plain-text 404.
        status, _, payload = _json_request(
            self.port, "GET", "/api/unknown", headers=self.auth
        )
        self.assertEqual(status, 404)
        self.assertEqual(payload, {"ok": False, "error": "Not found"})

        status, _, text = _request(
            self.port, "GET", "/unknown", headers=self.auth
        )
        self.assertEqual(status, 404)
        self.assertEqual(text.decode("utf-8"), "Not found")

        # Server stayed healthy after all the error responses.
        status, _, payload = _json_request(
            self.port, "GET", "/api/status", headers=self.auth
        )
        self.assertEqual(status, 200)

    def test_server_is_silent_on_normal_requests(self) -> None:
        status, _, payload = _json_request(
            self.port, "POST", "/api/action", headers=self.mutation_headers, body={"action": "save"}
        )
        self.assertEqual(status, 200)
        self.assertIs(payload["ok"], True)
        self.assertEqual(self.logger.warn_messages, [])
        # warn() from the silent logger was never called; info was logged once.
        self.assertEqual(len(self.logger.info_messages), 1)
        self.assertIn("[supermanure-settings]", self.logger.info_messages[0])

    def test_timeline_query_parsing(self) -> None:
        for index in range(4):
            self.body.record_event("eat" if index % 2 else "text", f"事件 {index}")

        status, _, timeline = _json_request(
            self.port, "GET", "/api/timeline?limit=abc", headers=self.auth
        )
        self.assertEqual(status, 200)
        self.assertEqual(len(timeline["events"]), 5)  # default 50

        status, _, timeline = _json_request(
            self.port, "GET", "/api/timeline?limit=", headers=self.auth
        )
        self.assertEqual(status, 200)
        self.assertEqual(len(timeline["events"]), 5)  # Number('') = 0 -> 50

        status, _, timeline = _json_request(
            self.port, "GET", "/api/timeline?limit=2&offset=1&kind=eat", headers=self.auth
        )
        self.assertEqual(status, 200)
        self.assertEqual(timeline["filteredTotal"], 2)
        self.assertEqual([event["kind"] for event in timeline["events"]], ["eat"])

        status, _, timeline = _json_request(
            self.port, "GET", "/api/timeline?kind=&includeLLM=false", headers=self.auth
        )
        self.assertEqual(status, 200)
        self.assertEqual(len(timeline["events"]), 5)
        for event in timeline["events"]:
            self.assertIsNone(event["llmPrompt"])

        status, _, timeline = _json_request(
            self.port, "GET", "/api/timeline?includeLLM=1", headers=self.auth
        )
        self.assertEqual(status, 200)
        self.assertEqual(timeline["events"][0]["text"], "事件 A")


class SettingsServerFactoryTest(unittest.TestCase):
    def test_bundled_ui_matches_packages_settings_server_ui(self) -> None:
        ui_dir = Path(ss.default_ui_dir())
        self.assertTrue((ui_dir / "index.html").is_file())
        self.assertEqual(
            sorted(path.name for path in ui_dir.iterdir() if path.is_file()),
            ["7.css", "app.js", "index.html", "style.css"],
        )
        canonical = (
            Path(__file__).resolve().parents[3]
            / "packages"
            / "settings-server"
            / "ui"
        )
        if not canonical.is_dir():
            self.skipTest("canonical packages/settings-server/ui not present")
        for name in ("7.css", "app.js", "index.html", "style.css"):
            self.assertEqual(
                (ui_dir / name).read_bytes(),
                (canonical / name).read_bytes(),
                f"{name} drifted from packages/settings-server/ui",
            )

    def test_validation_and_ui_errors(self) -> None:
        world = core.World()
        world.ensure_body("default", "N", "")
        backend = ss.WorldSettingsBackend(world)
        logger = _SilentLogger()

        with self.assertRaisesRegex(ValueError, "设置服务器需要至少 16 字符的 token"):
            ss.create_settings_server(backend=backend, token="short", port=0, logger=logger)
        with self.assertRaisesRegex(ValueError, "设置服务器需要至少 16 字符的 token"):
            ss.create_settings_server(backend=backend, token="", port=0, logger=logger)
        with self.assertRaisesRegex(ValueError, "缺少 backend"):
            ss.create_settings_server(token=TOKEN, port=0, logger=logger)
        with self.assertRaisesRegex(ValueError, "端口必须是 0–65535 的整数"):
            ss.create_settings_server(backend=backend, token=TOKEN, port=-1, logger=logger)
        with self.assertRaisesRegex(ValueError, "端口必须是 0–65535 的整数"):
            ss.create_settings_server(backend=backend, token=TOKEN, port=70000, logger=logger)
        with self.assertRaisesRegex(TypeError, "未知的服务器选项"):
            ss.create_settings_server({"backend": backend, "token": TOKEN, "bogus": 1})

        with tempfile.TemporaryDirectory() as empty_dir:
            with self.assertRaises(FileNotFoundError) as ctx:
                ss.create_settings_server(
                    backend=backend,
                    token=TOKEN,
                    port=0,
                    ui_dir=empty_dir,
                    logger=logger,
                )
            self.assertIn("设置页面资源缺失", str(ctx.exception))
            self.assertIn("index.html", str(ctx.exception))

        # SettingsServerOptions / dict options / camelCase aliases.
        options = ss.SettingsServerOptions(
            backend=backend, token=TOKEN, port=0, ui_dir=str(Path(ss.default_ui_dir())), logger=logger
        )
        server = ss.create_settings_server(options)
        try:
            status, _, payload = _json_request(
                server.port, "GET", "/api/status", headers={"Authorization": f"Bearer {TOKEN}"}
            )
            self.assertEqual(status, 200)
            self.assertEqual(payload["body"]["id"], "default")
        finally:
            server.close()

        server_dict = ss.create_settings_server(
            {
                "backend": backend,
                "token": TOKEN,
                "port": 0,
                "host": "127.0.0.1",
                "maxPortTries": 2,
                "uiDir": str(Path(ss.default_ui_dir())),
                "logger": logger,
            }
        )
        try:
            status, _, _ = _request(
                server_dict.port, "GET", "/", headers={"Authorization": f"Bearer {TOKEN}"}
            )
            self.assertEqual(status, 200)
        finally:
            server_dict.close()

        self.assertIs(ss.createSettingsServer, ss.create_settings_server)
        self.assertIs(ss.defaultUiDir, ss.default_ui_dir)

    def test_special_characters_in_token_round_trip_through_link_and_cookie(self) -> None:
        world = core.World()
        world.ensure_body("default", "N", "")
        backend = ss.WorldSettingsBackend(world)
        token = "tok+/= ?&%中文0123456789"
        server = ss.create_settings_server(
            backend=backend, token=token, port=0, logger=_SilentLogger()
        )
        self.addCleanup(server.close)

        self.assertNotIn(" ", server.link_url)
        self.assertIn("%2B%2F%3D%20%3F%26%25", server.link_url)
        status, headers, _ = _request(
            server.port, "GET", _relative_target(server.link_url)
        )
        self.assertEqual(status, 302)
        set_cookie = headers.get("set-cookie", "")
        cookie = set_cookie.split(";")[0]
        self.assertIn("%E4%B8%AD%E6%96%87", set_cookie)

        status, _, payload = _json_request(
            server.port, "GET", "/api/status", headers={"cookie": cookie}
        )
        self.assertEqual(status, 200)
        self.assertEqual(payload["body"]["id"], "default")

    def test_port_fallback_and_close(self) -> None:
        world = core.World()
        world.ensure_body("default", "N", "")
        backend = ss.WorldSettingsBackend(world)
        logger = _SilentLogger()

        first = ss.create_settings_server(backend=backend, token=TOKEN, port=0, logger=logger)
        self.addCleanup(first.close)
        self.assertGreater(first.port, 0)

        second = ss.create_settings_server(
            backend=backend,
            token=TOKEN,
            port=first.port,
            max_port_tries=2,
            logger=logger,
        )
        self.addCleanup(second.close)
        self.assertNotEqual(second.port, first.port)
        self.assertGreaterEqual(second.port, first.port + 1)
        self.assertLessEqual(second.port, first.port + 2)

        status, _, _ = _request(
            second.port, "GET", "/", headers={"Authorization": f"Bearer {TOKEN}"}
        )
        self.assertEqual(status, 200)

        first.close()
        first.close()  # idempotent
        probe = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            probe.settimeout(1.0)
            with self.assertRaises(OSError):
                probe.connect(("127.0.0.1", first.port))
        finally:
            probe.close()


if __name__ == "__main__":
    unittest.main()
