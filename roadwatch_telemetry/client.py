"""Only the two status routes are addressable. No proxy, redirects or control headers."""
import errno
from http.client import HTTPConnection, HTTPException
import json
from selectors import DefaultSelector, EVENT_WRITE
import socket
from threading import Event, Lock, Timer
from time import monotonic

ROUTES = {'tunnel': '/snapshot', 'go2': '/api/v1/live?channel=snapshot'}
LIMIT = 65536


class Failed(Exception):
    pass


def reject_number(_):
    raise ValueError


def unique(pairs):
    result = dict(pairs)
    if len(pairs) != len(result):
        raise ValueError
    return result


def interrupt(sock):
    if sock is not None:
        try:
            sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass


class Client:
    def __init__(self, settings):
        self.port = settings['telemetry.local_port']
        self.route = ROUTES[settings['telemetry.provider']]
        self.timeout = settings['telemetry.timeout_seconds']
        self.stopped = Event()
        self.lock = Lock()
        self.socket = None

    def stop(self):
        self.stopped.set()
        with self.lock:
            interrupt(self.socket)

    def _connect(self, conn, deadline):
        # A local listener can be alive with a full accept queue. Register
        # the socket before connecting and bound each wait for stop().
        sock = conn.sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        with self.lock:
            if self.stopped.is_set():
                raise Failed('offline')
            self.socket = sock
        sock.setblocking(False)
        result = sock.connect_ex(('127.0.0.1', self.port))
        if result:
            if result not in (errno.EINPROGRESS, errno.EINTR, errno.EWOULDBLOCK):
                raise Failed('offline')
            with DefaultSelector() as events:
                events.register(sock, EVENT_WRITE)
                while not self.stopped.is_set():
                    remaining = deadline - monotonic()
                    if remaining <= 0:
                        raise Failed('timeout')
                    if events.select(min(.05, remaining)):
                        break
        if self.stopped.is_set() or sock.getsockopt(socket.SOL_SOCKET, socket.SO_ERROR):
            raise Failed('offline')
        sock.settimeout(self.timeout)

    def fetch(self):
        deadline = monotonic() + self.timeout
        conn = HTTPConnection('127.0.0.1', self.port, timeout=self.timeout)
        timer = None
        try:
            self._connect(conn, deadline)
            # Bound the whole request even if a server drips single header bytes.
            timer = Timer(max(0, deadline - monotonic()), interrupt, (conn.sock,))
            timer.daemon = True
            timer.start()
            conn.request('GET', self.route, headers={'Accept': 'application/json', 'Connection': 'close'})
            with conn.getresponse() as reply:
                # A shutdown during header parsing can look like a normal EOF.
                if monotonic() >= deadline:
                    raise Failed('timeout')
                if reply.status != 200:
                    raise Failed('http_error')
                if reply.headers.get_content_type() != 'application/json' or reply.getheader('Content-Encoding'):
                    raise Failed('invalid_response')
                if reply.length is not None and reply.length > LIMIT:
                    raise Failed('too_large')
                data = reply.read(LIMIT + 1)
                if len(data) > LIMIT:
                    raise Failed('too_large')
                if reply.length or monotonic() >= deadline:
                    raise Failed('timeout' if monotonic() >= deadline else 'invalid_response')
            payload = json.loads(data.decode(), parse_constant=reject_number, object_pairs_hook=unique)
            if not isinstance(payload, dict) or (payload and not payload.keys() & {'gas', 'images', 'controls', 'recording'}):
                raise Failed('invalid_response')
            return payload
        except (TimeoutError, OSError, HTTPException, ValueError, RecursionError, OverflowError) as exc:
            reason = 'offline' if isinstance(exc, OSError) else 'invalid_response'
            raise Failed('timeout' if monotonic() >= deadline or isinstance(exc, TimeoutError) else reason) from None
        finally:
            if timer and timer.ident is not None:
                timer.cancel()
                timer.join()
            with self.lock:
                self.socket = None
            conn.close()
