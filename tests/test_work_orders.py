"""Local dispatch acceptance. All listeners, clocks, photos and databases belong to the test."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing, redirect_stderr
from io import StringIO
import json
from pathlib import Path
import sqlite3
import tempfile
import time
import unittest
from unittest.mock import patch
from uuid import uuid4

from http_support import request, running
from roadwatch_config import load
from robot_gateway import RobotConfig
from server import RoadWatchServer
import test_api_errors as errors

DRAFT = dict(title='核对巡检交接记录', owner_role='值班席', requirements='提交书面说明')
POST = {'Content-Type': 'application/json'}
LOOKUP = 'dispatch/receipts/lookup'


def new(**kw):
    return dict(DRAFT, action_id=uuid4().hex, **kw)


class Client(unittest.TestCase):
    def call(self, path, data=None, *, headers=None):
        return request(self.app, 'GET' if data is None else 'POST', '/api/' + path,
                       {**POST, **(self.headers if headers is None else headers)},
                       None if data is None else json.dumps(data).encode())

    def fetch(self, path, data=None, status=200, code=None, **kwargs):
        actual, headers, body = self.call(path, data, **kwargs)
        self.assertEqual(actual, status, (path, body[:300]))
        self.assertEqual(headers['Cache-Control'], 'no-store')
        self.assertRegex(headers[errors.RID], r'^[a-f0-9]{32}$')
        if code:
            self.assertEqual(headers[errors.CODE], code, path)
        return json.loads(body)

    def draft(self, **kw):
        body = new(**kw)
        return self.fetch('work-orders', body, 201)['order_id']

    def act(self, oid, action, version, status=200, code=None, **extra):
        data = dict(action_id=uuid4().hex, expected_version=version, action=action, note='人工登记', **extra)
        return self.fetch('work-orders/' + oid + '/actions', data, status, code)


class Office(Client):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.start()

    def start(self, mode='session', dashboard='external'):
        settings = load(self.root, {}, {
            'server.dashboard_mode': dashboard, 'security.mode': mode, 'security.secure_cookie': False,
            'security.session_secret': uuid4().hex, 'security.login_password': 'synthetic-password',
            'security.operator_token': 'fixture-token-only-for-tests-123' if mode == 'token' else '',
            'swarm.enabled': False, 'robot.enabled': False, 'model.base_url': '',
        })
        self.listener = running(RoadWatchServer(('127.0.0.1', 0), RobotConfig(), settings=settings))
        self.app = self.listener.__enter__()
        self.addCleanup(self.listener.__exit__, None, None, None)
        self.headers = {'Origin': 'http://127.0.0.1:' + str(self.app.server_port)}
        if mode == 'session':
            self.headers['Cookie'] = 'rw_session=' + self.app.sessions.issue()
        if mode == 'token':
            self.headers['Authorization'] = 'Bearer fixture-token-only-for-tests-123'
        self.database = self.app.dispatch_store.path
        self.journal = self.app.missions.operations

    def restart(self, *args):
        self.listener.__exit__(None, None, None)
        self.start(*args)

    def test_t02_offline_restart_and_t24_bundled(self):
        self.assertFalse(self.app.swarm or self.app.rag_store or self.app.robot.config.enabled)
        for path in ('notifications', 'work-orders'):
            result = self.fetch(path)
            self.assertEqual((result['total'], result['partial'], result['sources']['swarm']), (0, False, 'absent'))
        self.assertFalse(self.database.exists() or self.app.evidence.database.exists())
        draft = new(priority='urgent', due_at='2026-12-09T12:30:00+08:00', target_id='P04')
        receipt = self.fetch('work-orders', draft, 201)
        oid = receipt['order_id']
        self.assertRegex(oid, '^WO-MAN-[a-f0-9]{32}$')
        for version, action in enumerate(('edit','approve','acknowledge','feedback','return_for_followup',
                                          'feedback','accept'), 1):
            changes = {'changes': {'title': '重核记录'}} if action == 'edit' else {}
            reply = self.act(oid, action, version, **changes)
            self.assertEqual((reply['previous_version'], reply['version']), (version, version+1))
        before = self.fetch('work-orders/' + oid)
        self.assertTrue(before['accepted'])
        self.assertEqual(before['version'], 8)
        self.assertEqual(before['due_at'], '2026-12-09T04:30:00.000Z')
        self.assertTrue(all(x['registration'] == '人工登记' and x['actor'] == '部署授权操作席' for x in before['receipts']))
        self.assertEqual(self.fetch('notifications')['unread_count'], 8)
        self.assertEqual(self.fetch('notifications')['pending_count'], 0)
        self.restart('session', 'bundled')
        self.assertEqual(request(self.app, 'GET', '/')[0], 200)
        self.assertEqual(self.fetch('work-orders/' + oid), before)
        self.assertEqual(self.fetch('work-orders', draft, 201), receipt)
        self.assertEqual(self.fetch(LOOKUP, dict(scope='create_order', action_id=draft['action_id'])), receipt)
        self.assertFalse(self.journal.exists() or self.app.evidence.database.exists())
        page = self.fetch('work-orders/' + oid + '/timeline?limit=2')
        self.assertEqual([r['snapshot']['title'] for r in page['items']], [draft['title'], before['title']])
        self.assertEqual(page['through'], '8')
        self.assertEqual([x['version'] for x in self.fetch('work-orders/' + oid + '/timeline')['items']], list(range(1,9)))

    def test_t03_races_terminal_and_original_receipts(self):
        draft = new()
        with ThreadPoolExecutor(5) as pool:
            copies = list(pool.map(lambda _: self.fetch('work-orders', draft, 201), range(6)))
        self.assertTrue(all(r == copies[0] for r in copies))
        oid = copies[0]['order_id']
        self.fetch('work-orders', dict(draft, title='不同'), 409, 'ACTION_ID_CONFLICT')
        self.act(oid, 'accept', 1, 409, 'STATE_CONFLICT')
        self.act(oid, 'approve', True, 400)
        self.act(oid, 'edit', 1, 400, changes={'status':'resolved'})
        self.act(oid, 'edit', 1, 400, changes={'title':draft['title']})
        self.act(oid, 'request_review', 1, 409)
        path = 'work-orders/' + oid + '/actions'
        bodies = [dict(action_id=uuid4().hex, action='reject', expected_version=1, note='无需办理') for _ in range(2)]
        with ThreadPoolExecutor(2) as pool:
            replies = list(pool.map(lambda b: self.call(path, b), bodies))
        self.assertEqual(sorted(r[0] for r in replies), [200,409])
        i = next(i for i,r in enumerate(replies) if r[0] == 200)
        self.assertEqual(replies[1-i][1][errors.CODE], 'REVISION_CONFLICT')
        original = json.loads(replies[i][2])
        self.assertEqual(self.fetch(path, bodies[i]), original)
        self.fetch(path, dict(bodies[i], note='异文'), 409, 'ACTION_ID_CONFLICT')
        self.act(oid, 'edit', 2, 409, 'STATE_CONFLICT', changes={'title':'试改'})
        self.act(oid, 'approve', 2, 409, 'STATE_CONFLICT')
        self.assertEqual(self.fetch('notifications')['total'], 2)
        self.assertEqual(self.fetch('work-orders/' + oid)['status'], 'rejected')

    def test_t03_receipt_failure_rolls_back_every_table(self):
        oid = self.draft()
        def counts(db):
            return tuple(db.execute(f'SELECT count(*) FROM dispatch_{name}_v1').fetchone()[0]
                         for name in ('orders','versions','receipts','notices','reads'))
        with closing(sqlite3.connect(self.database)) as db:
            before = counts(db)
            db.execute("""CREATE TRIGGER fail_receipt BEFORE INSERT ON dispatch_receipts_v1
                          BEGIN SELECT RAISE(ABORT,'private-fault'); END""")
            self.fetch('work-orders', new(), 503, 'WRITE_RESULT_UNKNOWN')
            self.act(oid, 'approve', 1, 503, 'WRITE_RESULT_UNKNOWN')
            nid = self.fetch('notifications')['items'][0]['notification_id']
            self.fetch('notifications/read', dict(action_id='failed',notification_ids=[nid]), 503)
            self.assertEqual(counts(db), before)
            self.assertEqual(self.fetch('work-orders/' + oid)['version'], 1)
            self.fetch(LOOKUP, dict(scope='read',action_id='failed'), 404, 'NOT_FOUND')
            db.execute('DROP TRIGGER fail_receipt')
        self.act(oid, 'approve', 1)

    def test_t11_cut_manual_response_lookup_no_retry(self):
        self.post = lambda body, path: self.call(path.removeprefix('/api/'), body)
        data = new()
        original = errors.Decisions.cut_response(self, '/api/work-orders', data, 201)
        lookup = dict(scope='create_order',action_id=data['action_id'])
        self.assertEqual(self.fetch(LOOKUP, lookup), original)
        self.fetch(LOOKUP, dict(lookup, scope='publish'), 404)
        self.fetch(LOOKUP, dict(lookup, action_id='unknown'), 404)
        self.assertEqual(self.fetch('notifications')['total'], 1)

    def test_t17_batch_shared_read_is_independent_of_pending(self):
        oid = self.draft()
        nid = self.fetch('notifications')['items'][0]['notification_id']
        other = dict(self.headers, Cookie='rw_session=' + self.app.sessions.issue())
        self.assertTrue(self.fetch('notifications/' + nid, headers=other)['unread'])
        self.assertTrue(self.fetch('notifications/' + nid)['unread'])
        self.fetch('notifications/read', dict(action_id='bad', notification_ids=[nid, 'N-P-'+'f'*32]), 404)
        self.assertEqual(self.fetch('notifications')['unread_count'], 1)
        ids = [nid, self.fetch('notifications', dict(action_id='notice',title='交班',content='请查看'), 201)['notification_id']]
        body = dict(action_id='mark', notification_ids=ids)
        self.act(oid, 'approve', 1)
        response = self.fetch('notifications/read', body, headers=other)
        self.assertEqual(self.fetch('notifications/read', body), response)
        self.fetch('notifications/read', dict(body, notification_ids=[nid]), 409, 'ACTION_ID_CONFLICT')
        self.assertEqual(self.fetch(LOOKUP, dict(action_id='mark', scope='read')), response)
        data = self.fetch('notifications')
        self.assertEqual((data['unread_count'], data['pending_count']), (1,1))
        old = self.fetch('notifications/' + nid)
        self.assertEqual((old['status'],old['current_status'],old['pending'],old['unread']),
                         ('draft','approved',False,False))
        latest = self.fetch('notifications?pending=true')['items'][0]['notification_id']
        self.fetch('notifications/read', dict(action_id='last', notification_ids=[latest]))
        self.restart()
        self.assertEqual(self.fetch('notifications')['unread_count'], 0)
        self.assertEqual(self.fetch('notifications')['pending_count'], 1)
        self.assertEqual(self.fetch('work-orders/' + oid)['version'], 2)

    def test_t18_content_role_and_internal_targets(self):
        oid = self.draft()
        data = dict(action_id='post',title='轮班安排',content='请交接',owner_role='A',order_id=oid)
        item = self.fetch('notifications', data, 201)
        self.assertEqual(self.fetch('notifications', data, 201), item)
        self.assertEqual(self.fetch('notifications?type=announcement&owner_role=A')['total'],1)
        self.assertEqual(self.fetch('notifications?type=announcement&owner_role=B')['total'],0)
        self.assertEqual(self.fetch('notifications/' + item['notification_id'])['order_id'], oid)
        for extra in (dict(url='https://invalid.example'), dict(type='work_order'), dict(actor='伪造'),
                      dict(status='approved'),dict(content='<script>alert(1)</script>'),dict(content='x'*2001),
                      dict(title='\x00'),dict(order_id='evil'),dict(mission_id='fake')):
            self.fetch('notifications', dict(data, action_id=uuid4().hex, **extra), 400)
        self.fetch('notifications',dict(data,action_id='missing',order_id='WO-MAN-' + 'b'*32),404)
        for ids in ([], None, [item['notification_id']]*2, [['bad']], ['N-P-'+uuid4().hex for _ in range(101)]):
            self.fetch('notifications/read', dict(action_id='invalid', notification_ids=ids),400)
        for bad in ('limit=0','limit=101','limit=2&limit=1','source=bad','pending=1','status=x','cursor=x',
                    'source=','unread=false','extra=1','limit=-1'):
            self.fetch('work-orders?' + bad, status=400)
        for bad in (dict(owner_role=''),dict(due_at='tomorrow'),dict(status='draft'),dict(source='swarm'),
                    dict(due_at='2026-12-01T09:00:00+01:60'),dict(due_at='2026-02-29T12:00:00Z'),
                    dict(priority='none'),dict(mission_id='MIS-'+'1'*32),dict(action_id='bad?')):
            self.fetch('work-orders', new() | bad,400)

    def test_t19_ties_snapshot_and_binding(self):
        self.app.dispatch_store.clock = lambda: '2026-12-01T00:00:00.000Z'
        orig = [self.draft() for _ in range(7)]
        first = self.fetch('work-orders?limit=2&status=draft')
        self.act(min(orig), 'approve', 1)
        self.draft()
        cursor = first['next_cursor']
        for path in ('work-orders?limit=2&status=approved','notifications?limit=2','work-orders?limit=3'):
            self.fetch(path + '&cursor=' + cursor, status=400, code='INVALID_CURSOR')
        ids = []
        page = first
        while True:
            self.assertEqual(page['total'], 7)
            self.assertTrue(all(i['version']==1 for i in page['items']))
            ids.extend(i['order_id'] for i in page['items'])
            if not page['next_cursor']:
                break
            page = self.fetch('work-orders?limit=2&status=draft&cursor=' + page['next_cursor'])
            self.assertEqual(page['watermarks'], first['watermarks'])
        self.assertEqual(ids, sorted(orig, reverse=True))
        self.assertEqual(self.fetch('work-orders')['total'], 8)
        with patch('roadwatch_work_orders.paging.monotonic', return_value=10**20):
            self.fetch('work-orders?limit=2&status=draft&cursor=' + cursor, status=400, code='INVALID_CURSOR')
        self.restart()
        self.fetch('work-orders?limit=2&status=draft&cursor=' + cursor, status=400, code='INVALID_CURSOR')

    def test_t20_absent_locked_corrupt_recovered(self):
        self.draft()
        self.assertEqual(self.fetch('work-orders')['sources']['swarm'], 'absent')
        self.assertFalse(self.journal.exists())
        self.journal.parent.mkdir(exist_ok=True)
        with closing(sqlite3.connect(self.journal)) as db:
            db.execute('BEGIN EXCLUSIVE')
            result = self.fetch('work-orders')
            self.assertTrue(result['partial'])
            self.assertEqual(result['sources']['swarm'], 'STORAGE_BUSY')
            self.assertEqual(result['count_scope'], ['manual'])
            self.fetch('work-orders?source=swarm', status=503, code='STORAGE_BUSY')
            self.draft()
        self.journal.write_bytes(b'invalid-private-db')
        result = self.fetch('notifications')
        self.assertTrue(result['partial'])
        self.assertEqual(result['sources']['swarm'], 'STORAGE_UNAVAILABLE')
        self.assertEqual(result['unread_count'], 2)
        self.journal.rename(self.journal.with_suffix('.corrupt'))
        self.assertFalse(self.fetch('work-orders')['partial'])
        self.assertFalse(self.journal.exists())

    def test_t20_missing_manual_snapshot_is_not_empty(self):
        oid = self.draft()
        with closing(sqlite3.connect(self.database)) as db, db:
            db.execute('UPDATE dispatch_orders_v1 SET version=2 WHERE id=?', (oid,))
        self.fetch('work-orders/' + oid, status=409, code='STATE_CONFLICT')
        self.act(oid, 'approve', 1, 409, 'STATE_CONFLICT')
        for path in ('work-orders','notifications'):
            mixed = self.fetch(path)
            self.assertTrue(mixed['partial'])
            self.assertEqual(mixed['sources']['manual'],'STATE_CONFLICT')
            self.fetch(path + '?source=manual', status=409, code='STATE_CONFLICT')

    def test_t21_authentication_trace_and_static_isolation(self):
        for mode in ('session', 'token','local_trusted'):
            self.restart(mode)
            self.fetch('work-orders',headers={},status=403)
            self.fetch('notifications',dict(title='x'),403,headers={})
            wrong = dict(self.headers, Origin='https://invalid.example')
            self.fetch('notifications/read',{},403,'ORIGIN_REJECTED',headers=wrong)
            self.fetch('work-orders',headers=wrong,status=403,code='ORIGIN_REJECTED')
            logs = StringIO()
            with redirect_stderr(logs):
                oid = self.draft(title='private-text')
                status, headers, _ = self.call('work-orders/'+oid)
                self.assertEqual(status, 200)
                self.fetch('notifications?owner_role=private-text')
                deadline = time.monotonic() + 2
                while headers[errors.RID] not in logs.getvalue() and time.monotonic() < deadline:
                    time.sleep(.002)
            trace = [json.loads(line) for line in logs.getvalue().splitlines() if headers[errors.RID] in line]
            self.assertEqual([r['route'] for r in trace], ['/api/work-orders/{order_id}'])
            self.assertNotIn('private-text', logs.getvalue())
            self.assertNotIn(oid, logs.getvalue())
            self.assertNotIn('fixture-token-only-for-tests-123', logs.getvalue())
            self.assertNotIn('rw_session', logs.getvalue())
            self.assertEqual(request(self.app,'GET','/data/evidence/dispatch.sqlite3',self.headers)[0],404)
            if mode=='session':
                self.app.sessions.entries.clear()
                self.fetch('notifications',status=403,code='AUTH_REQUIRED')

    def test_t22_owner_and_listener_isolation(self):
        oid = self.draft()
        with self.assertRaises(BlockingIOError):
            RoadWatchServer(('127.0.0.1',0), RobotConfig(), settings=self.app.settings)
        settings = load(self.root/'other',{}, {'security.mode':'local_trusted'})
        with running(RoadWatchServer(('127.0.0.1',0),RobotConfig(),settings=settings)) as second:
            headers = dict(Origin='http://127.0.0.1:'+str(second.server_port))
            self.assertEqual(request(second,'GET','/api/work-orders/'+oid,headers)[0],404)
            self.assertFalse(second.evidence.root.exists())
        self.assertEqual(self.fetch('work-orders/'+oid)['order_id'],oid)
