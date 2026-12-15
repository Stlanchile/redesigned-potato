import json
import re
import sqlite3
import time
from urllib.parse import parse_qsl, urlsplit

from .service import Problem, require

ROUTE = re.compile(r'/api/device-operations(?:/(DOP-[a-f0-9]{32})(?:/(actions|reviews|stream))?)?')


def number(value, minimum=0, maximum=9007199254740991):
    require(re.fullmatch('[0-9]{1,16}', value) and minimum <= int(value) <= maximum)
    return int(value)


def stream(handler, service, oid, cursor):
    events = service.read(oid, after=cursor)
    try:
        handler.connection.settimeout(12)
        handler.send_response(200)
        handler.send_header('Content-Type', 'text/event-stream')
        handler.send_header('Cache-Control', 'no-store')
        handler.end_headers()
        heartbeat = time.monotonic()
        while not service.closed.is_set() and handler.operator_authorized():
            for event in events:
                cursor = event['sequence']
                handler.wfile.write(f'id: {cursor}\ndata: {json.dumps(event)}\n\n'.encode())
            if time.monotonic() >= heartbeat:
                handler.wfile.write(b': heartbeat\n\n')
                heartbeat = time.monotonic() + handler.server.settings['sse.heartbeat_seconds']
            if service.closed.wait(.25):
                return
            events = service.read(oid, after=cursor)
    except (OSError, sqlite3.Error, Problem):
        return


def serve(handler, service):
    try:
        require(handler.operator_authorized(), 'unauthorized', 403)
        require(service, 'simulation_disabled', 404)
        url = urlsplit(handler.path)
        pairs = parse_qsl(url.query, keep_blank_values=True, strict_parsing=True, max_num_fields=3)
        query = dict(pairs)
        require(len(query) == len(pairs))
        get = handler.command == 'GET'
        if url.path == '/api/devices':
            require(get and not query)
            return handler.send_json(200, service.read(devices=True))
        match = ROUTE.fullmatch(url.path)
        require(match, 'not_found', 404)
        oid, resource = match.groups()
        if get and resource == 'stream':
            require(query.keys() <= {'after'})
            cursor = number(handler.headers.get('Last-Event-ID', query.get('after', '0')))
            return stream(handler, service, oid, cursor)
        if get:
            require(not resource and (not oid or not query))
            limit = number(query.pop('limit', '25'), 1, 100)
            require(query.keys() <= {'device_id', 'incident_id'})
            return handler.send_json(200, service.read(oid, limit=limit, **query))
        require(not query and (not oid or resource in ('actions', 'reviews')) and not handler.headers.get('Transfer-Encoding'))
        data = handler.read_json(16384)
        if data is not None:
            require(handler.operator_authorized(), 'unauthorized', 403)
            if resource == 'reviews':
                return handler.send_json(201, service.review(oid, data))
            handler.send_json(200 if oid else 201, service.mutate(oid, data))
    except Problem as error:
        status, code = error.status, error.code
    except (ValueError, RecursionError):
        status, code = 400, 'invalid_request'
    except ConnectionError:
        return
    except (OSError, sqlite3.Error):
        status, code = 503, 'storage_unavailable'
    else:
        return
    unread = handler.command == 'POST' and not getattr(handler, 'body_read', False)
    respond = handler.reject_write if unread else handler.send_json
    try:
        respond(status, dict(error=code, code=code))
    except ConnectionError:
        return
