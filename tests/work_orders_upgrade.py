"""T01/T20/T22/T24. Real V0.11.0 export, crash after registration, recovery and rollback on copies."""
from contextlib import closing, contextmanager
from functools import partial
from hashlib import sha256
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory
from unittest.mock import patch

BASE = '4bc25ed511ea7c30f812bb20d81bdc2ec0382904e6846aa2fd432d33c60605a4'
ROOT = Path(__file__).resolve().parents[1]


def action(session, name, refs=()):
    body = {k: v for k,v in session['pending_action'].items() if k != 'actions'}
    return dict(body, action_id=name+str(session['work_order_version']),action=name,note='升级演练',
                evidence_refs=list(refs))


def generate(directory):
    from test_swarm_runtime import META, capture, runtime, wait

    rt = runtime(directory)
    try:
        rt.rag().seed()
        rt.rag().build_index()
        sessions = []
        for actions in ((), ('approve','acknowledge'), ('approve','acknowledge','feedback','return_for_followup'),
                        ('approve','acknowledge','feedback','accept')):
            incident = rt.evidence.report(capture(rt.evidence), META)[0]['id']
            sid = rt.create_session(incident)
            state = wait(rt,sid,'waiting_human')
            for name in actions:
                refs = [capture(rt.evidence)] if name == 'feedback' else []
                rt.resume_session(sid, action(state,name,refs))
                state = wait(rt,sid,'completed' if name == 'accept' else 'waiting_human')
            sessions.append(state)
        (directory / 'original.json').write_text(json.dumps(sessions))
    finally:
        rt.close()


@contextmanager
def listen(directory, *, live=True, dashboard='external'):
    from agent_runtime.runtime import Runtime
    from http_support import json_request, running
    from roadwatch_config import load
    from roadwatch_rag import RagStore
    from robot_gateway import RobotConfig
    from server import RoadWatchServer
    from test_roadwatch_rag import FixtureEmbedder
    from test_swarm_runtime import model

    settings = load(directory, {}, {'security.mode':'local_trusted', 'server.dashboard_mode':dashboard,
        'swarm.enabled':live, 'storage.swarm_dir':'swarm', 'evidence.data_dir':'evidence', 'rag.db_path':'rag.db',
        'model.analysis_model':'fixture', 'model.summarize_model':'fixture', 'model.base_url':'http://127.0.0.1:1'})
    with patch('agent_runtime.runtime.Runtime', partial(Runtime, models=model)):
        server = RoadWatchServer(('127.0.0.1',0),RobotConfig(),settings=settings,
                                 rag_store=RagStore(directory/'rag.db',FixtureEmbedder()) if live else None)

    def call(path, body=None, status=200):
        code,result = json_request(server,'POST' if body is not None else 'GET','/api/'+path,body,
                                   Origin='http://127.0.0.1:' + str(server.server_port))
        assert code == status, (path,code,str(result)[:120])
        return result

    with running(server):
        yield server,call


def digest(path):
    h = sha256()
    with closing(sqlite3.connect(path.as_uri()+'?mode=ro',uri=True)) as db:
        for name, in db.execute("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name"):
            h.update(name.encode())
            for row in db.execute('SELECT * FROM "' + name + '" ORDER BY rowid'):
                h.update(repr(row).encode())
    return h.hexdigest()


def snapshot(directory):
    return {name:digest(directory/'swarm'/(name+'.sqlite3')) for name in ('operations','checkpoints')}


def old_read(directory):
    sessions = json.loads((directory/'original.json').read_text())
    with listen(directory,dashboard='bundled') as (_,call):
        for i,entry in enumerate(sessions):
            current = call('swarm/sessions/'+entry['session_id'])
            if i:
                assert current == entry
            else:
                assert current['work_order_version'] == 2 and current['work_order']['status']=='approved'
        call('work-orders',status=404)


MANUAL = dict(action_id='office-create',title='值班交接',requirements='核对记录',owner_role='值班席')


def crash(directory):
    entry = json.loads((directory/'original.json').read_text())[0]
    with listen(directory) as (server,call):
        with patch.object(server.swarm,'schedule'):
            oid = entry['work_order']['order_id']
            reply = call('work-orders/'+oid+'/actions',action(entry,'approve'),202)
            assert reply['status']=='queued'
            assert call('work-orders/'+oid)['version']==1
            assert call('work-orders',MANUAL,201)['version']==1
            # A transaction not committed when the process dies must not be visible on restart.
            with server.dispatch_store.write() as db:
                db.execute("INSERT INTO dispatch_reads_v1 VALUES ('uncommitted','now','test')")
                os._exit(73)


def child(root, mode, directory, expected=0):
    env = dict(PATH=os.environ['PATH'],HOME=str(directory.parent),
               PYTHONPATH=os.pathsep.join([str(root),str(root/'tests')]))
    script = root/'tests/work_orders_upgrade.py'
    result = subprocess.run([sys.executable,'-B',script,mode,directory],cwd=root,env=env,timeout=45)
    assert result.returncode==expected, (mode,result.returncode)


def main():
    import fcntl
    from roadwatch_work_orders.store import Store
    from test_swarm_runtime import runtime, wait
    with TemporaryDirectory() as temp:
        folder = Path(temp)
        old, directory = folder/'base',folder/'private'
        old.mkdir()
        directory.mkdir()
        archive=folder/'base.tar'
        subprocess.run(['git','archive',BASE,'-o',archive],cwd=ROOT,check=True)
        subprocess.run(['tar','-xf',archive],cwd=old,check=True)
        shutil.copyfile(__file__,old/'tests/work_orders_upgrade.py')
        child(old,'generate',directory)
        original = json.loads((directory/'original.json').read_text())
        expected = [s['work_order_version'] for s in original]
        assert expected == [1,3,5,5]
        baseline = snapshot(directory)
        store = directory/'evidence/dispatch.sqlite3'
        assert not store.exists()
        # A rejected candidate cannot establish a cutoff for a future successful upgrade.
        with (directory/'swarm/runtime.lock').open('a') as owner:
            fcntl.flock(owner,fcntl.LOCK_EX)
            try:
                with listen(directory):
                    raise AssertionError('second Live owner')
            except BlockingIOError:
                pass
        assert not store.exists()
        # A locked offline source recovers passively. GET does not create any tables.
        with closing(sqlite3.connect(directory/'swarm/operations.sqlite3')) as locked:
            locked.execute('BEGIN EXCLUSIVE')
            with listen(directory,live=False) as (_,call):
                blocked = call('notifications')
                assert blocked['partial'] and blocked['sources']['swarm']=='STORAGE_BUSY'
                locked.rollback()
                assert call('notifications')['unread_count']==3
                assert not store.exists()
        # In a separate copy an old writer commits between the consistent snapshot and its save.
        race = folder/'concurrent'
        shutil.copytree(directory,race)
        remember = Store.remember
        def progress(instance, boundary):
            with closing(runtime(race)) as rt:
                rt.resume_session(original[0]['session_id'],action(original[0],'approve'))
                wait(rt,original[0]['session_id'],'waiting_human')
            remember(instance,boundary)
        with patch.object(Store,'remember',progress), listen(race,live=False) as (_,call):
            fresh = call('notifications')
            assert fresh['total']==15 and fresh['unread_count']==4
        with listen(race,live=False) as (_,call):
            assert call('notifications')==fresh
        for live in (False,True,True):
            with listen(directory,live=live) as (server,call):
                assert bool(server.swarm)==live
                listing = call('work-orders')
                assert listing['total']==4 and not listing['partial']
                assert listing['pending_count']==(3 if live else 0)
                for s in original:
                    oid = s['work_order']['order_id']
                    item = call('work-orders/'+oid)
                    assert item['version']==s['work_order_version'] and item['receipts']==s['work_order']['receipts']
                    if not live:
                        assert not item['allowed_actions'] and item['unavailable_reason']=='LIVE_DISABLED'
                    else:
                        assert call('swarm/sessions/'+s['session_id'])==s
                inbox = call('notifications')
                assert inbox['total']==sum(expected) and inbox['unread_count']==3
                if not live:
                    call('work-orders/'+original[0]['work_order']['order_id']+'/actions',
                         action(original[0],'approve'),503)
            assert snapshot(directory)==baseline
        with listen(directory,live=False) as (_,call):
            unread = call('notifications?unread=true')['items']
            mark = dict(action_id='remember',notification_ids=[unread[-1]['notification_id']])
            call('notifications/read',mark)
        child(ROOT,'crash',directory,73)
        with listen(directory) as (server,call):
            sid = original[0]['session_id']
            current = wait(server.swarm,sid,'waiting_human')
            assert current['work_order_version']==2
            assert current['pending_action']['actions']==['acknowledge','request_review']
            for old_session in original[1:]:
                assert call('swarm/sessions/'+old_session['session_id']) == old_session
            assert call('swarm/sessions/'+sid+'/actions', action(original[0],'approve'),202)==current
            before = call('notifications')
            assert before['total']==16 and before['unread_count']==4 and before['pending_count']==4
            assert call('notifications/'+mark['notification_ids'][0])['unread'] is False
            receipt = call('work-orders',MANUAL,201)
            assert call('dispatch/receipts/lookup',dict(scope='create_order',action_id='office-create')) == receipt
            assert call('work-orders')['total']==5
            assert len([r for r in server.swarm.events(sid,0) if r['type']=='approval.received'])==1
        with closing(sqlite3.connect(store)) as db:
            assert not db.execute("SELECT 1 FROM dispatch_reads_v1 WHERE id='uncommitted'").fetchone()
        after = snapshot(directory)
        dispatch = digest(store)
        rollback = folder/'fallback'
        shutil.copytree(directory,rollback)
        child(old,'old_read',rollback)
        assert digest(rollback/'evidence/dispatch.sqlite3') == dispatch and snapshot(rollback)==after
        with listen(rollback,dashboard='bundled') as (_,call):
            assert call('work-orders',MANUAL,201)==receipt
            assert call('notifications')==before
        print(json.dumps(dict(base=BASE, versions=expected, upgrade=baseline, unchanged=True, initialUnread=3,
                              afterCrash=after, recovered=2, registrations=1, notifications=16, unread=4,
                              pending=4, preservedDispatch=dispatch, rollback=True, rejectedOwnerNoCutoff=True,
                              passiveLockedRecovery=True, concurrentUnread=fresh['unread_count']),indent=2))


if __name__ == '__main__':
    if len(sys.argv)==1:
        main()
    else:
        {'generate':generate,'old_read':old_read,'crash':crash}[sys.argv[1]](Path(sys.argv[2]))
