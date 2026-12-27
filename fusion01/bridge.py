"""Loopback-only development bridge. The browser never talks to the simulator."""
import base64
from contextlib import closing, contextmanager
from datetime import datetime, timezone
from http.client import HTTPConnection, HTTPException
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from threading import Event, Thread

from robot_gateway import HEADER, STREAM_TYPE, valid_jpeg

HOST = '127.0.0.1'
SIM_ID = 'TRON1-SIM'
TRIGGERS = {
    'gas': ('ch4', 'co', 'h2s'), 'low': ('o2',), 'heat': ('thermal',),
    'ch4': ('ch4',), 'co': ('co',), 'h2s': ('h2s',), 'smoke': ('smoke',), 'fault': (),
}


def read(port, path):
    if path not in ('/sim', '/rgb1'):
        raise ValueError('Unknown simulator route')
    limit = 65536 if path == '/sim' else 5_000_000
    with closing(HTTPConnection(HOST, port, timeout=1.5)) as connection:
        connection.request('GET', path)
        with connection.getresponse() as response:
            if response.status != 200 or response.headers.get_content_type() != 'application/json':
                raise ValueError('No simulator response')
            body = response.read(limit + 1)
            if len(body) > limit or response.length:
                raise ValueError('Invalid simulator response size')
    return json.loads(body)


def age(stamp):
    seconds = (datetime.now(timezone.utc) - datetime.fromisoformat(stamp)).total_seconds()
    if not 0 <= seconds <= 5:
        raise ValueError('Simulator sample expired')
    return seconds


def picture(port):
    images = read(port, '/rgb1')['images']
    data = base64.b64decode(images['image'], validate=True)
    if images.get('rgb1') is not True or not valid_jpeg(data):
        raise ValueError('No RGB1 frame')
    return data, age(images['times']['rgb1'])


def snapshot(payload):
    """Translate V2.1 trigger names. Leave readings, timestamps, and errors to telemetry."""
    age(payload['images']['time'])
    flags = payload.get('triggers')
    controls = dict(payload['controls'])
    controls.pop('alarms', None)
    if isinstance(flags, list) and all(key in TRIGGERS for key in flags):
        controls['alarms'] = sorted({name for key in flags for name in TRIGGERS[key]})
    images = {k: payload['images'][k] for k in ('times', 'fps', 'maximum_c', 'rgb1', 'rgb2', 'thermal')}
    return dict(images=images, gas=payload.get('gas'), recording=payload.get('recording'), controls=controls)


class Bridge(BaseHTTPRequestHandler):
    timeout = 4

    def log_message(self, *args):
        pass

    def do_GET(self):
        source = self.server.source
        streaming = False
        try:
            mime = 'application/json'
            if self.path == '/snapshot':
                data = json.dumps(snapshot(read(source, '/sim')), allow_nan=False).encode()
            elif self.path in ('/api/status', '/api/frame', '/stream'):
                data, seconds = picture(source)
                if self.path == '/stream':
                    self.send_response(200)
                    self.send_header('Content-Type', STREAM_TYPE)
                    self.end_headers()
                    streaming = True
                    while not self.server.stopped.is_set():
                        self.wfile.write(HEADER.pack(1, len(data)) + data)
                        if self.server.stopped.wait(.35):
                            break
                        data, _ = picture(source)
                    return
                if self.path == '/api/status':
                    data = json.dumps(dict(fresh=True, age_s=seconds, codec='jpeg',
                                           frame_bytes=len(data), topic='simulation/v21/rgb1')).encode()
                else:
                    mime = 'image/jpeg'
            else:
                return self.send_error(404)
        except (OSError, HTTPException, KeyError, ValueError, TypeError, OverflowError, RecursionError):
            # Never append an HTTP error page to the framed stream.
            if not streaming:
                self.send_error(503)
            return
        self.send_response(200)
        self.send_header('Content-Type', mime)
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(data)


@contextmanager
def simulator(port):
    with ThreadingHTTPServer((HOST, 0), Bridge) as bridge:
        if bridge.server_port == port:
            raise ValueError('Simulator port conflicts with adapter')
        bridge.source = port
        bridge.stopped = Event()
        thread = Thread(target=bridge.serve_forever, daemon=True)
        thread.start()
        try:
            yield dict(
                ROADWATCH_ROBOT_ENABLED='true', ROADWATCH_ROBOT_ID=SIM_ID, ROADWATCH_ROBOT_SOURCE='mock',
                ROADWATCH_ROBOT_BASE_URL=f'http://{HOST}:{bridge.server_port}',
                ROADWATCH_ROBOT_STATUS_INTERVAL='1', ROADWATCH_ROBOT_RECONNECT_MAX_DELAY='3',
                ROADWATCH_TELEMETRY_ENABLED='true', ROADWATCH_TELEMETRY_PROVIDER='tunnel',
                ROADWATCH_TELEMETRY_LOCAL_PORT=str(bridge.server_port), ROADWATCH_TELEMETRY_GAS_TTL='5',
                ROADWATCH_TELEMETRY_ORIGIN='synthetic', ROADWATCH_TELEMETRY_PURPOSE='exercise',
                ROADWATCH_TELEMETRY_SOURCE_ID=SIM_ID, ROADWATCH_TELEMETRY_ROBOT_ID=SIM_ID,
            )
        finally:
            bridge.stopped.set()
            bridge.shutdown()
            thread.join()
