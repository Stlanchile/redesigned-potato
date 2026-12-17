"""Standalone V0.10.1 round trip. Requires the full Git history."""
from contextlib import closing
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock

BASE = '261293f3ed5cc6b4115303b5f413c0b56019e39285558ccce0de138d78258845'
ROOT = Path.cwd()
LEGACY = dict(success='match', mismatch='mismatch', refusal='device_refused',
              ambiguous='legacy_unavailable', timeout='legacy_unavailable')
ACTIVE = ('dispatched', 'acknowledged', 'readback_received')


def old_version(folder, generate):
    from test_device_gateway import GatewayTests
    from roadwatch_devices.service import Operations

    for case in (*LEGACY, *ACTIVE):
        path = folder / (case + '.db')
        if generate:
            test = GatewayTests()
            test.setUp()
            try:
                if case in ACTIVE:
                    feedback, ack, reading = test.start()
                    if case != 'dispatched':
                        feedback.acknowledge(ack)
                    if case == 'readback_received':
                        test.service.verifier.verify = Mock(side_effect=KeyboardInterrupt)
                        with test.assertRaises(KeyboardInterrupt):
                            feedback.readback(reading)
                else:
                    receipt = test.act(test.approve(device='sim-' + case), 'dispatch')
                    if case == 'timeout':
                        test.s.now = receipt['command']['deadline']
                    test.service.read(receipt['operation_id'])
                test.service.close()
                shutil.copyfile(test.path, path.with_suffix('.backup'))
                shutil.copyfile(path.with_suffix('.backup'), path)
            finally:
                test.doCleanups()
        else:
            with closing(Operations(path, None)) as service:
                detail = service.read(service.read()['operations'][0]['operation_id'])
                assert 'reviews' not in detail and 'verification_summary' not in detail
                assert detail['state'] not in ACTIVE


class Upgrade(unittest.TestCase):
    def test_joint_upgrade(self):
        from evidence_store import EvidenceStore
        from roadwatch_devices.service import Operations, Problem
        from roadwatch_missions.linkage import recover_links

        folder = Path(self.enterContext(TemporaryDirectory()))
        old = folder / 'old'
        old.mkdir()
        archive = folder / 'base.tar'
        revision = '8b94377579545ea5ca9b8764ce30c89ea69107cf104299a96eb5da42b9bd595b'
        subprocess.run(['git', 'archive', revision, '-o', archive], cwd=ROOT, check=True)
        subprocess.run(['tar', '-xf', archive], cwd=old, check=True)
        generate = """
import json, shutil, sys
from pathlib import Path
from test_mission_device_flow import MissionDeviceFlow
case = MissionDeviceFlow()
case.setUp()
try:
    case.report()
    op, body = case.dispatch('sim-success')
    case.ops.close()
    shutil.copytree(case.path.parent, Path(sys.argv[1])/'data')
    print(json.dumps([op, body]))
finally:
    case.doCleanups()
"""
        receipt, body = json.loads(subprocess.check_output([sys.executable, '-c', generate, str(folder)],
            cwd=old, env=dict(PATH=os.environ['PATH'], PYTHONPATH='.:tests')))
        for _ in range(2):
            store = EvidenceStore(folder / 'data/evidence')
            recover_links(store, None)
            adapter = Mock()
            with closing(Operations(folder / 'data/devices.sqlite3', store, adapter=adapter)) as ops:
                oid = receipt['operation_id']
                self.assertEqual(ops.read(oid)['state'], 'verified')
                self.assertEqual(ops.mutate(oid, body), receipt)
                with self.assertRaisesRegex(Problem, 'assessment_blocked'):
                    ops.mutate(None, dict(action_id='again', incident_id=receipt['proposal']['incident_id'],
                        device_id='sim-mismatch', expected_revision=1, capability='set_indicator',
                        parameters=dict(indicator='amber')))
                adapter.execute.assert_not_called()

    def test_round_trip(self):
        from roadwatch_devices.service import Operations

        folder = Path(self.enterContext(TemporaryDirectory()))
        old = folder / 'old'
        old.mkdir()
        archive = folder / 'base.tar'
        subprocess.run(['git', 'archive', BASE, '-o', archive], cwd=ROOT, check=True)
        subprocess.run(['tar', '-xf', archive], cwd=old, check=True)
        # Run this driver with imports resolved exclusively against the archived checkout.
        def baseline(mode):
            subprocess.run([sys.executable, '-c', Path(__file__).read_text(), mode, str(folder)],
                           cwd=old, env=dict(PATH=os.environ['PATH'], PYTHONPATH='.:tests'), check=True)

        baseline('generate')
        saved = {}
        for step in ('upgrade', 'restart', 'reopen'):
            if step == 'reopen':
                baseline('fallback')
            for case in (*LEGACY, *ACTIVE):
                with self.subTest(step=step, case=case):
                    path = folder / (case + '.db')
                    with closing(sqlite3.connect(path.with_suffix('.backup'))) as db:
                        oid, raw = db.execute('SELECT id,body FROM operations').fetchone()
                        original = json.loads(raw)
                        self.assertEqual(db.execute("SELECT count(*) FROM sqlite_master WHERE type='table'").fetchone()[0], 6)
                        if case in ACTIVE:
                            self.assertEqual(original['state'], case)
                        key = oid + 'dispatch'
                        receipt = json.loads(db.execute('SELECT response FROM receipts WHERE id=?', (key,)).fetchone()[0])
                    with closing(Operations(path, None, lambda: '2030-01-01T00:00:00.000Z')) as service:
                        detail = service.read(oid)
                        self.assertEqual(service.mutate(oid, dict(action_id=key, action='dispatch',
                                                                 expected_revision=3)), receipt)
                        facts = detail['verification_summary']
                        self.assertEqual(facts['reason_code'], LEGACY.get(case, 'restart_interrupted'))
                        self.assertEqual(facts['origin'], 'legacy' if case in LEGACY else 'recorded')
                        if case != 'success':
                            row = service.review(oid, dict(action_id='check', expected_revision=detail['revision'],
                                                 command_id=original['command']['command_id'],
                                                 opinion='inconclusive', note='旧库核查'))
                            self.assertEqual(service.read(oid)['reviews'], [row])
                        current = service.read(oid)
                        self.assertEqual(current, saved.setdefault(case, current))
                        with service.transaction() as db:
                            self.assertEqual(db.execute('SELECT count(*) FROM verification_summaries').fetchone()[0],
                                             int(case in ACTIVE))
                            if case in LEGACY:
                                self.assertEqual(db.execute('SELECT body FROM operations').fetchone()[0], raw)
                        print(step, case, facts['origin'], facts['reason_code'])


if __name__ == '__main__':
    if sys.argv[1:2] in (['generate'], ['fallback']):
        old_version(Path(sys.argv[2]), sys.argv[1] == 'generate')
    else:
        unittest.main()
