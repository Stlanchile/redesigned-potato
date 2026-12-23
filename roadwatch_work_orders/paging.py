"""Listener-local cursors over immutable summaries at the first page's watermarks."""
from collections import OrderedDict
import json
import secrets
import threading
from time import monotonic
import zlib

from .common import EVENT, MISSION, ORDER, Problem, require, valid
from .manual import PRIORITIES
from .swarm import STATES

FILTERS = {
    'source': ('swarm', 'manual'), 'owner_role': r'[^<>\x00-\x1f]{1,64}',
    'mission_id': MISSION, 'pending': ('true', 'false'),
}
ORDERS = dict(FILTERS, status=STATES, target_id=r'[^<>\x00-\x1f]{1,100}', priority=PRIORITIES,
              incident_id=EVENT, related_incident_id=EVENT, related_order_id=ORDER)
INBOX = dict(FILTERS, type=('work_order', 'announcement', 'review', 'evidence'), unread=('true', 'false'),
             order_id=ORDER)


def filters(params, allowed):
    require(params.keys() <= allowed.keys())
    values = {}
    for k, v in params.items():
        spec = allowed[k]
        require(valid(v, spec) if isinstance(spec, str) else v in spec, '筛选条件无效')
        values[k] = v == 'true' if k in ('pending', 'unread') else v
    return values


def invalid():
    raise Problem(400, '分页参数无效或已过期，请刷新首屏', 'INVALID_CURSOR')


class Pages:
    # Retain only projected public fields. Snapshots cannot authorize an action.
    # An expired/evicted cursor must restart, never silently switch snapshots.
    def __init__(self):
        self.lock = threading.Lock()
        self.cache = OrderedDict()
        self.bytes = 0

    def page(self, route, params, load):
        query = params.copy()
        size, token = query.pop('limit', '20'), query.pop('cursor', None)
        if not valid(size, '[1-9][0-9]?|100'):
            invalid()
        limit = int(size)
        binding = (route, query, limit)
        if token is not None:
            with self.lock:
                self.expire()
                record = self.cache.get(token)
                if not record or record[1] != binding:
                    invalid()
                _, _, data = record
            return json.loads(zlib.decompress(data))
        result = load(query)
        items = result.pop('items')
        result['total'] = len(items)
        cursor = None
        if len(items) > limit:
            # The stable (created_at, ID) merge, counts and current versions all
            # belong to this request. No SQLite transaction spans two requests.
            pages = []
            end = ((len(items)-1) // limit) * limit
            for start in range(end, 0, -limit):
                page = dict(result, items=items[start:start+limit], next_cursor=cursor)
                cursor = secrets.token_urlsafe(24)
                pages.append((cursor, zlib.compress(json.dumps(page, ensure_ascii=False).encode(), 1)))
            size = sum(len(data) for _, data in pages)
            if size > 32 * 1024**2:
                raise Problem(503, '结果过大，请缩小筛选范围', 'CHECK_TIMEOUT')
            with self.lock:
                self.expire(size)
                expiry = monotonic() + 300
                for key, data in pages:
                    self.cache[key] = (expiry, binding, data)
                self.bytes += size
        return dict(result, items=items[:limit], next_cursor=cursor)

    def expire(self, extra=0):
        while self.cache:
            oldest = next(iter(self.cache.values()))
            if oldest[0] > monotonic() and self.bytes + extra <= 32 * 1024**2:
                break
            self.bytes -= len(self.cache.popitem(last=False)[1][2])
