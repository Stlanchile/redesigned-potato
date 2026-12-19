"""HTTP adapter for the existing threaded RoadWatch server."""

import json
import re
import sqlite3
import time
from typing import Protocol
from urllib.parse import parse_qs, urlsplit

from evidence_store import EvidenceImageError, InvalidEvidence
from .runtime import Conflict, InvalidAction, MissingResource, ModelError

ROUTE = re.compile(
    r'/api/swarm/sessions(?:/(SWARM-[0-9a-f]{32})(?:/(messages|stream|report|actions|cancel|retry|spatial(?:/grid)?))?)?\Z'
)


class RuntimeQueries(Protocol):
    def poll_events(self, sid: str, after: int) -> list[dict] | None: ...
    def session_spatial(self, sid: str, grid: bool) -> tuple[int, dict | bytes]: ...
    def incident_for(self, evidence_id: str) -> str: ...
    def list_sessions(self) -> list: ...
    def get_session(self, sid: str) -> dict: ...
    def records(self, sid: str, table: str) -> dict | list: ...


class SessionService(RuntimeQueries, Protocol):
    def create_session(self, incident: str) -> str: ...
    def resume_session(self, sid: str, body: dict) -> None: ...
    def control(self, sid: str, operation: str) -> None: ...


def serve(handler, rt: SessionService, heartbeat_seconds):
    if not handler.operator_authorized():
        return handler.send_json(403, {'error': '当前操作需要认证'})
    url = urlsplit(handler.path)
    route = ROUTE.fullmatch(url.path)
    if not route:
        return handler.send_json(404, {'error': '未知 Swarm 接口'}, 'NOT_FOUND')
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
                if url.query:
                    raise InvalidAction('不支持查询参数')
                return handler.send_spatial(rt.session_spatial(sid, resource == 'spatial/grid'))
            if resource == 'stream':
                raw = handler.headers.get('Last-Event-ID') or parse_qs(url.query).get('after', ['0'])[0]
                try:
                    cursor = int(raw)
                    if not 0 <= cursor < 2**63:
                        raise ValueError
                except ValueError:
                    return handler.send_json(400, {'error': '事件游标无效'}, 'INVALID_CURSOR')
                events = rt.poll_events(sid, cursor)
                return stream(handler, rt, sid, cursor, events, heartbeat_seconds)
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
                    raise InvalidAction('需要一个已上报的事件或证据编号')
                incident = data.get('incident_id')
                if 'evidence_id' in data:
                    if not isinstance(data['evidence_id'], str):
                        raise InvalidEvidence('证据编号无效')
                    incident = rt.incident_for(data['evidence_id'])
                if not isinstance(incident, str):
                    raise InvalidAction('事件编号无效')
                sid = handler.perform_write(rt.create_session, incident)
                return handler.send_json(201, rt.get_session(sid))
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
                    raise InvalidAction('人工操作字段无效')
                handler.perform_write(rt.resume_session, sid, data)
            elif resource in ('cancel', 'retry'):
                handler.perform_write(rt.control, sid, resource)
            else:
                return handler.send_json(405, {'error': '方法无效'}, 'INVALID_REQUEST')
            return handler.send_json(202, rt.get_session(sid))
        return handler.send_json(405, {'error': '方法无效'}, 'INVALID_REQUEST')
    except MissingResource as exc:
        handler.send_json(404, {'error': exc.args[0]}, 'NOT_FOUND')
    except Conflict as exc:
        handler.send_json(409, {'error': str(exc)}, exc.reason)
    except EvidenceImageError as exc:
        handler.send_json(409, {'error': str(exc)}, 'EVIDENCE_CONFLICT')
    except InvalidEvidence as exc:
        handler.send_json(400, {'error': str(exc)}, 'INVALID_EVIDENCE')
    except InvalidAction as exc:
        handler.send_json(400, {'error': str(exc)}, 'INVALID_REQUEST')
    except (sqlite3.Error, OSError, ValueError, KeyError):
        handler.send_json(503, {'error': 'Swarm 存储暂不可用'}, handler.storage_reason)
    except ModelError as exc:
        reason = {'configuration_error': 'MODEL_CONFIG_INVALID',
                  'data_policy_denied': 'MODEL_POLICY_DENIED',
                  'knowledge_transmission_denied': 'MODEL_POLICY_DENIED'}.get(exc.category, 'SERVICE_UNAVAILABLE')
        handler.send_json(503, {'error': '模型服务未配置或配置无效' if reason == 'MODEL_CONFIG_INVALID'
                                else '模型服务暂不可用'}, reason)


def stream(handler, rt: RuntimeQueries, sid, cursor, events, heartbeat_seconds):
    handler.connection.settimeout(12)
    handler.send_response(200)
    handler.send_header('Content-Type', 'text/event-stream; charset=utf-8')
    handler.send_header('Cache-Control', 'no-store')
    handler.send_header('X-Accel-Buffering', 'no')
    handler.streaming = True
    handler.end_headers()
    heartbeat = 0
    try:
        while events is not None and handler.operator_authorized():
            for event in events:
                cursor = event['sequence']
                handler.wfile.write(
                    f'id: {cursor}\ndata: {json.dumps(event, ensure_ascii=False)}\n\n'.encode()
                )
            if time.monotonic() >= heartbeat:
                handler.wfile.write(b': heartbeat\n\n')
                heartbeat = time.monotonic() + heartbeat_seconds
            handler.wfile.flush()
            if not events:
                time.sleep(0.35)
            events = rt.poll_events(sid, cursor)
    except (ConnectionError, TimeoutError):
        handler.interrupted = True
