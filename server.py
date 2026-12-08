#!/usr/bin/env python3
"""RoadWatch local demo. Standard library only. Not a production service."""
import argparse
import base64
import binascii
import json
import re
import threading
import uuid
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

INDEX = Path(__file__).with_name('index.html')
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
MAX_BODY = 4_500_000
ASSET_DIR = INDEX.parent / 'assets'
for name in ('mission-player.js', 'dispatch-studio.js', 'patrol-photos.js', 'patrol-film.js',
             'mission-player.css', 'dispatch-studio.css'):
    mime = 'text/css' if name.endswith('.css') else 'text/javascript'
    EVIDENCE_ROUTES['/assets/' + name] = (ASSET_DIR / name, mime + '; charset=utf-8')
for photo in EVIDENCE_DIR.glob('*.jpg'):
    EVIDENCE_ROUTES['/assets/demo-evidence/' + photo.name] = (photo, 'image/jpeg')
MAX_IMAGE = 3_200_000
MAX_EVENTS = 20
EVENTS = []
LOCK = threading.Lock()
IMAGE_RE = re.compile(r'data:image/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)\Z')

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

class Handler(BaseHTTPRequestHandler):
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
        path = urlsplit(self.path).path
        if path in ('/', '/index.html'):
            self.send_bytes(200, INDEX.read_bytes(), 'text/html; charset=utf-8')
        elif path == '/api/events':
            with LOCK:
                events = list(EVENTS)
            self.send_json(200, {'mode': 'demo', 'events': events})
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

    def do_POST(self):
        if urlsplit(self.path).path != '/api/events':
            self.send_json(404, {'error': 'not found'})
            return
        if self.headers.get_content_type() != 'application/json':
            self.send_json(415, {'error': 'Content-Type must be application/json'})
            return
        try:
            size = int(self.headers.get('Content-Length', '0'))
        except ValueError:
            self.send_json(400, {'error': 'invalid Content-Length'})
            return
        if not 0 < size <= MAX_BODY:
            self.send_json(413, {'error': 'request body too large or empty'})
            return
        try:
            data = json.loads(self.rfile.read(size).decode('utf-8'))
            if not isinstance(data, dict):
                raise ValueError('request must be a JSON object')
            event = {
                'id': 'EVT-API-' + uuid.uuid4().hex[:12].upper(),
                'source': field(data, 'source', 'TRON1-01', 64),
                'location': field(data, 'location', 'ST-01 · 待确认点位', 100),
                'title': field(data, 'title', '新上报图片 · 待分析', 120),
                'time': datetime.now().astimezone().strftime('%Y-%m-%d %H:%M:%S'),
                'image': parse_image(data.get('image')),
            }
        except (ValueError, UnicodeDecodeError) as exc:
            self.send_json(400, {'error': str(exc)})
            return
        with LOCK:
            EVENTS.append(event)
            del EVENTS[:-MAX_EVENTS]
        self.send_json(201, {'id': event['id'], 'status': 'accepted', 'mode': 'demo'})

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--host', default='127.0.0.1')
    parser.add_argument('--port', type=int, default=8765)
    args = parser.parse_args()
    if args.host not in ('127.0.0.1', 'localhost'):
        print('WARNING: demo server has no authentication or TLS. Use an isolated trusted LAN only.')
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    print(f'RoadWatch Demo: http://{args.host}:{args.port}/', flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
