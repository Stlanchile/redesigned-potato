"""HTTP adapter for the existing threaded RoadWatch server."""

import json
import re
import sqlite3
import time
from urllib.parse import parse_qs, urlsplit

from evidence_store import EvidenceImageError
from .runtime import Conflict, ModelError

ROUTE = re.compile(
    r'/api/swarm/sessions(?:/(SWARM-[0-9a-f]{32})(?:/(messages|stream|report|actions|cancel|retry|spatial(?:/grid)?))?)?\Z'
)


def serve(handler):
    server = handler.server
    rt = server.swarm
    if rt is None:
        return handler.send_json(503, {'error': 'Live Swarm 未启用'})
    if not handler.operator_authorized():
        return handler.send_json(403, {'error': '当前操作需要认证'})
    url = urlsplit(handler.path)
    route = ROUTE.fullmatch(url.path)
    if not route:
        return handler.send_json(404, {'error': '未知 Swarm 接口'})
    sid, resource = route.groups()
    try:
        if handler.command == 'GET':
            if not sid:
                return handler.send_json(200, rt.list_sessions())
            if not resource:
                return handler.send_json(200, rt.get_session(sid))
            if resource in ('messages', 'report'):
                return handler.send_json(200, rt.records(sid, resource))
            if resource in ('spatial', 'spatial/grid'):
                from roadwatch_spatial import serve_spatial
                if url.query:
                    raise ValueError('不支持查询参数')
                with rt.db() as db:
                    state = json.loads(rt.row(db, sid)['initial'])
                return serve_spatial(handler, state=state, grid=resource == 'spatial/grid')
            if resource == 'stream':
                cursor = int(
                    handler.headers.get('Last-Event-ID') or parse_qs(url.query).get('after', ['0'])[0]
                )
                if not 0 <= cursor < 2**63:
                    raise ValueError('事件游标无效')
                events = rt.events(sid, cursor)
                return stream(handler, rt, sid, cursor, events)
        elif resource in (None, 'actions', 'retry', 'cancel'):
            data = handler.read_json(16384)
            if data is None:
                return
            if not sid:
                if (
                    data.keys() - {'incident_id', 'evidence_id', 'mode'}
                    or data.get('mode', 'live') != 'live'
                    or len(data.keys() & {'incident_id', 'evidence_id'}) != 1
                ):
                    raise ValueError('需要一个已上报的事件或证据编号')
                incident = data.get('incident_id')
                if 'evidence_id' in data:
                    if not isinstance(data['evidence_id'], str):
                        raise ValueError('证据编号无效')
                    record = rt.evidence.get(data['evidence_id'])
                    if not record or not record['event_id']:
                        raise KeyError('证据尚未上报')
                    incident = record['event_id']
                if not isinstance(incident, str):
                    raise ValueError('事件编号无效')
                return handler.send_json(201, rt.get_session(rt.create_session(incident)))
            if resource == 'actions':
                if (
                    data.keys()
                    - {
                        'action_id',
                        'session_id',
                        'work_order_id',
                        'expected_version',
                        'interrupt_id',
                        'action',
                        'note',
                        'evidence_refs',
                    }
                    or data.get('session_id', sid) != sid
                ):
                    raise ValueError('人工操作字段无效')
                rt.resume_session(sid, data)
            elif resource in ('cancel', 'retry'):
                rt.control(sid, resource)
            else:
                return handler.send_json(405, {'error': '方法无效'})
            return handler.send_json(202, rt.get_session(sid))
        return handler.send_json(405, {'error': '方法无效'})
    except KeyError as exc:
        handler.send_json(404, {'error': exc.args[0]})
    except (Conflict, EvidenceImageError) as exc:
        handler.send_json(409, {'error': str(exc)})
    except ValueError as exc:
        handler.send_json(400, {'error': str(exc)})
    except (sqlite3.Error, OSError):
        handler.send_json(503, {'error': 'Swarm 存储暂不可用'})
    except ModelError as exc:
        handler.send_json(503, {'error': str(exc)})


def stream(handler, rt, sid, cursor, events):
    handler.connection.settimeout(12)
    handler.send_response(200)
    handler.send_header('Content-Type', 'text/event-stream; charset=utf-8')
    handler.send_header('Cache-Control', 'no-store')
    handler.send_header('X-Accel-Buffering', 'no')
    handler.end_headers()
    heartbeat = 0
    try:
        while not rt.closed and handler.operator_authorized():
            for event in events:
                cursor = event['sequence']
                handler.wfile.write(
                    f'id: {cursor}\ndata: {json.dumps(event, ensure_ascii=False)}\n\n'.encode()
                )
            if time.monotonic() >= heartbeat:
                handler.wfile.write(b': heartbeat\n\n')
                heartbeat = time.monotonic() + handler.server.settings['sse.heartbeat_seconds']
            handler.wfile.flush()
            if not events:
                time.sleep(0.35)
            with rt.lock:
                if rt.closed:
                    return
                events = rt.events(sid, cursor)
    except (ConnectionError, TimeoutError):
        pass
    finally:
        handler.close_connection = True
