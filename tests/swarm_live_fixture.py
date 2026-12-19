"""Loopback browser fixture. Only the test runner imports the injected model."""

import json
import secrets
import signal
import sqlite3
import sys
import tempfile
from functools import partial
from pathlib import Path
from unittest.mock import patch
from urllib.request import Request, urlopen

from agent_runtime.runtime import ModelError, Runtime
from roadwatch_config import load
from roadwatch_rag import RagStore
from roadwatch_sensors.fixture import fixture as sensor_fixture
from roadwatch_spatial.dataset import binding_for
from roadwatch_spatial.fixture import PHOTO_TIME, START, fixture
from robot_gateway import Capture, RobotConfig, utc_now
from server import RoadWatchServer

from http_support import running
from mock_robot import JPEG, MockRobot
from test_incident_agents import model_output, request
from test_roadwatch_rag import FixtureEmbedder
from test_swarm_runtime import META, model, wait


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
        security = {'security.mode': 'local_trusted'}
        sdk = '--sdk-token' in sys.argv
        if sdk:
            # Only the fixture parent knows this disposable secret. Never put it on
            # the command line, in the announced URL or in request diagnostics.
            token = sys.stdin.readline().strip()
            assert token and '--session' not in sys.argv
            security = {'security.mode': 'token', 'security.operator_token': token}
        if '--session' in sys.argv:
            security = {'security.mode': 'session', 'security.secure_cookie': False,
                        'security.session_secret': secrets.token_urlsafe(32),
                        'security.login_password': 'roadwatch-mock-only'}
        settings = load(Path(temp), {}, {
            **security,
            'server.port': 0,
            'robot.enabled': '--disabled' not in sys.argv,
            'robot.source': 'mock',
            'robot.base_url': f'http://127.0.0.1:{robot.server_port}',
            'swarm.enabled': '--disabled' not in sys.argv,
            'model.base_url': 'http://127.0.0.1:1',
            'model.analysis_model': 'fixture',
            'model.summarize_model': 'fixture',
            'spatial.dataset_path': str(path),
            'sensors.enabled': True,
            'langgraph.max_evidence_rounds': 4,
            'sse.heartbeat_seconds': 1,
        })
        config = RobotConfig.from_env(settings)
        rag = RagStore(settings['rag.db_path'], FixtureEmbedder())
        rag.seed()
        rag.build_index()
        for version in (1, 2):
            rag.import_reviewed(dict(document_id='ENG-UI', version=version, fixture=True,
                category='sop', title='演练提取核对', source='演练资料', edition='试编版',
                authority='模拟审核', scope={'all': True}, body='## 核对图像\n原文 <b>不可执行</b>'), 'test')
            rag.transition(f'ENG-UI@{version}', 'submit', 'test', '演练送审')
        if '--session' in sys.argv or sdk:
            rag.import_reviewed(dict(document_id='ENG-MOCK-DRAIN', version=1, fixture=True,
                category='sop', title='排水观察指引', source='演练资料', edition='试编版',
                authority='模拟审核', scope={'all': True}, body='排水沟和盖板'), 'test')
            for step in ('submit', 'approve', 'verify', 'release'):
                rag.transition('ENG-MOCK-DRAIN@1', step, 'test', '演练资料')
        # Inject the model as the listener constructs and takes ownership of the runtime.
        fail_once = '--retry' in sys.argv

        def fixture_model(agent, state):
            def respond(*args):
                nonlocal fail_once
                if fail_once and agent == 'analysis' and state['location'] != 'P04-VENT':
                    fail_once = False
                    raise ModelError('request_timeout')
                return live_model(agent, state)(*args)
            return respond

        with patch('agent_runtime.runtime.Runtime', partial(Runtime, models=fixture_model)):
            app = RoadWatchServer(('127.0.0.1', 0), config, rag_store=rag, settings=settings,
                                  simulate_devices='--session' in sys.argv and '--disabled' not in sys.argv)
        # Let stream handlers observe shutdown and finish their lifetime records
        # before this short-lived fixture process exits.
        app.daemon_threads = False
        with running(app) as server:
            rt = server.swarm
            url = f'http://127.0.0.1:{server.server_port}'
            if '--outage' in sys.argv:
                def unavailable(*args, **kwargs):
                    raise sqlite3.OperationalError('sentinel storage failure')

                server.protect_camera = True
                server.evidence._db = unavailable
                if '--session' in sys.argv:
                    server.devices._transaction = unavailable
                server.knowledge_store = unavailable
                server.readiness.snapshot = unavailable
            if any(flag in sys.argv for flag in ('--disabled', '--outage', '--empty')):
                if '--disabled' in sys.argv:
                    assert rt is None and server.readiness.initial == 'LIVE_DISABLED'
                signal.signal(signal.SIGTERM, lambda *_: None)
                print(json.dumps(dict(url=url)), flush=True)
                signal.pause()
                return
            assert rt is not None, server.live_error
            with urlopen(
                Request(
                    url + '/api/robots/TRON1-01/capture', data=b'', headers={'X-RoadWatch-Capture': '1', 'Origin': url,
                    **({'Authorization': 'Bearer ' + token} if sdk else
                       {'Cookie': 'rw_session=' + server.sessions.issue()})}
                )
            ) as response:
                ref = json.load(response)['evidence_id']
            assert rt.evidence.get(ref)['source_capture_time'] is None
            # A separate synthetic acquisition, independent of the untimed bridge capture.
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
            if sdk:
                from sdk_fixture import controls, long_history
                review = long_history(rt, other['id'])
            else:
                review = rt.create_session(other['id'])
            # Publish the URL only after the seed worker commits the pending review.
            wait(rt, review, 'needs_review')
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
            if sdk:
                controls(server, review, fixture_model)
            else:
                signal.signal(signal.SIGTERM, lambda *_: None)
                signal.pause()


if __name__ == '__main__':
    run()
