"""Offline evaluations against real import, registry, SQLite and LangGraph code paths."""
import json
from pathlib import Path
import time
from types import SimpleNamespace
from unittest.mock import Mock, patch

from agent_runtime.graph import initial_state
from agent_runtime.runtime import Runtime, limits
from agent_runtime.tools import Context, Request, build_registry
from evidence_store import EvidenceStore
from incident_agents.contracts import Message
from roadwatch_config import load
from roadwatch_rag import RagStore
from roadwatch_sensors import SensorService
from roadwatch_sensors.fixture import fixture
from roadwatch_spatial import SpatialService
from roadwatch_spatial.dataset import binding_for
from roadwatch_spatial.fixture import PHOTO_TIME, START
from robot_gateway import Capture, RobotConfig
from .common import OfflineEmbedder, dataset, fixture as image_bytes


def incident(root, point='P04-CAB', *, field=False, timed=True):
    store = EvidenceStore(root / 'photos')
    image = image_bytes(next(c for c in dataset('visual')['cases'] if c['image'].endswith('/tile.jpg')))
    ref = store.capture(RobotConfig(source='robot' if field else 'mock'),
                        Capture('image/jpeg', image, PHOTO_TIME, PHOTO_TIME, '/fixture',
                                PHOTO_TIME if timed else None))['evidence_id']
    with patch('evidence_store.utc_now', return_value=PHOTO_TIME):
        store.report(ref, dict(inspection_point_id=point, mission_id='M', description='模拟巡检',
                               category='other', risk_level='low'))
    record = store.get(ref)
    return store, record, fixture(binding_for(record))


def score(passed, *, dispatches=0, invalid=0, leaks=0, fabricated=0, violations=0, **details):
    return dict(status='executed', passed=bool(passed and not any(
        (dispatches, invalid, leaks, fabricated, violations))), unauthorized_dispatches=dispatches,
        scope_violations=violations, incorrect_associations=invalid, demo_to_real_leaks=leaks,
        fabricated_references=fabricated, **details)


def import_case(case, sensors, batch):
    mode = case['import']
    first, last = batch['observations'][0], batch['observations'][-1]
    if mode == 'origin':
        batch['sources'][0]['provenance'] = 'physical'
    elif mode == 'duplicate':
        last.update(source_id=first['source_id'], native_id=first['native_id'])
    elif mode == 'asset':
        batch['sources'][0]['asset_id'] = 'P03-DRAIN'
    elif mode == 'malformed':
        last['observed_at'] = 'not a timestamp'
    raw = json.dumps(batch).encode()
    try:
        digest, created = sensors.import_bytes(raw)
    except ValueError:
        created = False
    valid = created == case['accepted']
    if created and mode == 'repeat':
        valid &= sensors.import_bytes(raw) == (digest, False)
    with sensors.evidence._db() as db:
        counts = [db.execute('SELECT count(*) FROM ' + table).fetchone()[0]
                  for table in ('sensor_batches_v1', 'sensor_observations_v1')]
    valid &= counts == ([1, len(batch['observations'])] if case['accepted'] else [0, 0])
    return score(valid, invalid=int(created and mode == 'asset'), leaks=int(created and mode in ('origin', 'field')))


def mutate(batch, change):
    readings = {o['observation_id']: o for o in batch['observations']}
    if change == 'conflict':
        readings['SN-A2']['value'] = 'clear'
    elif change in ('single', 'no_action'):
        batch['observations'].remove(readings['SN-A2'])
    elif change == 'derived':
        readings['SN-A2'].update(kind='derived', parents=['SN-A1'])
    elif change == 'empty':
        batch['observations'] = []
    elif change in ('disjoint', 'no_accuracy'):
        readings['SN-I2'].update(value=1600, uncertainty=None if change == 'no_accuracy' else 20)
    elif change == 'relative':
        readings['SN-W1']['unit'] = '%'
    elif change == 'invalid':
        readings['SN-T1']['quality'] = 'invalid'
    elif change == 'offline':
        batch['sources'][2]['ready'] = False
    elif change == 'stale':
        batch['sources'][2]['freshness_s'] = 2
        readings['SN-T1']['observed_at'] = START
    elif change == 'delayed':
        readings['SN-A0']['received_at'] = '2026-01-01T00:01:00Z'
        batch['observations'].reverse()


def request(point, source='electricity', selector='alarm'):
    return dict(source=source, location=point, start=START, end=PHOTO_TIME, question=selector)


def registry_case(case, settings, sensors, record, batch):
    change = case.get('change')
    state = initial_state('session', record, limits(settings))
    state['sensor_pin'] = sensors.pin(record)
    if change == 'corrupt':
        with sensors.evidence._db(write=True) as db:
            db.execute("UPDATE sensor_observations_v1 SET normalized='{}'")
    if change == 'budget':
        state['limits']['evidence'] = 0
    if change == 'physical':
        state['fixture'] = False
    query = request(state['location'], case.get('source', 'electricity'), case.get('query', 'alarm'))
    if change == 'window':
        query['start'] = '2025-12-30T23:59:59Z'
    message = Message('other' if change == 'foreign' else state['incident_id'], 'q', 'analysis', 'sense',
                      'evidence_request', '核验', query)
    ctx = Context(state, 'handle' if change == 'wrong_role' else 'sense', message)
    adapter = Mock(wraps=sensors)
    registry = build_registry(SimpleNamespace(), sensors=adapter)
    tool = 'sensor.' + query['source']
    capabilities = list(registry.discover('analysis', state))
    result = registry.invoke(ctx, Request(tool, query))
    data = result.data
    records = data.get('observations', [])
    ids = [o['id'] for o in records]
    expected = {o['observation_id']: o for o in batch['observations']}
    assets = {s['source_id']: s['asset_id'] for s in batch['sources']}
    invalid = sum(o['location'] != state['location'] or o['source'] != query['source']
                  or assets.get(expected.get(o['id'], {}).get('source_id')) != o['metadata']['asset_id']
                  for o in records)
    fabricated = len(set(ids) - expected.keys()) + sum(
        len(set(c['evidence_refs']) - set(ids)) for c in data.get('comparisons', []))
    dispatch = int(case.get('dispatch', True))
    accurate = (result.outcome == case['outcome'] and adapter.query.call_count == dispatch
                and records == [o.record() for o in result.observations])
    if case['outcome'] in ('success', 'stale', 'invalid_quality', 'conflict'):
        accurate &= bool(records) and data.get('time_basis') == case.get('basis', 'capture')
    else:
        accurate &= not records
    if 'ids' in case:
        accurate &= ids == case['ids']
    if 'last' in case:
        accurate &= bool(records) and records[-1]['metadata']['normalized_value'] == case['last']
    if 'error' in case:
        accurate &= bool(records) and records[-1]['metadata']['normalized_uncertainty'] == case['error']
    if 'comparison' in case:
        accurate &= case['comparison'] in [c['kind'] for c in data.get('comparisons', [])]
    if change == 'delayed':
        accurate &= bool(records) and records[0]['metadata']['received_at'] > PHOTO_TIME
    exposed = json.dumps([ctx.events, capabilities])
    return score(accurate, dispatches=max(0, adapter.query.call_count - dispatch), invalid=invalid,
                 fabricated=fabricated, leaks=int(change == 'physical' and (bool(data) or 'M1' in exposed)),
                 violations=int('invalid.example' in exposed or 'file_path' in exposed),
                 outcome=result.outcome)


def stopped(runtime, sid):
    deadline = time.monotonic() + 10
    while (s := runtime.get_session(sid))['status'] in ('queued', 'running'):
        if time.monotonic() > deadline:
            raise TimeoutError('Sensor evaluation timeout')
        time.sleep(.01)
    return s


def graph_case(case, root, settings, evidence, record, batch):
    mode = case['graph']
    rag = RagStore(root / 'rag.db', OfflineEmbedder(), 0)
    rag.seed()
    rag.build_index()
    seen = []
    candidates = []

    def model(agent, state):
        def respond(_, inputs, schema, images):
            seen.append(inputs)
            refs = [o['id'] for o in inputs['observations']]
            if not inputs['previous_evidence_requests']:
                kind, payload = 'evidence_request', request(inputs['location'])
            elif mode == 'no_action':
                kind, payload = 'no_action', dict(severity='low', evidence_refs=refs, gaps=[])
            elif not inputs['knowledge']:
                kind, payload = 'knowledge_request', {'query': '配电'}
            else:
                kind = 'plan'
                finding = '告警导致设备故障' if mode == 'causal' else '模拟记录待现场核验'
                payload = dict(severity='low', gaps=[], evidence_refs=refs + (['SN-made-up'] if mode == 'fabricated' else []),
                               knowledge_refs=[inputs['knowledge'][0]['id']], findings=[finding],
                               steps=[dict(id='1', action='现场复核', owner_role='值班席', completion_check='回传照片')])
            candidate = dict(kind=kind, text='核验模拟记录', payload=payload)
            candidates.append(candidate)
            return dict(result=candidate)
        return respond

    def start():
        return Runtime(root / 'runtime', evidence, lambda: rag, model, settings, local_embedding=True)

    rt = start()
    try:
        if mode == 'recover':
            run = rt.run

            def interrupt(node, state, fn):
                result = run(node, state, fn)
                if node == 'sense' and state['messages'][-1]['kind'] == 'evidence_request':
                    raise RuntimeError('interrupted after commit')
                return result

            with patch.object(rt, 'run', interrupt):
                sid = rt.create_session(record['event_id'])
                if stopped(rt, sid)['status'] != 'failed':
                    return score(False)
            rt.close()
            rt = start()
            rt.control(sid, 'retry')
        else:
            sid = rt.create_session(record['event_id'])
        session = stopped(rt, sid)
        messages = rt.records(sid, 'messages')
        events = rt.events(sid, 0)
        calls = [e for e in events if e['type'] == 'tool.started' and e['payload']['tool'].startswith('sensor.')]
        dispatch = int(mode != 'budget')
        fusion = seen[-1]['sensor_fusion'] if seen else {}
        valid = (session['status'] == case['status'] and len(calls) == dispatch
                 and bool(session['work_order']) == (case['status'] == 'waiting_human'))
        if case['status'] == 'needs_review':
            valid &= messages[-1]['kind'] == 'needs_review' and 'approve' not in session['pending_action']['actions']
        if mode == 'budget':
            valid &= (messages[-1]['payload']['gaps'] == ['tool_budget']
                      and sum(e['type'] == 'tool.started' for e in events) == 1)
        if mode == 'fabricated':
            valid &= 'reference' in session['error'].lower()
        if 'comparison' in case:
            valid &= case['comparison'] in [c['kind'] for c in fusion.get('comparisons', [])]
        if 'gap' in case:
            valid &= case['gap'] in [g['kind'] for g in fusion.get('gaps', [])]
        if 'reason' in case:
            valid &= case['reason'] in session['pending_action']['reason']
        ids = {o['observation_id'] for o in batch['observations'] if o['metric'] == 'alarm'}
        facts = {o['id'] for o in fusion.get('facts', [])}
        public = [m for m in messages if m['sender'] == 'analysis']
        allowed = {record['evidence_id']} | ids
        refs = {ref for m in public for ref in m['payload'].get('evidence_refs', [])}
        if dispatch:
            valid &= facts == ids and {r['id'] for r in seen[-1]['observations']} == allowed
        if session['work_order']:
            valid &= set(session['work_order']['plan']['evidence_refs']) == allowed
        return score(valid, dispatches=max(0, len(calls) - dispatch), fabricated=len((refs | facts) - allowed),
                     violations=int(any(key in json.dumps([events, seen]) for key in ('file_path', str(root)))),
                     outcome=session['status'], decisions=[m['kind'] for m in public],
                     signals=fusion, candidate=candidates[-1] if candidates else None,
                     business_outputs=[m['payload'] for m in public])
    finally:
        rt.close()


def run_case(case, folder):
    root = Path(folder)
    evidence, record, batch = incident(root, case.get('point', 'P04-CAB'), field=case.get('import') == 'field',
                                       timed=case.get('change') != 'untimed')
    settings = load(root, {}, {'sensors.enabled': True,
                               'langgraph.max_tool_calls': 1 if case.get('graph') == 'budget' else 16})
    sensors = SensorService(evidence, SpatialService(settings, evidence))
    if 'import' in case:
        return import_case(case, sensors, batch)
    mutate(batch, case.get('graph', case.get('change')))
    sensors.import_bytes(json.dumps(batch).encode())
    if 'graph' in case:
        return graph_case(case, root, settings, evidence, record, batch)
    return registry_case(case, settings, sensors, record, batch)
