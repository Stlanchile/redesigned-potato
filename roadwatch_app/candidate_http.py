"""Opt-in, authenticated HTTP adapter. The legacy routing inventory stays frozen."""

import sqlite3
from urllib.parse import parse_qs, urlsplit

from evidence_store import EvidenceImageError
from roadwatch_missions.store import Conflict, InvalidRequest, MissingResource
from roadwatch_rag import RagError, ReviewConflict
from roadwatch_records import Refusal, canonical, require
from roadwatch_work_orders.common import Problem, unavailable


def serve(handler, service):
    if not handler.operator_authorized():
        return handler.send_json(403, {'error': '请登录操作席'})
    url = urlsplit(handler.path)
    name = url.path.removeprefix('/api/backend-next/')
    if name not in service.routes.get(handler.command, ()):
        return handler.send_json(404, {'error': '未知候选接口'}, 'NOT_FOUND')
    handler.route = '/api/backend-next/' + name
    try:
        if handler.command == 'POST':
            require(not url.query and not handler.headers.get('Transfer-Encoding'))
            data = handler.read_json(12 * 1024 * 1024 if name == 'files' else 256 * 1024)
            if data is None:
                return
            if not handler.operator_authorized():
                return handler.send_json(403, {'error': '操作席会话已失效'})
            canonical(data).encode()
            result = handler.perform_write(service.write, name, data)
        else:
            args = parse_qs(url.query, keep_blank_values=True, strict_parsing=True, max_num_fields=20)
            require(all(len(v) == 1 and v[0] and len(v[0]) <= 600 for v in args.values()))
            query = {k: v[0] for k, v in args.items()}
            if name == 'runs/stream':
                sub = service.graph.subscribe(query, handler.headers.get('Last-Event-ID'))
                return handler.consultation_stream(*sub)
            result = service.read(name, query)
            if isinstance(result, tuple):
                content, mime = result
                if mime == 'text/event-stream':
                    handler.streaming = True
                return handler.send_bytes(200, content, mime)
        handler.send_json(200, result)
    except (Problem, Refusal) as exc:
        handler.send_json(exc.status, {'error': str(exc)}, exc.reason)
    except ReviewConflict:
        handler.send_json(409, {'error': '资料版本或审核状态已变化'}, 'REVIEW_CONFLICT')
    except RagError:
        handler.send_json(503, {'error': '知识索引暂不可用'}, 'SERVICE_UNAVAILABLE')
    except MissingResource:
        handler.send_json(404, {'error': '记录不存在'}, 'NOT_FOUND')
    except InvalidRequest as exc:
        handler.send_json(409 if isinstance(exc, Conflict) else 400, {'error': str(exc)}, exc.reason)
    except EvidenceImageError:
        handler.send_json(409, {'error': '原件无法核验'}, 'EVIDENCE_CONFLICT')
    except (OSError, sqlite3.Error) as exc:
        reason = unavailable(exc).reason
        if reason == 'STORAGE_UNAVAILABLE':
            reason = handler.storage_reason
        handler.send_json(503, {'error': '本地存储暂不可用，请核对回执'}, reason)
    except (TypeError, ValueError, LookupError, OverflowError, RecursionError):
        handler.send_json(400, {'error': '请求格式或字段无效'}, 'INVALID_REQUEST')
