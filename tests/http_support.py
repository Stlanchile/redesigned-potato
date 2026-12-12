"""Loopback fixtures for the HTTP integration tests."""

import json
import threading
from contextlib import closing, contextmanager
from http.client import HTTPConnection


@contextmanager
def running(server):
    worker = threading.Thread(target=server.serve_forever, kwargs={'poll_interval': 0.02})
    worker.start()
    try:
        yield server
    finally:
        server.shutdown()
        server.server_close()
        worker.join(2)


def request(server, method, path, headers=None, body=None, *, timeout=5):
    with closing(HTTPConnection('127.0.0.1', server.server_port, timeout=timeout)) as conn:
        conn.request(method, path, body, headers or {})
        with conn.getresponse() as response:
            return response.status, response.headers, response.read()


def json_request(server, method, path, payload=None, **headers):
    body = None
    if payload is not None:
        headers['Content-Type'] = 'application/json'
        body = json.dumps(payload).encode()
    status, meta, data = request(server, method, path, headers, body)
    if meta.get_content_type() == 'application/json':
        data = json.loads(data)
    return status, data
