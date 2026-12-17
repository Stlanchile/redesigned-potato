"""Private loopback listener for the Electron journey. No test control endpoints."""
import json
import os
from pathlib import Path
import signal

from roadwatch_missions.service import Missions
from test_incident_closed_loop import Joint, sample


def run():
    case = Joint()
    folder = Path(os.environ['RW_CLOSED_LOOP_REPORT_DIR'])
    (folder / 'logs').mkdir(exist_ok=True)
    events = []
    original = Missions.mutate

    def mutate(service, resource, mid, data):
        if resource == 'captures':
            index = len(case.photos) if data.get('event_id') else 0
            case.robot.image = case.images[index]
        result = original(service, resource, mid, data)
        if resource == 'incidents':
            event = result['event_id']
            events.append((event, mid))
            if len(events) in (1, 3):
                record = case.rt.evidence.incident_record(event)
                raw = sample(record, len(events) == 3)
                case.rt.sensors.import_bytes(raw)
                (folder / f'{event}.json').write_bytes(raw)
        return result

    try:
        case.setUp()
        Missions.mutate = mutate
        create = case.rt.create_session

        def start(event):
            if len(events) == 5 and event == events[-1][0]:
                raw = sample(case.rt.evidence.incident_record(event), True)
                case.rt.sensors.import_bytes(raw)
                (folder / f'{event}.json').write_bytes(raw)
            return create(event)

        case.rt.create_session = start
        seed = case.app.devices.read(devices=True)['incident_id']
        signal.signal(signal.SIGTERM, lambda *_: None)
        print(f'http://127.0.0.1:{case.app.server_port}', flush=True)
        signal.pause()
        manifest = []
        for event, mid in events:
            ops = case.app.devices.read(incident_id=event)['operations']
            case.event = event
            item = dict(version='0.10.4', seed=seed, mission=case.app.missions.read(mid), event=event,
                        operations=[case.app.devices.read(o['operation_id']) for o in ops],
                        commands=case.counts()[0], deliveries=sum(
                            call.args[0]['operation_id'] in {o['operation_id'] for o in ops}
                            for call in case.app.devices.adapter.execute.call_args_list))
            sid = item['mission']['incidents'][0]['session_id']
            if sid:
                item.update(session=case.rt.get_session(sid), events=case.rt.poll_events(sid, 0))
                if lesson := item['session'].get('lesson_id'):
                    item['lesson'] = case.rt.rag().get_document(lesson, 1)
            manifest.append(item)
        (folder / 'logs' / 'deliveries.json').write_text(json.dumps(
            [call.args[0] for call in case.app.devices.adapter.execute.call_args_list], indent=2))
        (folder / 'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2))
    finally:
        case.doCleanups()


if __name__ == '__main__':
    run()
