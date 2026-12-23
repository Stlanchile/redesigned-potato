"""T19. Opt-in loopback sample on freshly generated synthetic SQLite data only."""
import argparse
from contextlib import closing, contextmanager
import json
from pathlib import Path
import platform
import sqlite3
from statistics import median
from tempfile import TemporaryDirectory
from time import perf_counter
from unittest.mock import patch

from http_support import request
from roadwatch_app import assembly
from test_swarm_runtime import META, capture, runtime, wait
from work_orders_upgrade import MANUAL, listen


def seed(root, count, noise):
    """Repeat a real waiting_human v1 shape. No files, graphs or reports are cloned."""
    rt = runtime(root)
    try:
        rt.rag().seed()
        rt.rag().build_index()
        photo = capture(rt.evidence)
        event = rt.evidence.report(photo, META)[0]['id']
        sid = rt.create_session(event)
        wait(rt, sid, 'waiting_human')
        evidence, journal = rt.evidence.database, rt.path
    finally:
        rt.close()
    with closing(sqlite3.connect(evidence)) as ev, closing(sqlite3.connect(journal)) as db, ev, db:
        initial, pending = db.execute('SELECT initial,pending FROM sessions WHERE id=?', (sid,)).fetchone()
        body, = db.execute('SELECT body FROM orders WHERE sid=?', (sid,)).fetchone()
        created, = db.execute("SELECT payload FROM events WHERE type='session.created'").fetchone()
        at, = db.execute("SELECT at FROM events WHERE type='workorder.created'").fetchone()
        image = ev.execute('SELECT * FROM evidence WHERE evidence_id=?', (photo,)).fetchone()
        for n in range(1, count):
            key, identifier, ref = f'SWARM-{n:032x}', f'EVT-API-{n:012X}', f'EV-{n:032X}'

            def copy(value):
                return value.replace(sid, key).replace(event, identifier).replace(photo, ref)

            ev.execute('INSERT INTO evidence VALUES(' + ','.join('?'*len(image)) + ')',
                       (ref, *image[1:10], f'sample-{n}', *image[11:]))
            ev.execute('INSERT INTO evidence_events VALUES(?,?,?)', (identifier, ref, at))
            db.execute("INSERT INTO sessions(id,incident,initial,status,pending) VALUES(?,?,?,'waiting_human',?)",
                       (key, identifier, copy(initial), copy(pending)))
            db.execute('INSERT INTO orders VALUES(?,1,?)', (key, copy(body)))
            db.executemany('INSERT INTO events VALUES(?,?,?,?,?)', [
                (key, 1, at, 'session.created', copy(created)),
                *((key, i+2, at, 'graph.updated', '{}') for i in range(noise)),
                (key, noise+2, at, 'workorder.created', copy(body)),
                (key, noise+3, at, 'approval.required', copy(pending))])
        return db.execute('SELECT count(*) FROM events').fetchone()[0]


def measure(root, count, repeats):
    events = seed(root, count, 64)
    with listen(root) as (server, _):
        with server.dispatch_store.write() as db:
            at = server.dispatch_store.clock()
            for i in range(count):
                server.dispatch.manual.create(dict(MANUAL, action_id=f'manual-{i}'))(db, at)
        results = {}
        for path in ('work-orders', 'notifications'):
            plans = []

            @contextmanager
            def traced(path, deadline, original=assembly.reader):
                with original(path, deadline) as db:
                    sql = []
                    db.set_trace_callback(sql.append)
                    try:
                        yield db
                    finally:
                        db.set_trace_callback(None)
                        for statement in sql:
                            plans.append([row[3] for row in db.execute('EXPLAIN QUERY PLAN ' + statement)])

            def get(suffix=''):
                start = perf_counter()
                status, headers, body = request(server, 'GET', '/api/' + path + suffix,
                                                {'Origin': f'http://127.0.0.1:{server.server_port}'}, timeout=10)
                elapsed = round((perf_counter() - start) * 1000, 2)
                page = json.loads(body)
                assert status == 200 and not page['partial'] and page['total'] == 2*count, (status, page.get('sources'))
                assert page['pending_count'] == page.get('unread_count', 2*count) == 2*count
                assert len(page['items']) == 20 and headers['Cache-Control'] == 'no-store'
                return elapsed, len(body), page

            with patch.object(assembly, 'reader', traced):
                _, size, page = get()
                sql_count = len(plans)
                later, _, second = get('?cursor=' + page['next_cursor'])
                key = 'order_id' if path == 'work-orders' else 'notification_id'
                assert not ({i[key] for i in page['items']} & {i[key] for i in second['items']})
                assert sql_count == len(plans) and 1 <= sql_count <= 8
                if path == 'notifications':
                    assert any('dispatch_inbox_v1' in step for plan in plans for step in plan)
                    assert not any(step == 'SCAN events' for plan in plans for step in plan)
            samples = [get()[0] for _ in range(repeats)]
            results[path] = dict(queries=sql_count, bytes=size, http_ms=samples,
                                 median_ms=median(samples), second_page_ms=later, plans=plans)
        return dict(swarm=count, manual=count, journal_events=events, results=results)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--size', type=int, default=2000)
    parser.add_argument('--repeats', type=int, default=7)
    args = parser.parse_args()
    groups = []
    for count in (25, args.size):
        with TemporaryDirectory() as tmp:
            group = measure(Path(tmp), count, args.repeats)
            groups.append(group)
            for path, result in group['results'].items():
                assert result['queries'] == groups[0]['results'][path]['queries']
                print(2*count, path, 'SQL', result['queries'], 'median HTTP (ms)', result['median_ms'])
    args.output.write_text(json.dumps(dict(python=platform.python_version(), sqlite=sqlite3.sqlite_version,
                                           groups=groups), indent=2) + '\n')


if __name__ == '__main__':
    main()
