"""Run separately in a full Git checkout. All legacy snapshots use temporary stores."""
from io import BytesIO
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile

from test_swarm_runtime import capture, runtime, wait

ROOT = Path(__file__).resolve().parents[1]
START = """
import json, sys
from test_swarm_runtime import runtime, capture, wait, META
rt = runtime(sys.argv[1])
try:
    rt.rag().seed()
    rt.rag().build_index()
    event, _ = rt.evidence.report(capture(rt.evidence), META)
    sid = rt.create_session(event['id'])
    pending = wait(rt, sid, 'waiting_human')['pending_action']
    print(json.dumps([sid, pending, rt.events(sid, 0)]))
finally:
    rt.close()
"""


def check_field_citation(source, data):
    """Resume an actual pre-governance field order after re-authorizing its revision."""
    from agent_runtime.runtime import Runtime
    from evidence_store import EvidenceStore
    from roadwatch_config import load
    from roadwatch_evaluation.knowledge import ENDPOINT, permit
    from roadwatch_evaluation.knowledge_workflow import action
    from roadwatch_rag import RagStore
    from test_swarm_runtime import model

    script = """
import sys
from test_swarm_runtime import runtime, wait, META, JPEG, RobotConfig, Capture, utc_now
rt = runtime(sys.argv[1])
try:
    rt.rag().import_reviewed(dict(document_id='ENG-LEGACY', version=1, category='guide',
        title='配电检查', body='配电红灯复核', source='example'), 'synthetic')
    rt.rag().build_index()
    now = utc_now()
    ref = rt.evidence.capture(RobotConfig(source='robot'), Capture('image/jpeg', JPEG, now, now, '/synthetic'))
    event, _ = rt.evidence.report(ref['evidence_id'], dict(META, inspection_point_id='P04-CAB', mission_id='M'))
    sid = rt.create_session(event['id'])
    assert wait(rt, sid, 'waiting_human')['work_order']['plan']['knowledge_refs'] == ['ENG-LEGACY@1#1']
    print(sid)
finally:
    rt.close()
"""
    sid = subprocess.check_output(
        [sys.executable, '-B', '-c', script, str(data)], cwd=source,
        env={'PYTHONPATH': str(source) + ':' + str(source / 'tests')},
    ).decode().strip()
    key = 'ENG-LEGACY@1'
    rag = RagStore(data / 'rag.db', trusted={'model': ENDPOINT})
    for step in ('submit', 'approve'):
        rag.transition(key, step, 'operator', 'synthetic')
    rag.transition(key, 'verify', 'admin', 'synthetic',
                   attestation=dict(scope={'all': True}, authority='test'))
    rag.transition(key, 'release', 'admin', 'synthetic')
    permit(rag, key)
    settings = load(data, {}, {'model.base_url': ENDPOINT, 'model.trusted_base_url': ENDPOINT})
    sent = []

    def inspect_model(name, state):
        def respond(instructions, inputs, schema, images):
            sent.append(inputs)
            return model(name, state)(instructions, inputs, schema, images)
        return respond

    rt = Runtime(data / 'swarm', EvidenceStore(data / 'evidence'), lambda: rag,
                 inspect_model, settings, local_embedding=True)
    try:
        for step in ('approve', 'acknowledge', 'feedback', 'accept'):
            result = action(rt, sid, step)
        assert result['status'] == 'completed'
        assert sent[-1]['knowledge'] == [dict(id=key + '#1', fixture=False)]
        assert '配电红灯复核' not in str(sent)
        assert rt.records(sid, 'report')['citations'] == [rag.resolve(key + '#1')]
        print('3dd1524 restored a reauthorized field citation without sending the legacy document')
    finally:
        rt.close()


def check_baseline(source, folder):
    """Compare the portable benchmark with the actual archived vector-only reader."""
    from roadwatch_evaluation.common import dataset
    from roadwatch_evaluation.knowledge import Benchmark

    data = dataset('knowledge')
    bench = Benchmark(folder, data)
    documents = {
        key: {field: doc[field] for field in ('document_id', 'version', 'category', 'title', 'body', 'source')}
        for key, doc in bench.sources.items() if key in bench.approved
    }
    cases = [case for case in data['cases'] if 'query' in case]
    queries = [(case['query'], sorted(bench.applicable(case['context']))) for case in cases]
    texts = [doc['title'] + '\n' + doc['body'] for doc in documents.values()] + [q for q, _ in queries]
    vectors = dict(zip(texts, bench.store.embedder.embed(texts)))
    script = """
import json, sys
from pathlib import Path
from roadwatch_rag import RagStore

documents, queries, vectors = json.load(sys.stdin)
class FrozenInputs:
    profile = 'term-hash-v1'
    def embed(self, texts):
        return [vectors[t] for t in texts]

results, stores = [], {}
for query, keys in queries:
    if tuple(keys) not in stores:
        store = RagStore(Path(sys.argv[1]) / f'baseline-{len(stores)}.db', FrozenInputs())
        for key in keys:
            store.import_reviewed(documents[key], 'synthetic')
        store.build_index()
        stores[tuple(keys)] = store
    results.append([r['id'] for r in stores[tuple(keys)].search(query, include_fixture=False)])
print(json.dumps(results))
"""
    actual = json.loads(subprocess.check_output(
        [sys.executable, '-c', script, str(folder)], cwd=source, env={'PYTHONPATH': str(source)},
        input=json.dumps([documents, queries, vectors]).encode(),
    ))
    expected = [bench.run(case, folder)['rankings']['baseline']['ids'] for case in cases]
    assert actual == expected
    print('3dd1524 archived vector rankings matched', len(cases), 'knowledge queries')


def archived(source, script, *args):
    return json.loads(subprocess.check_output(
        [sys.executable, '-B', '-c', script, *map(str, args)], cwd=source,
        env={'PYTHONPATH': str(source) + ':' + str(source / 'tests')},
    ))


def check_pinned_retrieval(source, root):
    """Resume an interrupted V0.9.1 query with its original spatial and sensor records."""
    from agent_runtime.runtime import Runtime
    from evidence_store import EvidenceStore
    from roadwatch_config import load
    from roadwatch_rag import RagStore
    from test_sensor_runtime import SensorRuntime

    script = """
import json, sys
from pathlib import Path
from test_sensor_runtime import SensorRuntime, incident, OfflineEmbedder, RagStore, binding_for
from roadwatch_spatial.fixture import fixture
case = SensorRuntime()
case.root = root = Path(sys.argv[1])
case.evidence, record, case.raw = incident(root)
case.event = record['event_id']
case.rag = RagStore(root / 'knowledge.db', OfflineEmbedder(), 0)
case.rag.seed()
case.rag.build_index()
case.questions, case.seen, case.rt = ['alarm'], [], None
path = root / 'recording.json'
path.write_text(json.dumps(fixture(binding_for(record))))
from agent_runtime.runtime import Runtime
run = Runtime.run
def interrupt(self, name, state, fn):
    if name == 'rag':
        raise RuntimeError('interrupted before local search')
    return run(self, name, state, fn)
Runtime.run = interrupt
try:
    assert case.start(**{'spatial.dataset_path': str(path)})['status'] == 'failed'
    state = case.rt.graph.get_state({'configurable': {'thread_id': case.sid}}).values
    print(json.dumps([case.sid, record['sha256'], state['spatial_pin'], state['sensor_pin'],
                      case.rt.events(case.sid, 0)]))
finally:
    case.close()
"""
    sid, sha, spatial, sensor, events = archived(source, script, root)
    settings = load(root, {}, {'sensors.enabled': True, 'spatial.dataset_path': str(root / 'recording.json')})
    case = SensorRuntime()
    case.questions, case.seen = ['alarm'], []
    store = RagStore(root / 'knowledge.db')
    rt = Runtime(root / 'runtime', EvidenceStore(root / 'photos'), lambda: store, case.model, settings)
    try:
        assert rt.events(sid, 0) == events
        cfg = {'configurable': {'thread_id': sid}}
        assert rt.graph.get_state(cfg).next == ('rag',)
        rt.control(sid, 'retry')
        assert 'approve' in wait(rt, sid, 'waiting_human')['pending_action']['actions']
        state = rt.graph.get_state(cfg).values
        assert state['spatial_pin'] == spatial and state['sensor_pin'] == sensor
        assert rt.spatial.resolve(state)[1] and rt.sensors.resolve(state)
        assert rt.evidence.get(state['evidence_id'])['sha256'] == sha
        assert rt.events(sid, 0)[:len(events)] == events
        print('3dd1524 resumed local retrieval with both pins and verified original photograph')
    finally:
        rt.close()


def check_interrupted_lesson(source, root, oversized):
    script = """
import json, sys
from test_swarm_runtime import runtime, model, capture, META, wait
from test_swarm_recovery import Recovery
def scripted(name, state):
    def answer(*args):
        result = model(name, state)(*args)
        if name == 'summarize' and sys.argv[2] == 'True':
            result['lesson']['title'] = '字' * 201
        return result
    return answer
case = Recovery()
rt = case.rt = runtime(sys.argv[1], scripted)
try:
    rag = rt.rag()
    rag.seed()
    rag.build_index()
    save = rag.submit_lesson
    def interrupt(candidate):
        key = save(candidate)
        raise RuntimeError('lost receipt')
    rag.submit_lesson = interrupt
    event, _ = rt.evidence.report(capture(rt.evidence), META)
    sid = rt.create_session(event['id'])
    for action in ('approve', 'acknowledge', 'feedback', 'accept'):
        wait(rt, sid, 'waiting_human')
        case.action(sid, action, [capture(rt.evidence)] if action == 'feedback' else [])
    wait(rt, sid, 'failed')
    print(json.dumps([sid, rt.records(sid, 'report'), rt.events(sid, 0)]))
finally:
    rt.close()
"""
    sid, report, events = archived(source, script, root, oversized)
    rt = runtime(root)
    try:
        assert rt.events(sid, 0) == events
        rt.control(sid, 'retry')
        if oversized:
            pending = wait(rt, sid, 'needs_review')['pending_action']
            assert pending['actions'] == ['record_review']
            rt.resume_session(sid, dict(interrupt_id=pending['interrupt_id'], action='record_review',
                                        action_id='review', note='保留原始记录并转人工复核'))
        result = wait(rt, sid, 'completed')
        assert rt.records(sid, 'report') == report
        assert len(rt.rag().pending_lessons()[0]) == int(not oversized)
        assert bool(result['lesson_id']) != oversized
        assert sum(e['type'] == 'tool.started' and e['payload']['tool'] == 'lesson.submit'
                   for e in rt.events(sid, 0)) == 1
        print('2b655d8 preserved the report and', 'recorded human review' if oversized else 'restored the receipt')
    finally:
        rt.close()


def check_mission_session(source, root):
    """Resume a real V0.9.3 mission-bound checkpoint and preserve its evidence association."""
    from roadwatch_evaluation.missions import KEY, Scenario
    from test_missions import history_model
    from test_swarm_runtime import JPEG, utc_now

    script = """
import json, sys
from roadwatch_evaluation.missions import Scenario
from test_missions import history_model
from test_swarm_runtime import JPEG, runtime, wait
scenario = Scenario(sys.argv[1], JPEG)
scenario.start()
incident = scenario.abnormal()
rt = runtime(scenario.root, history_model)
try:
    rt.rag().seed()
    rt.rag().build_index()
    sid = rt.create_session(incident['event_id'])
    session = wait(rt, sid, 'waiting_human')
    original = rt.evidence.get(incident['evidence_id'])
    print(json.dumps([sid, scenario.mid, scenario.revision, incident, original['sha256'],
                      session, rt.events(sid, 0)]))
finally:
    rt.close()
"""
    sid, mid, revision, incident, original_sha, session, events = archived(source, script, root)
    scenario = Scenario(root, JPEG)
    scenario.mid, scenario.revision, scenario.count = mid, revision, revision
    rt = runtime(root, history_model)
    try:
        assert session['mission_binding']['mission_id'] == mid
        assert rt.get_session(sid) == session
        assert rt.events(sid, 0) == events
        assert rt.create_session(incident['event_id']) == sid
        original = rt.evidence.get(incident['evidence_id'])
        assert original['sha256'] == original_sha
        assert rt.evidence._read_original(original) == JPEG
        for action in ('approve', 'acknowledge', 'feedback', 'accept'):
            pending = wait(rt, sid, 'waiting_human')['pending_action']
            refs = []
            if action == 'feedback':
                scenario.now = utc_now()
                photo = scenario.send('captures', target_id=KEY, event_id=incident['event_id'])
                refs.append(photo['evidence_id'])
            body = {k: pending[k] for k in ('expected_version', 'work_order_id', 'interrupt_id')}
            body.update(action_id=action, action=action, note='历史任务恢复', evidence_refs=refs)
            rt.resume_session(sid, body)
            rt.resume_session(sid, body)
        assert wait(rt, sid, 'completed')['work_order']['status'] == 'resolved'
        assert rt.events(sid, 0)[:len(events)] == events
        assert sum(event['type'] == 'report.created' for event in rt.events(sid, 0)) == 1
        current = scenario.service.read(mid)['incidents']
        assert len(current) == 1 and current[0]['report']['report_id'] == 'RPT-' + sid
        assert current[0]['order']['accepted']
        print('V0.9.3 preserved mission binding, original photo, events and single report')
    finally:
        rt.close()


def check(version, commit):
    with tempfile.TemporaryDirectory() as tmp:
        source, data = Path(tmp)/'source', Path(tmp)/'stores'
        source.mkdir()
        data.mkdir()
        snapshot = subprocess.check_output([
            'git', 'archive', commit, 'agent_runtime', 'incident_agents', 'roadwatch_config',
            'roadwatch_rag', 'tests', 'assets/demo-evidence', 'config', 'robot_gateway.py',
            'evidence_store.py', 'evidence_schema.sql', 'server.py',
            *(['roadwatch_evaluation'] if version == 'V0.9.1' or version == 'V0.9.3' else []),
            *(['roadwatch_missions'] if version == 'V0.9.3' else []),
            *(['roadwatch_spatial'] if version >= 'V0.9.0' else []),
            *(['roadwatch_sensors'] if version >= 'V0.9.1' else []),
        ], cwd=ROOT)
        with tarfile.open(fileobj=BytesIO(snapshot)) as archive:
            archive.extractall(source, filter='data')
        if version == 'V0.9.3':
            check_mission_session(source, data)
            return
        if version == 'V0.9.1':
            check_pinned_retrieval(source, Path(tmp) / 'pinned')
            check_baseline(source, Path(tmp))
            check_field_citation(source, Path(tmp) / 'field')
        if version == 'V0.9.2':
            for oversized in (False, True):
                check_interrupted_lesson(source, Path(tmp) / str(oversized), oversized)
        sid, prior, events = json.loads(subprocess.check_output(
            [sys.executable, '-c', START, str(data)], cwd=source,
            env={'PYTHONPATH': str(source) + ':' + str(source / 'tests')},
        ))
        rt = runtime(data, overrides={'sensors.enabled': True})
        try:
            session = rt.get_session(sid)
            assert session['pending_action'] == prior
            assert rt.events(sid, 0) == events
            assert rt.create_session(session['incident_id']) == sid
            with rt.db() as db:
                initial = json.loads(rt.row(db, sid)['initial'])
                assert initial.get('knowledge_policy') == (2 if version >= 'V0.9.2' else None)
                assert 'mission_binding' not in initial
                assert 'spatial_pin' not in initial and rt.spatial.snapshot(initial) is None
                assert 'sensor_pin' not in initial and rt.sensors.resolve(initial) is None
            for action in ('approve', 'acknowledge', 'feedback', 'accept'):
                pending = wait(rt, sid, 'waiting_human')['pending_action']
                assert action in pending['actions']
                body = {k: pending[k] for k in ('expected_version', 'work_order_id', 'interrupt_id')}
                body.update(action_id=action, action=action, note='历史检查点恢复',
                            evidence_refs=[capture(rt.evidence)] if action == 'feedback' else [])
                rt.resume_session(sid, body)
                rt.resume_session(sid, body)
            assert wait(rt, sid, 'completed')['work_order']['status'] == 'resolved'
            kinds = [e['type'] for e in rt.events(sid, 0)]
            assert kinds.count('lesson.pending_review') == kinds.count('report.created') == 1
            assert 'sensor_pin' not in rt.graph.get_state({'configurable': {'thread_id': sid}}).values
            with rt.evidence._db() as db:
                assert db.execute('SELECT COUNT(*) FROM evidence_spatial_v1').fetchone()[0] == 0
                assert db.execute('SELECT COUNT(*) FROM sensor_batches_v1').fetchone()[0] == 0
            print(version, commit, 'preserved', len(events), 'events, resumed all gates, no backfill')
        finally:
            rt.close()


if __name__ == '__main__':
    sys.path.insert(0, str(ROOT))
    from scripts.verification import RECOVERY
    for version, commit in RECOVERY.items():
        check(version, commit)
        if folder := os.environ.get('RW_CHECK_DIR'):
            with (Path(folder) / 'recovery').open('a') as completed:
                print(commit, file=completed)
