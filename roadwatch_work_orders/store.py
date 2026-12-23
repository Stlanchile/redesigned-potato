"""An instance-owned lazy SQLite store. No calls to Runtime, evidence or the network under its write lock."""
from contextlib import closing, contextmanager
import fcntl
import json
from pathlib import Path
import sqlite3
from threading import RLock
from time import monotonic

from roadwatch_time import utc_now
from .common import OPERATOR, Problem, missing, require, valid

SCHEMA = Path(__file__).with_name('schema.sql').read_text()
SCOPES = {'create_order', 'order_action', 'publish', 'read'}


def canonical(value):
    try:
        text = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False)
        text.encode()
        return text
    except (UnicodeError, ValueError, TypeError, RecursionError) as exc:
        raise Problem() from exc


def action_id(data):
    value = data.get('action_id')
    require(valid(value, '[A-Za-z0-9_.:-]{1,100}'), '需要有效的 action_id')
    return value


def previous(db, aid, scope, resource, request=None):
    if db is None:
        return None
    old = db.execute('SELECT * FROM dispatch_receipts_v1 WHERE action_id=?', (aid,)).fetchone()
    if not old:
        return None
    matches = old['scope'] == scope and old['resource'] == resource
    if request is None:
        return json.loads(old['response']) if matches else None
    if not matches or old['request'] != request:
        raise Problem(409, '操作编号已用于其他请求', 'ACTION_ID_CONFLICT')
    return json.loads(old['response'])


def insert_notice(db, item):
    db.execute("""INSERT INTO dispatch_notices_v1(id,created_at,order_id,version,mission_id,body)
                  VALUES(?,?,?,?,?,?)""", (item['notification_id'], item['created_at'], item['order_id'],
                                          item['version'], item['mission_id'], canonical(item)))


class Store:
    def __init__(self, path, reader, clock=utc_now):
        self.path, self.reader, self.clock = path, reader, clock
        self.lock = RLock()
        self.owner = None
        self.ready = self.closed = False
        if path.exists():
            self._claim()

    def _claim(self):
        if self.closed:
            raise Problem(503, '操作席已关闭', 'SERVICE_UNAVAILABLE')
        if self.owner is None:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            owner = self.path.with_name(self.path.name + '.lock').open('a+b')
            try:
                fcntl.flock(owner, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BaseException:
                owner.close()
                raise
            self.owner = owner

    def close(self):
        with self.lock:
            self.closed = True
            if self.owner:
                self.owner.close()

    @contextmanager
    def read(self):
        # Do not create a database, initialize tables or take an OS ownership lock on a GET.
        with self.lock:
            if self.closed:
                raise Problem(503, '操作席已关闭', 'SERVICE_UNAVAILABLE')
            empty = self.owner is None
            if empty and self.path.exists():
                raise Problem(503, '本地工单库已由其他实例接管', 'SERVICE_UNAVAILABLE')
        if empty:
            yield None
        else:
            with self.reader(self.path, monotonic() + 2) as db:
                yield db

    @contextmanager
    def write(self):
        with self.lock:
            self._claim()
            if self.ready and not self.path.is_file():
                raise Problem(503, '工单库缺失，请恢复原库', 'STORAGE_UNAVAILABLE')
            with closing(sqlite3.connect(self.path, timeout=.25)) as db:
                db.row_factory = sqlite3.Row
                db.execute('PRAGMA foreign_keys=ON')
                if not self.ready:
                    db.executescript(SCHEMA)
                    self.ready = True
                db.execute('BEGIN IMMEDIATE')
                with db:
                    yield db

    def lookup(self, data):
        aid = action_id(data)
        scope = data.get('scope')
        require(isinstance(scope, str) and scope in SCOPES)
        keys = {'action_id', 'scope'}
        if scope == 'order_action':
            keys.add('order_id')
            require(valid(data.get('order_id'), 'WO-MAN-[0-9a-f]{32}'))
        require(data.keys() == keys)
        with self.read() as db:
            return previous(db, aid, scope, data.get('order_id')) or missing()

    def mutate(self, scope, resource, data, prepare, write):
        aid, request = action_id(data), canonical(data)
        with self.read() as db:
            if replay := previous(db, aid, scope, resource, request):
                return replay
        # Resolve links and check files before BEGIN IMMEDIATE. The callback performs
        # only local SQL and checks the prior version again inside the transaction.
        try:
            commit = prepare()
        except Problem:
            # A concurrent copy may have committed between the preflight reads.
            with self.read() as db:
                if replay := previous(db, aid, scope, resource, request):
                    return replay
            raise

        def transaction():
            with self.write() as db:
                if replay := previous(db, aid, scope, resource, request):
                    return replay
                now = self.clock()
                receipt = dict(action_id=aid, scope=scope, actor=OPERATOR, at=now,
                               **commit(db, now))
                db.execute('INSERT INTO dispatch_receipts_v1 VALUES(?,?,?,?,?)',
                           (aid, scope, resource, request, canonical(receipt)))
                return receipt

        return write(transaction)

    def boundary(self):
        with self.read() as db:
            row = db.execute("SELECT water,active FROM dispatch_boundaries_v1 WHERE source='swarm'").fetchone() if db else None
            if row:
                return row['water'], set(json.loads(row['active']))

    def remember(self, boundary):
        water, active = boundary
        with self.write() as db:
            db.execute("INSERT OR IGNORE INTO dispatch_boundaries_v1 VALUES ('swarm',?,?)",
                       (water, canonical(sorted(active))))

    @staticmethod
    def mark(ids):
        def commit(db, now):
            db.executemany('INSERT OR IGNORE INTO dispatch_reads_v1 VALUES(?,?,?)',
                           ((key, now, OPERATOR) for key in ids))
            return dict(notification_ids=ids)
        return commit
