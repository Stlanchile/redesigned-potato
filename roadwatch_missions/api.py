"""Same-origin, shared operator-seat mission API."""
import re
import sqlite3
from urllib.parse import parse_qs, urlsplit

from evidence_store import EvidenceImageError
from robot_gateway import CaptureError
from .service import Missions
from .store import Conflict

ROUTE = re.compile(r'/api/missions(?:/(catalog|follow-ups)|/(MIS-[a-f0-9]{32})(?:/(actions|observations|captures|incidents|history|report))?)?')


def serve(handler):
    if not handler.operator_authorized():
        return handler.send_json(403, {'error': '当前操作需要认证'})
    url = urlsplit(handler.path)
    match = ROUTE.fullmatch(url.path)
    if not match:
        return handler.send_json(404, {'error': '未知巡检接口'})
    group, mid, resource = match.groups()
    resource = resource or group or ''
    server = handler.server
    rt = server.swarm
    service = Missions(server.evidence, rt.settings if rt else server.settings, server.robot, rt.path if rt else None)
    try:
        if handler.command == 'GET' and resource in ('', 'catalog', 'follow-ups', 'history', 'report'):
            params = parse_qs(url.query, keep_blank_values=True, strict_parsing=True, max_num_fields=6)
            if params.keys() & {'self', 'mid', 'resource'}:
                raise ValueError('查询参数无效')
            if any(len(v) != 1 for v in params.values()):
                raise ValueError('查询参数重复')
            return handler.send_json(200, service.read(mid, resource, **{k: v[0] for k, v in params.items()}))
        if (handler.command != 'POST' or resource in ('catalog', 'history', 'report') or (mid and not resource)):
            return handler.send_json(405, {'error': '方法无效'})
        if url.query or handler.headers.get('Transfer-Encoding'):
            raise ValueError('请求格式无效')
        if resource == 'captures' and handler.headers.get('X-RoadWatch-Capture') != '1':
            return handler.send_json(403, {'error': '缺少抓拍请求头'})
        data = handler.read_json(65536)
        if data is not None:
            result = service.mutate(resource or 'create', mid, data)
            handler.send_json(200 if resource in ('actions', 'follow-ups') else 201, result)
    except KeyError as exc:
        handler.send_json(404, {'error': exc.args[0]})
    except (Conflict, EvidenceImageError) as exc:
        handler.send_json(409, {'error': str(exc)})
    except CaptureError as exc:
        handler.send_json(503, {'error': str(exc), 'code': exc.code})
    except (UnicodeError, RecursionError):
        handler.send_json(400, {'error': '输入格式无效'})
    except ValueError as exc:
        handler.send_json(400, {'error': str(exc)})
    except (sqlite3.Error, OSError):
        handler.send_json(503, {'error': '任务存储暂不可用'})
