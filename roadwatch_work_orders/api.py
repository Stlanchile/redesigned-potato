"""Authenticated HTTP adapter. Fixed paths precede resource IDs."""
import re
from urllib.parse import parse_qs, urlsplit

from .common import NOTICE, ORDER, Problem, READ_ERRORS, missing, require, unavailable, valid

ROUTE = re.compile(r'/api/(work-orders|notifications|dispatch)(?:/([^/]+)(?:/([^/]+))?)?')


def serve(handler, service):
    if not handler.operator_authorized():
        return handler.send_json(403, {'error': '当前操作需要认证'})
    url = urlsplit(handler.path)
    try:
        route = ROUTE.fullmatch(url.path)
        if not route:
            missing()
        root, key, suffix = route.groups()
        if handler.command == 'GET':
            try:
                raw = parse_qs(url.query, keep_blank_values=True, strict_parsing=True, max_num_fields=16)
            except ValueError as error:
                raise Problem() from error
            require(all(len(v) == 1 and v[0] for v in raw.values()))
            params = {k: v[0] for k, v in raw.items()}
            if root in ('work-orders', 'notifications') and not key:
                return handler.send_json(200, service.listing(root == 'notifications', params))
            if root == 'work-orders' and valid(key, ORDER) and suffix == 'timeline':
                return handler.send_json(200, service.timeline(key, params))
            require(not params)
            if root == 'work-orders' and valid(key, ORDER) and not suffix:
                return handler.send_json(200, service.detail(key))
            if root == 'notifications' and valid(key, NOTICE) and not suffix:
                return handler.send_json(200, service.message(key))
        elif handler.command == 'POST':
            require(not url.query and not handler.headers.get('Transfer-Encoding'))
            data = handler.read_json(16384)
            if data is None:
                return
            if root == 'dispatch' and (key, suffix) == ('receipts', 'lookup'):
                return handler.send_json(200, service.store.lookup(data))
            if root == 'notifications' and key == 'read' and not suffix:
                return handler.send_json(200, service.mutate('read', data, handler.perform_write))
            if root in ('work-orders', 'notifications') and not key:
                scope = 'create_order' if root == 'work-orders' else 'publish'
                return handler.send_json(201, service.mutate(scope, data, handler.perform_write))
            if root == 'work-orders' and valid(key, ORDER) and suffix == 'actions':
                return handler.send_json(*service.action(key, data, handler.perform_write))
        missing()
    except Problem as exc:
        handler.send_json(exc.status, {'error': str(exc)}, exc.reason)
    except READ_ERRORS as exc:
        issue = unavailable(exc)
        reason = 'WRITE_RESULT_UNKNOWN' if handler.write_started else issue.reason
        handler.send_json(issue.status, {'error': str(issue)}, reason)
