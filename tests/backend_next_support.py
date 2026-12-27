"""Independent loopback HTTP client and synthetic camera/sensor inputs."""

import base64
import json
from contextlib import ExitStack
from datetime import datetime, timezone
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from pathlib import Path
from secrets import token_urlsafe
from tempfile import TemporaryDirectory
from time import monotonic, sleep
from urllib.parse import parse_qsl, urlencode, urlsplit
from uuid import uuid4

from http_support import request, running
from PIL import Image, ImageDraw

from roadwatch_config import load
from roadwatch_time import utc_now
from robot_gateway import RobotConfig
from scripts.telemetry_fixture import sample
from server import RoadWatchServer

HOST = '127.0.0.1'
PREFIX = '/api/backend-next/'
TERMINAL = 'TRON1-SIM'
TRACE = {}
OBSERVED = {}
WIRES = []


def uid():
    return str(uuid4())


def photo():
    image = Image.new('RGB', (96, 64), '#7e8a91')
    ImageDraw.Draw(image).line([(10, 20), (50, 44), (72, 30)], fill='#202a31', width=3)
    buf = BytesIO()
    image.save(buf, 'JPEG')
    return buf.getvalue()


def wait(test, timeout=7):
    end = monotonic() + timeout
    while monotonic() < end:
        result = test()
        if result:
            return result
        sleep(0.04)
    raise AssertionError('未在时限内观察到预期的服务端状态')


class Upstream(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        source = self.server
        mime = 'application/json'
        if self.path == '/stream':
            from robot_gateway import HEADER, STREAM_TYPE

            body = HEADER.pack(1, len(source.jpeg)) + source.jpeg
            mime = STREAM_TYPE
        elif self.path == '/api/status':
            body = json.dumps(dict(fresh=True, age_s=0.01, codec='jpeg', topic='fixture')).encode()
        elif self.path == '/api/frame':
            body, mime = source.jpeg, 'image/jpeg'
        elif self.path in ('/sim', '/snapshot'):
            source.calls += 1
            if hold := getattr(source, 'hold', None):
                source.hold = None
                hold[0].set()
                hold[1].wait(3)
            if source.frame is None:
                return self.send_error(503)
            body = json.dumps(source.frame).encode()
        elif self.path == '/rgb1':
            body = json.dumps(
                dict(
                    images=dict(
                        image=base64.b64encode(source.jpeg).decode(), rgb1=True, times=dict(rgb1=utc_now())
                    )
                )
            ).encode()
        else:
            return self.send_error(404)
        self.send_response(200)
        self.send_header('Content-Type', mime)
        if self.path != '/stream':
            self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        try:
            self.wfile.write(body)
            while self.path == '/stream':
                sleep(0.08)
                self.wfile.write(body)
        except ConnectionError:
            return


class Seat:
    def __init__(self, server, password):
        self.server = server
        self.origin = f'http://{HOST}:{server.server_port}'
        code, meta, _ = request(
            server, 'POST', '/auth/login', {'Origin': self.origin}, urlencode({'password': password})
        )
        assert code == 303
        self.headers = {'Origin': self.origin, 'Cookie': meta['Set-Cookie'].split(';')[0]}

    def call(self, path, body=None, status=200, *, reason=None, headers=None, raw=False):
        url = path if path.startswith('/') else PREFIX + path
        method = 'GET' if body is None else 'POST'
        head = self.headers | {'Content-Type': 'application/json'} | (headers or {})
        if path.endswith('/captures'):
            head['X-RoadWatch-Capture'] = '1'
        code, meta, payload = request(
            self.server, method, url, head, json.dumps(body).encode() if body is not None else None, timeout=15
        )
        assert meta['X-Request-ID']
        if code >= 400:
            assert meta['X-RoadWatch-Error-Code'] and meta['X-RoadWatch-Recovery']
        assert code == status and (not reason or meta['X-RoadWatch-Error-Code'] == reason), (
            method,
            path.split('?')[0],
            code,
            meta['X-RoadWatch-Error-Code'],
            payload[:160],
        )
        if url.startswith(PREFIX):
            uri = urlsplit(url)
            OBSERVED.setdefault((method, uri.path), set()).add(code)
            mime = meta.get_content_type()
            if mime == 'text/event-stream':
                output = [json.loads(row[6:]) for row in payload.decode().splitlines() if row.startswith('data: ')]
            elif mime == 'application/json' and (not raw or code >= 400):
                output = json.loads(payload)
            elif mime == 'text/csv':
                output = payload.decode()
            else:
                output = None
            # No cookies, passwords, request IDs or raw binary responses.
            WIRES.append(
                dict(
                    method=method,
                    route=uri.path,
                    status=code,
                    mime=mime,
                    input=(body if body is not None else dict(parse_qsl(uri.query))) if code < 400 else None,
                    output=output,
                    code=meta['X-RoadWatch-Error-Code'],
                    recovery=meta['X-RoadWatch-Recovery'],
                )
            )
        return payload if raw else json.loads(payload)

    def post(self, route, version=0, *, expect=200, error=None, **body):
        data = dict(action_id=uid(), expected_version=version) | body
        return self.call(route, data, expect, reason=error)

    def plan(self, **patch):
        body = dict(
            action='create',
            template='exercise-five-v1',
            title='五区演练',
            terminal_id=TERMINAL,
            frequency='once',
            start=utc_now(),
            timezone='Asia/Shanghai',
        )
        return self.post('plans', **(body | patch))

    def create(self):
        plan = self.plan()
        due = self.post('schedule', plan['version'], id=plan['id'])
        return due['instances'][0]['mission_id']

    def mission(self, mid, action=None, resource='actions', **params):
        url = '/api/missions/' + mid
        state = self.call(url)
        payload = dict(expected_revision=state['revision'], action_id=uid(), **params)
        if action:
            payload['action'] = action
        result = self.call(url + '/' + resource, payload, 200 if resource == 'actions' else 201)
        assert result['revision'] == state['revision'] + 1
        return result

    def bind(self, mid):
        return self.post(
            'bindings',
            action='bind',
            mission_id=mid,
            target_id='EX-ENV',
            source_id=TERMINAL,
            generation='exercise-1',
        )

    def upload(self, mid, point, kind, name, raw, *, expect=200, **optional):
        body = dict(
            mission_id=mid,
            target_id=point,
            kind=kind,
            source_id=TERMINAL,
            origin='synthetic',
            name=name,
            action='upload',
            sampled_at=utc_now(),
            content=base64.b64encode(raw).decode(),
            sha256=sha256(raw).hexdigest(),
        )
        return self.post('files', expect=expect, **(body | optional))


def reviewed(seat, mid, eid):
    job = seat.post(
        'detections', action='create', mission_id=mid, input_id=eid, adapter='structured', stage='edge'
    )
    result = dict(
        coordinates='pixel-xywh',
        boxes=[dict(label='crack', confidence=0.8, bbox=[9, 8, 32, 19])],
        meters=[dict(id='V1', unit='V', value=220)],
        lamps=[dict(id='red', state='on')],
    )
    seat.post(
        'detections',
        1,
        action='receive',
        id=job['id'],
        model_version='fixture-set-v1',
        parameters={'threshold': 0.5},
        result=result,
        input_sha256=job['input_sha256'],
    )
    result['meters'][0]['value'] = 221
    result['boxes'][0]['bbox'][0] = 8
    return seat.post('detections', 2, action='review', id=job['id'], result=result, reason='逐项人工复核')


class Scene:
    def __init__(self, case, *, enabled=True, use_bridge=False, closure=False, launch=True):
        self.stack = case.enterContext(ExitStack())
        self.root = Path(self.stack.enter_context(TemporaryDirectory()))
        source = self.source = self.stack.enter_context(running(ThreadingHTTPServer((HOST, 0), Upstream)))
        source.frame, source.calls, source.jpeg = sample(datetime.now(timezone.utc)), 0, photo()
        source.frame['triggers'] = []
        self.gateway = source.server_port
        if use_bridge:
            from fusion01.bridge import simulator

            env = self.stack.enter_context(simulator(self.gateway))
            self.gateway = int(env['ROADWATCH_TELEMETRY_LOCAL_PORT'])
        self.password = token_urlsafe(24)
        self.options = {
            'security.mode': 'session',
            'security.login_password': self.password,
            'security.session_secret': token_urlsafe(40),
            'security.secure_cookie': False,
            'server.dashboard_mode': 'external',
            'robot.enabled': True,
            'robot.source': 'mock',
            'robot.id': TERMINAL,
            'robot.base_url': f'http://{HOST}:{self.gateway}',
            'telemetry.enabled': True,
            'telemetry.origin': 'synthetic',
            'telemetry.purpose': 'exercise',
            'telemetry.source_id': TERMINAL,
            'telemetry.generation': 'exercise-1',
            'telemetry.robot_id': TERMINAL,
            'telemetry.local_port': self.gateway,
            'telemetry.interval_seconds': 0.2,
        }
        self.settings = load(self.root, {}, self.options)
        self.live = self.stack.enter_context(ExitStack())
        if launch:
            self.restart(enabled, closure)

    def restart(self, enabled=True, closure=False):
        self.live.close()
        server = RoadWatchServer(
            (HOST, 0),
            RobotConfig.from_env(self.settings),
            settings=self.settings,
            simulate_devices=True,
            backend_next=enabled,
            allow_shared_closure=closure,
        )
        self.server = self.live.enter_context(running(server))
        self.a, self.b = Seat(server, self.password), Seat(server, self.password)
        assert self.a.headers['Cookie'] != self.b.headers['Cookie']

    def send(
        self, mid, *, gas=False, flags=(), peak=32, sound=False, fault=False, low=False, centered=True, extra=None
    ):
        now = datetime.now(timezone.utc)
        frame = sample(now)
        frame['images']['times']['thermal'] = now.isoformat()
        frame['images']['maximum_c'] = peak
        frame['triggers'] = list(flags)
        channels = {
            'gas': ['ch4', 'co', 'h2s'],
            'low': ['o2'],
            'heat': ['thermal'],
            'smoke': ['smoke'],
            'fault': [],
        }
        frame['controls'].update(
            alarms=[c for f in flags for c in channels[f]],
            buzzer=sound,
            gimbal=sound,
            centered=centered and not sound,
        )
        if extra:
            frame['controls'].update(extra)
        if gas:
            for k, v in [('ch4', 39), ('co', 30), ('h2s', 13)]:
                frame['gas']['readings'][k]['value'] = v
        if low:
            frame['gas']['readings']['o2']['value'] = 18.6
        if fault:
            for row in frame['gas']['readings'].values():
                row.update(status='timeout', value=None)
        self.source.frame = frame
        stamp = now.isoformat(timespec='microseconds').replace('+00:00', 'Z')
        wait(lambda: self.a.call('/api/telemetry/latest')['channels']['thermal']['sampled_at'] == stamp)
        return self.b.call('alarms?mission_id=' + mid)

    def sequence(self, mid):
        self.send(mid)
        first = self.send(mid, flags=['gas'])
        assert not first['buzzers']
        ringing = self.send(mid, flags=['gas'], gas=True, sound=True)
        assert ringing['confirmed_count'] == 1
        tail = self.send(mid, gas=True, sound=True)
        assert not tail['buzzers'][0]['stopped_at']
        normal = self.send(mid)
        assert normal['buzzers'][0]['stopped_at']
        cold = self.send(mid, flags=['heat'], peak=45)
        assert [e['kind'] for e in cold['events']] == ['gas']
        hot = self.send(mid, peak=45.1)
        assert hot['events'][-1]['kind'] == 'heat' and hot['confirmed_count'] == 1
        smoke = self.send(mid, flags=['smoke'], peak=45.1, sound=True)
        assert smoke['confirmed_count'] == 2
        cleared = self.send(mid, peak=45.1)
        gas, heat, smoke = cleared['events']
        assert smoke['cleared_at'] and not heat['cleared_at']
        final = self.send(mid)
        assert len(final['alert_ids']) == 5 and final['confirmed_count'] == 2
        return final
