"""Standalone local WebUI and HTTP API server (mirrors ``server.ts``).

Node's ``http.createServer`` is replaced by a threaded ``http.server`` server
that keeps the same routes, authentication, same-origin checks, status codes,
JSON layouts and static UI assets. Only the Python standard library is used.
"""

from __future__ import annotations

import asyncio
import dataclasses
import errno as errno_module
import hmac
import inspect
import json
import logging
import math
import os
import socket
import threading
import traceback
from collections.abc import Callable, Mapping
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, quote, unquote, urlsplit

from .backend import _js_number

_COOKIE_NAME = "supermanure_settings_token"
_MAX_BODY_BYTES = 1024 * 1024


# ---------------------------------------------------------------------------
# Options / handle
# ---------------------------------------------------------------------------


@dataclasses.dataclass
class SettingsServerOptions:
    """Options for :func:`create_settings_server` (mirrors ``SettingsServerOptions``)."""

    backend: Any
    token: str
    host: str = "127.0.0.1"
    port: int = 38471
    max_port_tries: int = 20
    ui_dir: str | None = None
    logger: Any = None


class SettingsServerHandle:
    """Running server handle (mirrors ``SettingsServerHandle``)."""

    url: str
    port: int
    token: str
    link_url: str

    def __init__(
        self,
        url: str,
        link_url: str,
        port: int,
        token: str,
        close_impl: Callable[[], None],
    ) -> None:
        self.url = url
        self.link_url = link_url
        self.port = port
        self.token = token
        self._close_impl = close_impl
        self._close_lock = threading.Lock()
        self._closed = False

    @property
    def linkUrl(self) -> str:
        """TypeScript-style alias for :attr:`link_url`."""
        return self.link_url

    def close(self) -> None:
        """Stop the server, close active connections and join the serve thread."""
        with self._close_lock:
            if self._closed:
                return
            self._closed = True
        self._close_impl()

    def __enter__(self) -> "SettingsServerHandle":
        return self

    def __exit__(self, *exc_info: Any) -> None:
        self.close()


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


class _DefaultLogger:
    def __init__(self) -> None:
        self._logger = logging.getLogger("supermanure.settings")

    def info(self, message: str) -> None:
        self._logger.info(message)

    def warn(self, message: str) -> None:
        self._logger.warning(message)

    def error(self, message: str) -> None:
        self._logger.error(message)


def _log_info(logger: Any, message: str) -> None:
    function = getattr(logger, "info", None)
    if callable(function):
        function(message)


def _log_warn(logger: Any, message: str) -> None:
    function = getattr(logger, "warn", None)
    if not callable(function):
        function = getattr(logger, "warning", None)
    if callable(function):
        function(message)


@dataclasses.dataclass
class _UiAssets:
    html: str
    js: str
    css: str
    seven_css: str


def default_ui_dir() -> str:
    """Locate the bundled ``ui/`` directory (mirrors ``defaultUiDir``)."""
    here = Path(__file__).resolve().parent
    candidates = [
        here / "ui",
        here.parent / "packages" / "settings-server" / "ui",
    ]
    for candidate in candidates:
        if (candidate / "index.html").exists():
            return str(candidate)
    return str(candidates[0])


def _load_ui(ui_dir: str) -> _UiAssets:
    root = Path(ui_dir)

    def read(name: str) -> str:
        file = root / name
        if not file.exists():
            raise FileNotFoundError(f"设置页面资源缺失：{file}")
        # Decode raw bytes so line endings and a potential BOM are preserved
        # exactly like Node's ``fs.readFileSync(file, 'utf8')``.
        return file.read_bytes().decode("utf-8")

    return _UiAssets(
        html=read("index.html"),
        js=read("app.js"),
        css=read("style.css"),
        seven_css=read("7.css"),
    )


def _safe_equal(left: str, right: str) -> bool:
    left_bytes = left.encode("utf-8")
    right_bytes = right.encode("utf-8")
    if len(left_bytes) != len(right_bytes):
        return False
    return hmac.compare_digest(left_bytes, right_bytes)


def _encode_uri_component(value: str) -> str:
    """Match JavaScript ``encodeURIComponent`` (used for cookie/link tokens)."""
    return quote(value, safe="-_.!~*'()")


def _decode_uri_component(value: str) -> str:
    """Match ``decodeURIComponent``: malformed escapes raise ``URI malformed``."""
    index = 0
    length = len(value)
    while index < length:
        if value[index] == "%":
            hex_part = value[index + 1 : index + 3]
            if len(hex_part) < 2 or any(ch not in "0123456789abcdefABCDEF" for ch in hex_part):
                raise ValueError("URI malformed")
            index += 3
            continue
        index += 1
    try:
        return unquote(value, encoding="utf-8", errors="strict")
    except UnicodeDecodeError as error:
        raise ValueError("URI malformed") from error


def _parse_cookies(header: str | None) -> dict[str, str]:
    out: dict[str, str] = {}
    if not header:
        return out
    for part in header.split(";"):
        index = part.find("=")
        if index < 0:
            continue
        key = part[:index].strip()
        value = part[index + 1 :].strip()
        if key:
            out[key] = _decode_uri_component(value)
    return out


def _sanitize_json(value: Any) -> Any:
    """Make backend payloads behave like ``JSON.stringify`` (NaN/Infinity -> null)."""
    if value is None or isinstance(value, (str, bool, int)):
        return value
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, Mapping):
        return {
            (key if isinstance(key, str) else str(key)): _sanitize_json(item)
            for key, item in value.items()
        }
    if isinstance(value, (list, tuple)):
        return [_sanitize_json(item) for item in value]
    to_dict = getattr(value, "to_dict", None)
    if callable(to_dict):
        return _sanitize_json(to_dict())
    return value


def _result_ok(result: Any) -> bool:
    if isinstance(result, Mapping):
        return bool(result.get("ok"))
    return bool(getattr(result, "ok", False))


def _is_port_conflict(error: OSError) -> bool:
    code = getattr(error, "errno", None)
    winerror = getattr(error, "winerror", None)
    return code in (errno_module.EADDRINUSE, errno_module.EACCES) or winerror in (10048, 10013)


def _close_active_connections(httpd: "_SettingsHTTPServer") -> None:
    with httpd.connections_lock:
        connections = list(httpd.active_connections)
        httpd.active_connections.clear()
    for connection in connections:
        try:
            connection.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        try:
            connection.close()
        except OSError:
            pass


# ---------------------------------------------------------------------------
# HTTP server
# ---------------------------------------------------------------------------


class _SettingsHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    block_on_close = False
    # On Windows SO_REUSEADDR allows binding a port that another socket is
    # already listening on, which would break port fallback (EADDRINUSE);
    # Python's default is POSIX-friendly.
    allow_reuse_address = os.name != "nt"
    request_queue_size = 64

    backend: Any
    token: str
    assets: _UiAssets
    logger: Any
    allowed_origins: set[str]
    active_connections: set[socket.socket]
    connections_lock: threading.Lock
    backend_lock: threading.RLock

    def __init__(self, server_address: tuple[str, int], handler: type[BaseHTTPRequestHandler]):
        self.active_connections = set()
        self.connections_lock = threading.Lock()
        self.backend_lock = threading.RLock()
        super().__init__(server_address, handler)


class _SettingsHTTPServerV6(_SettingsHTTPServer):
    address_family = socket.AF_INET6


class _SettingsRequestHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "SuperManureSettings/0.1"
    timeout = 5.0

    # Silence stdlib per-request stderr logging (Node's server is silent too).
    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        return

    def __getattr__(self, name: str) -> Any:
        # BaseHTTPRequestHandler resolves ``do_<METHOD>`` dynamically; routing
        # every method through ``_handle`` mirrors Node receiving all verbs.
        if name.startswith("do_"):
            method = name[3:]
            return lambda: self._handle(method)
        raise AttributeError(name)

    # -- connection tracking -------------------------------------------------

    def setup(self) -> None:
        super().setup()
        self._registered = False
        server: _SettingsHTTPServer = self.server  # type: ignore[assignment]
        with server.connections_lock:
            server.active_connections.add(self.connection)
        self._registered = True

    def finish(self) -> None:
        try:
            super().finish()
        finally:
            if getattr(self, "_registered", False):
                server: _SettingsHTTPServer = self.server  # type: ignore[assignment]
                with server.connections_lock:
                    server.active_connections.discard(self.connection)
                self._registered = False

    # -- request lifecycle ---------------------------------------------------

    def _handle(self, method: str) -> None:
        self._sent = False
        self._body_consumed = False
        try:
            self._dispatch(method)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, TimeoutError):
            self.close_connection = True
        except Exception as error:  # noqa: BLE001 - mirrors the TS catch-all
            stack = traceback.format_exc().strip() or str(error)
            _log_warn(self.server.logger, f"[supermanure-settings] {stack}")  # type: ignore[attr-defined]
            if not self._sent:
                try:
                    self._send_json(500, {"ok": False, "error": str(error)})
                except OSError:
                    self.close_connection = True
            else:
                self.close_connection = True
        finally:
            if not self._body_consumed and self._request_has_body():
                self.close_connection = True

    def _request_has_body(self) -> bool:
        if self.headers.get("Transfer-Encoding"):
            return True
        raw_length = self.headers.get("Content-Length")
        if raw_length is None:
            return False
        try:
            return int(raw_length.strip()) > 0
        except ValueError:
            return False

    def _read_body(self) -> bytes:
        encoding = self.headers.get("Transfer-Encoding") or ""
        if "chunked" in encoding.lower():
            return self._read_chunked_body()
        raw_length = self.headers.get("Content-Length")
        if raw_length is None:
            return b""
        try:
            length = int(raw_length.strip())
        except ValueError:
            length = 0
        if length <= 0:
            return b""
        chunks = bytearray()
        remaining = length
        while remaining > 0:
            chunk = self.rfile.read(min(65536, remaining))
            if not chunk:
                self.close_connection = True
                raise ValueError("请求体不完整")
            chunks.extend(chunk)
            remaining -= len(chunk)
            if len(chunks) > _MAX_BODY_BYTES:
                self.close_connection = True
                raise ValueError("请求体过大")
        return bytes(chunks)

    def _read_chunked_body(self) -> bytes:
        chunks = bytearray()
        while True:
            line = self.rfile.readline(65536)
            if not line:
                self.close_connection = True
                raise ValueError("请求体不完整")
            size_text = line.split(b";", 1)[0].strip()
            try:
                size = int(size_text, 16)
            except ValueError:
                self.close_connection = True
                raise ValueError("请求体格式错误") from None
            if size <= 0:
                while True:
                    trailer = self.rfile.readline(65536)
                    if trailer in (b"\r\n", b"\n", b""):
                        break
                break
            remaining = size
            while remaining > 0:
                chunk = self.rfile.read(min(65536, remaining))
                if not chunk:
                    self.close_connection = True
                    raise ValueError("请求体不完整")
                chunks.extend(chunk)
                remaining -= len(chunk)
                if len(chunks) > _MAX_BODY_BYTES:
                    self.close_connection = True
                    raise ValueError("请求体过大")
            self.rfile.read(2)  # trailing CRLF
        return bytes(chunks)

    def _read_json_body(self) -> Any:
        raw = self._read_body()
        self._body_consumed = True
        text = raw.decode("utf-8", errors="replace")
        if text.strip() == "":
            return {}

        def reject_constant(name: str) -> Any:
            raise ValueError(name)

        try:
            return json.loads(text, parse_constant=reject_constant)
        except Exception:  # noqa: BLE001 - mirrors JSON.parse failure
            raise ValueError("请求体不是合法 JSON") from None

    # -- response helpers ----------------------------------------------------

    def _send_bytes(
        self,
        status: int,
        payload: bytes,
        content_type: str | None = None,
        headers: list[tuple[str, str]] | None = None,
    ) -> None:
        if self._sent:
            self.close_connection = True
            return
        self._sent = True
        self.send_response(status)
        if content_type is not None:
            self.send_header("Content-Type", content_type)
        for key, value in headers or []:
            self.send_header(key, value)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        if payload and self.command != "HEAD":
            self.wfile.write(payload)
            self.wfile.flush()

    def _send_json(self, status: int, body: Any) -> None:
        payload = json.dumps(
            _sanitize_json(body),
            ensure_ascii=False,
            allow_nan=False,
            separators=(",", ":"),
        ).encode("utf-8")
        self._send_bytes(status, payload, "application/json; charset=utf-8")

    def _send_text(
        self,
        status: int,
        body: str,
        content_type: str = "text/plain; charset=utf-8",
    ) -> None:
        self._send_bytes(status, body.encode("utf-8"), content_type)

    # -- backend invocation --------------------------------------------------

    def _call_backend(self, snake_name: str, camel_name: str, *args: Any) -> Any:
        backend = self.server.backend  # type: ignore[attr-defined]
        function = getattr(backend, snake_name, None)
        if function is None:
            function = getattr(backend, camel_name, None)
        if function is None:
            raise AttributeError(f"backend 缺少方法：{snake_name}")
        # core_py worlds are single-threaded state; serialize backend calls like
        # the Node event loop does so concurrent HTTP requests cannot interleave
        # half-applied mutations.
        with self.server.backend_lock:  # type: ignore[attr-defined]
            value = function(*args)
            if inspect.isawaitable(value):
                async def runner() -> Any:
                    return await value

                return asyncio.run(runner())
            return value

    # -- routing -------------------------------------------------------------

    def _dispatch(self, method: str) -> None:
        server: _SettingsHTTPServer = self.server  # type: ignore[assignment]
        token = server.token
        assets = server.assets

        raw_target = self.path or "/"
        if not raw_target.startswith("/") and "://" not in raw_target:
            raw_target = "/" + raw_target
        split = urlsplit(raw_target)
        pathname = split.path or "/"
        query_params = parse_qs(split.query, keep_blank_values=True)

        def param(name: str) -> str | None:
            values = query_params.get(name)
            return values[0] if values else None

        cookie_headers = self.headers.get_all("Cookie") or []
        cookies = _parse_cookies("; ".join(cookie_headers))
        cookie_token = cookies.get(_COOKIE_NAME)
        auth_header = (self.headers.get("Authorization") or "").strip()
        bearer = auth_header[7:] if auth_header.startswith("Bearer ") else ""
        query_token = param("token") or ""
        cookie_ok = cookie_token is not None and _safe_equal(cookie_token, token)
        query_ok = query_token != "" and _safe_equal(query_token, token)
        bearer_ok = bearer != "" and _safe_equal(bearer, token)
        authed = cookie_ok or query_ok or bearer_ok

        if not authed:
            if pathname.startswith("/api/"):
                self._send_json(
                    401,
                    {"ok": False, "error": "未授权：请从插件中的链接打开设置页"},
                )
            else:
                self._send_text(
                    401,
                    "未授权。请从 DSH 插件设置中的链接打开超级肥料插件设置页"
                    "（或在其他框架中通过适配器生成的链接打开）。",
                )
            return

        if method == "GET" and pathname in ("/", "/index.html") and query_ok:
            self._send_bytes(
                302,
                b"",
                headers=[
                    ("Location", "/"),
                    (
                        "Set-Cookie",
                        f"{_COOKIE_NAME}={_encode_uri_component(token)}; "
                        "HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000",
                    ),
                ],
            )
            return

        if method == "GET" and pathname in ("/", "/index.html"):
            self._send_text(200, assets.html, "text/html; charset=utf-8")
            return
        if method == "GET" and pathname == "/app.js":
            self._send_text(200, assets.js, "text/javascript; charset=utf-8")
            return
        if method == "GET" and pathname == "/style.css":
            self._send_text(200, assets.css, "text/css; charset=utf-8")
            return
        if method == "GET" and pathname == "/7.css":
            self._send_text(200, assets.seven_css, "text/css; charset=utf-8")
            return

        if pathname == "/api/bootstrap":
            if method != "GET":
                self._send_json(405, {"ok": False, "error": "Method not allowed"})
                return
            self._send_json(200, self._call_backend("get_bootstrap", "getBootstrap"))
            return

        if pathname == "/api/status":
            if method != "GET":
                self._send_json(405, {"ok": False, "error": "Method not allowed"})
                return
            self._send_json(200, self._call_backend("get_status", "getStatus"))
            return

        if pathname == "/api/timeline":
            if method != "GET":
                self._send_json(405, {"ok": False, "error": "Method not allowed"})
                return
            query: dict[str, Any] = {}
            limit_param = param("limit")
            if limit_param is not None:
                limit = _js_number(limit_param)
                if isinstance(limit, (int, float)) and not isinstance(limit, bool) and math.isfinite(limit):
                    query["limit"] = limit
            offset_param = param("offset")
            if offset_param is not None:
                offset = _js_number(offset_param)
                if isinstance(offset, (int, float)) and not isinstance(offset, bool) and math.isfinite(offset):
                    query["offset"] = offset
            kind = param("kind")
            if kind is not None and kind != "":
                query["kind"] = kind
            include_raw = param("includeLLM")
            if include_raw is not None:
                query["includeLLM"] = not (include_raw == "0" or include_raw == "false")
            self._send_json(
                200,
                self._call_backend("get_timeline", "getTimeline", query),
            )
            return

        if pathname == "/api/settings":
            if method != "PATCH":
                self._send_json(405, {"ok": False, "error": "Method not allowed"})
                return
            if not self._check_mutation():
                return
            body = self._read_json_body()
            if not isinstance(body, dict) or not isinstance(body.get("patch"), dict):
                self._send_json(
                    400,
                    {"ok": False, "error": "请求体应为 { patch: { ... } }"},
                )
                return
            result = self._call_backend("update_settings", "updateSettings", body["patch"])
            self._send_json(200 if _result_ok(result) else 400, result)
            return

        if pathname == "/api/action":
            if method != "POST":
                self._send_json(405, {"ok": False, "error": "Method not allowed"})
                return
            if not self._check_mutation():
                return
            body = self._read_json_body()
            if not isinstance(body, dict) or not isinstance(body.get("action"), str):
                self._send_json(
                    400,
                    {"ok": False, "error": "请求体应为 { action: string, ... }"},
                )
                return
            action = body["action"]
            args = {key: value for key, value in body.items() if key != "action"}
            result = self._call_backend("action", "action", action, args)
            self._send_json(200 if _result_ok(result) else 400, result)
            return

        if pathname.startswith("/api/"):
            self._send_json(404, {"ok": False, "error": "Not found"})
            return

        self._send_text(404, "Not found")

    def _check_mutation(self) -> bool:
        marker = (self.headers.get("X-Supermanure-Request") or "").strip()
        if marker != "1":
            self._send_json(
                400,
                {"ok": False, "error": "缺少 X-Supermanure-Request 请求头"},
            )
            return False
        origin = (self.headers.get("Origin") or "").strip()
        if origin and origin not in self.server.allowed_origins:  # type: ignore[attr-defined]
            self._send_json(403, {"ok": False, "error": "Origin 不被允许"})
            return False
        return True


# ---------------------------------------------------------------------------
# Public factory
# ---------------------------------------------------------------------------


def create_settings_server(
    options: SettingsServerOptions | Mapping[str, Any] | None = None,
    *,
    backend: Any = None,
    token: str | None = None,
    host: str | None = None,
    port: int | None = None,
    max_port_tries: int | None = None,
    ui_dir: str | None = None,
    logger: Any = None,
) -> SettingsServerHandle:
    """Start the local settings WebUI/API server and return its handle."""
    settings: dict[str, Any] = {}
    if options is not None:
        if isinstance(options, SettingsServerOptions):
            settings = {
                "backend": options.backend,
                "token": options.token,
                "host": options.host,
                "port": options.port,
                "max_port_tries": options.max_port_tries,
                "ui_dir": options.ui_dir,
                "logger": options.logger,
            }
        elif isinstance(options, Mapping):
            aliases = {
                "backend": "backend",
                "token": "token",
                "host": "host",
                "port": "port",
                "maxPortTries": "max_port_tries",
                "max_port_tries": "max_port_tries",
                "uiDir": "ui_dir",
                "ui_dir": "ui_dir",
                "logger": "logger",
            }
            for key, value in options.items():
                target = aliases.get(key)
                if target is None:
                    raise TypeError(f"未知的服务器选项：{key}")
                settings[target] = value
        else:
            raise TypeError("options 必须是 SettingsServerOptions 或映射")

    if backend is not None:
        settings["backend"] = backend
    if token is not None:
        settings["token"] = token
    if host is not None:
        settings["host"] = host
    if port is not None:
        settings["port"] = port
    if max_port_tries is not None:
        settings["max_port_tries"] = max_port_tries
    if ui_dir is not None:
        settings["ui_dir"] = ui_dir
    if logger is not None:
        settings["logger"] = logger

    backend_value = settings.get("backend")
    if backend_value is None:
        raise ValueError("缺少 backend")
    token_value = settings.get("token")
    if not isinstance(token_value, str) or len(token_value) < 16:
        raise ValueError("设置服务器需要至少 16 字符的 token")

    host_value: Any = settings.get("host")
    host_value = host_value if host_value is not None else "127.0.0.1"
    requested_port: Any = settings.get("port")
    requested_port = requested_port if requested_port is not None else 38471
    if (
        isinstance(requested_port, bool)
        or not isinstance(requested_port, (int, float))
        or not math.isfinite(requested_port)
        or int(requested_port) != requested_port
        or requested_port < 0
        or requested_port > 65535
    ):
        raise ValueError("端口必须是 0–65535 的整数")
    requested_port_int = int(requested_port)
    raw_max_tries: Any = settings.get("max_port_tries")
    raw_max_tries = raw_max_tries if raw_max_tries is not None else 20
    try:
        max_tries = max(0, int(raw_max_tries))
    except (TypeError, ValueError):
        raise ValueError("max_port_tries 必须是整数") from None

    raw_ui_dir: Any = settings.get("ui_dir")
    ui_dir_value = raw_ui_dir if raw_ui_dir is not None else default_ui_dir()
    logger_value = settings.get("logger")
    if logger_value is None:
        logger_value = _DefaultLogger()

    assets = _load_ui(ui_dir_value)

    server_class = _SettingsHTTPServerV6 if ":" in str(host_value) else _SettingsHTTPServer
    candidates = [0] if requested_port_int == 0 else [
        requested_port_int + index for index in range(max_tries + 1)
    ]
    httpd: _SettingsHTTPServer | None = None
    last_error: OSError | None = None
    for candidate in candidates:
        try:
            httpd = server_class((str(host_value), candidate), _SettingsRequestHandler)
            break
        except OSError as error:
            last_error = error
            if _is_port_conflict(error):
                continue
            raise
    if httpd is None:
        assert last_error is not None
        raise last_error

    actual_port = int(httpd.server_address[1])
    allowed_origins = {
        f"http://127.0.0.1:{actual_port}",
        f"http://localhost:{actual_port}",
    }
    if actual_port == 80:
        allowed_origins.add("http://127.0.0.1")
        allowed_origins.add("http://localhost")
    httpd.backend = backend_value
    httpd.token = token_value
    httpd.assets = assets
    httpd.logger = logger_value
    httpd.allowed_origins = allowed_origins

    thread = threading.Thread(
        target=httpd.serve_forever,
        kwargs={"poll_interval": 0.2},
        name="supermanure-settings",
        daemon=True,
    )
    thread.start()

    url = f"http://{host_value}:{actual_port}/"
    link_url = f"{url}?token={_encode_uri_component(token_value)}"
    _log_info(logger_value, f"[supermanure-settings] {url}")

    def close_impl() -> None:
        httpd.shutdown()
        _close_active_connections(httpd)
        httpd.server_close()
        thread.join(timeout=5.0)

    return SettingsServerHandle(
        url=url,
        link_url=link_url,
        port=actual_port,
        token=token_value,
        close_impl=close_impl,
    )


# TypeScript-name aliases.
createSettingsServer = create_settings_server
defaultUiDir = default_ui_dir

__all__ = [
    "SettingsServerHandle",
    "SettingsServerOptions",
    "createSettingsServer",
    "create_settings_server",
    "defaultUiDir",
    "default_ui_dir",
]
