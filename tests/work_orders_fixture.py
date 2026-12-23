"""Two private, genuinely independent P04-SENSOR exercises. No HTTP test controls."""
import argparse
import json
import os
from pathlib import Path
import signal
import sqlite3
from tempfile import TemporaryDirectory
from threading import Event
from unittest.mock import patch

from closed_loop_fixture import Scenes
from roadwatch_missions.service import Missions
from test_incident_closed_loop import Joint


def ordinary(case):
    """The assessment cites the later supplied photo before the event original."""
    from test_incident_agents import model_output, request
    from test_swarm_runtime import META, wait

    def capture(stage):
        case.robot.image = case.images[stage]
        photo = case.rt.evidence.capture(case.app.robot.config, case.app.robot.capture())
        case.rt.evidence.annotate(photo['evidence_id'], META)
        return photo['evidence_id']

    original = capture(0)
    incident = case.rt.evidence.report(original, META)[0]['id']

    def model(agent, state):
        def answer(_, inputs, schema, images):
            if not inputs['previous_evidence_requests']:
                return model_output('evidence_request', dict(request('photo', '补拍'), location=inputs['location']))
            if not inputs['knowledge']:
                return model_output('knowledge_request', {'query':'配电'})
            return model_output('plan', dict(severity='low', findings=['核对现场'], evidence_refs=[supplied],
                knowledge_refs=[inputs['knowledge'][0]['id']], gaps=[],
                steps=[dict(id='verify',action='复查',owner_role='值班席',completion_check='回传新照片')]))
        return answer

    with patch.object(case.rt,'models',model):
        sid = case.api('swarm/sessions',dict(incident_id=incident))['session_id']
        for action in ('supply_photo','approve','acknowledge'):
            session = wait(case.rt,sid,'waiting_evidence' if action=='supply_photo' else 'waiting_human')
            command = {k:v for k,v in session['pending_action'].items()
                       if k in ('interrupt_id','work_order_id','expected_version')}
            if action == 'supply_photo':
                supplied = capture(1)
                command['evidence_refs'] = [supplied]
            case.api('swarm/sessions/'+sid+'/actions',
                     dict(command,action_id='ordinary-'+action,action=action,note='核对'), (202,))
        wait(case.rt,sid,'waiting_human')
    case.robot.image = case.images[2]
    return dict(order='WO-'+incident, sid=sid, original=original, supplied=supplied)


def run(folder, demo=False):
    case = Joint()
    scenes = Scenes(case)
    original = Missions.mutate
    rows = []
    scenario = 1

    def mutate(service, resource, mid, data):
        if resource == 'captures':
            return scenes.capture(original, service, mid, data)
        receipt = original(service, resource, mid, data)
        if resource == 'create':
            scenes.scenarios[receipt['mission_id']] = scenario
        return receipt

    def totals():
        with sqlite3.connect(case.app.devices.path) as db:
            return [db.execute('SELECT count(*) FROM commands').fetchone()[0],
                    case.app.devices.adapter.execute.call_count]

    stop = Event()
    signal.signal(signal.SIGTERM, lambda *_: stop.set())
    signal.signal(signal.SIGINT, lambda *_: stop.set())
    try:
        case.setUp(port=8895 if demo else 0, dashboard_mode='external')
        baseline = totals()
        with patch.object(Missions, 'mutate', mutate):
            for scenario in (1, 2):
                case.report()
                case.start(False)
                with case.rt.db() as db:
                    state = json.loads(case.rt.row(db, case.sid)['initial'])
                rows.append(dict(mid=case.mid, incident=case.event, sid=case.sid, order='WO-' + case.event,
                                 evidence=state['evidence_id'], observation=state['mission_binding']['observation_id'],
                                 batch=case.rt.sensors.resolve(state).digest))
            (folder / 'incidents.json').write_text(json.dumps(rows))
            if not demo:
                (folder / 'ordinary.json').write_text(json.dumps(ordinary(case)))
            print(f'http://127.0.0.1:{case.app.server_port}', flush=True)
            if demo:
                for row in rows:
                    print('工单', row['order'], '会话', row['sid'], flush=True)
                print('仅限本机演练。Ctrl+C 停止并清理临时数据。',flush=True)
            stop.wait()
            records = []
            for row in rows:
                with case.rt.db() as db:
                    sid = row['sid']
                    version, body = db.execute('SELECT version,body FROM orders WHERE sid=?', (sid,)).fetchone()
                    events = [dict(seq=r['seq'], kind=r['type'], body=json.loads(r['payload']))
                              for r in db.execute("""SELECT seq,type,payload FROM events WHERE sid=? AND
                                  type IN ('workorder.created','workorder.updated','approval.received',
                                           'report.created','lesson.pending_review','session.completed')
                                  ORDER BY seq""", (sid,))]
                    actions = [json.loads(r[0]) for r in db.execute(
                        'SELECT body FROM actions WHERE sid=? ORDER BY rowid', (sid,))]
                records.append(dict(order=json.loads(body), version=version, events=events, actions=actions))
            (folder / 'authority.json').write_text(json.dumps(dict(before=baseline, after=totals(), records=records)))
    finally:
        case.doCleanups()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='本机双入口合成演练')
    parser.add_argument('--demo', action='store_true', help='在 127.0.0.1:8895 提供两张待审批演练单')
    if parser.parse_args().demo:
        with TemporaryDirectory() as folder:
            run(Path(folder), demo=True)
    else:
        run(Path(os.environ['RW_WORK_ORDERS_DIR']))
