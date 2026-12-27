from unittest import TestCase
from unittest.mock import patch

from backend_next_support import Scene, uid, wait

from roadwatch_devices.service import later
from roadwatch_time import utc_now


def proposal(seat, device, indicator='amber', *, authorize=True):
    reg = seat.call('/api/devices')
    rev = next(i['revision'] for i in reg['devices'] if i['device_id'] == device)
    op = seat.call(
        '/api/device-operations',
        dict(
            action_id=uid(),
            expected_revision=rev,
            incident_id=reg['incident_id'],
            device_id=device,
            capability='set_indicator',
            parameters=dict(indicator=indicator),
        ),
        201,
    )
    for action in ('submit', 'authorize') if authorize else ('submit',):
        op = seat.call(
            '/api/device-operations/' + op['operation_id'] + '/actions',
            dict(action=action, action_id=uid(), expected_revision=op['revision']),
        )
    return op


def manual_checks(a, b, mid):
    for device, actions in [
        ('escape_light_6', ('light', 'verify_direction', 'restore')),
        ('tunnel_alarm_7', ('activate', 'confirm_source', 'stop', 'verify_silence')),
    ]:
        item = dict(mission_id=mid, device_id=device, method='on_site', note='模拟人工核实')
        b.post('manual-devices', expect=409, action=actions[-1], **item)
        for n, action in enumerate(actions):
            extra = {'direction': '东向出口'} if action == 'verify_direction' else {}
            response = a.post('manual-devices', n, action=action, **item, **extra)
            item['id'] = response['id']
        doc = b.call('manual-devices?id=' + item['id'])
        assert doc['status'] == 'completed' and doc['readback'] is None
        assert [v['action'] for v in doc['history']] == list(actions) and not doc['counts_as_onboard']


def command(run, op):
    return dict(
        action_id=uid(),
        expected_version=run['version'],
        action='dispatch',
        id=run['id'],
        operation_id=op['operation_id'],
        operation_revision=op['revision'],
    )


class Devices(TestCase):
    def test_recover_device_receipt_without_new_delivery(self):
        scene = Scene(self)
        a = scene.a
        plan = a.post(
            'procedures',
            action='create',
            title='回执演练',
            timeout_seconds=120,
            steps=[dict(device_id='sim-success', indicator='amber')],
        )
        run = a.post(
            'drills',
            action='start',
            procedure_id=plan['id'],
            procedure_version=1,
            incident_id=a.call('/api/devices')['incident_id'],
        )
        ready = a.post('drills', 1, id=run['id'], action='authorize', reason='已核实')
        op = proposal(a, 'sim-success')
        body = command(ready, op)
        with patch.object(scene.server.candidate, 'finish', side_effect=OSError('after original device commit')):
            a.call('drills', body, 503, reason='WRITE_RESULT_UNKNOWN')
        actual = a.call('/api/device-operations/' + op['operation_id'])
        scene.restart()
        receipt = scene.b.call('receipts?action_id=' + body['action_id'])
        self.assertEqual(receipt['command_id'], actual['command']['command_id'])
        self.assertEqual(scene.a.call('drills', body), receipt)
        scene.a.call('drills', dict(body, operation_revision=9), 409, reason='ACTION_ID_CONFLICT')
        self.assertEqual(scene.b.call('drills?id=' + run['id'])['status'], 'completed')
        self.assertEqual(scene.a.call('/api/device-operations/' + op['operation_id']), actual)
        self.assertEqual(len(scene.b.call('/api/device-operations?device_id=sim-success')['operations']), 1)

    def test_B10(self):
        scene = Scene(self)
        a, b = scene.a, scene.b
        mid = a.create()
        a.mission(mid, 'activate')
        b.bind(mid)
        scene.sequence(mid)
        manual_checks(a, b, mid)
        self.assertEqual(b.call('alarms?mission_id=' + mid)['confirmed_count'], 2)
        self.assertEqual(a.call('manual-devices?mission_id=' + mid)['total'], 2)
        reg = a.call('/api/devices')

        def procedure(*steps):
            return a.post(
                'procedures',
                action='create',
                title='模拟预案',
                timeout_seconds=120,
                steps=[dict(device_id=device, indicator='amber') for device in steps],
            )

        def start(plan):
            return a.post(
                'drills',
                action='start',
                procedure_id=plan['id'],
                procedure_version=1,
                incident_id=reg['incident_id'],
            )

        def auth(run):
            return a.post('drills', 1, id=run['id'], action='authorize', reason='已核实预案顺序')

        def lookup(run, status):
            return wait(lambda: item if (item := b.call('drills?id=' + run['id']))['status'] == status else None)

        a.post(
            'procedures',
            expect=403,
            action='create',
            title='越权',
            timeout_seconds=60,
            steps=[dict(device_id='escape_light_6', indicator='amber')],
        )
        plan = procedure('sim-success', 'sim-timeout')
        b.post(
            'procedures',
            1,
            id=plan['id'],
            action='revise',
            title='修订',
            timeout_seconds=30,
            steps=plan['steps'],
            reason='调整步骤时限',
        )
        self.assertEqual(a.call('procedures?id=' + plan['id'] + '&version=1')['timeout_seconds'], 120)
        run = start(plan)
        pending = proposal(a, 'sim-success', authorize=False)
        b.call('drills', command(run, pending), 403)
        run = auth(run)
        b.call('drills', command(run, pending), 403)
        mismatch = proposal(a, 'sim-success', 'green')
        b.call('drills', command(run, mismatch), 403)
        self.assertEqual(a.call('/api/device-operations/' + mismatch['operation_id'])['state'], 'authorized')
        head = proposal(a, 'sim-success')
        dispatch = command(run, head)
        result = a.call('drills', dispatch)
        self.assertEqual(b.call('drills', dispatch), result)
        ready = lookup(run, 'ready')
        self.assertEqual((ready['verification']['observed']['indicator'], ready['step']), ('amber', 1))
        timeout = proposal(a, 'sim-timeout')
        b.call('drills', command(ready, timeout))
        with patch.object(scene.server.devices, 'clock', return_value=later(utc_now(), 31)):
            failed = lookup(run, 'timed_out')
        self.assertEqual(failed['verification']['reason_code'], 'readback_timeout')
        b.post('drills', failed['version'], action='recover', id=run['id'], reason='未核查', expect=409)
        op = a.call('/api/device-operations/' + timeout['operation_id'])
        a.call(
            '/api/device-operations/' + timeout['operation_id'] + '/reviews',
            dict(
                action_id=uid(),
                expected_revision=op['revision'],
                command_id=failed['command_id'],
                opinion='inconclusive',
                note='保留不确定锁',
            ),
            201,
        )
        recorded = a.post('drills', failed['version'], action='recover', id=run['id'], reason='已核查，不重发')
        self.assertFalse(recorded['resumed'])
        aborted = start(plan)
        b.post('drills', 1, action='abort', id=aborted['id'], reason='人工终止')
        b.post('drills', 2, action='authorize', id=aborted['id'], reason='已终止', expect=409)
        for device, state in [('sim-refusal', 'failed'), ('sim-success', 'completed')]:
            test = auth(start(procedure(device)))
            a.call('drills', command(test, proposal(a, device)))
            self.assertEqual(lookup(test, state)['step'], int(state == 'completed'))
        scene.restart()
        self.assertEqual(scene.a.call('drills?id=' + run['id'])['status'], 'recovery_recorded')
        self.assertEqual(scene.b.call('drills', dispatch), result)
        held = [i['device_id'] for i in scene.b.call('/api/devices')['devices'] if i['hold']]
        self.assertEqual(held, ['sim-timeout'])
        self.assertEqual(len(scene.a.call('/api/device-operations?device_id=sim-timeout')['operations']), 1)
        self.assertEqual(scene.a.call('alarms?mission_id=' + mid)['confirmed_count'], 2)
