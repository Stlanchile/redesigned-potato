#!/usr/bin/env python3
"""RoadWatch inspection dashboard and Live Swarm HTTP server."""
from roadwatch_config import load, live_problem, check_storage
from roadwatch_config import auth
import argparse
import base64
import binascii
import json
import logging
import re
import signal
import sqlite3
import threading
import uuid
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlsplit

from evidence_store import (
    CATEGORIES, EVIDENCE_ID, RISKS, EvidenceConflict, EvidenceImageError, EvidenceStore, validate_annotation,
)
from roadwatch_rag import EmbeddingError, IndexNotReady, RagError, RagStore, ReviewConflict
from robot_gateway import CaptureError, HEARTBEAT, HEADER, IMAGE_TYPES, STREAM_TYPE, RobotConfig, RobotGateway

INDEX = Path(__file__).with_name('index.html')
SWARM_DIST = INDEX.parent / 'frontend' / 'dist'
SWARM_ASSET = re.compile(r'/swarm-assets/([A-Za-z0-9_-]+\.(js|css))\Z')
EVIDENCE_DIR = INDEX.parent / 'assets' / 'demo-evidence'
EVIDENCE_ROUTES = {
    f'/assets/demo-evidence/{name}': (EVIDENCE_DIR / name, mime)
    for name, mime in (
        ('construction-views.png', 'image/png'),
        ('construction-portal.jpg', 'image/jpeg'),
        ('construction-seep.jpg', 'image/jpeg'),
        ('construction-gas.jpg', 'image/jpeg'),
        ('construction-oxygen.jpg', 'image/jpeg'),
        ('construction-inrush.jpg', 'image/jpeg'),
        ('construction-collapse.jpg', 'image/jpeg'),
        ('construction-ventilation.jpg', 'image/jpeg'),
        ('construction-access.jpg', 'image/jpeg'),
        ('jikeng-views.png', 'image/png'),
        ('jikeng-standby.jpg', 'image/jpeg'),
        ('jikeng-ignition.jpg', 'image/jpeg'),
        ('jikeng-closure.jpg', 'image/jpeg'),
        ('jikeng-smoke.jpg', 'image/jpeg'),
        ('jikeng-passage.jpg', 'image/jpeg'),
        ('jikeng-guidance.jpg', 'image/jpeg'),
        ('jikeng-inspection.jpg', 'image/jpeg'),
        ('jikeng-reopen.jpg', 'image/jpeg'),
        ('lighting-a04-fault.jpg', 'image/jpeg'),
        ('cabinet-before.jpg', 'image/jpeg'),
        ('cabinet-after.jpg', 'image/jpeg'),
    )
}
EVIDENCE_ROUTES['/assets/demo-evidence/spatial-grate.jpg'] = (
    INDEX.parent / 'roadwatch_evaluation' / 'fixtures' / 'grate.jpg', 'image/jpeg'
)
MAX_BODY = 4_500_000
ASSET_DIR = INDEX.parent / 'assets'
for name in ('mission-player.js', 'dispatch-studio.js', 'patrol-photos.js', 'patrol-film.js',
             'mission-player.css', 'dispatch-studio.css', 'robot-camera.js', 'robot-camera.css',
             'inspection-evidence.js', 'inspection-evidence.css', 'knowledge-rag.js', 'knowledge-rag.css',
             'swarm.js', 'swarm-replay.js', 'swarm.css'):
    mime = 'text/css' if name.endswith('.css') else 'text/javascript'
    EVIDENCE_ROUTES['/assets/' + name] = (ASSET_DIR / name, mime + '; charset=utf-8')
for photo in EVIDENCE_DIR.glob('*.jpg'):
    EVIDENCE_ROUTES['/assets/demo-evidence/' + photo.name] = (photo, 'image/jpeg')
MAX_IMAGE = 3_200_000
MAX_EVENTS = 20
EVENTS: list[dict[str, Any]] = []
CHARTS: dict[str, Any] = {}
CHART_REVISION = 0
LOCK = threading.Lock()
IMAGE_RE = re.compile(r'data:image/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)\Z')
EVIDENCE_ROUTE = re.compile(r'/api/evidence/(EV-[0-9A-F]{32})(/image)?\Z')
LEGACY_EVENT_ID = re.compile(r'EVT-API-[0-9A-F]{12}\Z')
LESSON_ID = re.compile(r'EXP-[0-9a-f]{32}\Z')
LESSON_REVIEW_ROUTE = re.compile(r'/api/knowledge/lessons/(EXP-[0-9a-f]{32})/review\Z')

def parse_image(value):
    if not isinstance(value, str) or len(value) > MAX_BODY:
        raise ValueError('image must be a base64 data URL (JPEG / PNG / WebP)')
    m = IMAGE_RE.fullmatch(value)
    if not m:
        raise ValueError('invalid image data URL')
    try:
        raw = base64.b64decode(m.group(2), validate=True)
    except (ValueError, binascii.Error):
        raise ValueError('invalid base64') from None
    if not raw or len(raw) > MAX_IMAGE:
        raise ValueError('decoded image must be 1–3200000 bytes')
    kind = m.group(1)
    if not ((kind == 'jpeg' and raw.startswith(b'\xff\xd8\xff')) or
            (kind == 'png' and raw.startswith(b'\x89PNG\r\n\x1a\n')) or
            (kind == 'webp' and raw.startswith(b'RIFF') and raw[8:12] == b'WEBP')):
        raise ValueError('image header does not match MIME type')
    return value

def field(data, key, default, size):
    value = data.get(key, default)
    if not isinstance(value, str) or not value.strip() or len(value) > size:
        raise ValueError(f'{key} must be a nonempty string up to {size} characters')
    return value.strip()


def parse_charts(data):
    if data.keys() - {'action', 'charts', 'revision', 'force'}:
        raise ValueError('unknown request field')
    action = data.get('action', 'update')
    if action not in ('update', 'reset'):
        raise ValueError('action must be update or reset')
    force = data.get('force', False)
    revision = data.get('revision')
    if type(force) is not bool or ('revision' in data and (type(revision) is not int or revision < 0)):
        raise ValueError('force must be a boolean and revision a nonnegative integer')
    charts = data.get('charts', {})
    if not isinstance(charts, dict) or charts.keys() - {'day', 'week', 'radar'}:
        raise ValueError('charts must be an object containing day, week or radar')
    if action == 'update' and not charts:
        raise ValueError('update requires at least one chart')
    for key, chart in charts.items():
        radar = key == 'radar'
        series = ('current', 'previous') if radar else ('inspections', 'anomalies')
        count = 6 if radar else 7
        upper = 100 if radar else 1_000_000
        if not isinstance(chart, dict) or chart.keys() != {'labels', *series}:
            raise ValueError(f"{key} requires labels and {' and '.join(series)}")
        labels = chart['labels']
        if not isinstance(labels, list) or len(labels) != count:
            raise ValueError(f'{key}.labels must contain {count} strings')
        chart['labels'] = [field({'label': label}, 'label', None, 20) for label in labels]
        for label in chart['labels']:
            label.encode('utf-8')
        for name in series:
            values = chart[name]
            if (not isinstance(values, list) or len(values) != count or
                    any(type(value) is not int or not 0 <= value <= upper for value in values)):
                raise ValueError(f'{key}.{name} must contain {count} integers between 0 and {upper}')
    return action, charts, revision, force


class Handler(BaseHTTPRequestHandler):
    server: 'RoadWatchServer'

    def send_bytes(self, status, content, mime):
        self.send_response(status)
        self.send_header('Content-Type', mime)
        self.send_header('Content-Length', str(len(content)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.end_headers()
        self.wfile.write(content)

    def send_json(self, status, data):
        self.send_bytes(status, json.dumps(data, ensure_ascii=False).encode('utf-8'), 'application/json; charset=utf-8')

    def do_GET(self):
        url = urlsplit(self.path)
        path = url.path
        if path in ('/api/spatial/replay', '/api/spatial/replay/grid'):
            from roadwatch_spatial import serve_spatial
            if url.query:
                return self.send_json(400, {'error': '不支持查询参数'})
            return serve_spatial(self, grid=path.endswith('/grid'))
        if path == '/api/runtime/capabilities':
            return self.send_json(200, self.server.settings.capabilities())
        if path == '/auth/login' and self.server.settings['security.mode'] == 'session':
            return self.send_bytes(200, auth.LOGIN, 'text/html; charset=utf-8')
        if path.startswith('/api/swarm/'):
            return self.serve_swarm()
        if path in ('/', '/index.html'):
            self.send_bytes(200, INDEX.read_bytes(), 'text/html; charset=utf-8')
        elif path == '/swarm.html':
            if not url.query and self.server.settings['swarm.default_mode'] == 'live':
                self.send_response(302)
                self.send_header('Location', '/swarm.html?mode=live')
                self.send_header('Cache-Control', 'no-store')
                self.end_headers()
                return
            try:
                page = (SWARM_DIST / 'swarm.html').read_bytes()
            except FileNotFoundError:
                page = INDEX.with_name('swarm.html').read_bytes()
            self.send_bytes(200, page, 'text/html; charset=utf-8')
        elif asset := SWARM_ASSET.fullmatch(path):
            file = SWARM_DIST / 'swarm-assets' / asset[1]
            mime = 'text/css' if asset[2] == 'css' else 'text/javascript'
            try:
                content = file.read_bytes()
            except FileNotFoundError:
                self.send_json(404, {'error': 'asset not found'})
            else:
                self.send_bytes(200, content, mime + '; charset=utf-8')
        elif path == '/api/events':
            self.serve_event_feed(url.query)
        elif path == '/api/charts':
            with LOCK:
                snapshot = {'revision': CHART_REVISION, 'charts': dict(CHARTS)}
            self.send_json(200, snapshot)
        elif path == '/api/knowledge/lessons':
            after = parse_qs(url.query, keep_blank_values=True).get('after', [''])[0]
            if after and not LESSON_ID.fullmatch(after):
                self.send_json(400, {'error': '经验游标无效'})
                return
            self.serve_knowledge('lessons', after=after)
        elif path == '/api/robots' or path.startswith('/api/robots/'):
            self.serve_robot(path)
        elif path == '/api/evidence' or path.startswith('/api/evidence/'):
            self.serve_evidence(path, url.query)
        elif path in EVIDENCE_ROUTES:
            file, mime = EVIDENCE_ROUTES[path]
            try:
                content = file.read_bytes()
            except FileNotFoundError:
                self.send_json(404, {'error': 'asset not found'})
            else:
                self.send_bytes(200, content, mime)
        else:
            self.send_json(404, {'error': 'not found'})

    def evidence_storage_error(self, error):
        logging.getLogger(__name__).error('Evidence storage failed: %s', error)
        self.send_json(500, {'error': '中台证据存储失败，请重试', 'code': 'storage_error'})

    def serve_event_feed(self, query):
        params = parse_qs(query, keep_blank_values=True)
        incremental = 'after' in params
        cursor = 0
        legacy_after = None
        limit = 100
        if incremental:
            try:
                cursor = int(params['after'][0])
                limit = int(params.get('limit', ['100'])[0])
                legacy_after = params.get('legacy_after', [None])[0]
                if not 0 <= cursor <= 2**53 - 1 or not 1 <= limit <= 100:
                    raise ValueError
                if legacy_after is not None and not LEGACY_EVENT_ID.fullmatch(legacy_after):
                    raise ValueError
            except ValueError:
                self.send_json(400, {'error': '事件游标或每页数量无效'})
                return
        with LOCK:
            events = list(EVENTS)
        legacy_cursor = events[-1]['id'] if events else None
        if legacy_after is not None:
            for index, event in enumerate(events):
                if event['id'] == legacy_after:
                    events = events[index + 1:]
                    break
        reported = []
        delta = {'next_cursor': cursor, 'legacy_cursor': legacy_cursor, 'has_more': False} if incremental else {}
        try:
            if incremental:
                reported, next_cursor, more = self.server.evidence.event_page(cursor, limit)
                delta.update(next_cursor=next_cursor, has_more=more)
            else:
                reported = self.server.evidence.events()
        except (OSError, sqlite3.Error) as exc:
            logging.getLogger(__name__).error('Evidence event feed unavailable: %s', exc)
            delta['evidence_error'] = 'storage_error'
        events.extend(reported)
        events.sort(key=lambda event: datetime.fromisoformat(
            event.get('time_utc', event['time'])).astimezone(timezone.utc))
        self.send_json(200, {'mode': 'mixed' if reported or cursor else 'demo', 'events': events, **delta})

    def serve_evidence(self, path, query):
        store = self.server.evidence
        try:
            if path == '/api/evidence':
                params = parse_qs(query, keep_blank_values=True)
                limit = int(params.get('limit', ['50'])[0])
                offset = int(params.get('offset', ['0'])[0])
                if not 1 <= limit <= 100 or not 0 <= offset <= 2**31 - 1:
                    raise ValueError
                result = {'evidence': store.list(limit, offset), 'categories': CATEGORIES, 'risk_levels': RISKS}
                image = False
            else:
                match = EVIDENCE_ROUTE.fullmatch(path)
                if not match:
                    self.send_json(404, {'error': 'evidence not found'})
                    return
                evidence_id, image_suffix = match.groups()
                image = bool(image_suffix)
                result = store.read_image(evidence_id) if image else store.get(evidence_id)
        except ValueError:
            self.send_json(400, {'error': 'limit 或 offset 无效'})
            return
        except (OSError, sqlite3.Error) as exc:
            self.evidence_storage_error(exc)
            return
        if result is None:
            self.send_json(404, {'error': '证据不存在'})
        elif image:
            mime, content = result
            self.send_bytes(200, content, mime)
        else:
            self.send_json(200, result)

    def serve_robot(self, path):
        gateway = self.server.robot
        if path == '/api/robots':
            self.send_json(200, {'robots': [gateway.status()]})
            return
        prefix = '/api/robots/' + gateway.config.robot_id + '/'
        endpoint = path[len(prefix):] if path.startswith(prefix) else None
        if endpoint == 'status':
            self.send_json(200, gateway.status())
        elif endpoint not in ('frame', 'stream'):
            self.send_json(404, {'error': 'robot or endpoint not found'})
        elif not gateway.config.enabled:
            self.send_json(503, {'error': 'robot gateway is disabled'})
        elif endpoint == 'stream':
            self.serve_robot_stream(gateway)
        else:
            frame = gateway.latest()
            if frame is None:
                self.send_json(503, {'error': 'no fresh robot frame available'})
                return
            self.send_response(200)
            self.send_header('Content-Type', IMAGE_TYPES[frame.kind][1])
            self.send_header('Content-Length', str(len(frame.data)))
            self.send_header('Cache-Control', 'no-store')
            self.send_header('X-Content-Type-Options', 'nosniff')
            self.send_header('X-Frame-Sequence', str(frame.sequence))
            self.send_header('X-Frame-Received-At', frame.received_at)
            self.end_headers()
            self.wfile.write(frame.data)

    def serve_robot_stream(self, gateway):
        self.close_connection = True
        self.connection.settimeout(5)
        try:
            self.send_response(200)
            self.send_header('Content-Type', STREAM_TYPE)
            self.send_header('Cache-Control', 'no-store, no-transform')
            self.send_header('X-Content-Type-Options', 'nosniff')
            self.send_header('X-Accel-Buffering', 'no')
            self.send_header('Connection', 'close')
            self.end_headers()
            sequence = 0
            while True:
                frame, stopped = gateway.wait_for_frame(sequence, timeout=1)
                if stopped:
                    break
                if frame is None:
                    self.wfile.write(HEARTBEAT)
                else:
                    self.wfile.write(HEADER.pack(frame.kind, len(frame.data)))
                    self.wfile.write(frame.data)
                    sequence = frame.sequence
                    del frame
        except (ConnectionError, TimeoutError):
            pass

    def read_json(self, limit):
        if self.headers.get_content_type() != 'application/json':
            self.send_json(415, {'error': 'Content-Type must be application/json'})
            return None
        try:
            size = int(self.headers.get('Content-Length', '0'))
        except ValueError:
            self.send_json(400, {'error': 'invalid Content-Length'})
            return None
        if not 0 < size <= limit:
            self.send_json(413, {'error': 'request body too large or empty'})
            return None
        try:
            data = json.loads(self.rfile.read(size).decode('utf-8'))
            if not isinstance(data, dict):
                raise ValueError('request must be a JSON object')
        except (ValueError, RecursionError) as exc:
            self.send_json(400, {'error': str(exc)})
            return None
        return data

    def do_PATCH(self):
        if self.server.protect_writes and not self.operator_authorized():
            return self.send_json(403, {"error": "当前操作需要认证"})
        match = EVIDENCE_ROUTE.fullmatch(urlsplit(self.path).path)
        if not match or match.group(2):
            self.send_json(404, {'error': 'not found'})
            return
        data = self.read_json(8192)
        if data is None:
            return
        try:
            record = self.server.evidence.annotate(match.group(1), validate_annotation(data))
        except ValueError as exc:
            self.send_json(400, {'error': str(exc)})
        except EvidenceConflict as exc:
            self.send_json(409, {'error': str(exc)})
        except (OSError, sqlite3.Error) as exc:
            self.evidence_storage_error(exc)
        else:
            self.send_json(200, record) if record else self.send_json(404, {'error': '证据不存在'})

    def do_POST(self):
        path = urlsplit(self.path).path
        if path == '/auth/login':
            return auth.login(self)
        if self.server.protect_writes and not self.operator_authorized():
            return self.send_json(403, {'error': '当前操作需要认证'})
        if path.startswith('/api/swarm/'):
            return self.serve_swarm()
        review = LESSON_REVIEW_ROUTE.fullmatch(path)
        if path == '/api/knowledge/search' or review:
            if not self.same_origin():
                self.send_json(403, {'error': '请从中台同源页面访问维护知识库'})
                return
            data = self.read_json(4096)
            if data is not None:
                self.serve_knowledge('review' if review else 'search', data=data,
                                     lesson_id=review.group(1) if review else '')
            return
        robot = self.server.robot
        if path == f'/api/robots/{robot.config.robot_id}/capture':
            self.capture_evidence()
            return
        if path not in ('/api/events', '/api/charts'):
            self.send_json(404, {'error': 'not found'})
            return
        data = self.read_json(MAX_BODY)
        if data is None:
            return
        if path == '/api/events' and 'evidence_id' in data:
            self.report_evidence(data)
            return
        try:
            if path == '/api/charts':
                self.write_charts(*parse_charts(data))
                return
            received_at = datetime.now(timezone.utc)
            event = {
                'id': 'EVT-API-' + uuid.uuid4().hex[:12].upper(),
                'source': field(data, 'source', 'TRON1-01', 64),
                'location': field(data, 'location', 'ST-01 · 待确认点位', 100),
                'title': field(data, 'title', '新上报图片 · 待分析', 120),
                'time': received_at.astimezone().strftime('%Y-%m-%d %H:%M:%S'),
                'time_utc': received_at.isoformat(timespec='milliseconds').replace('+00:00', 'Z'),
                'image': parse_image(data.get('image')),
            }
        except (ValueError, RecursionError) as exc:
            self.send_json(400, {'error': str(exc)})
            return
        with LOCK:
            EVENTS.append(event)
            del EVENTS[:-MAX_EVENTS]
        self.send_json(201, {'id': event['id'], 'status': 'accepted', 'mode': 'demo'})

    def serve_knowledge(self, operation, *, data=None, after='', lesson_id=''):
        protected = self.server.protect_writes or self.server.swarm is not None
        try:
            if operation == 'search':
                query = field(data, 'query', None, 600)
            elif operation == 'review':
                action = data.get('action')
                if action not in ('approve', 'reject'):
                    raise ValueError('请选择审核通过或拒绝')
                if protected:
                    if not self.operator_authorized():
                        return self.send_json(403, {'error': '当前操作需要认证'})
                    reviewer = '部署授权操作席'
                else:
                    reviewer = field(data, 'reviewer', None, 64)
            store = self.server.knowledge_store()
            if operation == 'lessons':
                lessons, cursor = store.pending_lessons(after)
                result = {'lessons': lessons, 'next_cursor': cursor}
                if protected:
                    result['review_authorization'] = 'operator'
            elif operation == 'search':
                results = []
                for hit in store.search(query):
                    document = store.get_document(hit['document_id'], int(hit['version']))
                    if document is None:
                        raise RagError('Cited version is missing')
                    results.append({**hit, 'title': document['title'], 'text': document['body'],
                                    'source': document['source'], 'category': document['category']})
                result = {'results': results}
            else:
                status = store.review_lesson(lesson_id, approve=action == 'approve', reviewer=reviewer)
                result = {'document_id': lesson_id, 'status': status}
        except ValueError as exc:
            self.send_json(400, {'error': str(exc)})
        except ReviewConflict:
            self.send_json(409, {'error': '该经验已完成审核，请刷新列表', 'code': 'review_conflict'})
        except IndexNotReady:
            self.send_json(503, {'error': '请先为当前模型构建知识索引', 'code': 'index_not_ready'})
        except EmbeddingError:
            self.send_json(502, {'error': '嵌入服务不可用，请检查模型配置后重试', 'code': 'embedding_error'})
        except (RagError, OSError, sqlite3.Error) as exc:
            logging.getLogger(__name__).warning('Knowledge service unavailable: %s', exc)
            self.send_json(503, {'error': '维护知识服务不可用，请检查知识库配置', 'code': 'knowledge_unavailable'})
        else:
            self.send_json(200, result)

    def operator_authorized(self):
        return auth.authorized(self)

    def serve_swarm(self):
        if self.server.swarm is None:
            return self.send_json(503, {'error': self.server.live_error})
        from agent_runtime.api import serve
        return serve(self)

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

    def capture_evidence(self):
        # Require a non-simple request even when the caller supplies no Origin header.
        if self.headers.get('X-RoadWatch-Capture') != '1' or not self.same_origin():
            self.send_json(403, {'error': '抓拍请求须来自中台同源页面或带抓拍请求头的 API 客户端',
                                 'code': 'capture_origin'})
            return
        if self.headers.get('Content-Length', '0') != '0' or self.headers.get('Transfer-Encoding'):
            self.send_json(400, {'error': '抓拍接口需要空请求体'})
            return
        robot = self.server.robot
        try:
            image = robot.capture()
            if len(image.data) > self.server.settings['evidence.max_image_bytes']:
                return self.send_json(413, {'error': '抓拍图像超过证据大小限制'})
            evidence = self.server.evidence.capture(robot.config, image)
        except CaptureError as exc:
            code = {
                'offline': 503, 'disabled': 503, 'stale': 409, 'no_image': 409,
                'timeout': 504,
            }.get(exc.code, 502)
            self.send_json(code, {'error': str(exc), 'code': exc.code})
        except (OSError, sqlite3.Error) as exc:
            self.evidence_storage_error(exc)
        else:
            self.send_json(201, evidence)

    def report_evidence(self, data):
        evidence_id = data.pop('evidence_id')
        if not isinstance(evidence_id, str) or not EVIDENCE_ID.fullmatch(evidence_id):
            self.send_json(400, {'error': '证据编号无效'})
            return
        try:
            event, created = self.server.evidence.report(evidence_id, validate_annotation(data, report=True))
        except ValueError as exc:
            self.send_json(400, {'error': str(exc)})
        except EvidenceConflict as exc:
            self.send_json(409, {'error': str(exc)})
        except EvidenceImageError as exc:
            self.send_json(409, {'error': str(exc), 'code': 'evidence_image_invalid'})
        except (OSError, sqlite3.Error) as exc:
            self.evidence_storage_error(exc)
        else:
            if event is None:
                self.send_json(404, {'error': '证据不存在'})
            else:
                self.send_json(201 if created else 200, {
                    'id': event['id'], 'status': 'accepted', 'event': event,
                    'mode': 'mock' if event['source_type'] == 'mock_robot' else 'real',
                })

    def write_charts(self, action, charts, revision, force):
        global CHART_REVISION
        with LOCK:
            stale = revision is not None and revision != CHART_REVISION and not force
            if not stale:
                if action == 'reset':
                    CHARTS.clear()
                CHARTS.update(charts)
                CHART_REVISION += 1
            snapshot = {'revision': CHART_REVISION, 'charts': dict(CHARTS)}
        if stale:
            snapshot['error'] = 'chart revision changed'
        self.send_json(409 if stale else 200, snapshot)

class RoadWatchServer(ThreadingHTTPServer):
    def __init__(self, address, robot_config, evidence_root=None, rag_store=None, settings=None):
        self.settings = settings or load(overrides={'server.host': address[0], 'server.port': address[1]})
        s = self.settings
        if s['security.mode'] == 'local_trusted' and address[0] not in ('localhost', '127.0.0.1'):
            raise ValueError('local_trusted requires loopback binding')
        self.sessions = auth.Sessions(s)
        self.protect_writes = s['security.mode'] != 'token' or s['swarm.enabled'] or s.profile == 'production'
        check_storage(s, evidence_root)
        from roadwatch_rag.embeddings import ApiEmbedder
        ApiEmbedder.from_env(s)
        self.evidence = EvidenceStore(evidence_root or s['evidence.data_dir'])
        self.rag_store = rag_store
        self.rag_lock = threading.Lock()
        self.live_error = live_problem(s)
        self.swarm = None
        super().__init__(address, Handler)
        self.robot = RobotGateway(robot_config)
        if not self.live_error:
            from agent_runtime.runtime import Runtime
            self.swarm = Runtime(s['storage.swarm_dir'], self.evidence, self.knowledge_store, settings=s, robot=self.robot)
        self.robot.start()

    def knowledge_store(self):
        with self.rag_lock:
            if self.rag_store is None:
                if not Path(self.settings['rag.db_path']).is_file():
                    raise IndexNotReady('Initialize the knowledge database with the RAG CLI')
                try:
                    self.rag_store = RagStore.from_env(self.settings)
                except ValueError as exc:
                    raise RagError('Invalid RAG environment settings') from exc
            return self.rag_store

    def server_close(self):
        if getattr(self, 'swarm', None):
            self.swarm.close()
        if hasattr(self, 'robot'):
            self.robot.close()
        super().server_close()


def stop_on_sigterm(_signum, _frame):
    raise KeyboardInterrupt


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--host', default=None)
    parser.add_argument('--port', type=int, default=None)
    args = parser.parse_args()
    try:
        settings = load(overrides={'server.' + k: v for k,v in vars(args).items() if v is not None})
        args.host, args.port = settings['server.host'], settings['server.port']
        robot_config = RobotConfig.from_env(settings)
    except ValueError as exc:
        parser.error(str(exc))
    logging.basicConfig(level=settings["logging.level"], format='%(asctime)s %(levelname)s %(message)s')
    if settings["security.mode"] == "token" and args.host not in ('127.0.0.1', 'localhost'):
        print('WARNING: demo server has no authentication or TLS. Use an isolated trusted LAN only.')
    if settings.conflicts:
        logging.info('Configuration overrides: %s', ', '.join(settings.conflicts))
    server = RoadWatchServer((args.host, args.port), robot_config, settings=settings)
    logging.info('profile=%s auth=%s live=%s', settings.profile, settings['security.mode'], server.live_error or 'enabled')
    signal.signal(signal.SIGTERM, stop_on_sigterm)
    print(f'RoadWatch Demo: http://{args.host}:{server.server_port}/', flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
