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
    return denial(handler) is None


def denial(handler):
    """Preserve authorization order and return the first failed check."""
    if not handler.same_origin():
        return 'ORIGIN_REJECTED'
    server = handler.server
    mode = server.settings["security.mode"]
    if mode == "token":
        expected = server.settings["security.operator_token"]
        valid = bool(expected) and hmac.compare_digest(
            handler.headers.get("Authorization", "").encode(),
            ("Bearer " + expected).encode(),
        )
        return None if valid else 'AUTH_REQUIRED'
    if handler.command != "GET" and not valid_origin(handler):
        return 'ORIGIN_REJECTED'
    if mode == "session":
        return None if server.sessions.valid(handler.headers.get("Cookie", "")) else 'AUTH_REQUIRED'
    if mode != "local_trusted":
        return 'AUTH_REQUIRED'
    if handler.command == "GET" and not valid_origin(handler):
        # A proxy may replace Host and omit forwarding headers. Require the
        # initiating browser page to identify the same local origin as well.
        try:
            page = urlsplit(handler.headers.get("Referer", ""))
        except ValueError:
            return 'ORIGIN_REJECTED'
        if page.scheme != "http" or page.netloc != handler.headers.get("Host"):
            return 'ORIGIN_REJECTED'
    port = server.server_port
    hosts = {f"{host}:{port}" for host in ("localhost", "127.0.0.1")}
    if port == 80:
        hosts.update(("localhost", "127.0.0.1"))
    direct = (
        server.server_address[0] == "127.0.0.1"
        and handler.client_address[0] == "127.0.0.1"
        and len(handler.headers.get_all("Host") or []) == 1
        and handler.headers["Host"] in hosts
        and not any(
            k.lower().startswith(("forwarded", "x-forwarded", "x-real-ip", "via"))
            for k in handler.headers
        )
    )
    return None if direct else 'ORIGIN_REJECTED'


def login(handler):
    s = handler.server.settings
    if s["security.mode"] != "session" or not valid_origin(handler):
        reason = 'ORIGIN_REJECTED' if s["security.mode"] == "session" else 'AUTH_REQUIRED'
        return handler.reject_write(403, {"error": "当前操作需要认证"}, reason)
    try:
        lengths = handler.headers.get_all("Content-Length") or ["0"]
        if len(lengths) != 1 or not lengths[0].isascii() or not lengths[0].isdigit():
            raise ValueError
        length = int(lengths[0])
        if not 0 < length <= 4096:
            return handler.reject_write(400, {"error": "登录请求无效"}, "BODY_SIZE_INVALID")
        body = handler.rfile.read(length)
        handler.body_read = True
        if len(body) != length:
            handler.close_connection = True
            raise ValueError
        password = parse_qs(body.decode()).get("password", [""])[0]
    except ValueError:
        return handler.send_json(400, {"error": "登录请求无效"}, "INVALID_REQUEST")
    if not hmac.compare_digest(
        password.encode(), s["security.login_password"].encode()
    ):
        return handler.send_json(403, {"error": "登录失败"}, "AUTH_REQUIRED")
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
