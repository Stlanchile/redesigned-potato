"""Run separately in a full Git checkout. All legacy snapshots use temporary stores."""
from io import BytesIO
import json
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


def check(version, commit):
    with tempfile.TemporaryDirectory() as tmp:
        source, data = Path(tmp)/'source', Path(tmp)/'stores'
        source.mkdir()
        data.mkdir()
        snapshot = subprocess.check_output([
            'git', 'archive', commit, 'agent_runtime', 'incident_agents', 'roadwatch_config',
            'roadwatch_rag', 'tests', 'assets/demo-evidence', 'config', 'robot_gateway.py',
            'evidence_store.py', 'evidence_schema.sql', 'server.py',
            *(['roadwatch_spatial'] if version >= 'V0.9.0' else []),
            *(['roadwatch_sensors'] if version >= 'V0.9.1' else []),
        ], cwd=ROOT)
        with tarfile.open(fileobj=BytesIO(snapshot)) as archive:
            archive.extractall(source, filter='data')
        if commit == '3dd1524':
            check_baseline(source, Path(tmp))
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
    check('V0.8.3', 'ff11901')
    check('V0.8.4', '4038227')
    check('V0.9.0', '15e1223')
    check('V0.9.1', '3dd1524')
    check('V0.9.2', '2b655d8')
