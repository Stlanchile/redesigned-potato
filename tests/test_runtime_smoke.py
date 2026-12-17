"""Real loopback intake, graph and approvals with synthetic evidence and a local model."""
import time
import unittest
from uuid import uuid4

import test_incident_closed_loop as joint
from agent_runtime.provider import ModelError
from http_support import json_request


class Smoke(unittest.TestCase):
    setUp = joint.Joint.setUp
    api = joint.Joint.api
    report = joint.Joint.report
    send = joint.Joint.send
    photo = joint.Joint.photo
    counts = joint.Joint.counts

    def wait_for(self, status, version=None):
        end = time.monotonic() + 10
        while time.monotonic() < end:
            session = self.api(self.route)
            if session['status'] == status and (version is None or session['work_order_version'] == version):
                return session
            time.sleep(.02)
        self.fail(session)

    def test_normal(self):
        self.exercise(False)

    def test_timeout_and_explicit_retry(self):
        self.exercise(True)

    def exercise(self, fail):
        calls = []

        def model(name, state):
            def respond(instructions, inputs, schema, images):
                calls.append(name)
                if name == 'analysis':
                    self.assertIn(self.images[0], [item.data for item in images.values()])
                    if fail and len(calls) == 1:
                        raise ModelError('request_timeout')
                return joint.model(name, state)(instructions, inputs, schema, images)
            return respond

        self.rt.models = model
        self.report()
        self.rt.sensors.import_bytes(joint.sample(self.record))
        sid = self.api('swarm/sessions', dict(incident_id=self.event))['session_id']
        self.route = 'swarm/sessions/' + sid
        if fail:
            failed = self.wait_for('failed')
            self.assertIn('request_timeout', failed['error'])
            self.assertEqual(self.api('health'), {'status': 'ok'})
            self.assertTrue(self.api('ready')['ready'])
            self.assertEqual(self.api('runtime/status')['components']['model']['reason_code'], 'MOCK_MODEL')
            self.assertEqual(self.api(self.route), failed)
            self.assertEqual(calls, ['analysis'])
            self.api(self.route + '/retry', {}, (202,))
        session = self.wait_for('waiting_human', 1)
        for version, action in enumerate(('approve', 'acknowledge', 'feedback', 'accept'), 1):
            pending = session['pending_action']
            self.assertIn(action, pending['actions'])
            self.assertEqual(pending['expected_version'], version)
            body = dict(action_id=uuid4().hex, action=action, note='演练核查',
                        evidence_refs=[self.photo(1)] if action == 'feedback' else [],
                        **{k: pending[k] for k in ('interrupt_id', 'expected_version', 'work_order_id')})
            path = self.route + '/actions'
            self.assertEqual(json_request(self.app, 'POST', '/api/' + path, body)[0], 403)
            self.assertEqual(self.api(self.route), session)
            self.api(path, body, (202,))
            session = self.wait_for('completed' if action == 'accept' else 'waiting_human', version + 1)
        events = self.rt.events(sid, 0)
        kinds = [e['type'] for e in events]
        for kind in ('agent.started', 'agent.completed'):
            self.assertTrue({'sense', 'analysis', 'handle', 'summarize'} <=
                            {e['payload']['agent'] for e in events if e['type'] == kind})
        for kind in ('workorder.created', 'report.created', 'lesson.pending_review'):
            self.assertEqual(kinds.count(kind), 1)
        for kind in ('evidence.loaded', 'knowledge.retrieved', 'agent.validated', 'approval.required'):
            self.assertIn(kind, kinds)
        self.assertEqual(kinds.count('session.failed'), int(fail))
        self.assertEqual(kinds.count('agent.failed'), int(fail))
        self.assertEqual(calls[-1], 'summarize')
        with self.rt.db() as db:
            self.assertEqual(db.execute('SELECT calls FROM sessions WHERE id=?', (sid,)).fetchone()[0], len(calls))
        messages = self.api(self.route + '/messages')
        self.assertTrue({'evidence_bundle', 'plan', 'work_order', 'incident_report'} <=
                        {m['kind'] for m in messages})
        report = self.api(self.route + '/report')
        self.assertIn('演练已验收', report['report_markdown'])
        self.assertTrue(report['sensor_refs'] and report['citations'])
        self.assertEqual(report['lesson_candidate']['status'], 'pending_review')
        self.assertIn(session['lesson_id'], [row['document_id'] for row in self.api('knowledge/lessons')['lessons']])
        self.assertEqual(self.counts(), (0, 0))
