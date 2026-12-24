"""Bounded keyset reads. Cursors are ephemeral, scoped to this listener and exact query."""
from collections import OrderedDict
from datetime import timedelta
import json
import secrets
from threading import Lock
from time import monotonic

from .common import Problem, cursor_error, missing, require, valid
from .snapshot import UNITS, instant, utc


class Queries:
    def __init__(self, store, enabled, clock):
        self.store, self.enabled, self.clock = store, enabled, clock
        self.tokens = OrderedDict()
        self.lock = Lock()

    def page(self, route, params):
        query = params.copy()
        token = query.pop('cursor', None)
        size = query.pop('limit', '100' if route == 'history' else '20')
        if not valid(size, '[1-9][0-9]{0,2}') or int(size) > (500 if route == 'history' else 50):
            cursor_error()
        binding = route, query, size
        position = None
        if token is not None:
            with self.lock:
                entry = self.tokens.get(token)
            if not entry or entry[0] < monotonic() or entry[1] != binding:
                cursor_error()
            position = entry[2]
        load = self.history if route == 'history' else self.alerts
        if self.enabled or self.store.archive:
            with self.store.transaction() as db:
                result, more = load(db, query, int(size), position)
        else:
            result, more = load(None, query, int(size), position)
        next_token = None
        if more:
            next_token = secrets.token_urlsafe(24)
            with self.lock:
                self.tokens[next_token] = monotonic() + 300, binding, more
                if len(self.tokens) > 512:
                    self.tokens.popitem(last=False)
        source = self.store.public_source if self.enabled or self.store.archive else None
        return dict(result, next_cursor=next_token, source=source)

    def history(self, db, query, limit, position):
        key = query.get('channel')
        require(key in UNITS and query.keys() <= {'channel', 'start', 'end'})
        if position:
            start, end, fence, before = position
        else:
            try:
                end = instant(query['end']) if 'end' in query else self.clock()
                start = instant(query['start']) if 'start' in query else end - timedelta(days=1)
                require(start < end <= start + timedelta(days=1))
                start, end = utc(start), utc(end)
            except (ValueError, OverflowError) as exc:
                raise Problem() from exc
            fence = db.execute('SELECT (SELECT max(id) FROM samples),(SELECT max(id) FROM gaps)').fetchone() if db else ()
            before = (end, 2, 0)
        result = dict(channel=key, start=start, end=end, items=[])
        if not db:
            return result, None
        args = self.store.scope, key
        # Each side is indexed by scope/channel/time. Include a gap which started
        # before the window and still intersects it. Never interpolate across it.
        rows = db.execute("""
            SELECT sampled_at AS at,1 AS scalar,id,payload,conflict,late,NULL AS reason,NULL AS ended_at,
                   sampled_at FROM samples
              WHERE scope=? AND channel=? AND sampled_at BETWEEN ? AND ? AND id<=?
                AND (sampled_at,1,id)<(?,?,?)
            UNION ALL
            SELECT started_at,0,id,NULL,0,0,reason,ended_at,sampled_at FROM gaps
              WHERE scope=? AND channel=? AND (ended_at IS NULL OR ended_at>=?) AND started_at<=? AND id<=?
                AND (started_at,0,id)<(?,?,?)
            ORDER BY at DESC,scalar DESC,id DESC LIMIT ?
        """, (*args, start, end, fence[0], *before, *args, start, end, fence[1], *before, limit + 1)).fetchall()
        for row in rows[:limit]:
            if row['scalar']:
                sample = json.loads(row['payload'])
                if row['conflict'] or row['late']:
                    sample.update(value=None, quality='conflict' if row['conflict'] else 'out_of_order')
                result['items'].append(dict(kind='sample', at=row['at'], sample=sample))
            else:
                result['items'].append(dict(kind='gap', at=row['at'], reason=row['reason'],
                                            ended_at=row['ended_at'], sampled_at=row['sampled_at']))
        more = None
        if len(rows) > limit:
            last = rows[limit - 1]
            more = start, end, tuple(fence), (last['at'], last['scalar'], last['id'])
        return result, more

    def alerts(self, db, query, limit, position):
        key, pending = query.get('alert_id'), query.get('pending')
        require(query.keys() <= {'alert_id', 'pending'} and pending in (None, 'true', 'false'))
        if key is not None:
            require(valid(key, r'TEL-[a-f0-9]{32}') and pending is None)
        result = dict(items=[], pending_count=0)
        if not db:
            if key:
                missing()
            return result, None
        scope = self.store.scope
        result['pending_count'] = db.execute('SELECT count(*) FROM alerts WHERE scope=? AND pending=1',
                                             (scope,)).fetchone()[0]
        before = position or 2**63-1
        if key:
            row = db.execute('SELECT body FROM alerts WHERE scope=? AND alert_id=?', (scope, key)).fetchone()
            if not row:
                missing()
            changes = db.execute('SELECT body FROM changes WHERE alert_id=? AND version<? ORDER BY version DESC LIMIT ?',
                                 (key, before, limit + 1)).fetchall()
            page = [json.loads(c[0]) for c in changes[:limit]]
            result['items'].append(dict(json.loads(row[0]), changes=page))
            return result, page[-1]['version'] if len(changes) > limit else None
        rows = db.execute("""SELECT id,body FROM alerts WHERE scope=? AND id<? AND (? IS NULL OR pending=?)
                             ORDER BY id DESC LIMIT ?""", (scope, before, pending, pending == 'true', limit+1)).fetchall()
        for row in rows[:limit]:
            item = json.loads(row['body'])
            changes = db.execute('SELECT body FROM changes WHERE alert_id=? ORDER BY version DESC LIMIT 5',
                                 (item['alert_id'],))
            result['items'].append(dict(item, changes=[json.loads(c[0]) for c in changes]))
        return result, rows[limit-1]['id'] if len(rows) > limit else None
