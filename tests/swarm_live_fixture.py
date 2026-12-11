"""Loopback browser fixture. Only the test runner imports the injected model."""

import json
import signal
import tempfile
from pathlib import Path
from roadwatch_config import load
from robot_gateway import RobotConfig
from server import RoadWatchServer
from test_robot_gateway import running
from test_swarm_runtime import META, runtime
from mock_robot import MockRobot
from urllib.request import Request, urlopen


def run():
    with tempfile.TemporaryDirectory() as temp, running(MockRobot()) as robot:
        rt = runtime(temp)
        rt.rag().seed()
        rt.rag().build_index()
        config = RobotConfig(enabled=True, source='mock', base_url=f'http://127.0.0.1:{robot.server_port}')
        with running(RoadWatchServer(('127.0.0.1', 0), config, Path(temp) / 'evidence',
                                     settings=load(overrides={'security.mode':'local_trusted'}))) as server:
            server.swarm = rt
            url = f'http://127.0.0.1:{server.server_port}'
            with urlopen(
                Request(
                    url + '/api/robots/TRON1-01/capture', data=b'', headers={'X-RoadWatch-Capture': '1', 'Origin': url}
                )
            ) as response:
                ref = json.load(response)['evidence_id']
            event, _ = rt.evidence.report(ref, dict(META, inspection_point_id='P04-CAB'))
            print(
                json.dumps(
                    dict(
                        url=url,
                        incident=event['id'],
                        point='P04-CAB',
                    )
                ),
                flush=True,
            )
            signal.signal(signal.SIGTERM, lambda *_: None)
            signal.pause()


if __name__ == '__main__':
    run()
