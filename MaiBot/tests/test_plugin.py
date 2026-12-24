"""Unit and integration tests for the MaiBot SuperManure adapter.

Run from the plugin directory::

    E:/SuperManure/ProjectPython/python.exe -m unittest discover -s tests -v
"""

from __future__ import annotations

import asyncio
import importlib.util
import json
import sys
import tempfile
import types
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any
from unittest import mock

PLUGIN_DIR = Path(__file__).resolve().parent.parent
TEST_PACKAGE = "supermanure_maibot_test"


def _load_plugin_modules() -> tuple[Any, Any]:
    if f"{TEST_PACKAGE}.plugin" in sys.modules:
        return sys.modules[f"{TEST_PACKAGE}.plugin"], sys.modules[f"{TEST_PACKAGE}.runtime"]
    package = types.ModuleType(TEST_PACKAGE)
    package.__path__ = [str(PLUGIN_DIR)]
    package.__package__ = TEST_PACKAGE
    sys.modules[TEST_PACKAGE] = package
    for module_name in ("runtime", "plugin"):
        spec = importlib.util.spec_from_file_location(
            f"{TEST_PACKAGE}.{module_name}", PLUGIN_DIR / f"{module_name}.py"
        )
        assert spec is not None and spec.loader is not None
        module = importlib.util.module_from_spec(spec)
        sys.modules[spec.name] = module
        spec.loader.exec_module(module)
    return sys.modules[f"{TEST_PACKAGE}.plugin"], sys.modules[f"{TEST_PACKAGE}.runtime"]


plugin_mod, runtime_mod = _load_plugin_modules()
core = runtime_mod.load_packages(PLUGIN_DIR / "packages_py")[0]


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


class FakeConfigCapability:
    def __init__(self, values: dict[str, Any]) -> None:
        self.values = values

    async def get(self, key: str, default: Any = None) -> Any:
        return self.values.get(key, default)


class FakeLLMCapability:
    def __init__(self, tasks: list[str] | None = None) -> None:
        self.tasks = tasks or ["utils", "replyer"]
        self.calls: list[dict[str, Any]] = []
        self.scripted: list[dict[str, Any]] = []

    async def get_available_models(self) -> list[str]:
        return list(self.tasks)

    async def generate(self, prompt: Any, **kwargs: Any) -> dict[str, Any]:
        self.calls.append({"prompt": prompt, **kwargs})
        if self.scripted:
            return self.scripted.pop(0)
        return {"success": True, "response": "这是一段测试叙事。", "completion_tokens": 32}


class FakeSendCapability:
    def __init__(self) -> None:
        self.messages: list[tuple[str, str]] = []

    async def text(self, text: str, stream_id: str = "") -> bool:
        self.messages.append((text, stream_id))
        return True


class FakeContext:
    def __init__(self, data_dir: Path, bot_name: str = "喵喵", personality: str = "是猫娘说话带喵") -> None:
        self.paths = types.SimpleNamespace(data_dir=data_dir, runtime_dir=data_dir)
        self.logger = SilentLogger()
        self.config = FakeConfigCapability(
            {"bot.nickname": bot_name, "personality.personality": personality}
        )
        self.llm = FakeLLMCapability()
        self.send = FakeSendCapability()


class BridgeHost:
    """Minimal SettingsHost for runtime-only tests."""

    def __init__(self, name: str = "喵喵", personality: str = "是猫娘说话带喵") -> None:
        self.name = name
        self.personality = personality
        self.llm = FakeLLMCapability()
        self.saved: list[dict[str, Any]] = []

    async def bot_identity(self) -> tuple[str, str]:
        return self.name, self.personality

    async def llm_options(self) -> list[tuple[str, str]]:
        return [(task, task) for task in self.llm.tasks]

    async def generate_narration(
        self, *, system_prompt: str, prompt: str, task_name: str, max_tokens: int
    ) -> dict[str, Any]:
        return await self.llm.generate(
            [{"role": "system", "content": system_prompt}, {"role": "user", "content": prompt}],
            task_name=task_name,
            max_tokens=max_tokens,
        )

    async def apply_config(self, changes: Any) -> None:
        self.saved.append(dict(changes))


def make_plugin(tmp_dir: Path, **overrides: Any) -> tuple[Any, FakeContext]:
    plugin = plugin_mod.create_plugin()
    plugin.set_plugin_config({"plugin": {"enabled": True, "config_version": "1.0.0"}})
    ctx = FakeContext(tmp_dir)
    plugin._set_context(ctx)
    return plugin, ctx


class RuntimeTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.data_dir = Path(self.tmp.name) / "data"
        self.data_dir.mkdir()
        self.host = BridgeHost()
        self.runtime = runtime_mod.SuperManureRuntime(
            data_dir=self.data_dir,
            config={"simulation.enabled": True, "persona.sync_from_maibot": True},
            host=self.host,
            logger=SilentLogger(),
        )

    def tearDown(self) -> None:
        self.tmp.cleanup()

    async def test_embedded_packages_and_operations(self) -> None:
        core_mod, settings_mod = runtime_mod.load_packages(PLUGIN_DIR / "packages_py")
        self.assertEqual(core_mod.__name__, "core_py")
        self.assertEqual(settings_mod.__name__, "settings_server_py")
        result = self.runtime.run_operation("status")
        self.assertTrue(result.ok)
        self.assertIn("缄钥铃", result.text)
        self.assertEqual(len(core.OPERATION_NAMES), 17)

    async def test_identity_sync_and_custom_persona_preserved(self) -> None:
        self.runtime.apply_bot_identity("喵喵", "是猫娘说话带喵", initial=True)
        body = self.runtime.world.get_body(runtime_mod.BODY_ID)
        self.assertEqual(body.name, "喵喵")
        self.assertEqual(body.description, "是猫娘说话带喵")
        # User edits persona in settings page -> later bot config change is ignored.
        body.name = "自定义名字"
        body.description = "自定义人设"
        self.runtime.save_now()
        self.runtime.apply_bot_identity("新名字", "新人设", initial=False)
        self.assertEqual(body.name, "自定义名字")
        self.assertEqual(body.description, "自定义人设")
        # Toggle off prevents sync.
        self.runtime._set_config({"persona.sync_from_maibot": False})
        self.runtime.apply_bot_identity("再改名", "再改人设", initial=True)
        self.assertEqual(body.name, "自定义名字")

    async def test_tick_switch_and_persistence(self) -> None:
        await self.runtime.start()
        try:
            before = self.runtime.world.elapsed
            await asyncio.sleep(0.12)
            self.assertGreater(self.runtime.world.elapsed, before)
            self.runtime.pause()
            paused = self.runtime.world.elapsed
            await asyncio.sleep(0.08)
            self.assertEqual(self.runtime.world.elapsed, paused)
            self.runtime.resume()
            await asyncio.sleep(0.12)
            self.assertGreater(self.runtime.world.elapsed, paused)
            self.runtime.save_now()
            self.assertTrue(self.runtime.world_file.is_file())
        finally:
            await self.runtime.shutdown()

    async def test_narration_uses_personality_in_system_prompt(self) -> None:
        self.runtime.apply_bot_identity("喵喵", "是猫娘说话带喵", initial=True)
        self.runtime.run_operation("eat", {"preset": "白米饭", "count": 1})
        for _ in range(300):
            with self.runtime.lock:
                events = [
                    item for item in self.runtime.world.get_body(runtime_mod.BODY_ID).timeline.events
                    if item.id > 0
                ]
            if events:
                event_id = events[-1].id
                break
            self.runtime._tick_once()
        else:
            self.fail("未产生时间线事件")
        await self.runtime.start()
        try:
            triggered = await self.runtime.backend.action("narrate", {"eventId": event_id})
            self.assertTrue(triggered["ok"])
            for _ in range(100):
                if self.host.llm.calls:
                    break
                await asyncio.sleep(0.02)
            self.assertEqual(len(self.host.llm.calls), 1)
            call = self.host.llm.calls[0]
            self.assertEqual(call["task_name"], "utils")
            self.assertEqual(call["max_tokens"], 1024)
            self.assertIn("白米饭", call["prompt"][1]["content"])
            self.assertIn("喵喵", call["prompt"][0]["content"])
            self.assertIn("是猫娘说话带喵", call["prompt"][0]["content"])
        finally:
            await self.runtime.shutdown()

    async def test_narration_truncation_retry_and_failure(self) -> None:
        self.host.llm.scripted = [
            {"success": True, "response": "半截", "finish_reason": "max-tokens"},
            {"success": True, "response": "完整叙事文本"},
        ]
        self.runtime._narration_generation += 1
        request = types.SimpleNamespace(
            bodyId=runtime_mod.BODY_ID, eventId=1, system="叙事系统", prompt="用户提示"
        )
        await self.runtime._process_narration(request, self.runtime._narration_generation)
        self.assertEqual(len(self.host.llm.calls), 2)
        self.assertEqual(self.host.llm.calls[1]["max_tokens"], 2048)
        self.host.llm.scripted = [{"success": True, "response": "", "finish_reason": "stop"}]
        with self.assertRaises(RuntimeError):
            await self.runtime._process_narration(request, self.runtime._narration_generation)

    async def test_adapter_settings_and_http_auth(self) -> None:
        self.runtime._set_config({"settings.port": 0})
        handle = self.runtime.ensure_server()
        try:
            url = f"http://127.0.0.1:{handle.port}"
            with self.assertRaises(urllib.error.HTTPError) as ctx:
                urllib.request.urlopen(url + "/api/bootstrap", timeout=3)
            self.assertEqual(ctx.exception.code, 401)
            req = urllib.request.Request(
                url + "/api/bootstrap", headers={"Authorization": "Bearer " + self.runtime.token}
            )
            with urllib.request.urlopen(req, timeout=3) as response:
                bootstrap = json.loads(response.read().decode("utf-8"))
            self.assertEqual(bootstrap["info"]["adapter"]["runtime"], "MaiBot")
            self.assertIn("maibot.enabled", bootstrap["adapterValues"])
            self.assertEqual(bootstrap["adapterSchema"][0]["id"], "maibot-adapter")
            # Patch via backend business logic (not HTTP) to verify adapter apply.
            result = await self.runtime.backend.update_settings(
                {"maibot.enabled": False, "maibot.narrationMaxTokens": 2048}
            )
            self.assertTrue(result["ok"])
            self.assertFalse(self.runtime.config_enabled())
            self.assertEqual(self.runtime.narration_max_tokens(), 2048)
            self.assertTrue(self.runtime.config_file.is_file())
        finally:
            self.runtime._close_server()


class PluginTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.plugin, self.ctx = make_plugin(Path(self.tmp.name) / "data")

    def tearDown(self) -> None:
        self.tmp.cleanup()

    async def test_load_syncs_maibot_identity_and_start(self) -> None:
        await self.plugin.on_load()
        try:
            body = self.plugin.runtime.world.get_body(runtime_mod.BODY_ID)
            self.assertEqual(body.name, "喵喵")
            self.assertEqual(body.description, "是猫娘说话带喵")
            self.assertTrue(self.plugin.runtime.config_enabled())
        finally:
            await self.plugin.on_unload()

    async def test_role_state_hook_injection_and_toggle(self) -> None:
        await self.plugin.on_load()
        try:
            result = await self.plugin.inject_role_state(extra_prompt="已有要求")
            self.assertEqual(result["action"], "continue")
            merged = result["modified_kwargs"]["extra_prompt"]
            self.assertIn("已有要求", merged)
            self.assertIn(plugin_mod.ROLE_STATE_MARKER, merged)
            self.assertIn("喵喵", merged)
            self.assertIn("距上次排便：", merged)
            again = await self.plugin.inject_role_state(extra_prompt=merged)
            self.assertEqual(again, {"action": "continue"})
            data = self.plugin.config.model_dump(mode="python")
            data["persona"]["inject_role_state"] = False
            await self.plugin.on_config_update("self", data, "1.0.0")
            self.assertFalse(self.plugin.runtime.inject_role_state_enabled())
            self.assertEqual(await self.plugin.inject_role_state(), {"action": "continue"})
        finally:
            await self.plugin.on_unload()

    async def test_commands_and_tool(self) -> None:
        await self.plugin.on_load()
        try:
            await self.plugin.cmd_status("stream-1")
            self.assertIn("喵喵", self.ctx.send.messages[-1][0])
            self.assertEqual(self.ctx.send.messages[-1][1], "stream-1")
            await self.plugin.cmd_timeline("stream-1", matched_groups={"args": "5 --no-llm"})
            self.assertEqual(plugin_mod.parse_timeline_args("5 --no-llm")["limit"], "5")
            self.assertFalse(plugin_mod.parse_timeline_args("5 --no-llm")["includeLLM"])
            await self.plugin.cmd_eat("stream-1", matched_groups={"preset": "白米饭", "count": "2"})
            tool_result = await self.plugin.supermanure_tool("status")
            self.assertTrue(tool_result["success"])
            self.assertIn("喵喵", tool_result["content"])
            self.assertIn("eat", plugin_mod.build_tool_parameters(core.OPERATION_NAMES)["properties"]["action"]["enum"])
        finally:
            await self.plugin.on_unload()

    async def test_webui_bridge_apis(self) -> None:
        await self.plugin.on_load()
        try:
            bootstrap = await self.plugin.api_webui_get("bootstrap")
            self.assertEqual(bootstrap["info"]["adapter"]["runtime"], "MaiBot")
            self.assertEqual(
                bootstrap["adapterSchema"][0]["fields"][3]["options"],
                [{"value": "utils", "label": "utils"}, {"value": "replyer", "label": "replyer"}],
            )
            status = await self.plugin.api_webui_get("status")
            self.assertEqual(status["body"]["name"], "喵喵")
            timeline = await self.plugin.api_webui_get("timeline", '{"limit": 3}')
            self.assertIn("events", timeline)
            # Bridge query strings (URL params) must still honor limit/offset.
            body = self.plugin.runtime.world.get_body(runtime_mod.BODY_ID)
            for index in range(4):
                body.record_event("test", f"时间线测试事件 {index}")
            limited = await self.plugin.api_webui_get(
                "timeline", json.dumps({"limit": "2", "offset": "1"})
            )
            self.assertEqual(len(limited["events"]), 2)
            normalized = plugin_mod.normalize_timeline_query(
                {"limit": "5", "offset": "1", "kind": "test"}
            )
            self.assertEqual(normalized, {"limit": 5, "offset": 1, "kind": "test"})
            # External-browser button action opens the standalone settings page.
            with mock.patch.object(plugin_mod.webbrowser, "open", return_value=True) as open_browser:
                opened = await self.plugin.api_open_settings_page()
            self.assertTrue(opened["ok"])
            self.assertTrue(opened["opened"])
            self.assertIn("?token=", opened["url"])
            self.assertEqual(open_browser.call_args.args[0], opened["url"])
            with mock.patch.object(plugin_mod.webbrowser, "open", return_value=False):
                fallback = await self.plugin.api_open_settings_page()
            self.assertTrue(fallback["ok"])
            self.assertFalse(fallback["opened"])
            self.assertIn("?token=", fallback["url"])
            patched = await self.plugin.api_webui_patch('{"maibot.enabled": false}')
            self.assertTrue(patched["ok"])
            self.assertFalse(self.plugin.runtime.config_enabled())
            restored = await self.plugin.api_webui_action("resume", "{}")
            self.assertTrue(restored["ok"])
            self.assertFalse((await self.plugin.api_webui_get("status", "not-json"))["ok"])
        finally:
            await self.plugin.on_unload()


class EmbeddedPageTests(unittest.TestCase):
    def test_manifest_and_webui_declaration(self) -> None:
        manifest = json.loads((PLUGIN_DIR / "_manifest.json").read_text(encoding="utf-8"))
        self.assertEqual(manifest["id"], "supermanure.supermanure")
        self.assertIn("config.get", manifest["capabilities"])
        self.assertIn("llm.generate", manifest["capabilities"])
        webui = json.loads((PLUGIN_DIR / "webui.json").read_text(encoding="utf-8"))
        self.assertEqual(webui["schema_version"], 2)
        page = webui["pages"][0]
        self.assertEqual(page["mode"], "custom")
        self.assertEqual(page["entry"], "views/embedded.html")
        self.assertIn("custom_pages", webui["required_capabilities"])
        self.assertIn("open_settings_page", page["actions"])
        self.assertEqual(page["actions"]["open_settings_page"]["api"], "open_settings_page")

    def test_embedded_html_contains_ui_and_bridge(self) -> None:
        html = (PLUGIN_DIR / "views" / "embedded.html").read_text(encoding="utf-8")
        self.assertIn("window.fetch = async", html)
        self.assertIn("bridge.query('webui_get'", html)
        self.assertIn("bridge.action('webui_patch'", html)
        self.assertIn("bridge.action('webui_action'", html)
        self.assertIn("7.css v0.21.1", html)
        self.assertIn("color-scheme: light !important", html)
        self.assertNotIn('<script src="/app.js">', html)
        # MaiBot custom pages use a sandbox without allow-modals, so native
        # window.confirm() calls would silently fail; the UI must use the
        # in-page confirm dialog instead.
        self.assertNotIn("window.confirm(", html)
        self.assertIn("function confirmDialog", html)
        self.assertIn("confirm-overlay", html)
        # External-browser guidance button + numeric timeline limit conversion.
        self.assertIn('id="open-external-settings"', html)
        self.assertIn("open_settings_page", html)
        self.assertIn("setupExternalSettingsButton", html)
        self.assertIn("Number(params.get(key))", html)
        # Latest core UI additions (since-last-defecation card).
        self.assertIn("距上次排便", html)
        self.assertLess(len(html.encode("utf-8")), 8 * 1024 * 1024)


if __name__ == "__main__":
    unittest.main()
