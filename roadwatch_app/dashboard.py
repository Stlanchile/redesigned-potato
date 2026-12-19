import base64
import binascii
import re
import sqlite3
import threading
import uuid
from datetime import datetime, timezone
from urllib.parse import parse_qs

MAX_BODY = 4_500_000
MAX_IMAGE = 3_200_000
MAX_LEGACY = 20
IMAGE_RE = re.compile(r'data:image/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)\Z')
LEGACY_EVENT_ID = re.compile(r'EVT-API-[0-9A-F]{12}\Z')

class InvalidDashboardInput(ValueError):
    """Only an explicitly raised field validation message can reach the caller."""


def parse_image(value):
    if not isinstance(value, str) or len(value) > MAX_BODY:
        raise InvalidDashboardInput('image must be a base64 data URL (JPEG / PNG / WebP)')
    m = IMAGE_RE.fullmatch(value)
    if not m:
        raise InvalidDashboardInput('invalid image data URL')
    try:
        raw = base64.b64decode(m.group(2), validate=True)
    except (ValueError, binascii.Error):
        raise InvalidDashboardInput('invalid base64') from None
    if not raw or len(raw) > MAX_IMAGE:
        raise InvalidDashboardInput('decoded image must be 1–3200000 bytes')
    kind = m.group(1)
    if not ((kind == 'jpeg' and raw.startswith(b'\xff\xd8\xff')) or
            (kind == 'png' and raw.startswith(b'\x89PNG\r\n\x1a\n')) or
            (kind == 'webp' and raw.startswith(b'RIFF') and raw[8:12] == b'WEBP')):
        raise InvalidDashboardInput('image header does not match MIME type')
    return value

def field(data, key, default, size):
    value = data.get(key, default)
    if not isinstance(value, str) or not value.strip() or len(value) > size:
        raise InvalidDashboardInput(f'{key} must be a nonempty string up to {size} characters')
    return value.strip()


def parse_charts(data):
    if data.keys() - {'action', 'charts', 'revision', 'force'}:
        raise InvalidDashboardInput('unknown request field')
    action = data.get('action', 'update')
    if action not in ('update', 'reset'):
        raise InvalidDashboardInput('action must be update or reset')
    force = data.get('force', False)
    revision = data.get('revision')
    if type(force) is not bool or ('revision' in data and (type(revision) is not int or revision < 0)):
        raise InvalidDashboardInput('force must be a boolean and revision a nonnegative integer')
    charts = data.get('charts', {})
    if not isinstance(charts, dict) or charts.keys() - {'day', 'week', 'radar'}:
        raise InvalidDashboardInput('charts must be an object containing day, week or radar')
    if action == 'update' and not charts:
        raise InvalidDashboardInput('update requires at least one chart')
    for key, chart in charts.items():
        radar = key == 'radar'
        series = ('current', 'previous') if radar else ('inspections', 'anomalies')
        count = 6 if radar else 7
        upper = 100 if radar else 1_000_000
        if not isinstance(chart, dict) or chart.keys() != {'labels', *series}:
            raise InvalidDashboardInput(f"{key} requires labels and {' and '.join(series)}")
        labels = chart['labels']
        if not isinstance(labels, list) or len(labels) != count:
            raise InvalidDashboardInput(f'{key}.labels must contain {count} strings')
        chart['labels'] = [field({'label': label}, 'label', None, 20) for label in labels]
        for label in chart['labels']:
            label.encode('utf-8')
        for name in series:
            values = chart[name]
            if (not isinstance(values, list) or len(values) != count or
                    any(type(value) is not int or not 0 <= value <= upper for value in values)):
                raise InvalidDashboardInput(f'{key}.{name} must contain {count} integers between 0 and {upper}')
    return action, charts, revision, force



class Dashboard:
    def __init__(self):
        self.lock = threading.Lock()
        self.events = []
        self.charts = {}
        self.revision = 0


class DashboardRoutes:
    def read_charts(self):
        state = self.server.dashboard
        with state.lock:
            snapshot = {'revision': state.revision, 'charts': dict(state.charts)}
        self.send_json(200, snapshot)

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
                self.send_json(400, {'error': '事件游标或每页数量无效'}, 'INVALID_CURSOR')
                return
        state = self.server.dashboard
        with state.lock:
            events = list(state.events)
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
        except (OSError, sqlite3.Error):
            delta['evidence_error'] = 'storage_error'
        events.extend(reported)
        events.sort(key=lambda event: datetime.fromisoformat(
            event.get('time_utc', event['time'])).astimezone(timezone.utc))
        self.send_json(200, {'mode': 'mixed' if reported or cursor else 'demo', 'events': events, **delta})

    def write_dashboard(self, path):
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
        except InvalidDashboardInput as exc:
            return self.send_json(400, {'error': str(exc)}, 'INVALID_REQUEST')
        except (UnicodeError, RecursionError):
            return self.send_json(400, {'error': '输入格式无效'}, 'INVALID_REQUEST')
        state = self.server.dashboard
        self.write_started = True
        with state.lock:
            state.events.append(event)
            del state.events[:-MAX_LEGACY]
        self.send_json(201, {'id': event['id'], 'status': 'accepted', 'mode': 'demo'})

    def write_charts(self, action, charts, revision, force):
        state = self.server.dashboard
        with state.lock:
            stale = revision is not None and revision != state.revision and not force
            if not stale:
                self.write_started = True
                if action == 'reset':
                    state.charts.clear()
                state.charts.update(charts)
                state.revision += 1
            snapshot = {'revision': state.revision, 'charts': dict(state.charts)}
        if stale:
            snapshot['error'] = 'chart revision changed'
        self.send_json(409 if stale else 200, snapshot, 'REVISION_CONFLICT' if stale else None)
