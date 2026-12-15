from concurrent.futures import ThreadPoolExecutor
from threading import Barrier, Event
import sqlite3
import unittest
from unittest.mock import Mock, patch

import test_devices
from roadwatch_devices.service import Operations, Problem, later, load, save
from roadwatch_devices.simulation import ControlledSimulator, IndicatorVerifier, Simulator


class GatewayTests(unittest.TestCase):
    setUp = test_devices.Devices.setUp
    restart = test_devices.Devices.restart
    propose = test_devices.Devices.propose
    act = test_devices.Devices.act
    approve = test_devices.Devices.approve
    device = test_devices.Devices.device

    def test_exclusive_owner(self):
        with self.assertRaises(BlockingIOError):
            Operations(self.path, self.s.store)
        self.restart()
        self.assertEqual(self.device()['revision'], 1)

    def test_intent_rollback(self):
        op = self.approve()
        self.service.adapter = Mock()
        for table in ('commands', 'events', 'receipts'):
            with self.service.transaction() as db:
                db.execute(f"CREATE TRIGGER fault BEFORE INSERT ON {table} BEGIN SELECT RAISE(ABORT,'fault'); END")
            with self.assertRaises(sqlite3.IntegrityError):
                self.act(op, 'dispatch')
            with self.service.transaction() as db:
                db.execute('DROP TRIGGER fault')
                self.assertEqual(db.execute('SELECT count(*) FROM commands').fetchone()[0], 0)
            self.assertEqual(self.device()['revision'], 1)
            self.assertEqual(self.service.read(op['operation_id'])['state'], 'authorized')
        self.service.adapter.execute.assert_not_called()

    def test_interrupted_before_delivery(self):
        op = self.approve()
        with patch.object(self.service, '_deliver', side_effect=KeyboardInterrupt):
            with self.assertRaises(KeyboardInterrupt):
                self.act(op, 'dispatch')
        self.restart()
        self.service.adapter = Mock(wraps=Simulator())
        self.assertEqual(self.act(op, 'dispatch')['revision'], 4)
        self.service.adapter.execute.assert_not_called()
        self.assertEqual(self.service.read(op['operation_id'])['state'], 'unknown')

    def start(self, **kwargs):
        sim = self.service.delayed = ControlledSimulator()
        approved = self.approve(**kwargs)
        receipt = self.act(approved, 'dispatch')
        self.assertEqual(self.act(approved, 'dispatch'), receipt)
        self.assertEqual(sim.count, 1)
        self.oid = receipt['operation_id']
        self.command = receipt['command']
        self.assertEqual(self.detail()['state'], 'dispatched')
        return sim.feedback(self.command), *Simulator().execute(self.command, self.service.clock)

    def detail(self):
        return self.service.read(self.oid)

    def test_early_replayed_and_duplicate(self):
        f, ack, reading = self.start()
        f.readback(reading)
        f.acknowledge(ack | dict(private='secret'))
        f.acknowledge(ack)
        f.readback(reading)
        self.assertEqual(self.detail()['state'], 'acknowledged')
        self.assertIsNone(self.device()['reported'])
        self.s.now = later(self.s.now, .001)
        f.readback(reading | dict(observed_at=self.s.now))
        before = self.detail()
        self.assertEqual(before['state'], 'verified')
        self.assertEqual(before['revision'], 7)
        self.assertNotIn('secret', str(before))
        f.readback(reading)
        f.acknowledge(ack | dict(accepted=False))
        f.uncertain()
        self.assertEqual(self.detail(), before)
        with self.assertRaises(KeyError):
            self.service.delayed.feedback(self.command)
        with self.service.transaction() as db:
            raw = load(db, 'observations', self.command['command_id'])
            self.assertEqual(raw['ack']['private'], 'secret')
            self.assertEqual(raw['reading']['observed_at'], self.s.now)

    def test_late_callback_does_not_touch_next_command(self):
        old, ack, reading = self.start(indicator='amber')
        old.acknowledge(ack)
        old.readback(reading)
        f, new_ack, new_reading = self.start(aid='new', revision=3)
        f.acknowledge(new_ack)
        before = self.detail(), self.device()
        old.acknowledge(ack)
        old.readback(reading)
        old.uncertain()
        self.assertEqual((self.detail(), self.device()), before)
        self.assertEqual(self.device()['reported'], dict(indicator='amber'))
        f.readback(new_reading)
        self.assertEqual(self.device()['reported'], dict(indicator='green'))

    def test_invalid_or_contradictory(self):
        for i, change in enumerate([dict(accepted=False), dict(accepted=1), dict(device_id='other'),
                                    dict(incident_id='wrong'), dict(command_id='wrong'),
                                    dict(at=later(self.s.now, 1)), dict(at=object())]):
            with self.subTest(i=i):
                self.path = self.root / f'{i}.db'
                self.restart()
                f, ack, _ = self.start()
                f.acknowledge(ack)
                f.acknowledge(ack | change)
                self.assertEqual(self.detail()['state'], 'unknown')
                self.assertEqual(self.detail()['acknowledgment'], ack)
                self.assertTrue(self.device()['hold'])

    def test_reading_before_ack_timestamp(self):
        f, ack, reading = self.start()
        self.s.now = later(self.s.now, 1)
        f.acknowledge(ack | dict(at=self.s.now))
        f.readback(reading)
        self.assertEqual(self.detail()['state'], 'unknown')
        self.assertEqual(self.detail()['verification_summary']['reason_code'], 'invalid_timestamp')

    def test_deadline(self):
        for i, delta in enumerate([29.999, 30, 30.001]):
            self.path = self.root / f'{i}.db'
            self.restart()
            f, ack, reading = self.start()
            self.s.now = later(self.s.now, delta)
            f.acknowledge(ack)
            f.readback(reading)
            self.assertEqual(self.detail()['state'], 'verified' if i == 0 else 'timed_out')
            self.assertEqual(self.device()['hold'], i > 0)

    def test_simultaneous_sweep(self):
        f, ack, reading = self.start()
        f.acknowledge(ack)
        self.s.now = self.command['deadline']
        gate = Barrier(2, timeout=4)
        with ThreadPoolExecutor(2) as pool:
            callback = pool.submit(lambda: (gate.wait(), f.readback(reading)))
            gate.wait()
            self.assertEqual(self.detail()['state'], 'timed_out')
            callback.result(timeout=4)
        self.assertEqual(len(self.detail()['events']), 6)
        self.assertIsNone(self.device()['reported'])

    def test_preflight_expiry_and_changed_reservation(self):
        for mode in ('deadline', 'reservation', 'scope'):
            self.path = self.root / mode
            self.restart()
            sim = self.service.delayed = ControlledSimulator()
            original = self.service._deliver

            def intercept(intent):
                if mode == 'deadline':
                    self.s.now = intent['command']['deadline']
                else:
                    with self.service.transaction() as db:
                        d = load(db, 'devices', 'sim-success')
                        if mode == 'reservation':
                            d['outstanding'] = 'newer'
                        else:
                            d['registration_revision'] = 2
                        save(db, 'devices', 'sim-success', d)
                original(intent)

            with patch.object(self.service, '_deliver', intercept):
                receipt = self.act(self.approve(), 'dispatch')
            self.assertEqual(sim.count, 0)
            if mode == 'reservation':
                self.assertEqual(self.device()['outstanding'], 'newer')
                self.assertEqual(self.device()['revision'], 2)
            else:
                self.assertEqual(self.service.read(receipt['operation_id'])['state'],
                                 'unknown' if mode == 'scope' else 'timed_out')

    def test_feedback_rollback(self):
        for seq in (5, 6, 7):
            self.path = self.root / f'{seq}.db'
            self.restart()
            f, ack, reading = self.start()
            with self.service.transaction() as db:
                db.execute(f"""CREATE TRIGGER fault BEFORE INSERT ON events
                    WHEN NEW.seq={seq} AND json_extract(NEW.body,'$.state')!='unknown'
                    BEGIN SELECT RAISE(ABORT,'fault'); END""")
            f.acknowledge(ack)
            f.readback(reading)
            self.assertEqual(self.detail()['state'], 'unknown')
            self.assertEqual(self.detail()['revision'], seq)
            self.assertIsNone(self.device()['reported'])
            self.assertEqual(self.service.delayed.count, 1)

    def test_verifier_faults(self):
        def corrupt(command, reading, now):
            reading['state']['indicator'] = 'green'
            return IndicatorVerifier().verify(command, reading, now)

        for i, effect in enumerate([corrupt, ValueError(), lambda *_: dict(result='authorized')]):
            self.path = self.root / f'{i}.db'
            self.restart()
            self.service.verifier = Mock()
            self.service.verifier.verify.side_effect = effect
            f, ack, reading = self.start()
            f.acknowledge(ack)
            f.readback(reading | dict(state=dict(indicator='off')))
            self.assertEqual(self.detail()['readback']['state'], dict(indicator='off'))
            self.assertEqual(self.detail()['state'], 'unknown')
            self.assertIsNone(self.device()['reported'])

    def test_restart_during_verification_and_stale_feedback(self):
        f, ack, reading = self.start()
        f.acknowledge(ack)
        self.service.verifier = Mock()
        self.service.verifier.verify.side_effect = KeyboardInterrupt
        with self.assertRaises(KeyboardInterrupt):
            f.readback(reading)
        self.assertEqual(self.detail()['state'], 'readback_received')
        self.restart()
        self.assertEqual(self.detail()['state'], 'unknown')
        self.assertIsNone(self.device()['reported'])
        with self.service.transaction() as db:
            before = load(db, 'observations', self.command['command_id'])
        f.uncertain()
        self.restart()
        with self.service.transaction() as db:
            self.assertEqual(load(db, 'observations', self.command['command_id']), before)
        self.assertEqual(self.detail()['revision'], 7)

    def test_verification_races_timeout_and_close(self):
        entered, release = Event(), Event()

        def blocked(*args):
            entered.set()
            if not release.wait(5):
                raise AssertionError('verification blocked')
            return IndicatorVerifier().verify(*args)

        self.service.verifier = Mock()
        self.service.verifier.verify.side_effect = blocked
        f, ack, reading = self.start()
        f.acknowledge(ack)
        with ThreadPoolExecutor(2) as pool:
            future = pool.submit(f.readback, reading)
            try:
                self.assertTrue(entered.wait(4))
                self.assertEqual(self.detail()['state'], 'readback_received')
                self.assertEqual(self.device()['revision'], 2)
                f.readback(reading)
                self.service.verifier.verify.assert_called_once()
                self.s.now = self.command['deadline']
                closing = pool.submit(self.service.close)
                self.assertTrue(self.service.closed.wait(4))
                self.assertFalse(closing.done())
                with self.assertRaises(BlockingIOError):
                    Operations(self.path, self.s.store)
                with self.assertRaises(Problem):
                    self.detail()
            finally:
                release.set()
            future.result(timeout=4)
            closing.result(timeout=4)
        self.restart()
        self.assertEqual(self.detail()['state'], 'timed_out')
        self.assertIsNone(self.device()['reported'])

    def test_concurrent_retries_and_independent_device(self):
        sim = self.service.delayed = ControlledSimulator()
        op = self.approve()
        gate = Barrier(4, timeout=4)
        with ThreadPoolExecutor(4) as pool:
            results = list(pool.map(lambda _: (gate.wait(), self.act(op, 'dispatch'))[1], range(4)))
        self.assertEqual(results, [results[0]] * 4)
        self.assertEqual(sim.count, 1)
        with self.assertRaises(Problem):
            self.act(op, 'dispatch', 'other')
        other = self.act(self.approve('another', 'sim-mismatch'), 'dispatch')['command']
        f = sim.feedback(other)
        ack, reading = Simulator().execute(other, self.service.clock)
        f.acknowledge(ack)
        f.readback(reading)
        self.assertEqual(self.service.read(other['operation_id'])['state'], 'verification_failed')
        self.assertEqual(self.device()['outstanding'], results[0]['command']['command_id'])
        self.assertEqual(sim.count, 2)

    def test_delivery_exception_and_legacy_diagnostics(self):
        self.service.adapter = Mock()
        self.service.adapter.execute.side_effect = RuntimeError('lost response')
        op = self.approve()
        receipt = self.act(op, 'dispatch')
        self.assertEqual(self.act(op, 'dispatch'), receipt)
        self.service.adapter.execute.assert_called_once()
        oid = receipt['operation_id']
        detail = self.service.read(oid)
        self.assertEqual(detail['state'], 'unknown')
        cid = receipt['command']['command_id']
        self.assertEqual(detail['verification_summary']['reason_code'], 'outcome_unknown')
        legacy = dict(ack=None, reading=None)
        with self.service.transaction() as db:
            save(db, 'observations', cid, legacy)
        self.restart()
        self.assertEqual(self.service.read(oid), detail)
        with self.service.transaction() as db:
            self.assertEqual(load(db, 'observations', cid), legacy)

    def test_no_response_recovery(self):
        f, ack, _ = self.start()
        self.restart()
        f.acknowledge(ack)
        self.assertEqual(self.detail()['state'], 'unknown')
        self.assertNotIn('acknowledgment', self.detail())
        self.assertTrue(self.device()['hold'])

    def test_negative_ack_and_unserializable_payload(self):
        f, ack, _ = self.start()
        f.acknowledge(ack | dict(accepted=False))
        self.assertEqual(self.detail()['state'], 'failed')
        self.assertFalse(self.device()['hold'])
        f, ack, _ = self.start(aid='again', revision=3)
        f.acknowledge(ack | dict(private=object()))
        self.assertEqual(self.detail()['state'], 'unknown')
        with self.service.transaction() as db:
            raw = load(db, 'observations', self.command['command_id'])
            self.assertEqual(raw['ack'], dict(error='non_json_response'))
