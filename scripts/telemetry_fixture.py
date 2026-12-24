"""Synthetic, loopback-only Pi / Go2 status provider. No device or control endpoints."""
import argparse
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
from time import monotonic

TEMPLATE = Path(__file__).with_name('telemetry_snapshot.json').read_text()
PATHS = {'tunnel': '/snapshot', 'go2': '/api/v1/live?channel=snapshot'}
ZONE = timezone(timedelta(hours=8))


def sample(now, *, gas_at=None, alarms=()):
    payload = json.loads(TEMPLATE)
    payload['gas']['time'] = (gas_at or now).astimezone(ZONE).isoformat()
    images = payload['images']
    images['time'] = now.astimezone(ZONE).isoformat()
    for key, delta in [('rgb1', 0), ('rgb2', 50), ('thermal', 100)]:
        images['times'][key] = (now - timedelta(milliseconds=delta)).astimezone(ZONE).isoformat()
    payload['controls']['alarms'] = list(alarms)
    payload['controls']['buzzer'] = bool(alarms)
    return payload


class Demo:
    """Each 48-second cycle includes interruption, three episodes and muted preview."""
    def __init__(self):
        self.start = monotonic()
        self.epoch = datetime.now(ZONE) - timedelta(milliseconds=200)

    def __call__(self):
        tick = int(monotonic() - self.start)
        elapsed = tick % 48
        now = self.epoch + timedelta(seconds=tick)
        if 40 <= elapsed < 43:
            return None
        payload = sample(now, gas_at=now - timedelta(seconds=elapsed % 5))
        payload['images']['maximum_c'] = round(32.5 + elapsed / 10, 1)
        if 10 <= elapsed < 14:
            payload['gas'] = None
        elif elapsed == 14:
            payload['gas']['time'] = (now - timedelta(seconds=9)).isoformat()
        if 15 <= elapsed < 25:
            payload['gas']['readings']['co'].update(value='31', status='high_alarm', message='CO超限：31ppm>24ppm')
            payload['controls'].update(alarms=['co'], buzzer=True)
        elif 26 <= elapsed < 32:
            payload['images']['maximum_c'] = 49.5
            payload['controls'].update(alarms=['thermal'], buzzer=True)
        elif 33 <= elapsed < 45:
            payload['controls'].update(alarms=['smoke'], buzzer=elapsed < 37)
        elif elapsed >= 46:
            payload.update(recording=False, controls=None)
        return payload


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path != self.server.route:
            self.send_error(404)
            return
        data = self.server.snapshot()
        body = json.dumps(data, allow_nan=False).encode()
        self.send_response(200 if data is not None else 503)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


def provider(snapshot, source='tunnel', port=0):
    server = ThreadingHTTPServer(('127.0.0.1', port), Handler)
    server.snapshot = snapshot
    server.route = PATHS[source]
    return server


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', choices=PATHS, default='tunnel')
    parser.add_argument('--port', type=int, default=18877)
    args = parser.parse_args()
    with provider(Demo(), args.source, args.port) as http:
        print(f'合成快照 · {args.source} · 回环端口 {http.server_port} · 每 48 秒重复，按 Ctrl+C 停止', flush=True)
        try:
            http.serve_forever()
        except KeyboardInterrupt:
            pass
