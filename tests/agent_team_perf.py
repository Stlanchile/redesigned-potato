"""Opt-in synthetic loopback benchmark. Run with PYTHONPATH=.:tests, never on a field journal."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import json
import math
from pathlib import Path
import platform
import sqlite3
import time
from unittest.mock import patch

from http_support import request
from roadwatch_app import transport
from test_agent_team import Journey


def sample(fixture, path):
    start = time.perf_counter_ns()
    try:
        status, headers, raw = request(fixture.app, 'GET', '/api/' + path, fixture.headers)
        ms = (time.perf_counter_ns() - start) / 1e6
        data = json.loads(raw)
        if headers['Cache-Control'] != 'no-store' or not data:
            raise ValueError
        return dict(ms=ms, status=status, bytes=len(raw))
    except Exception as exc:
        return dict(ms=(time.perf_counter_ns()-start)/1e6, status=0, error=type(exc).__name__, bytes=0)


def profile(fixture, path, output):
    reader = transport.reader
    queries = []

    @contextmanager
    def trace(*args):
        with reader(*args) as db:
            db.set_trace_callback(queries.append)
            yield db

    with patch.object(transport, 'reader', trace):
        fixture.api(path)
    print(path, 'business statements', len(queries), file=output)
    with fixture.rt.db() as db:
        for sql in queries:
            print(sql.strip(), file=output)
            for row in db.execute('EXPLAIN QUERY PLAN ' + sql):
                print(*row, file=output)
    return len(queries)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    groups = []
    report = dict(platform=platform.platform(), python=platform.python_version(),
                  sqlite=sqlite3.sqlite_version, groups=groups)
    fixture = Journey()
    output = (args.output / 'query-plans.txt').open('w')
    raw = {}

    def measure(dataset, paths):
        with fixture.rt.db() as db:
            sessions, events, local = db.execute("""
                SELECT (SELECT count(*) FROM sessions), count(*),sum(sid=?) FROM events""",
                (fixture.sid,)).fetchone()
        for path in paths:
            queries = profile(fixture, path, output)
            for workers in (1, 5):
                key = f'{dataset} {path} x{workers}'
                with ThreadPoolExecutor(workers) as pool:
                    warm = list(pool.map(lambda _: sample(fixture, path), range(10)))
                    results = list(pool.map(lambda _: sample(fixture, path), range(100)))
                raw[key] = dict(warmup=warm, samples=results)
                timings = sorted(r['ms'] for r in results)
                group = dict(dataset=dataset, path=path, concurrency=workers, queries=queries,
                             sessions=sessions, events=events, session_events=local, warmup=len(warm),
                             samples=len(results), errors=sum(r['status'] != 200 for r in results),
                             warmup_errors=sum(r['status'] != 200 for r in warm),
                             p50=timings[math.ceil(.50*len(timings))-1], p95=timings[math.ceil(.95*len(timings))-1],
                             maximum=max(timings), bytes=max(r['bytes'] for r in results))
                groups.append(group)
                print(key, group['p95'], group['errors'], flush=True)
                (args.output/'summary.json').write_text(json.dumps(report, indent=2))
                (args.output/'samples.json').write_text(json.dumps(raw, indent=2))

    try:
        fixture.setUp()
        fixture.create()
        fixture.stable('waiting_human')
        path = fixture.path_for()
        measure('ordinary', ['agents', 'agents/status', path+'/overview', path+'/timeline'])

        # Insert low-level noise before the actual graph runs, so the conflict is
        # beyond the first raw SSE page and pagination must find it.
        with patch.object(fixture.rt, 'schedule'):
            fixture.create(True)
        with fixture.rt.db(True) as db:
            for _ in range(250):
                fixture.rt.emit(db, fixture.sid, 'graph.updated', {'node':'sense'})
        fixture.rt.schedule(fixture.sid)
        assert fixture.stable('needs_review')['assessment']['finding'] == 'conflict'
        path = fixture.path_for()
        measure('long', [path+'/overview', path+'/timeline?after=1&limit=1'])
        with fixture.rt.db(True) as db:
            for _ in range(1000):
                fixture.rt.emit(db, fixture.sid, 'model.started', {'agent':'analysis'})
        assert fixture.timeline(1, 1)['has_more']
        measure('filtered', [path+'/overview', path+'/timeline?after=1&limit=1', path+'/timeline?after=320'])

        # Synthetic history for set-query scaling only. No scheduling or external jobs.
        with fixture.rt.db(True) as db:
            for i in range(1000):
                sid = f'SWARM-{i:032x}'
                status = 'running' if i < 4 else 'waiting_evidence' if i < 104 else 'completed'
                pending = json.dumps(dict(interrupt_id=f'{i:032x}', actions=['supply_photo','request_review']))
                db.execute('INSERT INTO sessions(id,incident,status,pending,node_start) VALUES(?,?,?,?,?)',
                           (sid, f'EVT-API-{i:012X}', status, pending if status=='waiting_evidence' else None,
                            time.time() if status=='running' else None))
                if status=='running':
                    fixture.rt.emit(db, sid, 'session.started', {})
                    fixture.rt.emit(db, sid, 'agent.started', {'agent':'analysis'})
        team = fixture.api('agents/status')
        assert team['human_pending_count']==102 and team['agents'][1]['running_sessions']==4
        measure('many', ['agents/status'])
        if any(group['errors'] or group['warmup_errors'] for group in groups):
            raise SystemExit('HTTP errors')
    finally:
        output.close()
        fixture.doCleanups()


if __name__ == '__main__':
    main()
