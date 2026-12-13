"""Loopback browser fixture. Only the test runner imports the injected model."""

import json
import secrets
import signal
import sys
import tempfile
from pathlib import Path
from roadwatch_config import load
from robot_gateway import Capture, RobotConfig, utc_now
from roadwatch_spatial.dataset import binding_for
from roadwatch_spatial.fixture import PHOTO_TIME, START, fixture
from roadwatch_sensors.fixture import fixture as sensor_fixture
from server import RoadWatchServer
from http_support import running
from test_swarm_runtime import META, runtime, model
from test_incident_agents import model_output, request
from mock_robot import MockRobot
from urllib.request import Request, urlopen


def live_model(agent, state):
    def answer(instructions, inputs, schema, images):
        if state.get('mission_binding'):
            if agent == 'analysis' and not inputs['previous_evidence_requests']:
                return model_output('evidence_request', {'operation': 'mission.history'})
            return model(agent, state)(instructions, inputs, schema, images)
        if agent == 'analysis' and state['location'] == 'P04-VENT':
            checks = [('environment', 'humidity'), ('electricity', 'alarm')]
            n = len(inputs['previous_evidence_requests'])
            if n < len(checks):
                source, question = checks[n]
                return model_output('evidence_request', dict(source=source, question=question,
                                    start=START, end=PHOTO_TIME, location=inputs['location']))
            if n == len(checks):
                return model_output('evidence_request', {'operation':'incident.history'})
            return model_output('no_action', dict(severity='low', gaps=[],
                                evidence_refs=[r['id'] for r in inputs['observations']]))
        if agent == 'analysis' and not inputs['previous_evidence_requests']:
            return model_output('evidence_request', dict(request('photo', '补拍'), location=inputs['location']))
        if agent == 'analysis' and len(inputs['previous_evidence_requests']) == 1:
            return model_output('evidence_request', {'operation': 'incident.history'})
        if agent == 'analysis' and len(inputs['previous_evidence_requests']) == 2:
            return model_output('evidence_request', {'operation': 'spatial.snapshot'})
        if agent == 'analysis' and len(inputs['previous_evidence_requests']) == 3:
            return model_output('evidence_request', dict(source='electricity', question='*',
                                start=START, end=PHOTO_TIME, location=inputs['location']))
        result = model(agent, state, expected_time=PHOTO_TIME)(instructions, inputs, schema, images)
        if agent == 'analysis' and result['result']['kind'] == 'plan':
            result['result']['payload']['evidence_refs'] = [o['id'] for o in inputs['observations']]
        return result
    return answer


def run():
    with tempfile.TemporaryDirectory() as temp, running(MockRobot()) as robot:
        path = Path(temp) / 'poses.json'
        rt = runtime(temp, live_model, overrides={'spatial.dataset_path': str(path), 'sensors.enabled': True,
                                                 'langgraph.max_evidence_rounds': 4})
        rt.rag().seed()
        rt.rag().build_index()
        for version in (1, 2):
            rt.rag().import_reviewed(dict(document_id='ENG-UI', version=version, fixture=True,
                category='sop', title='演练提取核对', source='演练资料', edition='试编版',
                authority='模拟审核', scope={'all': True}, body='## 核对图像\n原文 <b>不可执行</b>'), 'test')
            rt.rag().transition(f'ENG-UI@{version}', 'submit', 'test', '演练送审')
        config = RobotConfig(enabled=True, source='mock', base_url=f'http://127.0.0.1:{robot.server_port}')
        security = {'security.mode': 'local_trusted'}
        if '--session' in sys.argv:
            security = {'security.mode': 'session', 'security.secure_cookie': False,
                        'security.session_secret': secrets.token_urlsafe(32),
                        'security.login_password': 'roadwatch-mock-only'}
        with running(RoadWatchServer(('127.0.0.1', 0), config, Path(temp) / 'evidence', rt.rag(),
                                     settings=load(Path(temp), {}, security))) as server:
            server.swarm = rt
            url = f'http://127.0.0.1:{server.server_port}'
            with urlopen(
                Request(
                    url + '/api/robots/TRON1-01/capture', data=b'', headers={'X-RoadWatch-Capture': '1', 'Origin': url,
                    'Cookie': 'rw_session=' + server.sessions.issue()}
                )
            ) as response:
                ref = json.load(response)['evidence_id']
            assert rt.evidence.get(ref)['source_capture_time'] is None
            # A separate synthetic acquisition, independent of the untimed bridge capture.
            from mock_robot import JPEG
            now = utc_now()
            photo = rt.evidence.capture(config, Capture('image/jpeg', JPEG, now, now, '/synthetic', PHOTO_TIME))
            ref = photo['evidence_id']
            point = 'P03' if '--station-focus' in sys.argv else 'P04-CAB'
            event, _ = rt.evidence.report(ref, dict(META, inspection_point_id=point, mission_id='M-04'))
            recording = fixture(binding_for(rt.evidence.get(ref)))
            if point == 'P03':
                assets = recording['registration']['assets']
                recording['registration']['assets'] = {'P03-DRAIN': assets['P04-CAB']}
            path.write_text(json.dumps(recording))
            rt.sensors.import_bytes(json.dumps(sensor_fixture(binding_for(rt.evidence.get(ref)))).encode())
            second = rt.evidence.capture(config, Capture('image/jpeg', JPEG, now, now, '/synthetic', PHOTO_TIME))
            other, _ = rt.evidence.report(second['evidence_id'], dict(META, inspection_point_id='P04-VENT', mission_id='M-05'))
            history = rt.evidence.history_counts

            def history_counts(event_id):
                if event_id == other['id']:
                    raise OSError('private diagnostic')
                return history(event_id)

            rt.evidence.history_counts = history_counts
            batch = sensor_fixture(binding_for(rt.evidence.get(second['evidence_id'])))
            next(o for o in batch['observations'] if o['observation_id'] == 'SN-A2')['value'] = 'clear'
            rt.sensors.import_bytes(json.dumps(batch).encode())
            review = rt.create_session(other['id'])
            print(
                json.dumps(
                    dict(
                        url=url,
                        incident=event['id'],
                        review=review,
                        point=point, evidence=ref,
                    )
                ),
                flush=True,
            )
            signal.signal(signal.SIGTERM, lambda *_: None)
            signal.pause()


if __name__ == '__main__':
    run()
