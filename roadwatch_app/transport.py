import json
import re
import select
import socket
import sqlite3
import time
from urllib.parse import parse_qs, urlsplit

from agent_runtime import overview
from roadwatch_config import auth
from roadwatch_work_orders import api as dispatch
from roadwatch_devices import api as devices
from roadwatch_missions import api as missions
from roadwatch_rag import api as knowledge
from roadwatch_spatial import spatial_response
from roadwatch_telemetry import api as telemetry

from .camera import CameraRoutes
from .dashboard import DashboardRoutes
from .evidence import EvidenceRoutes
from .http_trace import TracedHandler, readiness_reason
from .probes import reader
from .static import StaticRoutes


TEAM = re.compile(r'/api/(?:agents(?:/status)?|swarm/sessions/(?:(.*)/)?(overview|timeline))')
PROBES = ('/api/health', '/api/ready', '/api/runtime/status')
DRAIN_LIMIT = 65536


def invalid_number(_):
    raise ValueError


class Handler(CameraRoutes, DashboardRoutes, EvidenceRoutes, StaticRoutes, TracedHandler):
    def send_spatial(self, result):
        status, body = result
        if isinstance(body, bytes):
            return self.send_bytes(status, body, 'application/octet-stream')
        return self.send_json(status, body, 'NOT_FOUND' if status == 404 else None)

    def send_bytes(self, status, content, mime):
        self.send_response(status)
        self.send_header('Content-Type', mime)
        self.send_header('Content-Length', str(len(content)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.end_headers()
        self.wfile.write(content)

    def device_route(self):
        try:
            path = urlsplit(self.path).path
        except ValueError:
            return False
        return path in ('/api/devices', '/api/device-operations') or path.startswith('/api/device-operations/')

    def send_json(self, status, data, reason=None):
        if self.headers_sent:
            self.close_connection = self.interrupted = True
            return
        if status >= 400:
            if (self.command in ('POST', 'PATCH') and not self.body_read and not self.rejecting
                    and (self.headers.get('Content-Length', '0') != '0' or self.headers.get('Transfer-Encoding'))):
                return self.reject_write(status, data, reason)
            self.error_code = reason or (self.auth_error if status == 403 else None)
        if status >= 400 and self.device_route() and 'code' not in data:
            data = dict(data, code={403: 'unauthorized', 413: 'body_size', 415: 'media_type'}.get(status, 'invalid_request'))
        self.send_bytes(status, json.dumps(data, ensure_ascii=False).encode('utf-8'), 'application/json; charset=utf-8')

    def do_GET(self):
        url = urlsplit(self.path)
        path = url.path
        if TEAM.fullmatch(path):
            return self.serve_team(url)
        if path in PROBES:
            if path != '/api/health' and not self.operator_authorized():
                return self.send_json(403, {'error': '当前操作需要认证'})
            if url.query:
                return self.send_json(400, {'error': '不支持查询参数'}, 'INVALID_REQUEST')
            if path == '/api/health':
                return self.send_json(200, {'status': 'ok'})
            status, data = self.server.readiness.response(path == '/api/ready')
            reason = readiness_reason(data.get('reason_code', data.get('code'))) if status >= 400 else None
            return self.send_json(status, data, reason)
        if path in ('/api/spatial/replay', '/api/spatial/replay/grid'):
            if url.query:
                return self.send_json(400, {'error': '不支持查询参数'}, 'INVALID_REQUEST')
            return self.send_spatial(spatial_response(
                grid=path.endswith('/grid'), freshness=self.server.settings['spatial.freshness_seconds']))
        if path == '/api/runtime/capabilities':
            return self.send_json(200, self.server.settings.capabilities())
        if path == '/auth/login' and self.server.settings['security.mode'] == 'session':
            page = auth.LOGIN
            if url.query == 'next=missions':
                page = page.replace(b'action="/auth/login"', b'action="/auth/login?next=missions"')
            return self.send_bytes(200, page, 'text/html; charset=utf-8')
        if path in ('/api/events', '/api/charts'):
            return self.serve_event_feed(url.query) if path == '/api/events' else self.read_charts()
        if path == '/api/robots' or path.startswith('/api/robots/'):
            self.serve_robot(path)
        elif path == '/api/evidence' or path.startswith('/api/evidence/'):
            self.serve_evidence(path, url.query)
        elif self.feature_route(path):
            return
        else:
            self.serve_static(url)

    def consultation_stream(self, source, key, cursor, events):
        from agent_runtime.api import stream
        return stream(self, source, key, cursor, events, 5)

    def feature_route(self, path):
        if path.startswith('/api/backend-next/') and self.server.candidate:
            from .candidate_http import serve
            serve(self, self.server.candidate)
            return True
        if path.startswith('/api/telemetry/'):
            telemetry.serve(self, self.server.telemetry)
            return True
        if path.startswith(('/api/work-orders/', '/api/notifications/', '/api/dispatch/')) or path in (
                '/api/work-orders', '/api/notifications'):
            dispatch.serve(self, self.server.dispatch)
            return True
        if self.device_route():
            devices.serve(self, self.server.devices)
            return True
        if path == '/api/missions' or path.startswith('/api/missions/'):
            missions.serve(self, self.server.missions)
        elif path.startswith('/api/knowledge/'):
            knowledge.serve(self, self.server.knowledge_store)
        elif path.startswith('/api/swarm/'):
            self.serve_swarm()
        else:
            return False
        return True

    def read_json(self, limit):
        if self.headers.get_content_type() != 'application/json':
            self.reject_write(415, {'error': 'Content-Type must be application/json'}, 'UNSUPPORTED_MEDIA_TYPE')
            return None
        try:
            lengths = self.headers.get_all('Content-Length') or ['0']
            if len(lengths) != 1 or not lengths[0].isascii() or not lengths[0].isdigit():
                raise ValueError
            size = int(lengths[0])
        except ValueError:
            self.reject_write(400, {'error': 'invalid Content-Length'}, 'INVALID_REQUEST')
            return None
        if not 0 < size <= limit:
            self.reject_write(413, {'error': 'request body too large or empty'}, 'BODY_SIZE_INVALID')
            return None
        body = self.rfile.read(size)
        self.body_read = True
        if len(body) != size:
            self.close_connection = True
            return self.send_json(400, {'error': 'incomplete request body'}, 'INVALID_JSON')
        try:
            data = json.loads(body.decode('utf-8'), parse_constant=invalid_number)
        except (ValueError, RecursionError):
            return self.send_json(400, {'error': 'invalid JSON request'}, 'INVALID_JSON')
        if not isinstance(data, dict):
            return self.send_json(400, {'error': 'request must be a JSON object'}, 'INVALID_REQUEST')
        return data

    def reject_write(self, status=403, data=None, reason=None):
        self.close_connection = self.rejecting = True
        try:
            self.send_json(status, data or {'error': '当前操作需要认证'}, reason)
        except OSError:
            return
        # Finish the response before closing a socket with unread request data.
        # A short read can leave another fragment queued and reset the response.
        try:
            self.connection.shutdown(socket.SHUT_WR)
            length = int(self.headers.get('Content-Length', DRAIN_LIMIT))
            remaining = min(DRAIN_LIMIT, length)
            deadline = time.monotonic() + 0.1
            while remaining > 0:
                timeout = deadline - time.monotonic()
                if timeout <= 0:
                    break
                self.connection.settimeout(timeout)
                fragment = self.rfile.read1(remaining)
                if not fragment:
                    break
                remaining -= len(fragment)
            if length > DRAIN_LIMIT and remaining == 0:
                self.wait_for_peer_close(deadline)
        except (OSError, ValueError):
            pass

    def wait_for_peer_close(self, deadline):
        # A close with unread bytes can reset the connection before the client
        # sees the rejection. Give it the unused drain time, without reading more.
        timeout = deadline - time.monotonic()
        if timeout <= 0:
            return
        if hasattr(select, 'POLLRDHUP'):
            poller = select.poll()
            poller.register(self.connection, select.POLLRDHUP)
            poller.poll(int(timeout * 1000))
        else:
            time.sleep(timeout)

    def do_POST(self):
        path = urlsplit(self.path).path
        if path == '/auth/login':
            return auth.login(self)
        if self.server.protect_writes and not self.operator_authorized():
            return self.reject_write()
        if self.feature_route(path):
            return
        robot = self.server.robot
        if path == f'/api/robots/{robot.config.robot_id}/capture':
            if self.server.protect_camera and not self.operator_authorized():
                return self.send_json(403, {'error': '现场相机需要操作员授权'})
            self.capture_evidence()
            return
        if path not in ('/api/events', '/api/charts'):
            self.send_json(404, {'error': 'not found'}, 'NOT_FOUND')
            return
        self.write_dashboard(path)

    def operator_authorized(self):
        self.auth_error = auth.denial(self)
        return self.auth_error is None

    def serve_team(self, url):
        if not self.operator_authorized():
            return self.send_json(403, {'error': '当前操作需要认证'})
        match = TEAM.fullmatch(url.path)
        sid, resource = match.groups()
        reason = 'INVALID_REQUEST'
        try:
            if resource and not re.fullmatch(r'SWARM-[0-9a-f]{32}', sid or ''):
                raise ValueError
            if resource != 'timeline' and url.query:
                raise ValueError
            if resource == 'timeline' and url.query:
                reason = 'INVALID_CURSOR'
            params = parse_qs(url.query, keep_blank_values=True, strict_parsing=True, max_num_fields=2)
            if params.keys() - {'after', 'limit'}:
                return self.send_json(400, {'error': '查询参数无效'}, 'INVALID_REQUEST')
            if any(
                    len(values) != 1 or not re.fullmatch(r'[0-9]+', values[0]) for values in params.values()):
                raise ValueError
            after, limit = (int(params.get(k, [default])[0]) for k, default in (('after', 0), ('limit', 20)))
            if after >= 2**63 or not 1 <= limit <= 100:
                raise ValueError
        except ValueError:
            return self.send_json(400, {'error': '查询参数无效'}, reason)
        if url.path == '/api/agents':
            return self.send_json(200, {'agents': overview.AGENTS})
        runtime = self.server.swarm
        deadline = time.monotonic() + .150
        unavailable = {'error': '业务快照暂不可用'}
        if not runtime:
            return self.send_json(503, unavailable, readiness_reason(self.server.readiness.initial))
        if runtime.closed:
            return self.send_json(503, unavailable, 'SERVICE_UNAVAILABLE')
        try:
            with reader(runtime.path, deadline) as db:
                db.row_factory = sqlite3.Row
                if resource == 'overview':
                    result = overview.overview(db, sid, deadline)
                elif resource == 'timeline':
                    from agent_runtime.timeline import timeline
                    result = timeline(db, sid, after, limit, deadline)
                else:
                    result = overview.team(db, deadline)
                overview.check_time(deadline)
            if runtime.closed:
                return self.send_json(503, unavailable, 'SERVICE_UNAVAILABLE')
        except overview.UnknownSession:
            return self.send_json(404, {'error': '未知会话'}, 'NOT_FOUND')
        except TimeoutError:
            return self.send_json(503, unavailable, 'CHECK_TIMEOUT')
        except sqlite3.Error as exc:
            # Only a passive snapshot may recommend retry after a known lock.
            code = getattr(exc, 'sqlite_errorcode', 0) & 255
            if code in (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED):
                reason = 'STORAGE_BUSY'
            elif code == sqlite3.SQLITE_INTERRUPT and time.monotonic() >= deadline:
                reason = 'CHECK_TIMEOUT'
            else:
                reason = 'STORAGE_UNAVAILABLE'
            return self.send_json(503, unavailable, reason)
        except (OSError, ValueError, TypeError, LookupError, AttributeError, OverflowError, RecursionError):
            return self.send_json(503, unavailable, 'STORAGE_UNAVAILABLE')
        return self.send_json(200, result)

    def serve_swarm(self):
        if self.server.swarm is None:
            return self.send_json(503, {'error': self.server.live_error},
                                  readiness_reason(self.server.readiness.initial))
        from agent_runtime.api import serve
        return serve(self, self.server.swarm, self.server.settings['sse.heartbeat_seconds'],
                     session_created=self.server.dispatch.initialize)

    def same_origin(self):
        origin = self.headers.get('Origin')
        site = self.headers.get('Sec-Fetch-Site')
        try:
            origin_url = urlsplit(origin) if origin is not None else None
            allowed_origin = origin_url is None or (
                origin_url.scheme in ('http', 'https') and origin_url.hostname is not None and
                origin_url.username is None and
                not origin_url.path and not origin_url.query and not origin_url.fragment and
                origin_url.netloc.lower() == self.headers.get('Host', '').lower()
            )
        except ValueError:
            allowed_origin = False
        return allowed_origin and site in (None, 'same-origin')
