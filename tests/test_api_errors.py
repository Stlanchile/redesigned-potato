"""V0.10.7 authenticated loopback and fault-injection tests. All stores are temporary."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing, redirect_stderr
from http.client import HTTPConnection, IncompleteRead
from io import StringIO
import json
from pathlib import Path
import socket
import sqlite3
import threading
import time
import unittest
from unittest.mock import patch

from http_support import request
from roadwatch_app.transport import Handler
import test_agent_team as team
import test_runtime_readiness as readiness

CODE = 'X-RoadWatch-Error-Code'
RECOVERY = 'X-RoadWatch-Recovery'
RID = 'X-Request-ID'
FAKE = 'a' * 32


class Responses:
    def check_response(self, reply, status, code=None, recovery=None):
        actual, headers, body = reply
        self.assertEqual(actual, status, body[:180])
        self.assertEqual(headers.get_all(CODE), [code] if code else None)
        self.assertEqual(headers.get_all(RECOVERY), [recovery] if recovery else None)
        self.assertEqual(len(headers.get_all(RID, [])), 1)
        self.assertRegex(headers[RID], r'^[a-f0-9]{32}\Z')
        self.assertNotEqual(headers[RID], FAKE)
        self.assertNotIn(headers[RID].encode(), body)
        return headers[RID]


class Transport(Responses, unittest.TestCase):
    listener = readiness.Readiness.listener

    def test_t02_unique_on_concurrent_and_reused_connection(self):
        self.listener()
        headers = {RID: FAKE, CODE: 'INVALID_JSON', RECOVERY: 'FIX_INPUT'}
        with ThreadPoolExecutor(5) as pool:
            results = list(pool.map(lambda _: request(self.app, 'GET', '/api/health', headers), range(25)))
        ids = {self.check_response(reply, 200) for reply in results}
        self.assertEqual(Handler.protocol_version, 'HTTP/1.0')
        with (patch.object(Handler, 'protocol_version', 'HTTP/1.1'),
              closing(HTTPConnection('127.0.0.1', self.app.server_port, timeout=3)) as conn):
            conn.connect()
            original = conn.sock
            for path, expected in [('/api/ready', (403, 'AUTH_REQUIRED', 'REAUTHENTICATE')),
                                   ('/api/health', (200,)), ('/api/unknown', (404, 'NOT_FOUND', 'NONE'))]:
                conn.request('GET', path, headers=headers)
                with conn.getresponse() as response:
                    ids.add(self.check_response((response.status, response.headers, response.read()), *expected))
                self.assertIs(conn.sock, original)
        self.assertEqual(len(ids), 28)

    def test_t03_header_order_and_t05_distinct_recovery(self):
        self.listener(False, **{'swarm.enabled': False})
        get = lambda h: request(self.app, 'GET', '/api/ready', h)
        self.check_response(get({}), 403, 'AUTH_REQUIRED', 'REAUTHENTICATE')
        self.check_response(get(dict(self.headers, Origin='https://invalid.example')),
                            403, 'ORIGIN_REJECTED', 'MANUAL_REVIEW')
        reply = get(self.headers)
        self.assertEqual(json.loads(reply[2]), dict(scope='live_intake', ready=False, reason_code='LIVE_DISABLED'))
        self.check_response(reply, 503, 'LIVE_DISABLED', 'MANUAL_REVIEW')
        self.check_response(request(self.app, 'GET', '/api/runtime/status', self.headers), 200)
        self.check_response(request(self.app, 'POST', '/api/robots/TRON1-01/capture', self.headers),
                            403, 'CAPTURE_HEADER_REQUIRED', 'FIX_INPUT')

    def test_t03_token_session_expiry_and_direct_loopback(self):
        self.listener()
        for target in ('/api/agents/status', '/api/' + team.UNKNOWN + '/overview'):
            self.check_response(request(self.app, 'GET', target, {'Authorization': 'Bearer wrong'}),
                                403, 'AUTH_REQUIRED', 'REAUTHENTICATE')
        app = self.listener(False, **{'security.mode': 'local_trusted', 'security.operator_token': '',
                                      'swarm.enabled': False})
        origin = f'http://127.0.0.1:{app.server_port}'
        self.check_response(request(app, 'GET', '/api/agents', {'Referer': origin + '/'}), 200)
        for headers in ({}, {'Origin': origin, 'Via': 'sentinel'}, {'Origin': origin, 'Sec-Fetch-Site': 'cross-site'}):
            self.check_response(request(app, 'GET', '/api/agents', headers), 403, 'ORIGIN_REJECTED', 'MANUAL_REVIEW')

        app = self.listener(False, **{'security.mode': 'session', 'security.operator_token': '',
                                      'security.login_password': 'roadwatch-mock-only',
                                      'security.session_secret': 'S' * 40, 'security.secure_cookie': False,
                                      'swarm.enabled': False})
        headers = {'Origin': f'http://127.0.0.1:{app.server_port}'}
        self.check_response(request(app, 'GET', '/auth/login'), 200)
        with closing(HTTPConnection('127.0.0.1', app.server_port, timeout=2)) as conn:
            # A complete password in a truncated form cannot authorize the client.
            conn.request('POST', '/auth/login', b'password=roadwatch-mock-only',
                         {**headers, 'Content-Length': '100'})
            conn.sock.shutdown(socket.SHUT_WR)
            with conn.getresponse() as res:
                self.check_response((res.status, res.headers, res.read()), 400, 'INVALID_REQUEST', 'FIX_INPUT')
                self.assertNotIn('Set-Cookie', res.headers)
        login = request(app, 'POST', '/auth/login?next=missions', headers, b'password=roadwatch-mock-only')
        self.check_response(login, 303)
        self.assertEqual(login[1]['Location'], '/index.html#tunnel')
        self.assertIn('HttpOnly; SameSite=Strict', login[1]['Set-Cookie'])
        headers['Cookie'] = login[1]['Set-Cookie'].split(';')[0]
        self.check_response(request(app, 'GET', '/api/agents', headers), 200)
        with app.sessions.lock:
            for key in app.sessions.entries:
                app.sessions.entries[key] = time.monotonic() - 1
        self.check_response(request(app, 'GET', '/api/agents', headers), 403, 'AUTH_REQUIRED', 'REAUTHENTICATE')
        self.check_response(request(app, 'POST', '/api/robots/TRON1-01/capture', headers),
                            403, 'AUTH_REQUIRED', 'REAUTHENTICATE')

    def test_t04_transport_and_bounded_drain(self):
        app = self.listener()
        path = '/api/swarm/sessions'
        headers = {**self.headers, 'Content-Type': 'application/json'}
        for payload, status, reason in [(b'', 413, 'BODY_SIZE_INVALID'), (b'\xff', 400, 'INVALID_JSON'),
                                        (b'{', 400, 'INVALID_JSON'), (b'{"x":NaN}', 400, 'INVALID_JSON'),
                                        (b'[]', 400, 'INVALID_REQUEST')]:
            self.check_response(request(app, 'POST', path, headers, payload), status, reason, 'FIX_INPUT')
        self.check_response(request(app, 'POST', path, self.headers, b'{}'),
                            415, 'UNSUPPORTED_MEDIA_TYPE', 'FIX_INPUT')
        self.check_response(request(app, 'GET', '/api/events?after=-1'), 400, 'INVALID_CURSOR', 'FIX_INPUT')
        self.check_response(request(app, 'GET', '/api/missing'), 404, 'NOT_FOUND', 'NONE')
        for method in ('POST', 'PATCH'):
            self.check_response(request(app, method, '/api/missing', headers, b'x' * 98304),
                                404, 'NOT_FOUND', 'NONE')

        def partial(length, chunks, shutdown=False):
            with closing(HTTPConnection('127.0.0.1', app.server_port, timeout=2)) as conn:
                conn.request('POST', path, headers={**headers, 'Content-Length': str(length)})
                for part in chunks:
                    conn.send(part)
                if shutdown:
                    conn.sock.shutdown(socket.SHUT_WR)
                with conn.getresponse() as res:
                    return res.status, res.headers, res.read()

        self.check_response(partial('x', [], True), 400, 'INVALID_REQUEST', 'FIX_INPUT')
        self.check_response(partial(100, [b'{}'], True), 400, 'INVALID_JSON', 'FIX_INPUT')
        # Stop writing before the declared end. The server may consume at most 64 KiB
        # and must release the handler even if the peer keeps the request open.
        for fragments in ([b'a' * 4096] * 16, [b'a']):
            closed = threading.Event()
            original = Handler.reject_write

            def reject(handler, *args):
                original(handler, *args)
                closed.set()

            with patch.object(Handler, 'reject_write', reject):
                start = time.monotonic()
                with closing(HTTPConnection('127.0.0.1', app.server_port, timeout=2)) as conn:
                    conn.request('POST', path, headers={**headers, 'Content-Length': '100000'})
                    for fragment in fragments:
                        conn.send(fragment)
                    self.assertTrue(closed.wait(1))
                    if len(fragments) == 1:
                        self.assertGreaterEqual(time.monotonic() - start, 0.08)
                    with conn.getresponse() as res:
                        self.check_response((res.status, res.headers, res.read()), 413, 'BODY_SIZE_INVALID', 'FIX_INPUT')

    def test_t05_catalog_and_localized_rejections(self):
        from agent_runtime.runtime import Conflict
        from roadwatch_app.http_trace import RECOVERY
        spec = json.loads((Path(__file__).resolve().parents[1] / 'contracts/openapi.json').read_text())
        self.assertEqual(RECOVERY, spec['x-roadwatch-recovery'])
        self.assertEqual((len(RECOVERY), len(set(RECOVERY.values()))), (29, 7))
        self.listener()
        for code in ('STALE_ACTION_CONTEXT', 'ACTION_ID_CONFLICT', 'ASSESSMENT_BLOCKED'):
            with patch.object(self.app.swarm, 'resume_session', side_effect=Conflict('相同的新提示', code)):
                reply = request(self.app, 'POST', '/api/' + team.UNKNOWN + '/actions',
                                {**self.headers, 'Content-Type': 'application/json'}, b'{}')
            self.check_response(reply, 409, code, RECOVERY[code])
            self.assertEqual(json.loads(reply[2]), {'error': '相同的新提示'})

    def test_t10_readiness_and_passive_lock(self):
        def read(path, *expected):
            reply = request(self.app, 'GET', '/api/' + path, self.headers)
            self.check_response(reply, *expected)
            self.assertNotIn(b'sentinel', reply[2])
            return json.loads(reply[2])

        for options, reason in [({'model.analysis_model': ''}, 'MODEL_CONFIG_INVALID'),
                                ({'model.trusted_base_url': ''}, 'MODEL_POLICY_DENIED')]:
            self.listener(**options)
            ready = read('ready', 503, reason, 'MANUAL_REVIEW')
            self.assertEqual(ready, dict(scope='live_intake', ready=False, reason_code=reason))
            self.assertEqual(read('runtime/status', 200)['readiness'], ready)
        app = self.listener()
        with closing(sqlite3.connect(app.swarm.path)) as db:
            db.execute('BEGIN EXCLUSIVE')
            read('agents/status', 503, 'STORAGE_BUSY', 'RETRY_LATER')
            read('ready', 503, 'CHECK_TIMEOUT', 'RETRY_LATER')
        read('agents/status', 200)
        with patch('roadwatch_app.transport.reader', side_effect=TimeoutError('sentinel')):
            read('agents/status', 503, 'CHECK_TIMEOUT', 'RETRY_LATER')
        with patch('roadwatch_app.transport.reader', side_effect=sqlite3.OperationalError('database is locked')):
            read('agents/status', 503, 'STORAGE_UNAVAILABLE', 'MANUAL_REVIEW')
        with patch.object(app.readiness, 'snapshot', side_effect=RuntimeError('sentinel')):
            self.assertEqual(read('runtime/status', 503, 'SERVICE_UNAVAILABLE', 'MANUAL_REVIEW'),
                             dict(error='运行状态暂不可用', code='CHECK_FAILED'))
            self.assertEqual(read('ready', 503, 'SERVICE_UNAVAILABLE', 'MANUAL_REVIEW'),
                             dict(scope='live_intake', ready=False, reason_code='CHECK_FAILED'))
        app.swarm.close()
        read('agents/status', 503, 'SERVICE_UNAVAILABLE', 'MANUAL_REVIEW')

    def test_t12_strip_query_and_path(self):
        self.listener()
        with redirect_stderr(StringIO()) as log:
            request(self.app, 'GET', '/api/sentinel-path?token=sentinel-query')
        self.assertNotIn('sentinel', log.getvalue())

    def test_t12_log_and_storage_privacy(self):
        self.listener()
        out = StringIO()
        with (redirect_stderr(out), patch.object(self.app.evidence, 'list', side_effect=OSError('/private/sentinel-db'))):
            unknown = request(self.app, 'GET', '/api/sentinel-path?token=sentinel-query')
            storage = request(self.app, 'GET', '/api/evidence', dict(self.headers, Cookie='sentinel-cookie'))
            with patch.object(self.app.dashboard, 'revision', object()):
                fault = request(self.app, 'GET', '/api/charts')
            deadline = time.monotonic() + 2
            while out.getvalue().count('"request_id"') < 3 and time.monotonic() < deadline:
                time.sleep(.002)
        self.assertNotIn('sentinel', out.getvalue())
        ids = {self.check_response(unknown, 404, 'NOT_FOUND', 'NONE'),
               self.check_response(storage, 500, 'STORAGE_UNAVAILABLE', 'MANUAL_REVIEW'),
               self.check_response(fault, 500, 'UNCLASSIFIED_ERROR', 'NONE')}
        logs = [json.loads(line) for line in out.getvalue().splitlines() if line.startswith('{')]
        self.assertEqual(len(logs), 3)
        self.assertEqual({row['request_id'] for row in logs}, ids)
        self.assertEqual({row['route'] for row in logs}, {'unknown', '/api/evidence', '/api/charts'})
        for row in logs:
            self.assertGreaterEqual(row['duration_ms'], 0)
            self.assertEqual(row['method'], 'GET')


class Decisions(Responses, unittest.TestCase):
    def setUp(self):
        self.j = team.Journey()
        self.addCleanup(self.j.doCleanups)
        self.j.setUp()
        self.j.create()
        self.path = '/api/' + self.j.path_for('/actions')
        self.headers = {**self.j.headers, 'Content-Type': 'application/json'}
        self.body = self.decision('approve', 'first')

    def decision(self, action, aid, **extra):
        pending = self.j.stable('waiting_human')['pending_action']
        pending.pop('actions')
        return dict(pending, action_id=aid, action=action, note='sentinel-note', **extra)

    def post(self, body, path=None):
        return request(self.j.app, 'POST', path or self.path, self.headers, json.dumps(body))

    def test_t05_conflict_causes_and_t06_competing_seats(self):
        with ThreadPoolExecutor(2) as pool:
            results = list(pool.map(lambda aid: self.post(dict(self.body, action_id=aid)), ('a', 'b')))
        self.assertEqual(sorted(reply[0] for reply in results), [202, 409])
        winner = 'a' if results[0][0] == 202 else 'b'
        self.check_response(next(r for r in results if r[0] == 409), 409, 'STALE_ACTION_CONTEXT', 'REFRESH_STATE')
        self.check_response(self.post(dict(self.body, action_id=winner, note='另一决定')),
                            409, 'ACTION_ID_CONFLICT', 'MANUAL_REVIEW')
        self.assertEqual(self.j.stable('waiting_human')['work_order']['version'], 2)

    def test_t08_committed_but_snapshot_unavailable(self):
        original = self.j.rt.get_session
        # Only fail the request thread's post-commit read. The graph remains live.
        submit = self.j.rt.resume_session
        post_commit = threading.local()

        def resume(*args):
            submit(*args)
            post_commit.fail = True

        def read(*args):
            if getattr(post_commit, 'fail', False):
                raise OSError('sentinel-db')
            return original(*args)

        with patch.object(self.j.rt, 'resume_session', resume), patch.object(self.j.rt, 'get_session', read):
            result = self.post(self.body)
        self.assertEqual(self.j.stable('waiting_human')['work_order']['version'], 2)
        self.check_response(result, 503, 'WRITE_RESULT_UNKNOWN', 'CHECK_RESULT')
        self.check_response(self.post(self.body), 202)

    def test_t03_same_denial_for_unknown_and_known(self):
        for target in (self.j.path_for(), team.UNKNOWN):
            for suffix in ('', '/overview', '/timeline'):
                reply = request(self.j.app, 'GET', '/api/' + target + suffix)
                self.check_response(reply, 403, 'AUTH_REQUIRED', 'REAUTHENTICATE')
                self.assertEqual(json.loads(reply[2]), {'error': '当前操作需要认证'})

    def test_t04_two_hundred_oversize_reviews(self):
        path = '/api/device-operations/DOP-' + '0' * 32 + '/reviews'
        ids = set()
        for n in range(200):
            size = [16385, 17000, 65536, 98304][n % 4]
            reply = request(self.j.app, 'POST', path, self.headers, b'x' * size)
            ids.add(self.check_response(reply, 413, 'BODY_SIZE_INVALID', 'FIX_INPUT'))
            self.assertEqual(json.loads(reply[2])['code'], 'body_size')
        self.assertEqual(len(ids), 200)

    def test_t11_failure_before_and_after_handshake(self):
        def get(path):
            return request(self.j.app, 'GET', path, self.headers)

        path = '/api/' + self.j.path_for('/stream')
        self.check_response(get(path + '?after=9223372036854775808'), 400, 'INVALID_CURSOR', 'FIX_INPUT')
        static = get('/assets/robot-camera.js')
        self.check_response(static, 200)
        self.assertEqual(static[2], (Path(__file__).resolve().parents[1] / 'assets/robot-camera.js').read_bytes())
        with patch.object(self.j.rt, 'poll_events', side_effect=OSError('sentinel-db')):
            self.check_response(get(path), 503, 'STORAGE_UNAVAILABLE', 'MANUAL_REVIEW')
        events = self.j.rt.poll_events(self.j.sid, 0)[:1]
        with (redirect_stderr(StringIO()) as out,
              patch.object(self.j.rt, 'poll_events', side_effect=[events, sqlite3.OperationalError('sentinel-db')]),
              patch.object(self.j.app.robot, 'wait_for_frame', side_effect=RuntimeError('sentinel-frame'))):
            sse = get(path)
            camera = get('/api/robots/TRON1-01/stream')
        self.assertEqual(sse[2], ('id: 1\ndata: ' + json.dumps(events[0], ensure_ascii=False) +
                                  '\n\n: heartbeat\n\n').encode())
        self.assertEqual(camera[2], b'')
        self.assertNotIn('sentinel', out.getvalue())
        for response in (sse, camera):
            rid = self.check_response(response, 200)
            entries = [json.loads(line) for line in out.getvalue().splitlines() if rid in line]
            self.assertEqual([row['phase'] for row in entries], ['handshake', 'stream_closed'])
            self.assertGreaterEqual(entries[-1]['lifetime_ms'], 0)
            self.assertTrue(entries[-1]['interrupted'])

    def feedback(self):
        for action in ('approve', 'acknowledge'):
            self.j.act(action)
            self.j.stable('waiting_human')
        return self.decision('feedback', 'reply')

    def test_t07_photo_provenance_integrity_and_reuse(self):
        body = self.feedback()
        duplicate = self.j.photo(0)
        photo = self.j.photo(1)
        store = self.j.rt.evidence
        record = store.get(photo)
        original = self.j.rt.get_session(self.j.sid)

        def invalid(*refs):
            self.check_response(self.post(dict(body, evidence_refs=list(refs))),
                                400, 'INVALID_EVIDENCE', 'FIX_INPUT')
            self.assertEqual(self.j.rt.get_session(self.j.sid), original)

        invalid()
        invalid('EV-' + 'F' * 32)
        invalid(duplicate)
        invalid(photo, photo)
        for key, value in [('source_type', 'real_robot'), ('robot_id', 'other-robot'),
                           ('inspection_point_id', 'other-point'), ('mission_id', 'other-mission'),
                           ('capture_requested_at', '2000-01-01T00:00:00Z')]:
            with self.subTest(field=key):
                def update(value):
                    with store._db(write=True) as db:
                        db.execute(f'UPDATE evidence SET {key}=? WHERE evidence_id=?', (value, photo))
                update(value)
                try:
                    invalid(photo)
                finally:
                    update(record[key])
        self.assertEqual(store.related_ids(self.j.event), [])
        path = store._path(record['file_path'])
        image = path.read_bytes()
        body['evidence_refs'] = [photo]
        try:
            path.write_bytes(bytes([image[0] ^ 1]) + image[1:])
            self.check_response(self.post(body), 409, 'EVIDENCE_CONFLICT', 'MANUAL_REVIEW')
            self.assertEqual(store.related_ids(self.j.event), [])
        finally:
            path.write_bytes(image)
        self.check_response(self.post(body), 202)
        self.assertEqual(self.j.stable('waiting_human')['work_order']['version'], 4)
        self.j.act('return_for_followup')
        body = self.decision('feedback', 'reply-again')
        original = self.j.rt.get_session(self.j.sid)
        invalid(photo)
        invalid(self.j.photo(1))
        self.assertEqual(store.related_ids(self.j.event), [photo])
        new = self.j.photo(2)
        self.check_response(self.post(dict(body, evidence_refs=[new])), 202)
        self.assertEqual(self.j.stable('waiting_human')['work_order']['version'], 6)
        self.assertEqual(store.related_ids(self.j.event), [photo, new])

    def cut_response(self, path, body, status):
        """Allow the real transaction and headers, then cut the TCP response mid-body."""
        send = Handler.send_bytes
        receipt = []

        def interrupt(handler, actual, content, mime):
            if handler.path != path or actual != status:
                return send(handler, actual, content, mime)
            receipt.append(json.loads(content))
            handler.send_response(actual)
            handler.send_header('Content-Type', mime)
            handler.send_header('Content-Length', str(len(content)))
            handler.end_headers()
            handler.wfile.write(content[:1])
            handler.connection.shutdown(socket.SHUT_WR)
            handler.close_connection = True

        with patch.object(Handler, 'send_bytes', interrupt), self.assertRaises(IncompleteRead) as caught:
            self.post(body, path)
        self.assertEqual(caught.exception.partial, b'{')
        self.assertEqual(len(receipt), 1)
        return receipt[0]

    def test_t08_truncated_swarm_and_mission_receipts(self):
        body = self.feedback()
        j = self.j
        j.robot.image = j.images[1]
        capture = dict(action_id='photo', expected_revision=j.rev, target_id=team.joint.POINT, event_id=j.event)
        path = '/api/' + j.path + 'captures'
        count = len(j.photos)
        receipt = self.cut_response(path, capture, 201)
        with j.rt.evidence._db() as db:
            stored, = db.execute('SELECT response FROM mission_audit_v1 WHERE action_id=?', ('photo',))
        self.assertEqual(json.loads(stored[0]), receipt)
        self.assertEqual(j.api(j.path.rstrip('/'))['revision'], j.rev + 1)
        replay = self.post(capture, path)
        self.check_response(replay, 201)
        self.assertEqual(json.loads(replay[2]), receipt)
        self.check_response(self.post(dict(capture, target_id='other'), path),
                            409, 'ACTION_ID_CONFLICT', 'MANUAL_REVIEW')
        self.assertEqual(len(j.photos), count + 1)
        ref = receipt['evidence_id']
        body['evidence_refs'] = [ref]
        watermark = j.overview()['last_sequence']
        self.cut_response(self.path, body, 202)
        current = j.stable('waiting_human')
        self.assertEqual(current['work_order']['version'], 4)

        def snapshot():
            events = j.rt.events(j.sid, watermark)
            received = [e['payload']['client_action_id'] for e in events if e['type'] == 'approval.received']
            self.assertEqual(received, [body['action_id']])
            self.assertEqual([e['payload']['id'] for e in events if e['type'] == 'evidence.created'], [ref])
            self.assertEqual(j.rt.evidence.related_ids(j.event), [ref])
            with j.rt.db() as db:
                row, = db.execute('SELECT body FROM actions WHERE sid=? AND id=?', (j.sid, body['action_id']))
                self.assertEqual(json.loads(row[0]), body)
                calls = db.execute('SELECT calls FROM sessions WHERE id=?', (j.sid,)).fetchone()[0]
            return calls, sum(e['type'] == 'model.started' for e in events), len(events)
        before = snapshot()
        self.assertGreater(before[0], 0)
        result = self.post(body)
        self.check_response(result, 202)
        self.assertEqual(json.loads(result[2]), j.rt.get_session(j.sid))
        self.check_response(self.post(dict(body, note='changed')), 409, 'ACTION_ID_CONFLICT', 'MANUAL_REVIEW')
        self.assertEqual(snapshot(), before)
        self.assertEqual(j.counts(), (0, 0))

    def test_t08_t09_truncated_dispatch_and_independent_review(self):
        j = self.j
        op = j.execute(3, 'sim-mismatch')
        path = '/api/device-operations/' + op['operation_id']
        body = dict(action_id='dispatch', action='dispatch', expected_revision=op['revision'])
        receipt = self.cut_response(path + '/actions', body, 200)
        self.assertEqual(receipt['state'], 'dispatched')

        def detail():
            reply = request(j.app, 'GET', path, j.headers)
            self.check_response(reply, 200)
            return json.loads(reply[2])
        before = detail()
        self.assertEqual(before['state'], 'verification_failed')
        self.assertEqual(before['review_status'], 'pending')
        self.assertEqual(before['command']['command_id'], receipt['command']['command_id'])
        self.assertEqual(j.counts(), (1, 1))
        replay = self.post(body, path + '/actions')
        self.check_response(replay, 200)
        self.assertEqual(json.loads(replay[2]), receipt)
        self.check_response(self.post(dict(body, expected_revision=op['revision'] + 1), path + '/actions'),
                            409, 'ACTION_ID_CONFLICT', 'MANUAL_REVIEW')
        review = dict(action_id='review', expected_revision=before['revision'], opinion='inconclusive',
                      command_id=before['command']['command_id'], note='模拟复核')
        original = self.cut_response(path + '/reviews', review, 201)
        self.assertEqual(original['sequence'], 1)
        self.assertEqual(detail(), before | dict(reviews=[original], review_status='recorded'))
        replay = self.post(review, path + '/reviews')
        self.check_response(replay, 201)
        self.assertEqual(json.loads(replay[2]), original)
        self.check_response(self.post(dict(review, opinion='consistent'), path + '/reviews'),
                            409, 'ACTION_ID_CONFLICT', 'MANUAL_REVIEW')
        self.assertEqual(detail(), before | dict(reviews=[original], review_status='recorded'))
        self.assertEqual(j.counts(), (1, 1))

    def test_t09_storage_error_on_read_never_offers_retry(self):
        with patch.object(self.j.app.devices, 'read', side_effect=sqlite3.OperationalError('database is locked')):
            result = request(self.j.app, 'GET', '/api/devices', self.headers)
        self.check_response(result, 503, 'STORAGE_UNAVAILABLE', 'MANUAL_REVIEW')
        self.assertEqual(json.loads(result[2])['code'], 'storage_unavailable')

    def test_t08_lost_acceptance_runs_summary_once(self):
        j = self.j
        body = self.feedback()
        self.check_response(self.post(dict(body, evidence_refs=[j.photo(1)])), 202)
        accept = self.decision('accept', 'accept')
        watermark = j.overview()['last_sequence']
        self.cut_response(self.path, accept, 202)
        finished = j.stable('completed')
        self.assertTrue(finished['report_id'])
        self.assertTrue(finished['lesson_id'])

        def snapshot():
            events = j.rt.events(j.sid, watermark)
            self.assertEqual([e['payload']['agent'] for e in events if e['type'] == 'model.started'], ['summarize'])
            for kind in ('approval.received', 'report.created', 'lesson.pending_review', 'session.completed'):
                self.assertEqual(sum(e['type'] == kind for e in events), 1, kind)
            with j.rt.db() as db:
                calls = db.execute('SELECT calls FROM sessions WHERE id=?', (j.sid,)).fetchone()[0]
                reports = db.execute('SELECT count(*) FROM reports WHERE sid=?', (j.sid,)).fetchone()[0]
                self.assertEqual(reports, 1)
            return calls, len(events)

        before = snapshot()
        replay = self.post(accept)
        self.check_response(replay, 202)
        self.assertEqual(json.loads(replay[2]), j.rt.get_session(j.sid))
        self.check_response(self.post(dict(accept, note='changed')), 409, 'ACTION_ID_CONFLICT', 'MANUAL_REVIEW')
        self.assertEqual(snapshot(), before)

    def test_t09_changed_assessment_blocks_dispatch_before_delivery(self):
        j = self.j
        op = j.execute(3)
        j.rt.sensors.import_bytes(team.joint.sample(j.record, revision=2))
        path, body = team.joint.Joint.dispatch_request(j, op)
        for _ in range(2):
            reply = self.post(body, '/api/' + path)
            self.check_response(reply, 409, 'ASSESSMENT_BLOCKED', 'MANUAL_REVIEW')
            self.assertEqual(json.loads(reply[2])['code'], 'assessment_blocked')
        self.check_response(self.post(self.body), 409, 'AUTHORIZATION_INVALID', 'MANUAL_REVIEW')
        self.assertEqual(j.counts(), (0, 0))

    def test_t10_camera_errors_retain_legacy_status_and_body(self):
        from collections import ChainMap
        app = self.j.app

        def capture(status, code):
            reply = request(app, 'POST', '/api/robots/TRON1-01/capture', self.headers)
            self.check_response(reply, status, 'CAMERA_UNAVAILABLE', 'MANUAL_REVIEW')
            self.assertEqual(json.loads(reply[2])['code'], code)
            self.assertNotIn(b'sentinel', reply[2])

        for scenario, status, code in [('capture-stale', 409, 'stale'), ('capture-invalid', 502, 'invalid_image')]:
            self.j.robot.choose(scenario)
            capture(status, code)
        self.j.robot.choose('png')
        with patch.object(app.robot, '_capture_status', side_effect=TimeoutError('sentinel')):
            capture(504, 'timeout')
        with patch.object(app, 'settings', ChainMap({'evidence.max_image_bytes': 1}, app.settings)):
            reply = request(app, 'POST', '/api/robots/TRON1-01/capture', self.headers)
            self.check_response(reply, 413, 'BODY_SIZE_INVALID', 'FIX_INPUT')
        self.assertEqual(app.evidence.list(50, 0), [])

    def test_t12_body_exceptions_are_not_field_errors_and_logs_contain_no_notes(self):
        j = self.j
        photo = j.photo(1)
        path = '/api/evidence/' + photo
        headers = dict(self.headers, Authorization='Bearer sentinel-credential')
        with redirect_stderr(StringIO()) as out:
            with patch.object(j.app.evidence, 'annotate', side_effect=ValueError('sentinel-path')):
                reply = request(j.app, 'PATCH', path, headers, b'{"description":"sentinel-note"}')
                self.check_response(reply, 500, 'WRITE_RESULT_UNKNOWN', 'CHECK_RESULT')
                self.assertNotIn(b'sentinel', reply[2])
            with patch.object(j.app.evidence, 'get', side_effect=ValueError('sentinel-db')):
                self.check_response(request(j.app, 'GET', path, headers),
                                    500, 'STORAGE_UNAVAILABLE', 'MANUAL_REVIEW')
            self.check_response(self.post(self.body), 202)
            j.stable('waiting_human')
        self.assertNotIn('sentinel', out.getvalue())
        self.assertNotIn(j.sid, out.getvalue())
        self.assertNotIn(photo, out.getvalue())
        self.assertNotIn(self.headers['Cookie'], out.getvalue())
        self.assertIn('/api/swarm/sessions/{sid}/actions', out.getvalue())
