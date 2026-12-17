#!/usr/bin/env python3
"""Repeatable, loopback-only Camera Bridge V0.1 protocol fixture."""
import argparse
import json
import struct
import threading
import time
import zlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HEADER = struct.Struct('!BI')
HEARTBEAT = HEADER.pack(0, 0)
JPEG = (Path(__file__).resolve().parents[1] / 'assets/demo-evidence/cabinet-after.jpg').read_bytes()


def png_image():
    def chunk(kind, data):
        return struct.pack('!I', len(data)) + kind + data + struct.pack('!I', zlib.crc32(kind + data))

    width, height = 96, 64
    pixels = b''.join(b'\x00' + bytes((30, 105 + y, 180)) * width for y in range(height))
    return (b'\x89PNG\r\n\x1a\n' +
            chunk(b'IHDR', struct.pack('!IIBBBBB', width, height, 8, 2, 0, 0, 0)) +
            chunk(b'IDAT', zlib.compress(pixels)) + chunk(b'IEND', b''))


PNG = png_image()
SCENARIOS = ('jpeg', 'png', 'idle', 'heartbeat', 'stale', 'disconnect', 'recover', 'silent',
             'bad-length', 'bad-type', 'bad-heartbeat', 'bad-image', 'bad-png', 'truncated',
             'status-error', 'bad-status', 'capture-stale', 'capture-invalid', 'capture-empty',
             'capture-type', 'capture-too-large', 'capture-frame-unavailable')


class MockHandler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, *_args):
        pass

    def send_data(self, code, data, mime='application/json'):
        self.send_response(code)
        self.send_header('Content-Type', mime)
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        mock = self.server
        with mock.lock:
            scenario = mock.scenario
        kind = 2 if scenario == 'png' else 1
        image = getattr(mock, 'image', PNG if kind == 2 else JPEG)
        if self.path == '/api/status':
            if scenario == 'status-error':
                self.send_data(503, b'{}')
                return
            if scenario == 'bad-status':
                self.send_data(200, b'{"fresh":"true"}')
                return
            fresh = scenario != 'idle'
            self.send_data(200, json.dumps({
                'fresh': fresh, 'frames': mock.frames, 'rejected': 0, 'fps': 12 if fresh else 0,
                'codec': ('png' if kind == 2 else 'jpeg') if fresh else None,
                'ros_format': 'mock compressed', 'frame_bytes': len(image) if fresh else 0,
                'age_s': (60 if scenario == 'capture-stale' else 0.02) if fresh else None,
                'topic': '/camera0/color/image_raw/compressed',
                'ros_version': 2, 'last_error': 'mock camera idle' if not fresh else '',
                'save_dir': '/mock/unused'
            }).encode())
        elif self.path == '/api/frame':
            with mock.lock:
                mock.frame_requests += 1
            if scenario in ('idle', 'capture-frame-unavailable'):
                self.send_data(503, b'{}')
            elif scenario == 'capture-too-large':
                self.close_connection = True
                self.send_response(200)
                self.send_header('Content-Type', 'image/jpeg')
                self.send_header('Content-Length', str(32 * 1024 * 1024 + 1))
                self.send_header('Connection', 'close')
                self.end_headers()
            else:
                payload = {'capture-invalid': b'\xff\xd8\xffgarbage\xff\xd9',
                           'capture-empty': b''}.get(scenario, image)
                mime = 'image/png' if kind == 2 or scenario == 'capture-type' else 'image/jpeg'
                self.send_data(200, payload, mime)
        elif self.path == '/stream':
            self.stream()
        else:
            self.send_data(404, b'{}')

    def http_chunk(self, data):
        self.wfile.write(f'{len(data):X}\r\n'.encode() + data + b'\r\n')

    def stream(self):
        mock = self.server
        self.close_connection = True
        self.connection.settimeout(0.5)
        with mock.lock:
            mock.connections += 1
            connection = mock.connections
            mock.active += 1
            mock.peak = max(mock.peak, mock.active)
        try:
            self.send_response(200)
            self.send_header('Content-Type', 'application/octet-stream')
            self.send_header('Transfer-Encoding', 'chunked')
            self.send_header('Connection', 'close')
            self.end_headers()
            sent = 0
            while not mock.stopping.is_set():
                with mock.lock:
                    scenario = mock.scenario
                if scenario == 'disconnect' or (scenario == 'recover' and connection == 1 and sent):
                    return  # Deliberately omit the HTTP chunk terminator.
                if scenario == 'silent':
                    mock.stopping.wait(mock.interval)
                    continue
                if scenario == 'bad-length':
                    self.http_chunk(HEADER.pack(1, 32 * 1024 * 1024 + 1))
                    return
                if scenario == 'bad-type':
                    self.http_chunk(HEADER.pack(3, 1))
                    return
                if scenario == 'bad-heartbeat':
                    self.http_chunk(HEADER.pack(0, 1))
                    return
                if scenario == 'truncated':
                    self.http_chunk(HEADER.pack(1, len(JPEG)) + JPEG[:23])
                    return

                # HTTP chunk boundaries deliberately split both the application
                # header and the payload. A heartbeat and part of a header share a chunk.
                image = {'png': PNG, 'bad-png': PNG[:-1] + b'\x00',
                         'bad-image': b'\xff\xd8\xffgarbage\xff\xd9'}.get(scenario, JPEG)
                kind = 2 if scenario in ('png', 'bad-png') else 1
                if (scenario in ('idle', 'heartbeat', 'status-error', 'bad-status') or
                        scenario == 'stale' and sent):
                    self.http_chunk(HEARTBEAT[:2])
                    self.http_chunk(HEARTBEAT[2:])
                else:
                    header = HEADER.pack(kind, len(image))
                    self.http_chunk(HEARTBEAT + header[:2])
                    self.http_chunk(header[2:4])
                    self.http_chunk(header[4:] + image[:7])
                    self.http_chunk(image[7:])
                    sent += 1
                    with mock.lock:
                        mock.frames += 1
                    if scenario in ('bad-image', 'bad-png'):
                        return
                mock.stopping.wait(mock.interval)
        except OSError:
            pass
        finally:
            with mock.lock:
                mock.active -= 1


class MockRobot(ThreadingHTTPServer):
    def __init__(self, port=0, scenario='jpeg', interval=0.08):
        super().__init__(('127.0.0.1', port), MockHandler)
        self.lock = threading.Lock()
        self.stopping = threading.Event()
        self.scenario = scenario
        self.interval = interval
        self.frames = self.connections = self.active = self.peak = 0
        self.frame_requests = 0

    def choose(self, scenario):
        with self.lock:
            self.scenario = scenario

    def server_close(self):
        self.stopping.set()
        super().server_close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=18765)
    parser.add_argument('--scenario', choices=SCENARIOS, default='jpeg')
    args = parser.parse_args()
    with MockRobot(args.port, args.scenario) as mock:
        print(f'Mock Robot: http://127.0.0.1:{mock.server_port}', flush=True)
        try:
            mock.serve_forever()
        except KeyboardInterrupt:
            pass
