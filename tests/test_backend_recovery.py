"""B12 version fences, response loss, failure before and after a domain commit."""

import base64
import hashlib
import socket
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from http.client import RemoteDisconnected
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

from backend_next_support import TERMINAL, Scene, uid
from http_support import request

from roadwatch_app.transport import Handler
from roadwatch_time import utc_now


def old_case(a, b):
    base = '/api/missions'
    create = dict(
        action_id=uid(),
        expected_revision=0,
        title='旧接口回读',
        mode='exercise',
        targets=[dict(target_id='P04-SENSOR', requirement='复核原件')],
    )
    opened = a.call(base, create, 201)
    mid = opened['mission_id']
    url = base + '/' + mid
    calls = [(base, create, 201, opened)]

    def write(suffix, **params):
        path = url + '/' + suffix
        body = dict(action_id=uid(), expected_revision=len(calls), **params)
        status = 200 if suffix == 'actions' else 201
        result = a.call(path, body, status)
        assert result['mission_id'] == mid and result['revision'] == len(calls) + 1
        assert b.call(path, body, status) == result
        calls.append((path, body, status, result))
        return result

    write('actions', action='activate')
    photo = write('captures', target_id='P04-SENSOR')
    eid = photo['evidence_id']
    assert photo['image_url'] == '/api/evidence/' + eid + '/image'
    raw = b.call(photo['image_url'], raw=True)
    assert hashlib.sha256(raw).hexdigest() == photo['sha256']
    item = write(
        'observations',
        target_id='P04-SENSOR',
        note='旧接口人工登记',
        observed_at=utc_now(),
        result='abnormal',
        category='other',
        evidence_ids=[eid],
    )
    inc = write('incidents', observation_id=item['observation_id'], evidence_id=eid, risk_level='low')
    closing = write('actions', action='close')
    report = b.call(url + '/report')
    assert report['sha256'] == closing['report_sha256'] and closing['status'] == 'closed'
    assert report['snapshot']['incidents'][0]['event_id'] == inc['event_id']

    def verify(seat):
        assert seat.call(url + '/report') == report
        assert seat.call(photo['image_url'], raw=True) == raw
        for path, body, status, result in calls:
            assert seat.call(path, body, status) == result
        assert seat.call(url)['revision'] == 6

    return verify


class Recovery(TestCase):
    def test_B12(self):
        scene = Scene(self)
        a, b = scene.a, scene.b
        data = dict(
            action_id=uid(),
            expected_version=0,
            action='create',
            template='exercise-five-v1',
            frequency='once',
            terminal_id=TERMINAL,
            start=utc_now(),
            title='操作核对',
        )
        with patch('roadwatch_config.auth.time', SimpleNamespace(monotonic=lambda: float('inf'))):
            a.call('plans', data, 403, reason='AUTH_REQUIRED')
            b.call('plans', status=403, reason='AUTH_REQUIRED')
        b.call('plans', data, 403, headers={'Origin': 'http://127.0.0.1:1'}, reason='ORIGIN_REJECTED')
        a.call('plans', data, 403, headers={'Cookie': ''}, reason='AUTH_REQUIRED')
        self.assertEqual(a.call('plans')['total'], 0)
        send = Handler.send_json

        def lose(handler, status, result, *args):
            if status == 200 and result.get('action_id') == data['action_id']:
                handler.connection.shutdown(socket.SHUT_RDWR)
                handler.close_connection = True
                return
            return send(handler, status, result, *args)

        with patch.object(Handler, 'send_json', lose), self.assertRaises(RemoteDisconnected):
            a.call('plans', data)
        saved = b.call('receipts?action_id=' + data['action_id'])
        self.assertEqual(a.call('plans', data), saved)
        b.call('plans', data | {'title': '不同内容'}, 409, reason='ACTION_ID_CONFLICT')
        change = dict(action='pause', expected_version=1, id=saved['id'])

        def attempt(seat):
            import json

            code, headers, _ = request(
                scene.server,
                'POST',
                '/api/backend-next/plans',
                seat.headers | {'Content-Type': 'application/json'},
                json.dumps(dict(change, action_id=uid())).encode(),
            )
            return code, headers['X-RoadWatch-Error-Code']

        with ThreadPoolExecutor(2) as pool:
            self.assertEqual(sorted(pool.map(attempt, [a, b])), [(200, None), (409, 'REVISION_CONFLICT')])
        self.assertEqual(len(b.call('plans?id=' + saved['id'])['history']), 2)
        mid = b.create()
        a.mission(mid, 'activate')
        raw = b'controlled interruption'
        body = dict(
            action='upload',
            action_id=uid(),
            expected_version=0,
            kind='attachment',
            name='phase.txt',
            source_id=TERMINAL,
            mission_id=mid,
            target_id='EX-ENV',
            sampled_at=utc_now(),
            sha256=hashlib.sha256(raw).hexdigest(),
            content=base64.b64encode(raw).decode(),
        )
        with patch('roadwatch_missions.media.append', side_effect=sqlite3.OperationalError('test interrupted')):
            a.call('files', body, 503, reason='WRITE_RESULT_UNKNOWN')
        self.assertEqual(b.call('files?mission_id=' + mid)['total'], 0)
        b.call('receipts?action_id=' + body['action_id'], status=404)
        uploaded = b.call('files', body)
        self.assertEqual(a.call(uploaded['download_url'], raw=True), raw)
        operation = dict(
            action='bind',
            mission_id=mid,
            target_id='EX-ENV',
            action_id=uid(),
            expected_version=0,
            source_id=TERMINAL,
            generation='exercise-1',
        )
        with patch.object(scene.server.candidate, 'finish', side_effect=OSError('test after target commit')):
            b.call('bindings', operation, 503, reason='WRITE_RESULT_UNKNOWN')
        self.assertEqual(a.call('bindings?mission_id=' + mid)['total'], 1)
        scene.restart()
        original = scene.a.call('receipts?action_id=' + operation['action_id'])
        self.assertEqual(scene.b.call('bindings', operation), original)
        self.assertEqual(scene.a.call('bindings')['total'], 1)
        self.assertEqual(scene.b.call('/api/missions/' + mid)['revision'], 2)

    def test_candidate_development_boundary(self):
        from roadwatch_app.candidate import validate_local
        from roadwatch_config import load
        from robot_gateway import RobotConfig
        from scripts.backend_example import run

        scene = Scene(self)
        result = run(scene.server.server_port, scene.password)
        self.assertEqual(result['revision'], 4)
        self.assertEqual(len(result['missing']), 6)
        local = ('127.0.0.1', 0)
        for override in [
            {'swarm.enabled': True},
            {'telemetry.provider': 'go2'},
            {'privacy.allow_external_evidence_upload': True},
            {'privacy.allow_external_embedding_upload': True},
            {'robot.source': 'robot'},
            {'security.mode': 'local_trusted'},
        ]:
            with self.subTest(disallowed=list(override)), self.assertRaises(ValueError):
                settings = load(scene.root, {}, scene.options | override)
                validate_local(local, RobotConfig.from_env(settings), settings)
        with self.assertRaises(ValueError):
            validate_local(('0.0.0.0', 0), RobotConfig.from_env(scene.settings), scene.settings)

    def test_unchanged_legacy_contract_when_disabled_or_enabled(self):
        scene = Scene(self, enabled=False)
        scene.a.call('capabilities', status=404)
        verify = old_case(scene.a, scene.b)
        scene.restart()
        verify(scene.b)
        other = old_case(scene.a, scene.b)
        key = scene.a.plan()['id']
        scene.restart(enabled=False)
        scene.a.call('plans', status=404)
        verify(scene.a)
        other(scene.b)
        scene.restart()
        verify(scene.b)
        other(scene.a)
        self.assertEqual(scene.b.call('plans?id=' + key)['version'], 1)
