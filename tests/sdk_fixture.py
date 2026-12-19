"""Private stdin control channel for the SDK's disposable token-mode fixture."""

from contextlib import ExitStack
import json
import sys
from unittest.mock import patch

from agent_runtime.runtime import Runtime


def long_history(runtime, incident):
    with patch.object(runtime, 'schedule'):
        sid = runtime.create_session(incident)
    with runtime.db(True) as db:
        for _ in range(255):
            runtime.emit(db, sid, 'graph.updated', {'node': 'synthetic'})
    runtime.schedule(sid)
    return sid


def controls(server, review, model):
    runtime = server.swarm
    with ExitStack() as lock, ExitStack() as photo:
        for raw in sys.stdin:
            request = json.loads(raw)
            command = request['command']
            result = {}
            if command == 'lock':
                db = lock.enter_context(runtime.db())
                db.execute('BEGIN EXCLUSIVE')
            elif command == 'unlock':
                lock.close()
            elif command == 'append':
                with runtime.db(True) as db:
                    runtime.emit(db, review, 'graph.updated', {'node': 'synthetic'})
            elif command == 'hide':
                record = runtime.evidence.get(request['id'])
                assert record['managed'] and record['source_type'] == 'mock_robot'
                original = runtime.evidence._path(record['file_path'])
                temporary = original.with_suffix('.held')
                original.rename(temporary)
                photo.callback(temporary.rename, original)
            elif command == 'restore':
                photo.close()
            elif command == 'restart':
                runtime.close()
                runtime = server.swarm = Runtime(runtime.path.parent, runtime.evidence, runtime.rag,
                                                 models=model, settings=runtime.settings, robot=server.robot)
                sid = request['id']
                assert runtime.get_session(sid)['status'] == 'completed'
                with runtime.db() as db:
                    result['actions'] = db.execute('SELECT count(*) FROM actions WHERE sid=?', (sid,)).fetchone()[0]
                    result['approvals'] = [
                        dict(sequence=str(seq), client_action_id=action_id, action=action)
                        for seq, action_id, action in db.execute(
                            """SELECT seq, json_extract(payload, '$.client_action_id'), json_extract(payload, '$.action')
                               FROM events WHERE sid=? AND type='approval.received' ORDER BY seq""", (sid,))
                    ]
                    for kind in ('approval.received', 'report.created', 'session.completed'):
                        result[kind] = db.execute('SELECT count(*) FROM events WHERE sid=? AND type=?',
                                                  (sid, kind)).fetchone()[0]
            else:
                raise ValueError('Unknown fixture control')
            print(json.dumps(result), flush=True)
