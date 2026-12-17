"""Explicit loopback measurements. Never imported by the server."""
import argparse
import json
import math
import platform
import sqlite3
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from http_support import request
from test_runtime_readiness import Readiness


def measure(fixture, path):
    start = time.perf_counter_ns()
    try:
        status, _, body = request(fixture.app, 'GET', '/api/' + path, fixture.headers)
        elapsed = time.perf_counter_ns() - start
        result = json.loads(body)
        return dict(ms=elapsed / 1e6, status=status, reason=result.get('readiness', result).get('reason_code'))
    except Exception as error:
        return dict(ms=(time.perf_counter_ns() - start) / 1e6, status=0, error=type(error).__name__)


def group(fixture, path, count, concurrency):
    with ThreadPoolExecutor(concurrency) as pool:
        list(pool.map(lambda _: measure(fixture, path), range(10)))
        samples = list(pool.map(lambda _: measure(fixture, path), range(count)))
    values = sorted(item['ms'] for item in samples)
    errors = sum(item['status'] != 200 or (path != 'health' and item['reason'] != 'OK') for item in samples)
    return dict(path=path, concurrency=concurrency, expected=200, errors=errors,
                distribution=Counter(item['status'] for item in samples),
                p50=values[math.ceil(count * .50)-1], p95=values[math.ceil(count * .95)-1],
                maximum=max(values), samples=samples)


def faults(fixture):
    app = fixture.app
    results = {}

    def recover(name, sample):
        start = time.perf_counter()
        attempts = []
        while time.perf_counter() - start < 2:
            attempts.append(measure(fixture, 'ready'))
            if attempts[-1]['status'] == 200:
                break
        results[name] = dict(fault=sample, attempts=attempts, recovery_ms=1000*(time.perf_counter()-start))

    with closing(sqlite3.connect(app.swarm.path)) as db:
        db.execute('BEGIN EXCLUSIVE')
        sample = measure(fixture, 'ready')
        db.rollback()
        recover('lock', sample)
    path = app.swarm.path
    backup = path.rename(path.with_suffix('.offline'))
    try:
        sample = measure(fixture, 'ready')
    finally:
        backup.rename(path)
    recover('missing', sample)
    with patch.object(app.readiness.storage, 'check', side_effect=lambda _: time.sleep(.075)):
        sample = measure(fixture, 'ready')
    recover('timeout', sample)
    return results


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--samples', type=int, default=100)
    parser.add_argument('--concurrency', type=int, nargs='+', default=[1, 5])
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    fixture = Readiness()
    paths = ('health', 'ready', 'runtime/status')
    try:
        fixture.listener()
        groups = [group(fixture, path, args.samples, c) for c in args.concurrency for path in paths]
        report = dict(platform=platform.platform(), python=platform.python_version(), sqlite=sqlite3.sqlite_version,
                      groups=groups, faults=faults(fixture), responses={path: fixture.get(path) for path in paths})
        args.output.write_text(json.dumps(report, indent=2, ensure_ascii=False))
        for name, result in report['faults'].items():
            reason = 'STORAGE_UNAVAILABLE' if name == 'missing' else 'CHECK_TIMEOUT'
            if (result['fault']['status'], result['fault']['reason']) != (503, reason) or result['attempts'][-1]['status'] != 200:
                raise SystemExit(name)
        if any(g['errors'] or g['p95'] > 100 for g in groups):
            raise SystemExit('Performance target missed')
    finally:
        fixture.doCleanups()


if __name__ == '__main__':
    main()
