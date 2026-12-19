"""Request-local metadata. Never log caller-supplied IDs, URLs or exceptions."""
from http.server import BaseHTTPRequestHandler
import json
from pathlib import Path
import re
import secrets
import sys
from time import perf_counter
from urllib.parse import urlsplit


RECOVERY = {
    'INVALID_REQUEST': 'FIX_INPUT',
    'INVALID_JSON': 'FIX_INPUT',
    'INVALID_CURSOR': 'FIX_INPUT',
    'BODY_SIZE_INVALID': 'FIX_INPUT',
    'UNSUPPORTED_MEDIA_TYPE': 'FIX_INPUT',
    'CAPTURE_HEADER_REQUIRED': 'FIX_INPUT',
    'INVALID_EVIDENCE': 'FIX_INPUT',
    'AUTH_REQUIRED': 'REAUTHENTICATE',
    'STALE_ACTION_CONTEXT': 'REFRESH_STATE',
    'REVISION_CONFLICT': 'REFRESH_STATE',
    'REVIEW_CONFLICT': 'REFRESH_STATE',
    'STATE_CONFLICT': 'REFRESH_STATE',
    'ORIGIN_REJECTED': 'MANUAL_REVIEW',
    'ACTION_ID_CONFLICT': 'MANUAL_REVIEW',
    'EVIDENCE_CONFLICT': 'MANUAL_REVIEW',
    'AUTHORIZATION_INVALID': 'MANUAL_REVIEW',
    'DEVICE_CONFLICT': 'MANUAL_REVIEW',
    'ASSESSMENT_BLOCKED': 'MANUAL_REVIEW',
    'LIVE_DISABLED': 'MANUAL_REVIEW',
    'MODEL_CONFIG_INVALID': 'MANUAL_REVIEW',
    'MODEL_POLICY_DENIED': 'MANUAL_REVIEW',
    'SERVICE_UNAVAILABLE': 'MANUAL_REVIEW',
    'STORAGE_UNAVAILABLE': 'MANUAL_REVIEW',
    'CAMERA_UNAVAILABLE': 'MANUAL_REVIEW',
    'STORAGE_BUSY': 'RETRY_LATER',
    'CHECK_TIMEOUT': 'RETRY_LATER',
    'WRITE_RESULT_UNKNOWN': 'CHECK_RESULT',
    'NOT_FOUND': 'NONE',
    'UNCLASSIFIED_ERROR': 'NONE',
}


def readiness_reason(reason):
    if reason in ('LIVE_DISABLED', 'MODEL_CONFIG_INVALID', 'MODEL_POLICY_DENIED',
                  'CHECK_TIMEOUT', 'STORAGE_UNAVAILABLE'):
        return reason
    return 'SERVICE_UNAVAILABLE'


# Compile the same finite route inventory used by contract checks, once at startup.
# Routing and authorization never use these patterns.
def _routes():
    inventory = Path(__file__).resolve().parents[1] / 'contracts' / 'coverage.json'
    for row in sorted(json.loads(inventory.read_text()), key=lambda r: '{' in r['path']):
        pattern = '/'.join('[^/]+' if s.startswith('{') else re.escape(s) for s in row['path'].split('/'))
        yield row['method'], re.compile(pattern), row['path']


ROUTES = tuple(_routes())


def route_label(method, path):
    for verb, pattern, template in ROUTES:
        if verb == method and pattern.fullmatch(path):
            return template
    return 'static' if path in ('/', '/index.html', '/swarm.html') else 'unknown'


class TracedHandler(BaseHTTPRequestHandler):
    def handle_one_request(self):
        # A handler can serve several requests on a single connection.
        self.request_id = None
        self.body_read = self.rejecting = self.write_started = self.headers_sent = False
        self.auth_error = self.error_code = self.status = self.handshake = None
        self.interrupted = self.streaming = False
        try:
            super().handle_one_request()
        except Exception:
            self.close_connection = self.interrupted = True
        finally:
            if self.request_id:
                if not self.headers_sent:
                    # Includes a timeout caught by BaseHTTPRequestHandler. Discard
                    # any buffered, unflushed headers before the single safe reply.
                    self.close_connection = True
                    self._headers_buffer = []
                    reason = 'WRITE_RESULT_UNKNOWN' if self.write_started else 'UNCLASSIFIED_ERROR'
                    try:
                        self.send_json(500, {'error': '请求处理异常'}, reason)
                    except OSError:
                        self.interrupted = True
                if self.handshake is None:
                    self.log_record('complete')
                else:
                    self.log_record('stream_closed')

    def parse_request(self):
        if not super().parse_request():
            return False
        self.started = perf_counter()
        self.request_id = secrets.token_hex(16)
        try:
            self.route = route_label(self.command, urlsplit(self.path).path)
        except ValueError:
            self.route = 'unknown'
            self.close_connection = True
            self.send_json(400, {'error': '请求路径无效'}, 'INVALID_REQUEST')
            return False
        return True

    def log_message(self, *args):
        # Suppress the standard library's raw request line and parser diagnostics.
        pass

    def log_record(self, phase):
        now = perf_counter()
        row = dict(request_id=self.request_id, phase=phase,
                   method=self.command if self.command in ('GET', 'POST', 'PATCH', 'HEAD', 'OPTIONS',
                                                           'PUT', 'DELETE') else 'OTHER',
                   route=self.route, status=self.status, error_code=self.error_code,
                   duration_ms=round((now - self.started) * 1000, 3))
        if phase == 'stream_closed':
            row['lifetime_ms'] = round((now - self.handshake) * 1000, 3)
        if self.interrupted:
            row['interrupted'] = True
        try:
            sys.stderr.write(json.dumps(row, separators=(',', ':')) + '\n')
        except (OSError, ValueError):
            pass

    def send_error(self, code, message=None, explain=None):
        # Parser and unsupported-method diagnostics can include user input.
        super().send_error(code)

    def send_response(self, code, message=None):
        if self.headers_sent:
            self.close_connection = self.interrupted = True
            raise ConnectionAbortedError
        self.status = code
        super().send_response(code, message)

    def end_headers(self):
        if self.request_id and self.status is not None:
            self.send_header('X-Request-ID', self.request_id)
            if self.status >= 400:
                if self.error_code not in RECOVERY:
                    self.error_code = 'UNCLASSIFIED_ERROR'
                self.send_header('X-RoadWatch-Error-Code', self.error_code)
                self.send_header('X-RoadWatch-Recovery', RECOVERY[self.error_code])
            # A partial flush must never be followed by another HTTP response.
            self.headers_sent = True
        super().end_headers()
        if self.streaming and self.status == 200:
            self.close_connection = True
            self.handshake = perf_counter()
            self.log_record('handshake')

    def perform_write(self, operation, *args, **kwargs):
        # A transport/storage failure beyond this boundary can hide a commit.
        # Explicit validation failures and transactional receipts take precedence.
        self.write_started = True
        return operation(*args, **kwargs)

    @property
    def storage_reason(self):
        return 'WRITE_RESULT_UNKNOWN' if self.write_started else 'STORAGE_UNAVAILABLE'
