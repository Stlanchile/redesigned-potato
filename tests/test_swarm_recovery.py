import tempfile
import threading
import unittest
from unittest.mock import patch

from agent_runtime.runtime import Conflict
from test_swarm_runtime import META, runtime, wait, capture, model


class Recovery(unittest.TestCase):
    def prepare(self, models=model, overrides=None):
        root = self.enterContext(tempfile.TemporaryDirectory())
        self.rt = runtime(root, models, overrides=overrides)
        self.addCleanup(self.rt.close)
        self.rt.rag().seed()
        self.rt.rag().build_index()
        self.event, _ = self.rt.evidence.report(capture(self.rt.evidence), META)

    def start(self):
        return self.rt.create_session(self.event['id'])

    def action(self, sid, action, refs=None):
        pending = wait(self.rt, sid, 'waiting_human')['pending_action']
        body = {k: pending[k] for k in ('expected_version', 'work_order_id', 'interrupt_id')}
        body.update(
            action=action,
            action_id=action + str(body['expected_version']),
            note='test',
            evidence_refs=refs or [],
        )
        self.rt.resume_session(sid, body)

    def test_failure_between_business_commit_and_checkpoint(self):
        self.prepare()
        original = self.rt.run

        def interrupted(name, state, fn):
            result = original(name, state, fn)
            if name == 'handle':
                raise RuntimeError('test interruption after committed order')
            return result

        with patch.object(self.rt, 'run', interrupted):
            sid = self.start()
            wait(self.rt, sid, 'failed')
        self.rt.control(sid, 'retry')
        wait(self.rt, sid, 'waiting_human')
        self.assertEqual([e['type'] for e in self.rt.events(sid, 0)].count('workorder.created'), 1)
        self.assertEqual(sum(m['kind'] == 'work_order' for m in self.rt.records(sid, 'messages')), 1)

    def test_atomic_attachment_and_cross_incident(self):
        self.prepare()
        sid = self.start()
        self.action(sid, 'approve')
        self.action(sid, 'acknowledge')
        wait(self.rt, sid, 'waiting_human')
        fresh = capture(self.rt.evidence)
        foreign = capture(self.rt.evidence)
        self.rt.evidence.report(foreign, META)
        with self.assertRaises(ValueError):
            self.action(sid, 'feedback', [fresh, foreign])
        self.assertEqual(self.rt.evidence.related_ids(self.event['id']), [])
        self.action(sid, 'feedback', [fresh])
        self.assertEqual(wait(self.rt, sid, 'waiting_human')['work_order']['status'], 'awaiting_acceptance')
        record = self.rt.evidence.get(fresh)
        (self.rt.evidence.root / record['file_path']).write_bytes(b'bad')
        with self.assertRaises(OSError):
            self.action(sid, 'accept')

    def ready_for_acceptance(self):
        self.prepare()
        sid = self.start()
        for action in ('approve', 'acknowledge', 'feedback'):
            wait(self.rt, sid, 'waiting_human')
            self.action(sid, action, [capture(self.rt.evidence)] if action == 'feedback' else [])
        return sid

    def test_orphan_lesson_reconciles_before_budget_or_cancellation(self):
        sid = self.ready_for_acceptance()
        rag = self.rt.rag()
        save = rag.submit_lesson

        def interrupted(candidate):
            save(candidate)
            with self.rt.db(True) as db:
                db.execute('UPDATE sessions SET steps=9999,active_seconds=999999 WHERE id=?', (sid,))
            raise RuntimeError('lost receipt')

        with patch.object(rag, 'submit_lesson', side_effect=interrupted) as submit:
            self.action(sid, 'accept')
            wait(self.rt, sid, 'failed')
            with self.subTest('cancel'), self.assertRaises(Conflict):
                self.rt.control(sid, 'cancel')
            self.rt.control(sid, 'retry')
            result = wait(self.rt, sid, 'completed')
            submit.assert_called_once()
        self.assertEqual(result['lesson_id'], rag.pending_lessons()[0][0]['document_id'])
        self.assertEqual(sum(e['type'] == 'lesson.pending_review' for e in self.rt.events(sid, 0)), 1)

    def test_oversized_lesson_needs_review_before_report(self):
        sid = self.ready_for_acceptance()
        def oversized(agent, state):
            def infer(*args):
                result = model(agent, state)(*args)
                result['lesson']['body'] = '字' * 4001
                return result
            return infer
        self.rt.models = oversized
        self.action(sid, 'accept')
        session = wait(self.rt, sid, 'needs_review')
        self.assertIsNone(session['report_id'])
        self.assertEqual(session['pending_action']['actions'], ['record_review'])
        self.assertFalse(self.rt.rag().pending_lessons()[0])

    def test_lesson_committed_at_deadline_is_recorded(self):
        sid = self.ready_for_acceptance()
        rag = self.rt.rag()
        save = rag.submit_lesson

        def save_at_deadline(candidate):
            key = save(candidate)
            # Simulate crossing the time limit during the external write.
            with self.rt.db(True) as db:
                db.execute('UPDATE sessions SET node_start=node_start-100000 WHERE id=?', (sid,))
            return key

        with patch.object(rag, 'submit_lesson', side_effect=save_at_deadline):
            self.action(sid, 'accept')
            session = wait(self.rt, sid, 'completed')
        lessons, _ = rag.pending_lessons()
        self.assertEqual([item['document_id'] for item in lessons], [session['lesson_id']])
        events = self.rt.events(sid, 0)
        self.assertEqual([e['payload']['lesson_id'] for e in events if e['type'] == 'lesson.pending_review'],
                         [session['lesson_id']])
        with self.assertRaises(Conflict):
            self.rt.control(sid, 'cancel')

    def test_report_survives_failed_lesson(self):
        sid = self.ready_for_acceptance()
        rag = self.rt.rag()
        with patch.object(rag, 'submit_lesson', side_effect=RuntimeError('offline')):
            self.action(sid, 'accept')
            wait(self.rt, sid, 'failed')
        report = self.rt.records(sid, 'report')
        self.rt.control(sid, 'retry')
        wait(self.rt, sid, 'completed')
        self.assertEqual(report, self.rt.records(sid, 'report'))
        self.assertEqual([e['type'] for e in self.rt.events(sid, 0)].count('report.created'), 1)
        self.assertEqual(len(rag.pending_lessons()[0]), 1)

    def test_cancel_during_inference_discards_result(self):
        started, release = threading.Event(), threading.Event()

        def slow(name, state):
            def call(*args):
                started.set()
                release.wait(5)
                return model(name, state)(*args)

            return call

        self.prepare(slow)
        sid = self.start()
        try:
            self.assertTrue(started.wait(5))
            self.rt.control(sid, 'cancel')
        finally:
            release.set()
        self.rt.pool.shutdown(wait=True)
        self.assertEqual(self.rt.get_session(sid)['status'], 'cancelled')
        self.assertFalse(any(m['sender'] == 'analysis' for m in self.rt.records(sid, 'messages')))
        with self.assertRaises(Conflict):
            self.rt.control(sid, 'retry')

    def test_model_budget_survives_retry(self):
        self.prepare(overrides={'langgraph.max_model_calls': 1})
        sid = self.start()
        wait(self.rt, sid, 'failed')
        self.rt.control(sid, 'retry')
        self.assertIn('预算', wait(self.rt, sid, 'failed')['error'])
        self.assertEqual([e['type'] for e in self.rt.events(sid, 0)].count('model.started'), 1)

    def test_new_photo_reaches_vision_input(self):
        from test_incident_agents import model_output, request

        def photo_model(name, state):
            def infer(_, inputs, schema, images):
                if len(images) == 1:
                    return model_output('evidence_request', request('photo', '人工补拍'))
                self.assertEqual(set(images), {o['id'] for o in inputs['observations']})
                self.assertTrue(all(o['observed_at'] is None for o in inputs['observations']))
                return model_output('no_action', dict(severity='low', evidence_refs=list(images), gaps=[]))

            return infer

        self.prepare(photo_model)
        sid = self.start()
        state = wait(self.rt, sid, 'waiting_evidence')
        ref = capture(self.rt.evidence)
        self.rt.resume_session(
            sid,
            dict(
                action_id='photo',
                action='supply_photo',
                note='人工确认现场补拍',
                evidence_refs=[ref],
                interrupt_id=state['pending_action']['interrupt_id'],
            ),
        )
        wait(self.rt, sid, 'needs_review')
        self.assertIn(ref, self.rt.records(sid, 'messages')[-1]['payload']['evidence_refs'])

    def test_tool_budget_and_image_size(self):
        self.prepare(overrides={'langgraph.max_tool_calls': 1})
        sid = self.start()
        self.assertIn('工具调用预算', wait(self.rt, sid, 'failed')['error'])
        self.prepare(overrides={'model.max_image_bytes': 1})
        sid = self.start()
        self.assertIn('图像', wait(self.rt, sid, 'failed')['error'])
        self.assertFalse(any(e['type'] == 'model.started' for e in self.rt.events(sid, 0)))
