import json
import unittest
from dataclasses import replace
from uuid import uuid4

from incident_agents import analysis_turn, handle_turn, sense_turn, summarize_turn
from incident_agents.contracts import (
    ContractError, EvidenceUnavailable, Image, IncidentContext, Message, Observation,
)
from mock_robot import JPEG


CASE = 'EVT-API-9FADB5720491'
EVIDENCE = 'EV-0123456789ABCDEF0123456789ABCDEF'
POINT = '团山隧道 K0+335'
AT = '2026-12-09T11:11:00+08:00'
BEFORE = '2026-12-09T11:10:00+08:00'
AFTER = '2026-12-09T11:12:00+08:00'


def message(sender, to, kind, payload=None, *, reply_to=None):
    return Message(CASE, uuid4().hex, sender, to, kind, kind, payload or {}, reply_to)


def model_output(kind, payload):
    return {'result': {'kind': kind, 'text': kind, 'payload': payload}}


def request(source, question):
    return {'source': source, 'location': POINT, 'start': BEFORE, 'end': AFTER,
            'question': question}


def evidence(source, text, *, at=AT, status='available'):
    return Observation(source + '-1', source, f'{source}:fixture', POINT, at, text,
                       True, status=status)


class AgentTests(unittest.TestCase):
    def setUp(self):
        photo = Observation('photo-1', 'photo', EVIDENCE, POINT, None,
                            '巡检机器人上报图像', True, image=Image('image/jpeg', JPEG))
        self.context = IncidentContext(CASE, EVIDENCE, POINT, (photo,))

    def record(self, output):
        self.context = replace(self.context, history=(*self.context.history, output))
        return output

    def begin(self):
        start = self.record(message('operator', 'sense', 'start'))
        return self.record(sense_turn(self.context, start))

    def analysis(self, incoming, kind, payload):
        return self.record(analysis_turn(self.context, incoming,
                                        lambda *_: model_output(kind, payload)))

    def rag(self, current):
        query = self.analysis(current, 'knowledge_request', {'query': '配电柜告警与电流波动复核'})
        return self.record(message('rag', 'analysis', 'knowledge_result', {
            'excerpts': [{'id': 'excerpt-1', 'document_id': 'KB-006', 'version': '1',
                          'text': '模拟设备档案：将图像与仪表读数一并核验。', 'fixture': True}],
        }, reply_to=query.id))

    def plan(self, current, *, evidence_refs=None, knowledge_refs=None):
        return self.analysis(current, 'plan', {
            'severity': 'high', 'findings': ['告警与异常读数待现场复核'],
            'evidence_refs': evidence_refs if evidence_refs is not None else ['photo-1'],
            'knowledge_refs': knowledge_refs if knowledge_refs is not None else ['excerpt-1'],
            'gaps': ['现场核验前原因未定'],
            'steps': [{'id': 'step-1', 'action': '核验柜组告警及仪表',
                       'owner_role': '运维值班', 'completion_check': '登记核验和照片'}],
        })

    def update(self, order, action, note='值班记录', refs=None):
        return message('operator', 'handle', 'work_update', {
            'order_id': order.payload['order_id'], 'action': action, 'actor': '值班席',
            'at': AT, 'note': note, 'evidence_refs': refs or [], 'fixture': True,
        }, reply_to=order.id)

    def test_multi_round_incident_from_photo_to_report(self):
        def ask_iot(_instructions, inputs, schema, images):
            self.assertEqual(inputs['observations'][0]['source_ref'], EVIDENCE)
            self.assertIsNone(inputs['observations'][0]['observed_at'])
            self.assertEqual(images['photo-1'].data, JPEG)
            self.assertEqual(inputs['source_gaps'][0]['source'], 'lidar')
            self.assertIn('anyOf', schema['properties']['result'])
            return model_output('evidence_request', request('iot', '是否有柜组告警？'))

        start = self.begin()
        first = self.record(analysis_turn(self.context, start, ask_iot))
        self.assertEqual(first.reply_to, start.id)
        self.assertEqual(first.recipient, 'sense')

        def read_iot(query):
            self.assertEqual(query.source, 'iot')
            self.assertEqual(query.location, POINT)
            return (evidence('iot', 'A04 告警，缺少电流趋势'),)

        bundle = self.record(sense_turn(self.context, first, read_iot))

        def ask_electricity(_instructions, inputs, _schema, _images):
            self.assertIn('缺少电流趋势', inputs['latest_message']['observations'][0]['text'])
            self.assertEqual(inputs['previous_evidence_requests'], [first.payload])
            return model_output('evidence_request', request('electricity', '复核 A04 电流趋势'))

        second = self.record(analysis_turn(self.context, bundle, ask_electricity))
        newer = self.record(sense_turn(self.context, second, lambda query: (
            evidence(query.source, '模拟电流波动'),
        )))
        plan = self.plan(self.rag(newer), evidence_refs=['photo-1', 'iot-1', 'electricity-1'])
        self.assertEqual(plan.payload['version'], 1)
        self.assertTrue(plan.payload['fixture'])
        self.assertEqual(json.loads(json.dumps(plan.payload)), plan.payload)

        order = self.record(handle_turn(self.context, plan))
        for action, expected, note, refs in (
            ('approve', 'approved', '审批通过', []),
            ('acknowledge', 'acknowledged', '已签收', []),
            ('feedback', 'awaiting_acceptance', '班组实测 23A', ['return-photo']),
            ('accept', 'resolved', '已核对回执', []),
        ):
            event = self.record(self.update(order, action, note, refs))
            order = self.record(handle_turn(self.context, event))
            self.assertEqual(order.payload['status'], expected)

        def summarize(_instructions, inputs, _schema, _images):
            self.assertEqual(inputs['receipts'][-1]['action'], 'accept')
            self.assertEqual(inputs['knowledge'][0]['document_id'], 'KB-006')
            return {'overview': '模拟配电柜告警已复核', 'lesson': {
                'title': '核对配电告警', 'body': '同时记录仪表和告警时间。',
                'evidence_refs': ['iot-1', 'return-photo'],
            }}

        report = summarize_turn(self.context, order, summarize)
        rendered = report.payload['report_markdown']
        self.assertIn('资料含演练数据', rendered)
        self.assertIn('KB-006', rendered)
        self.assertIn('建议步骤', rendered)
        self.assertIn('班组实测 23A', rendered)
        self.assertIn('已核对回执', rendered)
        self.assertTrue(report.payload['lesson_candidate']['fixture'])
        self.assertEqual(report.payload['lesson_candidate']['status'], 'pending_review')

    def test_initial_lidar_and_unknown_capture_time(self):
        lidar = evidence('lidar', '模拟断面点云摘要', at=None)
        fixture_iot = evidence('iot', '未请求的 IoT 值')
        self.context = replace(self.context, initial_evidence=(
            *self.context.initial_evidence, lidar, fixture_iot,
        ))
        bundle = self.begin()
        self.assertEqual(bundle.payload['gaps'], [])
        self.assertEqual([o['id'] for o in bundle.payload['observations']], ['photo-1', 'lidar-1'])
        self.assertIsNone(bundle.payload['observations'][1]['observed_at'])

    def test_routine_case_needs_no_followup(self):
        output = self.analysis(self.begin(), 'no_action', {
            'severity': 'low', 'evidence_refs': ['photo-1'], 'gaps': [],
        })
        self.assertEqual((output.recipient, output.kind), ('operator', 'no_action'))

    def test_followup_limit_and_unknown_location(self):
        start = self.begin()
        for context, reason in (
            (replace(self.context, max_followups=0), '补采轮次已用完'),
            (replace(self.context, location=None), '事件点位待确认'),
        ):
            result = analysis_turn(context, start,
                                   lambda *_: model_output('evidence_request', request('gis', '点位？')))
            self.assertEqual(result.kind, 'needs_review')
            self.assertIn(reason, result.payload['gaps'])

    def test_unavailable_outdated_and_conflicting_readings(self):
        request_message = self.analysis(self.begin(), 'evidence_request', request('water', '附近水位？'))

        def offline(_query):
            raise EvidenceUnavailable

        missed = sense_turn(self.context, request_message, offline)
        self.assertEqual(missed.payload['gaps'][0]['status'], 'missing')
        report = sense_turn(self.context, request_message, lambda _: (
            evidence('water', '过期', at='2026-12-08T11:00:00+08:00'),
            evidence('water', '时间未知', at=None),
            evidence('water', '读数互相冲突', status='conflicting'),
        ))
        self.assertEqual([g['status'] for g in report.payload['gaps']], ['stale', 'missing'])
        self.assertEqual(report.payload['observations'][0]['status'], 'conflicting')

    def test_invalid_shape_and_unknown_references_are_rejected(self):
        start = self.begin()
        with self.assertRaises(ContractError):
            analysis_turn(self.context, start, lambda *_: {'result': {'kind': 'arbitrary'}})
        current = self.rag(start)
        for bad_refs in ({'evidence_refs': ['made-up']}, {'knowledge_refs': ['made-up']}):
            with self.subTest(refs=bad_refs), self.assertRaises(ContractError):
                self.plan(current, **bad_refs)
        unsolicited = message('rag', 'analysis', 'knowledge_result', {'excerpts': []})
        with self.assertRaises(ContractError):
            self.plan(unsolicited)

    def test_acceptance_requires_approval_acknowledgment_and_feedback(self):
        plan = self.plan(self.rag(self.begin()))
        order = self.record(handle_turn(self.context, plan))
        with self.assertRaises(ContractError):
            handle_turn(self.context, self.update(order, 'accept'))
        premature = replace(order, recipient='summarize', id=uuid4().hex)
        with self.assertRaises(ContractError):
            summarize_turn(self.context, premature, lambda *_: self.fail('called before acceptance'))
        for action in ('approve', 'acknowledge'):
            order = self.record(handle_turn(self.context, self.update(order, action)))
        with self.assertRaises(ContractError):
            handle_turn(self.context, self.update(order, 'feedback'))
        order = self.record(handle_turn(self.context, self.update(order, 'feedback', refs=['receipt'])))
        order = self.record(handle_turn(self.context, self.update(order, 'return_for_followup')))
        with self.assertRaises(ContractError):
            handle_turn(self.context, self.update(order, 'accept'))
