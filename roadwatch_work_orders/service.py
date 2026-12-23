"""One listener, two authorities. Reads never advance a graph or acknowledge a notification."""
import json
import threading

from .common import (MANUAL_ORDER, NOTICE, ORDER, Problem, READ_ERRORS, SWARM_ORDER, consistent, missing,
                     require, unavailable, valid)
from .manual import Manual, options, snapshot, summary
from .paging import INBOX, ORDERS, Pages, filters


def active(state):
    return bool(options(state)['allowed_actions'])


def matches(row, conditions):
    return all(row.get(key) == value for key, value in conditions.items())


def local_orders(db, conditions):
    if db is None:
        return [], 0
    where = [f'o.{key} = :{key}' for key in ('mission_id','target_id','related_incident_id','related_order_id')
             if key in conditions]
    where = ' WHERE ' + ' AND '.join(where) if where else ''
    rows = db.execute("""
        SELECT o.id,o.version,json_remove(v.body,'$.requirements','$.reason') AS body
        FROM dispatch_orders_v1 o LEFT JOIN dispatch_versions_v1 v ON v.order_id=o.id AND v.version=o.version
    """ + where, conditions)
    items = [summary(snapshot(row)) for row in rows]
    return items, db.execute('SELECT coalesce(max(position),0) FROM dispatch_versions_v1').fetchone()[0]


def local_notices(db, conditions, *, ids=None):
    if db is None:
        return [], 0
    where, args = [], {}
    if ids:
        where.append('n.id IN (SELECT value FROM json_each(:ids))')
        args['ids'] = json.dumps(ids)
    for key in ('order_id', 'mission_id'):
        if key in conditions:
            where.append('n.' + key + '=:' + key)
            args[key] = conditions[key]
    clause = ' WHERE ' + ' AND '.join(where) if where else ''
    rows = db.execute("""
        SELECT n.body,n.version,o.version AS current,json_extract(v.body,'$.status') AS status
        FROM dispatch_notices_v1 n LEFT JOIN dispatch_orders_v1 o ON o.id=n.order_id
        LEFT JOIN dispatch_versions_v1 v ON v.order_id=o.id AND v.version=o.version
    """ + clause, args)
    result = []
    for row in rows:
        item = json.loads(row['body'])
        pending, reason = False, None
        if item['type'] == 'work_order':
            consistent(row['status'] and row['current'] >= row['version'] == item['version'])
            pending = row['version'] == row['current'] and active(row['status'])
            if not pending:
                reason = 'superseded' if active(row['status']) else 'ended'
        elif not ids:
            item.pop('content', None)
        item.update(pending=pending, reason=reason, current_status=row['status'])
        result.append(item)
    return result, db.execute('SELECT coalesce(max(position),0) FROM dispatch_notices_v1').fetchone()[0]


class Dispatch:
    def __init__(self, swarm, submit, store):
        self.swarm, self.submit, self.store = swarm, submit, store
        self.manual = Manual(store, swarm.relations, self.detail)
        self.pages = Pages()
        self._boundary_lock = threading.Lock()
        self._boundary = None
        self._saved = False

    def initialize(self, *, created=False, passive=False):
        # Can also be called after the very first session creation. Failure of the
        # local inbox must never invalidate a successful native action.
        with self._boundary_lock:
            if self._saved:
                return
            try:
                if self._boundary is None:
                    prior = self.store.boundary()
                    if prior is not None:
                        self._boundary, self._saved = prior, True
                        return
                    self._boundary = self.swarm.boundary() or (0, set())
                if not passive and (created or self._boundary[0]):
                    self.store.remember(self._boundary)
                    self._saved = True
            except (Problem, *READ_ERRORS):
                # Sources are diagnosed independently on the next request.
                return

    def detail(self, oid, *, timeline=False):
        if valid(oid, SWARM_ORDER):
            obj = self.swarm.detail(oid, timeline=timeline)
        elif valid(oid, MANUAL_ORDER):
            obj = self.manual.detail(oid, timeline=timeline)
        else:
            missing()
        if timeline:
            return obj
        try:
            with self.store.read() as db:
                obj['supplements'] = [row[0] for row in db.execute("""
                    SELECT id FROM dispatch_orders_v1 WHERE related_order_id=? OR related_incident_id=?
                    ORDER BY created_at,id
                """, (oid, obj['incident_id']))] if db else []
        except (Problem, *READ_ERRORS):
            obj['supplements'] = None
        return obj

    def action(self, oid, data, write):
        if valid(oid, MANUAL_ORDER):
            return 200, self.store.mutate('order_action', oid, data, lambda: self.manual.change(oid, data), write)
        obj = self.swarm.detail(oid)
        require(data.get('work_order_id') == oid and data.get('session_id', obj['session_id']) == obj['session_id'],
                '请求与工单或会话不符')
        if reason := obj['unavailable_reason']:
            raise Problem(503, '历史工单只读', 'LIVE_DISABLED' if reason == 'LIVE_DISABLED' else 'SERVICE_UNAVAILABLE')
        return 202, self.submit(obj['session_id'], data, write)

    def mutate(self, scope, data, write):
        prepare = {'create_order': self.manual.create, 'publish': self.manual.publish, 'read': self.mark}[scope]
        return self.store.mutate(scope, None, data, lambda: prepare(data), write)

    def mark(self, data):
        ids = data.get('notification_ids')
        require(data.keys() == {'action_id', 'notification_ids'} and isinstance(ids, list)
                and 1 <= len(ids) <= 100 and all(valid(k, NOTICE) for k in ids) and len(ids) == len(set(ids)),
                '请明确选择 1 至 100 个不同的消息编号')
        # IDs derive from immutable facts. Validate all before taking the dispatch lock.
        messages = self.messages(ids)
        if set(messages) != set(ids):
            missing()
        return self.store.mark(ids)

    def apply_reads(self, db, items):
        if not items:
            return
        ids = [item['notification_id'] for item in items]
        seen = set()
        if db:
            seen = {row[0] for row in db.execute("""
                SELECT id FROM dispatch_reads_v1 WHERE id IN (SELECT value FROM json_each(?))
            """, (json.dumps(ids),))}
        water, active_ids = self._boundary or (0, set())
        for item in items:
            key = item['notification_id']
            position = item.pop('_position', None)
            historical = position is not None and position <= water and key not in active_ids
            item['unread'] = not historical and key not in seen

    def messages(self, ids):
        remote = [key for key in ids if key.startswith('N-S-')]
        items = []
        if remote:
            if self._boundary is None:
                self.initialize(passive=True)
            sids = {'SWARM-' + key.split('-')[2] for key in remote}
            rows, *_ = self.swarm.read(inbox=True, sid=next(iter(sids)) if len(sids) == 1 else None)
            items.extend(i for i in rows if i['notification_id'] in ids)
        with self.store.read() as db:
            local = [key for key in ids if key not in remote]
            if local:
                items.extend(local_notices(db, {}, ids=local)[0])
            self.apply_reads(db, items)
        return {i['notification_id']: i for i in items}

    def message(self, key):
        item = self.messages([key]).get(key) or missing()
        # Only expose a verified, typed internal target. The client reopens the
        # current order/session; no historical button or action is ever persisted.
        if item['order_id'] and item['type'] == 'announcement':
            try:
                item['current_status'] = self.detail(item['order_id'])['status']
            except (Problem, *READ_ERRORS) as error:
                item['current_status'] = None
                item['reason'] = error.reason if isinstance(error, Problem) else unavailable(error).reason
        return item

    def listing(self, inbox, params):
        return self.pages.page('notifications' if inbox else 'work-orders', params,
                               lambda query: self._list(inbox, filters(query, INBOX if inbox else ORDERS)))

    def timeline(self, oid, params):
        def load(query):
            require(not query)
            items = self.detail(oid, timeline=True)
            return dict(items=items, order_id=oid, through=items[-1]['sequence'])
        return self.pages.page(oid, params, load)

    def _list(self, inbox, conditions):
        event = conditions.get('incident_id')
        source = conditions.get('source')
        statuses, waters, failures = {}, {}, {}
        locator, items = None, []
        if inbox and source != 'manual' and self._boundary is None:
            self.initialize(passive=True)
        if source != 'manual' or event:
            try:
                rows, state, water, locator = self.swarm.read(inbox=inbox, event=event)
                statuses['swarm'], waters['swarm'] = state, str(water)
                items.extend(rows)
            except (Problem, *READ_ERRORS) as error:
                problem = error if isinstance(error, Problem) else unavailable(error)
                if problem.status == 404:
                    raise
                failures['swarm'] = problem
                if event:
                    locator = dict(incident_id=event, state='unavailable', session_id=None, order_id=None,
                                   mission_id=None, target_id=None, unavailable_reason=problem.reason)
        if source != 'swarm' or inbox:
            try:
                with self.store.read() as db:
                    if source != 'swarm':
                        load = local_notices if inbox else local_orders
                        local, water = load(db, conditions)
                        statuses['manual'], waters['manual'] = 'available' if db else 'absent', str(water)
                        items.extend(local)
                    if inbox:
                        self.apply_reads(db, items)
            except (Problem, *READ_ERRORS) as error:
                problem = error if isinstance(error, Problem) else unavailable(error)
                failures['manual'] = problem
                if inbox:
                    # Shared read state is unavailable. Do not invent a read count.
                    for item in items:
                        item.pop('_position', None)
                        item['unread'] = None
                    if 'unread' in conditions:
                        raise problem
        if not statuses or (source in failures and not event):
            raise next(iter(failures.values()))
        scope = list(statuses)
        statuses.update({k: e.reason for k, e in failures.items()})
        filtered = [i for i in items if matches(i, conditions)]
        key = 'notification_id' if inbox else 'order_id'
        filtered.sort(key=lambda i: (i['created_at'], i[key]), reverse=True)
        result = dict(items=filtered, pending_count=sum(i['pending'] for i in filtered),
                      partial=bool(failures), sources=statuses, count_scope=scope, watermarks=waters)
        if inbox:
            result['unread_count'] = None if 'manual' in failures else sum(i['unread'] for i in filtered)
        if locator:
            result['locator'] = locator
        return result
