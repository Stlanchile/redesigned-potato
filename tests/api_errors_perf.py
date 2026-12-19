"""Compare synthetic 409/503 paths before and after a transport change."""
import argparse
import json
from pathlib import Path
import sqlite3
import threading
import time
from unittest.mock import patch

from http_support import request
from roadwatch_app.transport import Handler
from test_agent_team import Journey
from test_runtime_readiness import Readiness


def stats(values):
    ordered = sorted(values)
    return dict(p50=ordered[49], p95=ordered[94], maximum=max(ordered))


def main(folder):
    folder.mkdir(parents=True, exist_ok=True)
    groups = {}
    # One request at a time. Wait until its log is written before counting samples.
    connection = sqlite3.connect
    log_name = 'log_record' if hasattr(Handler, 'log_record') else 'log_request'
    log = getattr(Handler, log_name)

    def measure(fixture, name, path, status, body=None):
        sql, costs, samples = [], [], []
        done = threading.Event()

        def traced(*args, **kwargs):
            db = connection(*args, **kwargs)
            db.set_trace_callback(lambda _: sql.append(1))
            return db

        def timed(*args, **kwargs):
            start = time.perf_counter_ns()
            try:
                return log(*args, **kwargs)
            finally:
                costs.append((time.perf_counter_ns() - start) / 1e6)
                done.set()

        headers = {**fixture.headers, 'Content-Type': 'application/json'}
        method = 'POST' if body else 'GET'
        with patch.object(Handler, log_name, timed):
            # Keep SQL instrumentation out of the timed runs. Include transaction control.
            with patch.object(sqlite3, 'connect', traced):
                assert request(fixture.app, method, path, headers, body)[0] == status
                assert done.wait(2)
            for i in range(110):
                done.clear()
                before = len(costs)
                start = time.perf_counter_ns()
                try:
                    code, meta, raw = request(fixture.app, method, path, headers, body)
                    elapsed = (time.perf_counter_ns() - start) / 1e6
                    assert json.loads(raw)
                    assert done.wait(2) and len(costs) == before + 1
                    samples.append(dict(ms=elapsed, log_ms=costs[-1], status=code,
                                        error=meta.get('X-RoadWatch-Error-Code')))
                except OSError as exc:
                    samples.append(dict(ms=(time.perf_counter_ns() - start) / 1e6,
                                        log_ms=0, status=0, error=type(exc).__name__))
        (folder / (name + '.json')).write_text(json.dumps(samples, indent=2))
        rows = samples[10:]
        groups[name] = dict(expected=status, warmup=10, samples=100,
                            rejected=sum(s['status'] == status for s in rows),
                            network=sum(s['status'] == 0 for s in rows),
                            queries=len(sql), log_function=log_name,
                            log_ms=stats([s['log_ms'] for s in rows]),
                            **stats([s['ms'] for s in rows]))
        print(name, groups[name])
        assert all(s['status'] == status for s in samples)

    live, disabled = Journey(), Readiness()
    try:
        live.setUp()
        live.create()
        pending = dict(live.stable('waiting_human')['pending_action'])
        pending.pop('actions')
        path = '/api/' + live.path_for('/actions')
        body = dict(pending, action_id='perf-approve', action='approve', note='演练')
        live.api(path[5:], body, (202,))
        live.stable('waiting_human')
        measure(live, 'stale', path, 409, json.dumps(dict(body, action_id='perf-old')))
        measure(live, 'action-id', path, 409, json.dumps(dict(body, note='不同说明')))
        disabled.listener(False, **{'swarm.enabled': False})
        measure(disabled, 'disabled', '/api/ready', 503)
        with live.rt.db() as db:
            db.execute('BEGIN EXCLUSIVE')
            measure(live, 'read-lock', '/api/agents/status', 503)
    finally:
        disabled.doCleanups()
        live.doCleanups()
    (folder / 'summary.json').write_text(json.dumps(groups, indent=2) + '\n')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    main(args.output)
