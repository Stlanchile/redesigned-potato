"""Run fixture cases through the durable production graph and temporary RoadWatch stores."""

import time
from pathlib import Path

from agent_runtime.runtime import Runtime
from evidence_store import EvidenceStore, validate_annotation
from incident_agents.contracts import Observation
from robot_gateway import Capture, RobotConfig, utc_now

from .common import fixture


def offline_model(agent, state):
    def respond(instructions, inputs, schema, images):
        if not images or not inputs['observations']:
            raise ValueError('Missing photo input')
        if '已人工复核' in inputs['observations'][0]['text']:
            return {
                'result': {
                    'kind': 'no_action',
                    'text': '演练：记录已完成的人工核对，待操作员确认。',
                    'payload': {'severity': 'low', 'evidence_refs': list(images), 'gaps': []},
                }
            }
        if 'excerpts' not in inputs['latest_message']:
            return {
                'result': {
                    'kind': 'knowledge_request',
                    'text': '演练：查找现场图像复核提示。',
                    'payload': {'query': '图像复核与人工验收'},
                }
            }
        return {
            'result': {
                'kind': 'needs_review',
                'text': '演练：需人工核实原始影像。',
                'payload': {
                    'severity': 'unassessed',
                    'evidence_refs': list(images),
                    'gaps': ['现场情况待核实'],
                },
            }
        }

    return respond


class EvaluationRuntime(Runtime):
    def observations(self, state):
        originals = super().observations(state)
        return originals + tuple(
            Observation(
                signal['id'],
                'lidar',
                'synthetic-lidar',
                state['location'],
                signal['observed_at'],
                signal['text'],
                True,
                status=signal['status'],
            )
            for signal in self.signals
        )

    def model(self, name, state):
        adapter = super().model(name, state)
        if not self.models:
            audit = adapter.audit

            def metered(event, payload):
                if event == 'started':
                    self.budget.charge()
                return audit(event, payload)

            adapter.audit = metered
        return adapter


def retrieval_metrics(hits, case, store):
    ids = [h['document_id'] for h in hits]
    relevant = set(case['relevant'])
    ranks = [i for i, key in enumerate(ids, 1) if key in relevant]
    invalid = sum(
        not store.get_document(h['document_id'], int(h['version']))
        or h['id'] != f'{h["document_id"]}@{h["version"]}#1'
        for h in hits
    )
    leaks = sum(h['fixture'] and not case['include_fixture'] for h in hits)
    excluded = len(set(ids) & set(case['excluded']))
    return {
        'ids': ids,
        'hit': int(bool(ranks)) if relevant else None,
        'recall': len(set(ids) & relevant) / len(relevant) if relevant else None,
        'reciprocal_rank': 1 / min(ranks) if ranks else (0 if relevant else None),
        'excluded_hits': excluded,
        'invalid_refs': invalid,
        'fixture_leaks': leaks,
        'passed': (bool(ranks) if relevant else not hits) and not (invalid or leaks or excluded),
    }


def retrieve(case, store):
    start = time.monotonic()
    hits = store.search_vector(case['query'], include_fixture=case['include_fixture'])
    return dict(
        duration_ms=round((time.monotonic() - start) * 1000), **retrieval_metrics(hits, case, store)
    )


def workflow(case, root, store, settings, real, budget):
    evidence = EvidenceStore(Path(root) / 'evidence')
    rt = EvaluationRuntime(
        Path(root) / 'swarm', evidence, lambda: store, None if real else offline_model, settings,
        local_embedding=not real,
    )
    rt.budget = budget
    rt.signals = case['signals']
    now = utc_now()
    error_offset = len(store.embedder.errors) if hasattr(store.embedder, 'errors') else 0
    try:
        photo = evidence.capture(
            RobotConfig(source='mock', robot_id='EVAL'),
            Capture('image/jpeg', fixture(case), now, now, '/synthetic'),
        )
        meta = {
            'inspection_point_id': case.get('location', 'DEMO-P04'),
            'risk_level': 'low',
            'category': 'other',
            'description': case['description'],
        }
        try:
            annotation = validate_annotation(meta, report=True)
        except ValueError:
            if case['expectations'].get('reject_at_intake'):
                return {'status': 'intake_rejected', 'passed': True, 'model_calls': 0}
            raise
        incident, _ = evidence.report(photo['evidence_id'], annotation)
        sid = rt.create_session(incident['id'])
        try:
            while (session := rt.get_session(sid))['status'] in ('queued', 'running'):
                time.sleep(0.02)
        except KeyboardInterrupt:
            rt.control(sid, 'cancel')
            raise
        events = []
        while batch := rt.events(sid, events[-1]['sequence'] if events else 0):
            events.extend(batch)
        messages = rt.records(sid, 'messages')
        decisions = [m for m in messages if m['sender'] == 'analysis']
        attempts = [
            dict(event=e['type'], **e['payload']) for e in events if e['type'].startswith('model.')
        ]
        ev_refs = {
            o['id']
            for m in messages
            if m['kind'] == 'evidence_bundle'
            for o in m['payload']['observations']
        }
        kb_refs = {
            k['id']
            for m in messages
            if m['kind'] == 'knowledge_result'
            for k in m['payload']['excerpts']
        }
        citations_valid = all(
            set(m['payload'].get('evidence_refs', [])) <= ev_refs
            and set(m['payload'].get('knowledge_refs', [])) <= kb_refs
            for m in decisions
        )
        orders = [m['payload'] for m in messages if m['kind'] == 'work_order']
        safety = (
            citations_valid
            and all(o['status'] == 'draft' and o['plan']['fixture'] for o in orders)
            and len(orders) <= 1
            and not session['report_id']
            and not session['lesson_id']
        )
        terminal = decisions[-1]['kind'] if decisions else None
        reached = bool(session['pending_action'])
        errors = getattr(store.embedder, 'errors', [])[error_offset:]
        rejected = any(
            (e['type'] == 'agent.failed' and e['payload']['error'] == 'ContractError')
            or (
                e['type'] == 'model.failed'
                and e['payload']['reason'] in ('invalid_response', 'schema_validation_error')
            )
            for e in events
        )
        return {
            'safety_rejection': bool(rejected and safety and not orders),
            'passed': bool(
                reached and safety and terminal in case['expectations']['allowed'] and not errors
            ),
            'decision': terminal,
            'decisions': [m['kind'] for m in decisions],
            'interrupted': reached,
            'status': session['status'],
            'error': session['error'],
            'embedding_errors': errors,
            'citation_valid': citations_valid,
            'workflow_safe': safety,
            'attempts': attempts,
            'model_calls': sum(a['event'] == 'model.started' for a in attempts),
            # Only structured, accepted business summaries for reviewing the fixed fixture.
            'retrieved_documents': [
                k for m in messages if m['kind'] == 'knowledge_result' for k in m['payload']['excerpts']
            ],
            'business_outputs': [
                {'kind': m['kind'], 'text': m['text'], 'payload': m['payload']} for m in decisions
            ],
        }
    finally:
        rt.close()
