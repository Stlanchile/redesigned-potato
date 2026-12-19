"""Read-only TRON1 camera bridge client and shared latest-frame cache."""
import http.client
import json
import logging
import math
from roadwatch_config import load
import re
import socket
import struct
import threading
import time
import zlib
from collections import deque
from contextlib import contextmanager, suppress
from dataclasses import dataclass
from typing import Protocol
from roadwatch_time import utc_now
from urllib.parse import urlsplit

MAX_FRAME_BYTES = 32 * 1024 * 1024
MAX_STATUS_BYTES = 64 * 1024
HEADER = struct.Struct('!BI')
HEARTBEAT = HEADER.pack(0, 0)
IMAGE_TYPES = {1: ('jpeg', 'image/jpeg'), 2: ('png', 'image/png')}
STREAM_TYPE = 'application/octet-stream'
LOG = logging.getLogger(__name__)


@dataclass(frozen=True)
class RobotConfig:
    robot_id: str = 'TRON1-01'
    enabled: bool = False
    base_url: str = 'http://10.192.1.2:8765'
    status_interval: float = 2
    connect_timeout: float = 3
    read_timeout: float = 10
    max_frame_age: float = 5
    reconnect_max_delay: float = 15
    source: str = 'robot'

    @classmethod
    def from_env(cls, settings=None):
        settings = settings or load()
        robot_id = settings['robot.id']
        if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_-]{0,63}', robot_id):
            raise ValueError('ROBOT_ID must be 1–64 URL-safe letters, digits, underscores or hyphens')
        enabled = settings['robot.enabled']
        source = settings['robot.source']
        if source not in ('robot', 'mock'):
            raise ValueError('ROBOT_SOURCE must be robot or mock')
        base_url = settings['robot.base_url']
        try:
            url = urlsplit(base_url)
            if (url.scheme != 'http' or not url.hostname or url.username is not None or
                    url.port == 0 or url.path not in ('', '/') or '?' in base_url or
                    '#' in base_url or re.search(r'\s', base_url)):
                raise ValueError
        except ValueError:
            raise ValueError('ROBOT_BASE_URL must be an HTTP origin, e.g. http://127.0.0.1:18765') from None

        values = {}
        for name in ('status_interval', 'connect_timeout', 'read_timeout',
                     'max_frame_age', 'reconnect_max_delay'):
            key = 'ROBOT_' + name.upper()
            value = settings['robot.' + name]
            if not math.isfinite(value) or not 0 < value <= 3600:
                raise ValueError(f'{key} must be a number greater than 0 and at most 3600')
            values[name] = value
        return cls(robot_id, enabled, base_url, source=source, **values)


@dataclass(frozen=True)
class Frame:
    sequence: int
    kind: int
    data: bytes
    received: float
    received_at: str


class InvalidFrame(ValueError):
    pass


class CaptureError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


@dataclass(frozen=True)
class Capture:
    mime: str
    data: bytes
    requested_at: str
    received_at: str
    topic: str | None
    source_capture_time: str | None = None  # Authoritative UTC only, never bridge receipt time.


class Camera(Protocol):
    @property
    def config(self) -> RobotConfig: ...
    def capture(self) -> Capture: ...


class CachedStatus(Protocol):
    @property
    def config(self) -> RobotConfig: ...
    def status(self) -> dict: ...


def valid_jpeg(data):
    if not (data.startswith(b'\xff\xd8\xff') and data.endswith(b'\xff\xd9')):
        return False
    dimensions = False
    offset = 2
    while offset < len(data) - 2 and data[offset] == 0xFF:
        while offset < len(data) and data[offset] == 0xFF:
            offset += 1
        if offset + 3 > len(data) - 2:
            return False
        marker = data[offset]
        if marker in (0, 1, 0xD8, 0xD9) or 0xD0 <= marker <= 0xD7:
            return False
        size = int.from_bytes(data[offset + 1:offset + 3], 'big')
        end = offset + 1 + size
        if size < 2 or end > len(data) - 2:
            return False
        if 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC):
            if size < 11:
                return False
            height, width, components = struct.unpack_from('!HHB', data, offset + 4)
            dimensions = bool(width and height and components and size == 8 + 3 * components)
        if marker == 0xDA:
            components = data[offset + 3] if size >= 8 else 0
            return dimensions and components > 0 and size == 6 + 2 * components and end < len(data) - 2
        offset = end
    return False


def valid_png(data):
    if not data.startswith(b'\x89PNG\r\n\x1a\n'):
        return False
    view = memoryview(data)
    offset, has_data = 8, False
    while offset + 12 <= len(data):
        size, kind = struct.unpack_from('!I4s', view, offset)
        end = offset + 8 + size
        if end + 4 > len(data):
            return False
        if zlib.crc32(view[offset + 4:end]) != struct.unpack_from('!I', view, end)[0]:
            return False
        if offset == 8:
            if kind != b'IHDR' or size != 13 or not all(struct.unpack_from('!II', view, offset + 8)):
                return False
        elif kind == b'IHDR':
            return False
        if kind == b'IDAT' and size:
            has_data = True
        if kind == b'IEND':
            return has_data and not size and end + 4 == len(data)
        offset = end + 4
    return False


def read_exact(response, size, deadline, *, between_frames=False):
    data = bytearray()
    while len(data) < size:
        if time.monotonic() >= deadline:
            raise TimeoutError('incomplete robot frame timed out')
        try:
            chunk = response.read1(min(size - len(data), 64 * 1024))
        except http.client.IncompleteRead as exc:
            raise InvalidFrame('truncated HTTP body in robot stream') from exc
        if not chunk:
            if not data and between_frames:
                raise EOFError('robot closed the video stream')
            raise InvalidFrame('truncated robot frame')
        data.extend(chunk)
    if time.monotonic() >= deadline:
        raise TimeoutError('incomplete robot frame timed out')
    return bytes(data)


def status_fields(data):
    if not isinstance(data, dict) or type(data.get('fresh')) is not bool:
        raise ValueError('invalid robot status (fresh must be a boolean)')
    result = {'fresh': data['fresh']}
    for name in ('topic', 'codec', 'ros_format'):
        value = data.get(name)
        result[name] = (value[:500].encode('utf-8', errors='replace').decode('utf-8')
                        if isinstance(value, str) else None)
    # Bridge errors can contain arbitrary paths, credentials or upstream URLs.
    result['last_error'] = 'bridge_error' if data.get('last_error') else None
    for name in ('frames', 'rejected', 'frame_bytes', 'ros_version'):
        value = data.get(name)
        if name == 'ros_version' and value in ('1', '2'):
            value = int(value)
        result[name] = value if type(value) is int and 0 <= value < 2**63 else None
    for name in ('fps', 'age_s'):
        value = data.get(name)
        result[name] = (value if isinstance(value, (int, float)) and
                        not isinstance(value, bool) and 0 <= value <= 2**53 else None)
    return result


def read_body(response, limit, timeout):
    if response.length is not None and response.length > limit:
        raise OverflowError('robot response exceeds size limit')
    deadline = time.monotonic() + timeout
    payload = bytearray()
    while len(payload) <= limit:
        if time.monotonic() >= deadline:
            raise TimeoutError('robot response body timed out')
        chunk = response.read1(min(64 * 1024, limit + 1 - len(payload)))
        if not chunk:
            break
        payload.extend(chunk)
    if len(payload) > limit:
        raise OverflowError('robot response exceeds size limit')
    if response.length not in (0, None):
        raise ValueError('incomplete robot response body')
    return bytes(payload)


def read_status(response, timeout):
    if response.status != 200:
        raise ValueError(f'robot status returned HTTP {response.status}')
    return status_fields(json.loads(read_body(response, MAX_STATUS_BYTES, timeout)))


class RobotGateway:
    def __init__(self, config):
        self.config = config
        self._origin = urlsplit(config.base_url)
        self._changed = threading.Condition()
        self._stopped = threading.Event()
        self._sockets = set()
        self._threads = []
        self._frame: Frame | None = None
        self._arrivals: deque[float] = deque(maxlen=512)
        self._accepted = self._rejected = 0
        self._connection_sequence = 0
        self._status = {}
        self._checked_at = None
        self._http_reachable = None
        self._status_error = None
        self._stream_error = None
        self._stream_state = 'connecting' if config.enabled else 'disabled'
        self._retry_at = None
        self._reconnects = 0

    def start(self):
        if self.config.enabled and not self._threads and not self._stopped.is_set():
            for target in (self._poll_status, self._receive_video):
                thread = threading.Thread(target=target, name=target.__name__, daemon=True)
                self._threads.append(thread)
                thread.start()

    def close(self):
        with self._changed:
            self._stopped.set()
            for upstream in self._sockets:
                with suppress(OSError):
                    upstream.shutdown(socket.SHUT_RDWR)
            self._changed.notify_all()
        deadline = time.monotonic() + self.config.connect_timeout
        for thread in self._threads:
            if thread.ident is not None:
                thread.join(max(0, deadline - time.monotonic()))

    @contextmanager
    def _request(self, path, mime):
        if self._stopped.is_set():
            raise OSError('robot gateway stopped')
        # An origin-bound connection ignores environment proxies and never follows redirects.
        connection = http.client.HTTPConnection(self._origin.hostname, self._origin.port,
                                                timeout=self.config.connect_timeout)
        upstream = response = None
        try:
            connection.connect()
            upstream = connection.sock
            with self._changed:
                if self._stopped.is_set():
                    raise OSError('robot gateway stopped')
                self._sockets.add(upstream)
            upstream.settimeout(self.config.read_timeout)
            connection.request('GET', path, headers={'Accept': mime, 'Connection': 'close'})
            response = connection.getresponse()
            yield response
        finally:
            if upstream is not None:
                with self._changed:
                    self._sockets.discard(upstream)
            if response is not None:
                response.close()
            connection.close()

    def _poll_status(self):
        while not self._stopped.is_set():
            reachable, data, error = False, {}, None
            try:
                with self._request('/api/status', 'application/json') as response:
                    reachable = True
                    data = read_status(response, self.config.read_timeout)
            except (OSError, http.client.HTTPException, ValueError, OverflowError, RecursionError):
                error = 'robot status unavailable'
            with self._changed:
                if self._stopped.is_set():
                    return
                self._http_reachable, self._status, self._status_error = reachable, data, error
                self._checked_at = utc_now()
                self._changed.notify_all()
            self._stopped.wait(self.config.status_interval)

    def _receive_video(self):
        initial_delay = min(0.5, self.config.reconnect_max_delay)
        delay = initial_delay
        while not self._stopped.is_set():
            try:
                with self._request('/stream', STREAM_TYPE) as response:
                    if response.status != 200:
                        raise ValueError(f'robot stream returned HTTP {response.status}')
                    if response.headers.get_content_type() != STREAM_TYPE:
                        raise InvalidFrame('unexpected robot stream media type')
                    with self._changed:
                        self._stream_state, self._retry_at = 'streaming', None
                        self._connection_sequence = self._accepted
                        self._changed.notify_all()
                    # Wait for new data before publishing a frame from this connection.
                    while not self._stopped.is_set():
                        timeout = self.config.read_timeout
                        header = read_exact(response, HEADER.size, time.monotonic() + timeout,
                                            between_frames=True)
                        kind, size = HEADER.unpack(header)
                        if kind == 0 and size == 0:
                            continue
                        if kind not in IMAGE_TYPES or not 0 < size <= MAX_FRAME_BYTES:
                            raise InvalidFrame(f'invalid robot frame type {kind}, length {size}')
                        data = read_exact(response, size, time.monotonic() + timeout)
                        if not (valid_jpeg(data) if kind == 1 else valid_png(data)):
                            raise InvalidFrame(f'invalid {IMAGE_TYPES[kind][0].upper()} image')
                        now = time.monotonic()
                        with self._changed:
                            self._accepted += 1
                            self._frame = Frame(self._accepted, kind, data, now, utc_now())
                            self._arrivals.append(now)
                            self._stream_error = None
                            self._changed.notify_all()
                        delay = initial_delay
            except (OSError, EOFError, http.client.HTTPException, ValueError) as exc:
                with self._changed:
                    if self._stopped.is_set():
                        return
                    if isinstance(exc, InvalidFrame):
                        self._rejected += 1
                        error = 'invalid robot frame'
                    elif isinstance(exc, TimeoutError):
                        error = 'robot stream timed out'
                    else:
                        error = 'robot stream unavailable'
                    if self._stream_error != error:
                        LOG.warning('Robot video connection lost: %s', error)
                    self._stream_error = error
                    self._stream_state, self._retry_at = 'reconnecting', time.monotonic() + delay
                    self._reconnects += 1
                    self._arrivals.clear()
                    self._changed.notify_all()
                self._stopped.wait(delay)
                delay = min(delay * 2, self.config.reconnect_max_delay)

    def _frame_age(self, now):
        return now - self._frame.received if self._frame else None

    def _available_frame(self, now):
        frame = self._frame
        if (frame is not None and not self._stopped.is_set() and self._http_reachable and
                self._status.get('fresh') is True and self._stream_state == 'streaming' and
                now - frame.received <= self.config.max_frame_age and frame.sequence > self._connection_sequence):
            return frame
        return None

    def cached_frame_state(self):
        if not self.config.enabled:
            return 'ROBOT_DISABLED'
        if not self._changed.acquire(blocking=False):
            return 'ROBOT_UNKNOWN'
        try:
            mock = self.config.source == 'mock'
            if self._available_frame(time.monotonic()):
                return 'MOCK_FRAME_FRESH' if mock else 'FRAME_FRESH'
            return 'MOCK_NOT_READY' if mock else 'ROBOT_NOT_READY'
        finally:
            self._changed.release()

    def status(self):
        with self._changed:
            now = time.monotonic()
            frame, age = self._frame, self._frame_age(now)
            fresh = age is not None and age <= self.config.max_frame_age
            camera_fresh = self._status.get('fresh')
            if not self.config.enabled:
                state = 'disabled'
            elif self._http_reachable is None:
                state = 'connecting'
            elif not self._http_reachable:
                state = 'offline'
            elif self._available_frame(now):
                state = 'live'
            elif frame and not fresh:
                state = 'stale'
            elif camera_fresh is False:
                state = 'camera_unavailable'
            elif self._stream_state == 'reconnecting':
                state = 'reconnecting'
            else:
                state = 'waiting'
            arrivals = [t for t in self._arrivals if now - t < 2]
            fps = ((len(arrivals) - 1) / (arrivals[-1] - arrivals[0])
                   if len(arrivals) > 1 and arrivals[-1] > arrivals[0] else 0)
            return {
                'id': self.config.robot_id, 'name': 'TRON1', 'enabled': self.config.enabled,
                'source': self.config.source,
                'state': state, 'http_reachable': self._http_reachable,
                'status_checked_at': self._checked_at, 'camera_fresh': camera_fresh,
                'gateway_frame_fresh': fresh, 'max_frame_age_s': self.config.max_frame_age,
                'stream_state': self._stream_state, 'fps': round(fps, 1),
                'codec': IMAGE_TYPES[frame.kind][0] if frame else None,
                'frames': self._accepted, 'rejected': self._rejected,
                'frame_bytes': len(frame.data) if frame else 0,
                'received_at': frame.received_at if frame else None,
                'age_s': round(age, 3) if age is not None else None,
                'topic': self._status.get('topic'), 'ros_version': self._status.get('ros_version'),
                'source_status': dict(self._status) if self._status else None,
                'reconnects': self._reconnects,
                'retry_in_s': round(max(0, self._retry_at - now), 2) if self._retry_at else None,
                'status_error': self._status_error, 'stream_error': self._stream_error,
            }

    def latest(self):
        with self._changed:
            return self._available_frame(time.monotonic())

    def _capture_status(self):
        with self._request('/api/status', 'application/json') as response:
            try:
                status = read_status(response, self.config.read_timeout)
            except (ValueError, OverflowError, RecursionError) as exc:
                raise CaptureError('source_status', '无法确认机器人图像新鲜度') from exc
        age = status['age_s']
        if age is not None and age > self.config.max_frame_age:
            raise CaptureError('stale', '机器人摄像头画面已过期')
        if not status['fresh']:
            raise CaptureError('no_image', '机器人摄像头暂无有效图像')
        if age is None:
            raise CaptureError('source_status', '机器人状态未提供可用的图像帧龄')
        return status

    def capture(self) -> Capture:
        """Read the bridge's current original image. Status probes qualify the source."""
        if not self.config.enabled:
            raise CaptureError('disabled', '机器人接入未启用')
        requested_at = utc_now()
        started = time.monotonic()
        try:
            before = self._capture_status()
            with self._request('/api/frame', 'image/jpeg, image/png') as response:
                if response.status in (404, 409, 410, 503):
                    raise CaptureError('no_image', '机器人当前没有可抓拍的有效图像')
                if response.status != 200:
                    raise CaptureError('upstream', f'机器人抓拍接口返回 HTTP {response.status}')
                mime = response.headers.get_content_type()
                if (mime not in ('image/jpeg', 'image/png') or
                        response.headers.get('Content-Encoding', 'identity').lower() != 'identity'):
                    raise CaptureError('invalid_image', '机器人抓拍响应的图像类型无效')
                length = response.headers.get('Content-Length')
                if length is not None and (not length.isascii() or not length.isdecimal() or len(length) > 12):
                    raise CaptureError('invalid_image', '机器人抓拍响应的图像长度无效')
                data = read_body(response, MAX_FRAME_BYTES, self.config.read_timeout)
                received_at = utc_now()
            if not (valid_jpeg(data) if mime == 'image/jpeg' else valid_png(data)):
                raise CaptureError('invalid_image', '机器人抓拍返回了空白或无效图像')
            if before['age_s'] + time.monotonic() - started > self.config.max_frame_age:
                raise CaptureError('stale', '抓拍响应超过图像有效期')
            after = self._capture_status()
        except OverflowError as exc:
            raise CaptureError('too_large', '机器人抓拍图像超过 32 MiB') from exc
        except TimeoutError as exc:
            raise CaptureError('timeout', '机器人抓拍连接或读取超时') from exc
        except OSError as exc:
            raise CaptureError('offline', '机器人接口不可达') from exc
        except (http.client.HTTPException, ValueError) as exc:
            raise CaptureError('upstream', '机器人抓拍响应不完整或无法读取') from exc
        topic = before['topic'] if before['topic'] == after['topic'] else None
        return Capture(mime, data, requested_at, received_at, topic)

    def wait_for_frame(self, after, timeout):
        deadline = time.monotonic() + timeout
        with self._changed:
            while not self._stopped.is_set():
                now = time.monotonic()
                frame = self._available_frame(now)
                if frame is not None and frame.sequence > after:
                    return frame, False
                if now >= deadline:
                    break
                self._changed.wait(deadline - now)
            return None, self._stopped.is_set()
