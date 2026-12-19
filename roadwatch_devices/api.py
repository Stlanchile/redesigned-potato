import json
import re
import sqlite3
import time
from urllib.parse import parse_qsl, urlsplit

from .service import Problem, require

ROUTE = re.compile(r'/api/device-operations(?:/(DOP-[a-f0-9]{32})(?:/(actions|reviews|stream))?)?')


# Keep the v0.10 device code in the body. A read can seed the simulation
# or sweep timeouts, so storage faults here never advertise a safe retry.
REASONS = {
    'invalid_request': 'INVALID_REQUEST',
    'media_type': 'UNSUPPORTED_MEDIA_TYPE',
    'body_size': 'BODY_SIZE_INVALID',
    'not_found': 'NOT_FOUND',
    'simulation_disabled': 'SERVICE_UNAVAILABLE',
    'invalid_transition': 'STATE_CONFLICT',
    'invalid_evidence': 'INVALID_EVIDENCE',
    'action_conflict': 'ACTION_ID_CONFLICT',
    'expired': 'AUTHORIZATION_INVALID',
    'device_conflict': 'DEVICE_CONFLICT',
    'scope_conflict': 'AUTHORIZATION_INVALID',
    'revision_conflict': 'REVISION_CONFLICT',
    'storage_unavailable': 'STORAGE_UNAVAILABLE',
    'assessment_blocked': 'ASSESSMENT_BLOCKED',
}


class InvalidCursor(ValueError):
    pass


def number(value, minimum=0, maximum=9007199254740991):
    if not re.fullmatch('[0-9]{1,16}', value) or not minimum <= int(value) <= maximum:
        raise InvalidCursor
    return int(value)


def stream(handler, service, oid, cursor):
    events = service.read(oid, after=cursor)
    try:
        handler.connection.settimeout(12)
        handler.send_response(200)
        handler.send_header('Content-Type', 'text/event-stream')
        handler.send_header('Cache-Control', 'no-store')
        handler.streaming = True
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
        handler.interrupted = True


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
                return handler.send_json(201, handler.perform_write(service.review, oid, data))
            handler.send_json(200 if oid else 201, handler.perform_write(service.mutate, oid, data))
    except Problem as error:
        status, code = error.status, error.code
        reason = handler.auth_error if code == 'unauthorized' else REASONS.get(code)
    except InvalidCursor:
        status, code, reason = 400, 'invalid_request', 'INVALID_CURSOR'
    except (OSError, sqlite3.Error, json.JSONDecodeError):
        status, code, reason = 503, 'storage_unavailable', handler.storage_reason
    except (ValueError, RecursionError):
        status, code, reason = 400, 'invalid_request', 'INVALID_REQUEST'
    else:
        return
    unread = handler.command == 'POST' and not getattr(handler, 'body_read', False)
    respond = handler.reject_write if unread else handler.send_json
    try:
        respond(status, dict(error=code, code=code), reason)
    except ConnectionError:
        return
