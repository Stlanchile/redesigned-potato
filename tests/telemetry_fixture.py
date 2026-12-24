"""Existing managed mission and independent synthetic feed for HTTP contract tests."""
import argparse
from contextlib import nullcontext
from datetime import datetime, timezone
import json
from pathlib import Path
import secrets
import signal
from tempfile import TemporaryDirectory
from threading import Event
from time import monotonic, sleep

from http_support import running
from indicator_sample import indicator
from mock_robot import MockRobot
from roadwatch_config import load
from roadwatch_evaluation.missions import Scenario
from robot_gateway import RobotConfig, utc_now
from scripts.telemetry_fixture import provider, sample
from server import RoadWatchServer


def run(camera=False):
    done = Event()
    signal.signal(signal.SIGTERM, lambda *_: done.set())
    with TemporaryDirectory() as temp:
        case = Scenario(temp)
        case.now = utc_now()
        case.start('P04-SENSOR')
        case.now = utc_now()
        if not camera:
            case.abnormal('P04-SENSOR')

        def feed():
            return sample(datetime.now(timezone.utc), alarms=['co', 'thermal', 'smoke'])

        with (running(MockRobot(scenario='png')) if camera else nullcontext()) as bridge, running(provider(feed)) as upstream:
            if bridge:
                bridge.image = indicator(0)
            settings = load(Path(temp), {}, {
                'server.port': 0, 'server.dashboard_mode': 'external',
                'robot.enabled': camera, 'robot.source': 'mock',
                'robot.base_url': f'http://127.0.0.1:{bridge.server_port if camera else 1}',
                'security.mode': 'session', 'security.secure_cookie': False,
                'security.session_secret': secrets.token_urlsafe(32), 'security.login_password': 'roadwatch-mock-only',
                'evidence.data_dir': str(case.store.root), 'telemetry.enabled': True,
                'telemetry.source_id': 'contract-station', 'telemetry.origin': 'synthetic',
                'telemetry.robot_id': case.config.robot_id, 'telemetry.mission_id': case.mid,
                'telemetry.target_id': 'P04-SENSOR', 'telemetry.local_port': upstream.server_port,
                'telemetry.interval_seconds': .25,
            })
            with running(RoadWatchServer(('127.0.0.1', 0), RobotConfig.from_env(settings), settings=settings)) as app:
                end = monotonic() + 4
                while len(app.telemetry.queries.page('history', {'channel': 'co'})['items']) < 2:
                    if monotonic() >= end:
                        raise RuntimeError('Telemetry fixture failed to warm up')
                    sleep(.02)
                print(json.dumps(dict(url=f'http://127.0.0.1:{app.server_port}')), flush=True)
                done.wait()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--mission-camera', action='store_true')
    run(parser.parse_args().mission_camera)
