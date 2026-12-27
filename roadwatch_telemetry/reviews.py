"""Idempotent operator receipts and review transitions in a single local transaction."""
import json

from .alerts import persist
from .association import match, validate, verified
from .common import Problem, missing, require, valid
from .snapshot import utc
from .store import encode, identity


def request(data):
    action = data.get('action')
    require(valid(data.get('action_id'), r'[A-Za-z0-9_.:-]{1,100}'))
    keys = {'action', 'action_id'}
    if action == 'lookup':
        require(data.keys() == keys)
        return None
    require(action in ('read', 'note', 'review', 'link'))
    keys.add('expected_version')
    require(type(data.get('expected_version')) is int and 1 <= data['expected_version'] <= 2**53-1)
    if action != 'read':
        keys.add('note')
        require(isinstance(data.get('note'), str) and data['note'].strip() and len(data['note']) <= 500)
    if action == 'link':
        keys.add('association')
        validate(data.get('association'))
    require(data.keys() == keys)
    raw = encode(data)
    try:
        raw.encode()
    except UnicodeError as exc:
        raise Problem() from exc
    return raw


def previous(db, scope, key, aid, raw):
    row = db.execute('SELECT * FROM receipts WHERE scope=? AND action_id=?', (scope, aid)).fetchone()
    if not row:
        if raw is None:
            missing()
        return None
    if raw is None and row['alert_id'] != key:
        missing()
    if row['alert_id'] != key or (raw is not None and row['request'] != raw):
        raise Problem(409, 'ACTION_ID_CONFLICT', '操作编号已用于其他请求')
    return json.loads(row['response'])


def read_item(db, scope, key, data):
    row = db.execute('SELECT body FROM alerts WHERE scope=? AND alert_id=?', (scope, key)).fetchone()
    if not row:
        missing()
    item = json.loads(row[0])
    if item['version'] != data['expected_version']:
        raise Problem(409, 'REVISION_CONFLICT', '复核记录已变化，请重新核对')
    action = data['action']
    if ((action == 'read' and item['read_at']) or (action == 'review' and item['reviewed_at']) or
            (action == 'link' and item['association'])):
        raise Problem(409, 'STATE_CONFLICT', '该操作已完成，请核对原回执')
    return item


def pin(db, store, item, link):
    # Check the original scalar and its assignment in the same write
    # transaction. A subsequent conflict cannot be waived by refreshing.
    key, basis = item['alert_id'], item['basis']
    match(db.execute('SELECT 1 FROM alerts WHERE alert_id=? AND assignment=?',
                     (key, store.assignment)).fetchone())
    sample_id = None
    if basis is not None:
        row = db.execute("""SELECT id,payload FROM samples WHERE scope=? AND assignment=?
                            AND channel=? AND sampled_at=? AND conflict=0 AND late=0 AND future=0""",
                         (store.scope, store.assignment, item['channel'], basis['sampled_at'])).fetchone()
        match(row)
        original = json.loads(row['payload'])
        match(identity(original) == identity(basis) and original['received_at'] == basis['received_at']
              and original['original_time'] == basis['original_time'])
        sample_id = row['id']
    db.execute('INSERT INTO pinned VALUES (?,?,?)',
               (key, sample_id, encode(dict(basis=basis, association=link))))


class Reviews:
    def __init__(self, store, evidence, enabled, clock):
        self.store, self.evidence, self.enabled, self.clock = store, evidence, enabled, clock

    def submit(self, key, data, write):
        raw = request(data)
        if not self.enabled and not self.store.archive:
            missing()
        aid, scope = data['action_id'], self.store.scope
        with self.store.transaction() as db:
            if old := previous(db, scope, key, aid, raw):
                return old
            if not self.enabled:
                raise Problem(409, 'STATE_CONFLICT', '采集已关闭，只允许查阅原有记录')
            item = read_item(db, scope, key, data)
            source, interval = self.store.source, None
            if self.store.observer and data.get('association'):
                from .onboard import active
                interval = active(db, scope, item['first_seen'])
                match(interval and source['origin'] == 'synthetic')
                source = dict(source, mission_id=interval['mission_id'], target_id=interval['target_id'])
        with verified(self.evidence, source, item, data.get('association'), interval) as link:
            return write(self._commit, scope, key, data, raw, link)

    def _commit(self, scope, key, data, raw, link):
        aid, action = data['action_id'], data['action']
        with self.store.transaction(write=True) as db:
            if old := previous(db, scope, key, aid, raw):
                return old
            item = read_item(db, scope, key, data)
            at = utc(self.clock())
            if action == 'read':
                item['read_at'] = at
            if action in ('review', 'link') and not item['reviewed_at']:
                item['reviewed_at'] = at
            if link:
                item['association'] = link
                pin(db, self.store, item, link)
            change = persist(db, scope, self.store.assignment, item, action, at, action_id=aid, note=data.get('note'))
            result = dict(alert_id=key, change=change, association=item['association'])
            db.execute('INSERT INTO receipts VALUES (?,?,?,?,?)', (scope, aid, key, raw, encode(result)))
            return result
