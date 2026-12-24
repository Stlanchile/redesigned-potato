"""Authenticated same-origin access to listener-owned telemetry."""
import re
import sqlite3
from urllib.parse import parse_qs, urlsplit

from .common import Problem, missing, require

REVIEW = re.compile(r'/api/telemetry/alerts/(TEL-[a-f0-9]{32})/reviews')


def serve(handler, service):
    if not handler.operator_authorized():
        return handler.send_json(403, {'error': '当前操作需要认证'})
    url = urlsplit(handler.path)
    try:
        if handler.command == 'GET':
            try:
                raw = parse_qs(url.query, keep_blank_values=True, strict_parsing=True, max_num_fields=6)
            except ValueError as exc:
                raise Problem() from exc
            require(all(len(v) == 1 for v in raw.values()))
            params = {k: v[0] for k, v in raw.items()}
            if url.path == '/api/telemetry/latest':
                require(not params)
                return handler.send_json(200, service.latest())
            if url.path in ('/api/telemetry/history', '/api/telemetry/alerts'):
                return handler.send_json(200, service.queries.page(url.path.rsplit('/', 1)[1], params))
        elif handler.command == 'POST' and (match := REVIEW.fullmatch(url.path)):
            require(not url.query and not handler.headers.get('Transfer-Encoding'))
            data = handler.read_json(8192)
            if data is not None:
                result = service.reviews.submit(match[1], data, handler.perform_write)
                return handler.send_json(200, result)
            return
        missing()
    except Problem as exc:
        handler.send_json(exc.status, {'error': str(exc)}, exc.reason)
    except (sqlite3.Error, OSError, ValueError, TypeError, LookupError, OverflowError, RecursionError) as exc:
        busy = getattr(exc, 'sqlite_errorcode', 0) & 255 in (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED)
        reason = 'STORAGE_BUSY' if busy and not handler.write_started else handler.storage_reason
        handler.send_json(503, {'error': '遥测存储暂不可用'}, reason)
