import json
import socket
import time
from http.server import BaseHTTPRequestHandler
from urllib.parse import urlsplit

from roadwatch_config import auth
from roadwatch_devices import api as devices
from roadwatch_missions import api as missions
from roadwatch_rag import api as knowledge
from roadwatch_spatial import spatial_response

from .camera import CameraRoutes
from .dashboard import DashboardRoutes
from .evidence import EvidenceRoutes
from .static import StaticRoutes


PROBES = ('/api/health', '/api/ready', '/api/runtime/status')


class Handler(CameraRoutes, DashboardRoutes, EvidenceRoutes, StaticRoutes, BaseHTTPRequestHandler):
    def send_spatial(self, result):
        status, body = result
        if isinstance(body, bytes):
            return self.send_bytes(status, body, 'application/octet-stream')
        return self.send_json(status, body)

    def log_request(self, code='-', size='-'):
        try:
            path = urlsplit(getattr(self, 'path', '')).path
        except ValueError:
            return self.log_message('%s invalid path %s', self.command, code)
        if path in PROBES:
            self.log_message('%s %s %s', self.command, path, code)
        elif getattr(self, 'path', '').startswith('/api/missions'):
            self.log_message('%s /api/missions %s', self.command, code)
        elif getattr(self, 'path', '').startswith('/api/knowledge/'):
            self.log_message('%s /api/knowledge %s', self.command, code)
        else:
            super().log_request(code, size)

    def send_bytes(self, status, content, mime):
        self.send_response(status)
        self.send_header('Content-Type', mime)
        self.send_header('Content-Length', str(len(content)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.end_headers()
        self.wfile.write(content)

    def device_route(self):
        path = urlsplit(self.path).path
        return path in ('/api/devices', '/api/device-operations') or path.startswith('/api/device-operations/')

    def send_json(self, status, data):
        if status >= 400 and self.device_route() and 'code' not in data:
            data = dict(data, code={403: 'unauthorized', 413: 'body_size', 415: 'media_type'}.get(status, 'invalid_request'))
        self.send_bytes(status, json.dumps(data, ensure_ascii=False).encode('utf-8'), 'application/json; charset=utf-8')

    def do_GET(self):
        url = urlsplit(self.path)
        path = url.path
        if path in PROBES:
            if path != '/api/health' and not self.operator_authorized():
                return self.send_json(403, {'error': '当前操作需要认证'})
            if url.query:
                return self.send_json(400, {'error': '不支持查询参数'})
            if path == '/api/health':
                return self.send_json(200, {'status': 'ok'})
            return self.send_json(*self.server.readiness.response(path == '/api/ready'))
        if path in ('/api/spatial/replay', '/api/spatial/replay/grid'):
            if url.query:
                return self.send_json(400, {'error': '不支持查询参数'})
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

    def feature_route(self, path):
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
            self.reject_write(415, {'error': 'Content-Type must be application/json'})
            return None
        try:
            lengths = self.headers.get_all('Content-Length') or ['0']
            if len(lengths) != 1 or not lengths[0].isascii() or not lengths[0].isdigit():
                raise ValueError
            size = int(lengths[0])
        except ValueError:
            self.reject_write(400, {'error': 'invalid Content-Length'})
            return None
        if not 0 < size <= limit:
            self.reject_write(413, {'error': 'request body too large or empty'})
            return None
        try:
            body = self.rfile.read(size)
            self.body_read = True
            if len(body) != size:
                raise ValueError('incomplete request body')
            data = json.loads(body.decode('utf-8'))
            if not isinstance(data, dict):
                raise ValueError('request must be a JSON object')
        except (ValueError, RecursionError) as exc:
            self.send_json(400, {'error': str(exc)})
            return None
        return data

    def reject_write(self, status=403, data=None):
        self.close_connection = True
        try:
            self.send_json(status, data or {'error': '当前操作需要认证'})
        except OSError:
            return
        # Finish the response before closing a socket with unread request data.
        # A short read can leave another fragment queued and reset the response.
        try:
            self.connection.shutdown(socket.SHUT_WR)
            remaining = min(65536, int(self.headers.get('Content-Length', '65536')))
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
        except (OSError, ValueError):
            pass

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
            self.send_json(404, {'error': 'not found'})
            return
        self.write_dashboard(path)

    def operator_authorized(self):
        return auth.authorized(self)

    def serve_swarm(self):
        if self.server.swarm is None:
            return self.send_json(503, {'error': self.server.live_error})
        from agent_runtime.api import serve
        return serve(self, self.server.swarm, self.server.settings['sse.heartbeat_seconds'])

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
