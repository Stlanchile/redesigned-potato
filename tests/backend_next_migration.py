"""Exercise the actual pinned Python backend on both sides of the migration.

This explicit acceptance test requires the approved base Git object. It does
not change the checkout or require history in unrelated portable unit suites.
"""

import json
import os
import subprocess
import sys
import tarfile
from contextlib import contextmanager
from io import BytesIO
from pathlib import Path
from select import select
from types import SimpleNamespace
from unittest import TestCase

from backend_next_support import Scene, Seat, uid
from test_backend_devices import proposal
from test_backend_recovery import old_case

BASE = '558e7ca8aa1a456141364870ce16b58ebbf3fa72ee4e2a05ca093a5f66b1603d'
ROOT = Path(__file__).resolve().parents[1]
BACKEND = (
    'roadwatch_app',
    'roadwatch_missions',
    'roadwatch_telemetry',
    'roadwatch_devices',
    'roadwatch_config',
    'roadwatch_time.py',
    'roadwatch_work_orders',
    'roadwatch_spatial',
    'roadwatch_sensors',
    'roadwatch_rag',
    'evidence_store.py',
    'evidence_schema.sql',
    'server.py',
    'robot_gateway.py',
    'agent_runtime',
    'incident_agents',
    'contracts/coverage.json',
    'roadwatch_evaluation/fixtures/grate.jpg',
)

START = """
import json, sys, threading
from pathlib import Path
sys.path.insert(0,str(Path.cwd()))
from server import RoadWatchServer
from roadwatch_config import load
from robot_gateway import RobotConfig
root, options = json.loads(sys.stdin.readline())
settings = load(Path(root), {}, options)
with RoadWatchServer(('127.0.0.1', 0), RobotConfig.from_env(settings), settings=settings,
                     simulate_devices=True) as server:
    worker = threading.Thread(target=server.serve_forever,kwargs={'poll_interval':.03})
    worker.start()
    print(server.server_port,flush=True)
    sys.stdin.readline()
    server.shutdown()
    worker.join()
"""


def extract(folder):
    archive = subprocess.check_output(['git', 'archive', '--format=tar', BASE, '--', *BACKEND], cwd=ROOT)
    with tarfile.open(fileobj=BytesIO(archive)) as package:
        for item in package:
            if not item.isfile():
                continue
            path = folder / item.name
            if not path.resolve().is_relative_to(folder.resolve()):
                raise ValueError('Unsafe archive path')
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(package.extractfile(item).read())


@contextmanager
def previous(scene, folder):
    scene.live.close()
    env = dict(HOME=str(scene.root), PATH=os.environ['PATH'])
    with (
        open(scene.root / 'previous.log', 'w+', encoding='utf-8') as trace,
        subprocess.Popen(
            [sys.executable, '-I', '-B', '-c', START],
            cwd=folder,
            env=env,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=trace,
            text=True,
        ) as child,
    ):
        try:
            child.stdin.write(json.dumps([str(scene.root), scene.options]) + '\n')
            child.stdin.flush()
            if not select([child.stdout], [], [], 15)[0]:
                raise TimeoutError('旧版启动超时')
            server = SimpleNamespace(server_port=int(child.stdout.readline()))
            yield Seat(server, scene.password), Seat(server, scene.password)
        finally:
            child.stdin.close()
            try:
                child.wait(timeout=10)
            except subprocess.TimeoutExpired:
                child.terminate()
                raise
            if child.returncode:
                trace.seek(0)
                failures = [line for line in trace if not line.startswith('{"request_id":')]
                raise RuntimeError('旧版回读失败', ''.join(failures[-20:]))


class Upgrade(TestCase):
    def test_B12_pinned_binary_rollback(self):
        scene = Scene(self, launch=False)
        folder = scene.root / 'previous'
        extract(folder)
        with previous(scene, folder) as (a, b):
            check_old = old_case(a, b)
            op = proposal(a, 'sim-ambiguous')
            op_id = op['operation_id']
            path = '/api/device-operations/' + op_id
            b.call(path + '/actions', dict(action_id=uid(), expected_revision=op['revision'], action='dispatch'))
            unknown = a.call(path)
            self.assertEqual(unknown['state'], 'unknown')

        def preserved(seat):
            check_old(seat)
            self.assertEqual(seat.call(path), unknown)
            self.assertTrue(
                next(i['hold'] for i in seat.call('/api/devices')['devices'] if i['device_id'] == 'sim-ambiguous')
            )

        scene.restart()
        preserved(scene.b)
        check_new = old_case(scene.a, scene.b)
        mid = scene.a.create()
        scene.a.mission(mid, 'activate')
        binding = scene.b.bind(mid)
        scene.send(mid)
        scene.send(mid, flags=['gas'], gas=True, sound=True)
        scene.send(mid)
        scene.b.post('bindings', 1, action='unbind', id=binding['id'])
        scene.a.mission(mid, 'close', reason='回退演练')
        url = '/api/missions/' + mid + '/report'
        report = scene.b.call(url)
        doc = scene.a.post('reports', action='create', mission_id=mid, title='增量版本')
        file = scene.a.upload(mid, 'EX-ROAD', 'attachment', 'proof.txt', b'migration-proof')
        scene.restart()
        preserved(scene.a)
        with previous(scene, folder) as (a, b):
            preserved(b)
            check_new(a)
            self.assertEqual(a.call(url), report)
            b.call('capabilities', status=404)
        scene.restart()
        for seat in (scene.a, scene.b):
            preserved(seat)
            check_new(seat)
            self.assertEqual(seat.call(url), report)
            self.assertEqual(seat.call('reports?id=' + doc['id'])['mission_sha256'], report['sha256'])
            self.assertEqual(seat.call(file['download_url'], raw=True), b'migration-proof')
            self.assertEqual(seat.call('alarms?mission_id=' + mid)['confirmed_count'], 1)
            self.assertEqual(seat.call('receipts?action_id=' + binding['action_id']), binding)
