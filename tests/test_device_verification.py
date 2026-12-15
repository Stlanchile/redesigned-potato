import sqlite3
import unittest
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from unittest.mock import Mock

import test_device_gateway
from roadwatch_devices.service import Problem, later, load
from roadwatch_devices.simulation import IndicatorVerifier, Simulator


class Rules(unittest.TestCase):
    def test_priority(self):
        now = '2026-01-01T00:00:00.000Z'
        cmd = dict(command_id='cmd', device_id='sim-success', desired=dict(indicator='green'),
                   dispatched_at=now, deadline='2026-01-01T00:00:30.000Z')
        _, reading = Simulator().execute(cmd, lambda: now)
        policy = IndicatorVerifier()
        for key, value, reason in [('state', {}, 'invalid_state'), ('observed_at', now[:-2]+'Z', 'invalid_timestamp'),
                                   ('quality', None, 'invalid_quality'), ('source', None, 'invalid_source'),
                                   ('device_id', None, 'correlation_mismatch')]:
            reading[key] = value
            self.assertEqual(policy.diagnose(cmd, reading, now), reason)
            self.assertIsNone(policy.verify(cmd, reading, now)['observed'])


class Decisions(unittest.TestCase):
    setUp = test_device_gateway.GatewayTests.setUp
    restart = test_device_gateway.GatewayTests.restart
    propose = test_device_gateway.GatewayTests.propose
    act = test_device_gateway.GatewayTests.act
    approve = test_device_gateway.GatewayTests.approve
    device = test_device_gateway.GatewayTests.device
    start = test_device_gateway.GatewayTests.start
    detail = test_device_gateway.GatewayTests.detail

    def reason(self, reason):
        detail = self.detail()
        facts = detail['verification_summary']
        self.assertEqual(facts['reason_code'], reason)
        self.assertEqual(facts['terminal_revision'], detail['revision'])
        self.assertEqual(facts['terminal_at'], detail['events'][-1]['at'])
        self.assertNotIn('SECRET', str(detail))

    def test_feedback_reasons(self):
        for field in ('command_id', 'operation_id', 'authorization_id', 'device_id', 'incident_id'):
            for ack in (True, False):
                self.setUp()
                f, a, r = self.start()
                if ack:
                    f.acknowledge(a | {field: 'SECRET'})
                else:
                    f.acknowledge(a)
                    f.readback(r | {field: 'SECRET'})
                self.reason('correlation_mismatch')
        for patch, reason in [
                ({'quality': 'SECRET'}, 'invalid_quality'), ({'source': 'SECRET'}, 'invalid_source'),
                *[({'state': s}, 'invalid_state') for s in (None, [], {}, {'indicator': 'SECRET'},
                                                            {'indicator': 'green', 'extra': 1})],
                *[({'observed_at': t}, 'invalid_timestamp') for t in
                  ('SECRET', '2020-01-01T00:00:00.000Z', '2099-01-01T00:00:00.000Z')]]:
            self.setUp()
            f, a, r = self.start()
            f.acknowledge(a)
            f.readback(r | patch)
            self.reason(reason)
            self.assertIsNone(self.detail()['verification_summary']['observed'])
        for reason in ('invalid_ack', 'conflicting_ack', 'reported_uncertain', 'verifier_inconsistent',
                       'verifier_error', 'conflicting_readback'):
            self.setUp()
            f, a, r = self.start()
            if reason != 'invalid_ack':
                f.acknowledge(a)
            if reason in ('invalid_ack', 'conflicting_ack'):
                f.acknowledge(a | dict(accepted=1))
            elif reason == 'reported_uncertain':
                f.uncertain()
            else:
                if reason == 'conflicting_readback':
                    self.service.verifier.verify = lambda *_: f.readback(r | dict(state={}))
                elif reason == 'verifier_error':
                    self.service.verifier.verify = Mock(side_effect=RuntimeError('SECRET'))
                else:
                    self.service.verifier.verify = lambda *_: {'error': 'SECRET'}
                f.readback(r)
            self.reason(reason)

    def test_deadlines_and_recovery(self):
        for stage, reason in enumerate(('ack_timeout', 'readback_timeout', 'verification_timeout')):
            for delta in (-.001, 0, .001, 60):
                self.setUp()
                f, a, r = self.start()
                if stage:
                    f.acknowledge(a)
                if stage == 2:
                    self.service.verifier.verify = Mock(side_effect=KeyboardInterrupt)
                    with self.assertRaises(KeyboardInterrupt):
                        f.readback(r)
                self.s.now = later(self.command['deadline'], delta)
                if delta == 60:
                    self.restart()
                    self.reason('restart_interrupted')
                elif delta < 0:
                    self.assertIsNone(self.detail()['verification_summary'])
                else:
                    self.reason(reason)
                before = self.detail()
                f.acknowledge(a)
                if delta >= 0:
                    self.assertEqual(self.detail(), before)

    def test_summary_rollback(self):
        for table in ('verification_summaries', 'devices', 'operations', 'events'):
            self.setUp()
            f, a, r = self.start()
            f.acknowledge(a)
            with self.service.transaction() as db:
                db.execute(f"CREATE TRIGGER fault BEFORE INSERT ON {table} BEGIN SELECT RAISE(ABORT,'fault'); END")
            f.readback(r)
            self.assertIsNone(self.detail()['verification_summary'])
            self.assertIsNone(self.device()['reported'])
            self.assertEqual(self.device()['outstanding'], self.command['command_id'])
            with self.service.transaction() as db:
                db.execute('DROP TRIGGER fault')
            self.restart()
            self.reason('restart_interrupted')


    def test_review_concurrency_and_rollback(self):
        f, a, r = self.start()
        f.uncertain()
        before, device = self.detail(), self.device()
        body = dict(action_id='check', command_id=self.command['command_id'], expected_revision=5,
                    opinion='consistent', note='  😃  ')

        def review(**changes):
            return self.service.review(self.oid, body | changes)

        for table in ('device_reviews', 'receipts'):
            with self.service.transaction() as db:
                db.execute(f"CREATE TRIGGER fault BEFORE INSERT ON {table} BEGIN SELECT RAISE(ABORT,'fault'); END")
            with self.assertRaises(sqlite3.IntegrityError):
                review()
            self.assertEqual(self.detail(), before)
            with self.service.transaction() as db:
                db.execute('DROP TRIGGER fault')
        gate = Barrier(8)

        def race(i):
            gate.wait(5)
            return review(action_id='check' if i < 4 else str(i))

        with ThreadPoolExecutor(8) as pool:
            rows = list(pool.map(race, range(8)))
        self.assertEqual(rows[:4], [rows[0]]*4)
        self.assertEqual(self.service.delayed.count, 1)
        self.restart()
        self.assertEqual(review(note='😃', expected_revision=5.0), rows[0])
        self.assertEqual(self.device(), device)
        self.assertEqual(self.service.read(self.oid, after=5), [])
        reviews = self.detail()['reviews']
        self.assertEqual([x['sequence'] for x in reviews], list(range(1, 6)))
        self.assertEqual(self.detail(), before | dict(reviews=reviews, review_status='recorded'))
        for change, code in [({'note': 'x'}, 'action_conflict'), ({'action_id': 'create'}, 'action_conflict'),
                             ({'expected_revision': 4}, 'revision_conflict'), ({'command_id': 'bad'}, 'scope_conflict'),
                             ({'actor': 'x'}, 'invalid_request'), ({'opinion': 'unknown'}, 'invalid_request')]:
            with self.assertRaisesRegex(Problem, code):
                review(**({'action_id': 'new'} | change if code != 'action_conflict' else change))
        with self.assertRaisesRegex(Problem, 'device_conflict'):
            self.propose('blocked', revision=device['revision'])
        self.assertEqual(self.propose('next', 'sim-refusal')['state'], 'proposed')

    def test_review_states_and_no_sweep(self):
        for case in ('success', 'refusal', 'timeout', 'ambiguous', 'mismatch'):
            op = self.approve(case, 'sim-'+case)
            receipt = self.act(op, 'dispatch')
            oid = op['operation_id']
            if case == 'timeout':
                self.s.now = receipt['command']['deadline']
            detail = self.service.read(oid)
            body = dict(action_id='review-'+case, command_id=receipt['command']['command_id'],
                        expected_revision=detail['revision'], opinion='inconclusive', note='意见')
            if case == 'success':
                with self.assertRaisesRegex(Problem, 'invalid_transition'):
                    self.service.review(oid, body)
                pending = self.propose('extra', revision=3)
                continue
            self.assertEqual(detail['review_status'], 'pending')
            self.s.now = later(self.s.now, 301)
            self.service.review(oid, body)
            if case == 'refusal':
                with self.service.transaction() as db:
                    self.assertEqual(load(db, 'operations', pending['operation_id'])['state'], 'proposed')
            self.assertEqual(self.act(op, 'dispatch'), receipt)
            self.assertEqual(self.service.read(oid)['review_status'], 'recorded')

    def test_review_refused_outside_exception_states(self):
        def denied(op):
            oid = op['operation_id']
            before = self.service.read(oid)
            self.assertEqual(before['review_status'], 'not_required')
            with self.assertRaisesRegex(Problem, 'invalid_transition'):
                self.service.review(oid, dict(action_id='blocked', expected_revision=before['revision'],
                                    command_id=before.get('command', {}).get('command_id', 'none'),
                                    opinion='consistent', note='意见'))
            self.assertEqual(self.service.read(oid), before)

        op = self.propose('rejection')
        denied(op)
        op = self.act(op, 'submit')
        denied(op)
        denied(self.act(op, 'reject'))
        op = self.approve('revocation')
        denied(op)
        denied(self.act(op, 'revoke'))
        op = self.approve('expiry')
        self.s.now = op['proposal']['expires_at']
        denied(op)
        f, a, r = self.start()
        denied(self.detail())
        f.acknowledge(a)
        denied(self.detail())
        self.service.verifier.verify = Mock(side_effect=KeyboardInterrupt)
        with self.assertRaises(KeyboardInterrupt):
            f.readback(r)
        denied(self.detail())

    def test_ack_and_reading_checks(self):
        for patch, code in [({'at': None}, 'invalid_timestamp'), ({'accepted': None}, 'invalid_ack'),
                            ({'operation_id': 'SECRET', 'accepted': 1}, 'correlation_mismatch')]:
            self.setUp()
            f, a, _ = self.start()
            f.acknowledge(a | patch)
            self.reason(code)
            self.assertEqual(self.detail()['verification_summary']['checks']['quality'], 'not_run')
        self.setUp()
        f, a, r = self.start()
        f.acknowledge(a)
        f.readback(r | dict(quality='SECRET', state=None))
        self.reason('invalid_quality')
        self.assertEqual(self.detail()['verification_summary']['checks'],
                         dict(correlation='passed', source='passed', quality='failed',
                              timestamp='not_run', state='not_run', comparison='not_run'))
