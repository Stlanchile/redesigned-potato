"""Explicit acceptance on the fusion01 checkout. No substitute bridge or UI changes."""

import json
import os
import signal
import socket
import subprocess
import sys
from contextlib import ExitStack, contextmanager
from hashlib import sha256
from http.client import HTTPException
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace

from backend_next_support import HOST, TERMINAL, Seat, uid, wait
from http_support import request

from roadwatch_time import utc_now

ROOT = Path(__file__).resolve().parents[1]
LAUNCH = (
    'import sys; from pathlib import Path; from scripts import isolated_dev; '
    'raise SystemExit(isolated_dev.main(state=Path(sys.argv.pop(1))))'
)


def ports():
    with ExitStack() as stack:
        for preferred in (5196, 8896, 18796, 18797):
            probe = stack.enter_context(socket.socket())
            probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                probe.bind((HOST, preferred))
            except OSError:
                probe.bind((HOST, 0))
            yield probe.getsockname()[1]


def endpoint(port):
    return SimpleNamespace(server_port=port)


@contextmanager
def launch(state, entry, *argv):
    cmd = [sys.executable, '-B', '-u', '-c', LAUNCH, str(state), *argv]
    with subprocess.Popen(cmd, cwd=ROOT, env=dict(PATH=os.environ['PATH'], HOME=str(state))) as child:
        try:

            def ready():
                assert child.poll() is None, '启动器异常退出'
                try:
                    return request(endpoint(entry), 'GET', '/api/health', timeout=1)[0] == 200
                except (OSError, HTTPException):
                    return False

            wait(ready, 30)
            password = (state / 'session').read_text().splitlines()[1]
            yield Seat(endpoint(entry), password), Seat(endpoint(entry), password)
        finally:
            assert child.poll() is None, '启动器在验收期间退出'
            child.send_signal(signal.SIGINT)
            child.wait(timeout=20)
            assert child.returncode == 130, '启动器没有按 Ctrl+C 路径关闭'


def run():
    assert (ROOT / 'fusion01/bridge.py').is_file(), '请在独立的融合验收工作树运行'
    (ROOT / 'data/development').mkdir(exist_ok=True, parents=True)
    with TemporaryDirectory(dir=ROOT / 'data/development', prefix='exercise-v21-') as directory:
        state = Path(directory)
        proxy, backend, sim, live = ports()
        args = [
            'fusion01',
            '--port',
            str(proxy),
            '--backend-port',
            str(backend),
            '--simulate-devices',
            '--backend-next',
        ]
        with launch(state, proxy, *args, '--with-sim', '--sim-port', str(sim), '--live-port', str(live)) as (a, b):
            assert a.headers['Cookie'] != b.headers['Cookie']
            assert not a.call('capabilities')['live']
            assert request(endpoint(backend), 'GET', '/')[0] == 404

            def trigger(name, flag):
                # Fixture controls live only in this acceptance client.
                code, _, _ = request(
                    endpoint(sim), 'POST', '/trigger/' + name + '/' + flag, {'X-Inspection-Control': '1'}, b''
                )
                assert code == 200

            feed = wait(
                lambda: row if (row := b.call('/api/telemetry/latest'))['link'] == 'connected' else None, 15
            )
            assert feed['provider'] == 'tunnel'
            source = feed['source']
            assert (source['source_id'], source['origin'], source['purpose']) == (
                TERMINAL,
                'synthetic',
                'exercise',
            )
            mid = a.create()
            a.mission(mid, 'activate')
            bind = b.post(
                'bindings',
                action='bind',
                mission_id=mid,
                target_id='EX-ENV',
                source_id=TERMINAL,
                generation=source['generation'],
            )
            path = 'alarms?mission_id=' + mid

            def until(condition):
                return wait(lambda: row if condition(row := b.call(path)) else None, 22)

            def event(row, kind):
                return next((e for e in row['events'] if e['kind'] == kind), {})

            wait(
                lambda: any(
                    f['outcome'] == 'accepted' and f['controls']['buzzer'] is False
                    for f in a.call(path + '&frames=true')['frames']['items']
                ),
                15,
            )
            trigger('gas', 'on')
            gas = until(
                lambda r: r['confirmed_count'] == 1 and len(event(r, 'gas').get('threshold_samples', {})) == 3
            )
            assert len(gas['alert_ids']) == 3
            trigger('gas', 'off')
            until(lambda r: r['buzzers'][0]['stopped_at'] and event(r, 'gas')['cleared_at'])
            trigger('heat', 'on')
            heat = until(lambda r: event(r, 'heat').get('peak_c', 0) > 45.0)
            assert heat['confirmed_count'] == 1 and event(heat, 'heat')['buzzer_at_peak'] is False
            trigger('smoke', 'on')
            smoke = until(lambda r: r['confirmed_count'] == 2 and event(r, 'smoke'))
            assert not event(smoke, 'heat')['cleared_at']
            photo = a.mission(mid, resource='captures', target_id='EX-ENV')
            raw = b.call(photo['image_url'], raw=True)
            assert sha256(raw).hexdigest() == photo['sha256']
            trigger('smoke', 'off')
            cleared = until(lambda r: event(r, 'smoke')['cleared_at'] and r['buzzers'][1]['stopped_at'])
            assert not event(cleared, 'heat')['cleared_at']
            trigger('heat', 'off')
            alarms = until(lambda r: event(r, 'heat')['cleared_at'])
            assert alarms['confirmed_count'] == 2 and len(alarms['alert_ids']) == 5
            assert all(
                r['centered_at'] is None and r['upstream_id'] is None and r['device_at'] is None
                for r in alarms['buzzers']
            )
            assert event(alarms, 'heat')['peak_xy'] is None and event(alarms, 'heat')['matrix_id'] is None
            obs = a.mission(
                mid,
                resource='observations',
                target_id='EX-ENV',
                observed_at=utc_now(),
                result='abnormal',
                evidence_ids=[photo['evidence_id']],
                category='environment_anomaly',
                note='V2.1 烟雾观察',
            )
            b.post(
                'checks',
                mission_id=mid,
                code='smoke',
                observation_id=obs['observation_id'],
                conclusion='无归中证明',
                facts=dict(
                    evidence_id=photo['evidence_id'],
                    event_id=event(alarms, 'smoke')['id'],
                    buzzer_id=alarms['buzzers'][1]['id'],
                ),
                expect=409,
                error='ASSESSMENT_BLOCKED',
            )
            inc = b.mission(
                mid,
                resource='incidents',
                observation_id=obs['observation_id'],
                evidence_id=photo['evidence_id'],
                risk_level='medium',
            )
            order = b.call(
                '/api/work-orders',
                dict(
                    action_id=uid(),
                    title='V2.1 复查',
                    requirements='现场核对',
                    owner_role='演练席',
                    relation='supplement',
                    reason='复查',
                    related_incident_id=inc['event_id'],
                ),
                201,
            )
            a.post('bindings', 1, action='unbind', id=bind['id'])
            closed = a.mission(mid, 'close', reason='V2.1 未提供完整矩阵与归中证明')
            report = b.call('/api/missions/' + mid + '/report')
            assert report['sha256'] == closed['report_sha256']
            assert len(a.call('/api/telemetry/alerts')['items']) == 5
            csv = a.call('gas.csv?mission_id=' + mid + '&source_id=' + TERMINAL, raw=True)
            assert b'ch4' in csv and b'o2' in csv and b'h2s' in csv and b',co,' in csv
            before = b.call('overview')['mission_ids']
            code, _, offline = request(endpoint(proxy), 'GET', '/offline.html')
            assert code == 200 and b'data-mode="offline"' in offline and b'/fusion/app.mjs' not in offline
            assert b.call('overview')['mission_ids'] == before
            print(
                'V21',
                json.dumps(
                    dict(
                        ports=[proxy, backend, sim, live],
                        mission=mid,
                        incident=inc['event_id'],
                        evidence=photo['evidence_id'],
                        binding=bind['id'],
                        order=order['order_id'],
                        report_sha256=report['sha256'],
                        channel_alerts=alarms['alert_ids'],
                        peak=event(alarms, 'heat')['peak_c'],
                        matrix=None,
                        centered=None,
                        buzzers=[v['id'] for v in alarms['buzzers']],
                    ),
                    ensure_ascii=False,
                ),
                flush=True,
            )
        with launch(state, proxy, *args) as (a, b):
            latest = a.call('/api/telemetry/latest')
            assert not latest['enabled'] and latest['link'] != 'connected'
            assert a.call(path)['confirmed_count'] == 2
            plain = a.create()
            b.mission(plain, 'activate')
            # Without a configured mock camera the original mission route
            # refuses the source/mode mismatch before asking the gateway.
            a.call(
                '/api/missions/' + plain + '/captures',
                dict(action_id=uid(), expected_revision=2, target_id='EX-ROAD'),
                409,
                reason='INVALID_EVIDENCE',
            )
            assert b.call('/api/missions/' + plain)['revision'] == 2
            b.mission(
                plain,
                resource='observations',
                target_id='EX-ROAD',
                observed_at=utc_now(),
                result='normal',
                evidence_ids=[],
                note='无相机，文字观察',
            )
            b.mission(plain, 'close', reason='仅核实文字记录')
            assert a.call('/api/work-orders/' + order['order_id'])['related_incident_id'] == inc['event_id']
            assert a.call('/api/missions/' + mid + '/report') == report
        with launch(
            state, backend, 'backend', '--port', str(backend), '--simulate-devices', '--dashboard-mode', 'bundled'
        ) as (a, b):
            assert request(endpoint(backend), 'GET', '/')[0] == 200
            a.call('capabilities', status=404)
            assert a.call('/api/missions/' + mid + '/report') == report
            assert b.call(photo['image_url'], raw=True) == raw
            assert b.call('/api/work-orders/' + order['order_id'])['version'] == 1
        print('V21 original bridge, no-camera, offline isolation, report, order and bundled switch passed')


if __name__ == '__main__':
    run()
