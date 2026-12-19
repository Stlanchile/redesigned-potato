"""Same-origin, shared operator-seat mission API."""
import json
import re
import sqlite3
from urllib.parse import parse_qs, urlsplit

from evidence_store import EvidenceImageError
from robot_gateway import CaptureError
from .service import Missions
from .store import Conflict, InvalidRequest, MissingResource

ROUTE = re.compile(r'/api/missions(?:/(catalog|follow-ups)|/(MIS-[a-f0-9]{32})(?:/(actions|observations|captures|incidents|history|report))?)?')


def serve(handler, service: Missions):
    if not handler.operator_authorized():
        return handler.send_json(403, {'error': '当前操作需要认证'})
    url = urlsplit(handler.path)
    match = ROUTE.fullmatch(url.path)
    if not match:
        return handler.send_json(404, {'error': '未知巡检接口'}, 'NOT_FOUND')
    group, mid, resource = match.groups()
    resource = resource or group or ''
    try:
        if handler.command == 'GET' and resource in ('', 'catalog', 'follow-ups', 'history', 'report'):
            params = parse_qs(url.query, keep_blank_values=True, strict_parsing=True, max_num_fields=6)
            if params.keys() & {'self', 'mid', 'resource'}:
                raise InvalidRequest('查询参数无效')
            if any(len(v) != 1 for v in params.values()):
                raise InvalidRequest('查询参数重复')
            return handler.send_json(200, service.read(mid, resource, **{k: v[0] for k, v in params.items()}))
        if (handler.command != 'POST' or resource in ('catalog', 'history', 'report') or (mid and not resource)):
            return handler.send_json(405, {'error': '方法无效'}, 'INVALID_REQUEST')
        if url.query or handler.headers.get('Transfer-Encoding'):
            raise InvalidRequest('请求格式无效')
        if resource == 'captures' and handler.headers.get('X-RoadWatch-Capture') != '1':
            return handler.reject_write(403, {'error': '缺少抓拍请求头'}, 'CAPTURE_HEADER_REQUIRED')
        data = handler.read_json(65536)
        if data is not None:
            result = handler.perform_write(service.mutate, resource or 'create', mid, data)
            handler.send_json(200 if resource in ('actions', 'follow-ups') else 201, result)
    except MissingResource as exc:
        handler.send_json(404, {'error': exc.args[0]}, 'NOT_FOUND')
    except Conflict as exc:
        handler.send_json(409, {'error': str(exc)}, exc.reason)
    except EvidenceImageError as exc:
        handler.send_json(409, {'error': str(exc)}, 'EVIDENCE_CONFLICT')
    except CaptureError as exc:
        handler.send_json(503, {'error': str(exc), 'code': exc.code}, 'CAMERA_UNAVAILABLE')
    except InvalidRequest as exc:
        handler.send_json(400, {'error': str(exc)}, exc.reason)
    except (sqlite3.Error, OSError, json.JSONDecodeError):
        handler.send_json(503, {'error': '任务存储暂不可用'}, handler.storage_reason)
    except (ValueError, RecursionError):
        handler.send_json(400, {'error': '输入格式无效'}, 'INVALID_REQUEST')
