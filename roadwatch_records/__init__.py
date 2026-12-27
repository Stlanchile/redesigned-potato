"""Small append-only records shared by the opt-in local exercise extensions.

The caller owns the domain transaction and lock. This module never opens a DB.
"""

import hashlib
import json
import math
import re
from uuid import uuid4

from roadwatch_time import utc_now

SEAT = '部署授权操作席'


class Refusal(Exception):
    def __init__(self, status=400, reason='INVALID_REQUEST', message='请求字段无效'):
        self.status, self.reason = status, reason
        super().__init__(message)


def require(condition, message='请求字段无效'):
    if not condition:
        raise Refusal(message=message)


def ensure(condition, message='当前状态不允许此操作', reason='STATE_CONFLICT'):
    if not condition:
        raise Refusal(409, reason, message)


def found(value):
    if value is None:
        raise Refusal(404, 'NOT_FOUND', '未找到可访问的记录')
    return value


def permit(condition):
    if not condition:
        raise Refusal(403, 'AUTHORIZATION_INVALID', '未获此项演练授权')


def fields(data, required='', optional=''):
    keys = set(required.split())
    require(isinstance(data, dict) and keys <= data.keys() <= keys.union(optional.split()))


def text(value, limit=200):
    require(
        isinstance(value, str)
        and value.strip()
        and len(value) <= limit
        and not any(ord(c) < 32 and c not in '\r\n\t' for c in value)
    )
    return value.strip()


def token(value):
    require(isinstance(value, str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}', value))
    return value


def integer(value, low=0, high=2**53 - 1):
    require(type(value) is int and low <= value <= high)
    return value


def number(value, low=-1e9, high=1e9):
    require(type(value) in (int, float) and low <= value <= high and math.isfinite(value))
    return value


def strings(value, maximum=32):
    require(
        isinstance(value, list)
        and len(value) <= maximum
        and all(isinstance(s, str) and s.strip() and len(s) <= 100 for s in value)
        and len(set(value)) == len(value)
    )
    return value


def canonical(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, sort_keys=True, separators=(',', ':'))


def digest(value):
    return hashlib.sha256(value if isinstance(value, bytes) else canonical(value).encode()).hexdigest()


def identifier(prefix):
    return prefix + '-' + uuid4().hex


def initialize(db):
    # No executescript here. It would implicitly commit the caller's transaction.
    db.execute("""CREATE TABLE IF NOT EXISTS next_versions (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, id TEXT NOT NULL,
        version INTEGER NOT NULL, mission_id TEXT, target_id TEXT, status TEXT, at TEXT NOT NULL,
        action_id TEXT NOT NULL, body TEXT NOT NULL, UNIQUE(kind,id,version))""")
    db.execute('CREATE INDEX IF NOT EXISTS next_scope ON next_versions(kind,mission_id,target_id,seq)')
    db.execute("""CREATE TABLE IF NOT EXISTS next_receipts (
        action_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, response TEXT NOT NULL)""")
    for table in ('next_versions', 'next_receipts'):
        for verb in ('UPDATE', 'DELETE'):
            db.execute(f"""CREATE TRIGGER IF NOT EXISTS keep_{table}_{verb} BEFORE {verb} ON {table}
                           BEGIN SELECT RAISE(ABORT,'immutable record'); END""")


def replay(db, aid, fingerprint=None):
    row = db.execute('SELECT fingerprint,response FROM next_receipts WHERE action_id=?', (aid,)).fetchone()
    if row:
        ensure(fingerprint is None or fingerprint == row[0], '操作编号已用于其他请求', 'ACTION_ID_CONFLICT')
        return json.loads(row[1])


def receipt(db, aid, fingerprint, result):
    response = dict(result, action_id=aid)
    db.execute('INSERT INTO next_receipts VALUES (?,?,?)', (aid, fingerprint, canonical(response)))
    return response


def current(db, kind, key, version=None):
    row = db.execute(
        """SELECT body FROM next_versions WHERE kind=? AND id=?
                        AND (? IS NULL OR version=?) ORDER BY version DESC LIMIT 1""",
        (kind, key, version, version),
    ).fetchone()
    return json.loads(row[0]) if row else None


def latest(db, kind, mid=None, target=None):
    args = [kind]
    conditions = ['v.kind=?']
    for k, value in [('mission_id', mid), ('target_id', target)]:
        if value is not None:
            conditions.append('v.' + k + '=?')
            args.append(value)
    return [
        json.loads(r[0])
        for r in db.execute(
            f"""
        SELECT body FROM next_versions v WHERE {' AND '.join(conditions)}
        AND NOT EXISTS (SELECT 1 FROM next_versions n WHERE n.kind=v.kind AND n.id=v.id AND n.version>v.version)
        ORDER BY seq DESC""",
            args,
        )
    ]


def versions(db, kind, key):
    return [
        json.loads(r[0])
        for r in db.execute(
            'SELECT body FROM next_versions WHERE kind=? AND id=? ORDER BY version', (kind, token(key))
        )
    ]


def check_version(old, expected):
    ensure((old['version'] if old else 0) == integer(expected), '资源已变更，请重新核对', 'REVISION_CONFLICT')


def append(db, kind, key, expected, changes, aid, *, actor=SEAT, now=None):
    old = current(db, kind, key)
    check_version(old, expected)
    at = now or utc_now()
    body = dict(old or {}, **changes)
    body.update(id=key, version=expected + 1, updated_at=at, actor=actor, action_id=aid)
    body.setdefault('created_at', at)
    db.execute(
        """INSERT INTO next_versions(kind,id,version,mission_id,target_id,status,at,action_id,body)
                  VALUES (?,?,?,?,?,?,?,?,?)""",
        (
            kind,
            key,
            expected + 1,
            body.get('mission_id'),
            body.get('target_id'),
            body.get('status'),
            at,
            aid,
            canonical(body),
        ),
    )
    return body


def split(data):
    aid = token(data.get('action_id'))
    expected = integer(data.get('expected_version'))
    return aid, expected, {k: v for k, v in data.items() if k not in ('action_id', 'expected_version')}


def page(items, query):
    try:
        limit, offset = (int(query.get(k, v)) for k, v in [('limit', '50'), ('offset', '0')])
        if not 1 <= limit <= 200 or not 0 <= offset < 2**53:
            raise ValueError
    except ValueError as exc:
        raise Refusal(400, 'INVALID_CURSOR', '分页参数无效') from exc
    return dict(
        items=items[offset : offset + limit],
        total=len(items),
        next_offset=offset + limit if len(items) > offset + limit else None,
    )


def listing(db, kind, query, filters='mission_id target_id status'):
    fields(query, '', 'id version limit offset ' + filters)
    if 'id' in query:
        fields(query, 'id', 'version')
        history = versions(db, kind, query['id'])
        version = int(query.get('version', len(history)))
        found(history if 0 < version <= len(history) else None)
        return dict(history[version - 1], history=history[:version])
    require('version' not in query)
    items = latest(db, kind, query.get('mission_id'), query.get('target_id'))
    return page([v for v in items if all(v.get(k) == query[k] for k in filters.split() if k in query)], query)
