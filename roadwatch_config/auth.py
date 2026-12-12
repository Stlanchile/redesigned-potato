"""Same-origin browser sessions and loopback authorization."""

from urllib.parse import urlsplit
import hashlib
import hmac
import secrets
import threading
import time
from http.cookies import SimpleCookie, CookieError
from urllib.parse import parse_qs

LOGIN = b"""<!doctype html><html lang="zh"><meta charset="utf-8"><title>RoadWatch Login</title>
<form method="post" action="/auth/login"><label>RoadWatch &#25805;&#20316;&#21592;&#23494;&#30721;
<input name="password" type="password" required autocomplete="current-password"></label>
<button>&#30331;&#24405;</button></form></html>"""


class Sessions:
    def __init__(self, settings):
        self.settings = settings
        self.entries = {}
        self.lock = threading.Lock()

    def digest(self, value):
        return hmac.digest(
            self.settings["security.session_secret"].encode(),
            value.encode(),
            hashlib.sha256,
        )

    def issue(self):
        token = secrets.token_urlsafe(32)
        now = time.monotonic()
        with self.lock:
            self.entries = {k: v for k, v in self.entries.items() if v > now}
            self.entries[self.digest(token)] = (
                now + self.settings["security.session_seconds"]
            )
        return token

    def valid(self, header):
        cookie = SimpleCookie()
        try:
            cookie.load(header)
            digest = self.digest(cookie["rw_session"].value)
        except (KeyError, CookieError):
            return False
        with self.lock:
            return self.entries.get(digest, 0) > time.monotonic()


def valid_origin(handler):
    scheme = (
        "https"
        if (
            handler.server.settings["security.mode"] == "session"
            and handler.server.settings["security.secure_cookie"]
        )
        else "http"
    )
    origins = handler.headers.get_all("Origin") or []
    return (
        len(handler.headers.get_all("Host") or []) == 1
        and len(origins) == 1
        and handler.same_origin()
        and urlsplit(origins[0]).scheme == scheme
    )


def authorized(handler):
    if not handler.same_origin():
        return False
    server = handler.server
    mode = server.settings["security.mode"]
    if mode == "token":
        expected = server.settings["security.operator_token"]
        return bool(expected) and hmac.compare_digest(
            handler.headers.get("Authorization", "").encode(),
            ("Bearer " + expected).encode(),
        )
    if handler.command != "GET" and not valid_origin(handler):
        return False
    if mode == "session":
        return server.sessions.valid(handler.headers.get("Cookie", ""))
    if mode != "local_trusted":
        return False
    if handler.command == "GET" and not valid_origin(handler):
        # A proxy may replace Host and omit forwarding headers. Require the
        # initiating browser page to identify the same local origin as well.
        try:
            page = urlsplit(handler.headers.get("Referer", ""))
        except ValueError:
            return False
        if page.scheme != "http" or page.netloc != handler.headers.get("Host"):
            return False
    port = server.server_port
    hosts = {f"{host}:{port}" for host in ("localhost", "127.0.0.1")}
    if port == 80:
        hosts.update(("localhost", "127.0.0.1"))
    return (
        server.server_address[0] == "127.0.0.1"
        and handler.client_address[0] == "127.0.0.1"
        and len(handler.headers.get_all("Host") or []) == 1
        and handler.headers["Host"] in hosts
        and not any(
            k.lower().startswith(("forwarded", "x-forwarded", "x-real-ip", "via"))
            for k in handler.headers
        )
    )


def login(handler):
    s = handler.server.settings
    if s["security.mode"] != "session" or not valid_origin(handler):
        return handler.send_json(403, {"error": "当前操作需要认证"})
    try:
        length = int(handler.headers.get("Content-Length", "0"))
        if not 0 < length <= 4096:
            raise ValueError()
        password = parse_qs(handler.rfile.read(length).decode()).get("password", [""])[
            0
        ]
    except ValueError:
        return handler.send_json(400, {"error": "登录请求无效"})
    if not hmac.compare_digest(
        password.encode(), s["security.login_password"].encode()
    ):
        return handler.send_json(403, {"error": "登录失败"})
    cookie = "rw_session=" + handler.server.sessions.issue()
    handler.send_response(303)
    handler.send_header(
        "Set-Cookie",
        cookie
        + f"; Max-Age={s['security.session_seconds']}; HttpOnly; SameSite=Strict; Path=/"
        + ("; Secure" if s["security.secure_cookie"] else ""),
    )
    handler.send_header("Cache-Control", "no-store")
    destination = "/index.html#tunnel" if urlsplit(handler.path).query == "next=missions" else "/swarm.html?mode=live"
    handler.send_header("Location", destination)
    handler.end_headers()
