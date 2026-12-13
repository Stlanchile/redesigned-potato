import multiprocessing
import sqlite3
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

from agent_runtime.runtime import Runtime, Conflict
from evidence_store import EvidenceStore
from mock_robot import JPEG
from roadwatch_config import load
from roadwatch_rag import RagStore
from robot_gateway import Capture, RobotConfig, utc_now
from test_roadwatch_rag import FixtureEmbedder
from test_incident_agents import model_output, request, POINT

META = dict(inspection_point_id=POINT, category='other', description='测试照片', risk_level='low')


def model(name, state, *, expected_time=None):
    def call(instructions, inputs, schema, images):
        ref = state['evidence_id']
        if name == 'summarize':
            return dict(
                overview='演练已验收', lesson=dict(title='记录', body='复核照片角度', evidence_refs=[ref])
            )
        assert images[ref].data == JPEG and inputs['observations'][0]['observed_at'] == expected_time
        if not inputs['previous_evidence_requests']:
            return model_output(
                'evidence_request', dict(request('iot', '是否存在同期告警'), location=inputs['location'])
            )
        if not inputs['knowledge']:
            return model_output('knowledge_request', {'query': '配电'})
        return model_output(
            'plan',
            dict(
                severity='low',
                findings=['待核查'],
                evidence_refs=[ref],
                knowledge_refs=[inputs['knowledge'][0]['id']],
                gaps=[],
                steps=[dict(id='1', action='复查', owner_role='值班席', completion_check='回传照片')],
            ),
        )

    return call


def runtime(root, models=model, *, overrides=None):
    root = Path(root)
    rag = RagStore(root / 'rag.db', FixtureEmbedder())
    return Runtime(root / 'swarm', EvidenceStore(root / 'evidence'), lambda: rag, models,
                   settings=load(root, {}, overrides), local_embedding=True)


def capture(store):
    now = utc_now()
    record = store.capture(RobotConfig(source='mock'), Capture('image/jpeg', JPEG, now, now, '/camera'))
    store.annotate(record['evidence_id'], META)
    return record['evidence_id']


def wait(rt, sid, status):
    for _ in range(500):
        current = rt.get_session(sid)
        if current['status'] == status:
            return current
        if current['status'] == 'failed':
            raise AssertionError(current)
        time.sleep(0.01)
    raise AssertionError(current)


def start_process(root, queue):
    rt = runtime(root)
    try:
        rt.rag().seed()
        rt.rag().build_index()
        event, _ = rt.evidence.report(capture(rt.evidence), META)
        sid = rt.create_session(event['id'])
        wait(rt, sid, 'waiting_human')
        queue.put(sid)
    finally:
        rt.close()


class Durable(unittest.TestCase):
    def test_failed_recovery_closes_runtime_and_allows_same_process_restart(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        initial = runtime(root)
        with initial.db(True) as db:
            db.execute("INSERT INTO sessions (id, incident, status) VALUES ('queued', 'fixture', 'queued')")
        initial.close()

        arguments = (root / 'swarm', initial.evidence, initial.rag, model)
        failed = Runtime.__new__(Runtime)
        startup_error = RuntimeError('recovery scheduling failed')
        with patch.object(Runtime, 'schedule', side_effect=startup_error) as schedule:
            with self.assertRaises(RuntimeError) as failure:
                failed.__init__(*arguments, settings=initial.settings)
            self.assertIs(failure.exception, startup_error)
            schedule.assert_called_once_with('queued')
        with self.assertRaises(RuntimeError):
            failed.pool.submit(lambda: None)
        with self.assertRaises(sqlite3.ProgrammingError):
            failed.conn.execute('SELECT 1')
        self.assertTrue(failed.owner.closed)

        with patch.object(Runtime, 'schedule') as schedule:
            restarted = Runtime(*arguments, settings=initial.settings)
            self.addCleanup(restarted.close)
            schedule.assert_called_once_with('queued')
        self.assertFalse(restarted.closed)

    def test_process_resume_to_verified_report(self):
        with tempfile.TemporaryDirectory() as root:
            ctx = multiprocessing.get_context('spawn')
            queue = ctx.Queue()
            child = ctx.Process(target=start_process, args=(root, queue))
            child.start()
            child.join(20)
            self.assertEqual(child.exitcode, 0)
            sid = queue.get(timeout=1)
            rt = runtime(root)
            self.addCleanup(rt.close)
            for action in ('approve', 'acknowledge', 'feedback', 'accept'):
                state = wait(rt, sid, 'waiting_human')
                pending = state['pending_action']
                body = {k: pending[k] for k in ('expected_version', 'work_order_id', 'interrupt_id')}
                body.update(action_id=uuid4().hex, action=action, note='现场核对', evidence_refs=[])
                with self.assertRaises(Conflict):
                    rt.resume_session(sid, {**body, 'interrupt_id': 'stale'})
                if action == 'feedback':
                    with self.assertRaises(ValueError):
                        rt.resume_session(sid, body)
                    body['evidence_refs'] = [capture(rt.evidence)]
                rt.resume_session(sid, body)
                rt.resume_session(sid, body)
            self.assertEqual(wait(rt, sid, 'completed')['work_order']['status'], 'resolved')
            self.assertIn('现场核对', rt.records(sid, 'report')['report_markdown'])
            events = rt.events(sid, 0)
            kinds = [e['type'] for e in events]
            for kind in ('workorder.created', 'report.created', 'lesson.pending_review'):
                self.assertEqual(kinds.count(kind), 1)
            self.assertIn('knowledge.retrieved', kinds)
            self.assertIn('evidence.unavailable', kinds)
            self.assertEqual(rt.events(sid, 5), events[5:])
            self.assertEqual(len(rt.rag().pending_lessons()[0]), 1)


class VerifiedDocuments(unittest.TestCase):
    def test_fixture_exclusion_and_exact_document_version(self):
        with tempfile.TemporaryDirectory() as root:
            store = RagStore(Path(root) / 'knowledge.db', FixtureEmbedder())
            store.seed()
            document = dict(
                document_id='ENG-TEST',
                version=1,
                category='guide',
                title='配电演示测试',
                body='测试审核导入',
                source='测试工程资料',
            )
            store.import_reviewed(document, 'reviewer')
            store.import_reviewed(document, 'reviewer')
            self.assertEqual(store.search('配电', include_fixture=False), [])
            for action in ('submit', 'approve', 'verify', 'release'):
                store.transition('ENG-TEST@1', action, 'reviewer', 'synthetic',
                                 attestation={'authority': 'synthetic', 'scope': {'all': True}})
            hits = store.search('配电', include_fixture=False)
            self.assertEqual([h['id'] for h in hits], ['ENG-TEST@1#s1'])
            self.assertEqual(store.get_document('ENG-TEST', 1)['source'], hits[0]['source'])
