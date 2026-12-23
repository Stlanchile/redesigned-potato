"""Private loopback listener for the Electron journey. No test control endpoints."""
import json
import os
from pathlib import Path
import signal
import threading

from indicator_sample import indicator
from roadwatch_missions.service import Missions
from test_incident_closed_loop import Joint, sample


class Scenes:
    """Only the mock camera changes. All captures, reports and pins use the real services."""
    def __init__(self, case):
        self.case = case
        self.scenarios = {}
        self.frames = {}
        self.lock = threading.Lock()

    def capture(self, mutate, service, mid, data):
        with self.lock:
            event = data.get('event_id')
            stage = self.frames.get(event, 0) + 1 if event else 0
            scenario = self.scenarios.get(mid, 0)
            self.case.robot.image = indicator(min(stage, 2), scenario)
            result = mutate(service, 'captures', mid, data)
            if event:
                self.frames[event] = stage
            return result


def run():
    case = Joint()
    folder = Path(os.environ['RW_CLOSED_LOOP_REPORT_DIR'])
    (folder / 'logs').mkdir(exist_ok=True)
    events = []
    scenes = Scenes(case)
    deferred = set()
    original = Missions.mutate

    def mutate(service, resource, mid, data):
        if resource == 'captures':
            return scenes.capture(original, service, mid, data)
        result = original(service, resource, mid, data)
        if resource == 'incidents':
            event = result['event_id']
            events.append((event, mid))
            scenario = service.read(mid)['title']
            if scenario == '旧授权演练':
                deferred.add(event)
            if scenario in ('一致演练', '冲突演练'):
                record = case.rt.evidence.incident_record(event)
                raw = sample(record, scenario == '冲突演练')
                case.rt.sensors.import_bytes(raw)
                (folder / f'{event}.json').write_bytes(raw)
        return result

    try:
        case.setUp()
        Missions.mutate = mutate
        create = case.rt.create_session

        def start(event):
            if event in deferred:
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
