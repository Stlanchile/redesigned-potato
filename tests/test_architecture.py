"""Executable package ownership and listener-isolation checks. No frontend build required."""
import ast
from concurrent.futures import ThreadPoolExecutor
from graphlib import TopologicalSorter
from importlib.util import resolve_name
from pathlib import Path
from tempfile import TemporaryDirectory
import threading
import unittest
from unittest.mock import patch

from http_support import json_request, running
from roadwatch_config import load
from robot_gateway import RobotConfig, RobotGateway
from server import RoadWatchServer

ROOT = Path(__file__).resolve().parents[1]
PACKAGES = {'roadwatch_records', 'roadwatch_telemetry', 'roadwatch_work_orders', 'roadwatch_devices', 'roadwatch_app', 'roadwatch_config', 'roadwatch_rag', 'roadwatch_sensors',
            'roadwatch_spatial', 'roadwatch_missions', 'agent_runtime', 'incident_agents'}
FILES = {'server', 'robot_gateway', 'evidence_store', 'roadwatch_time'}


def imports(path, package):
    for node in ast.walk(ast.parse(path.read_text())):
        if isinstance(node, ast.Import):
            yield from (alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom):
            base = resolve_name('.' * node.level + (node.module or ''), package)
            if node.module:
                yield base
            for alias in node.names:
                yield base + '.' + alias.name


class Architecture(unittest.TestCase):
    def test_dependency_direction_and_cycles(self):
        files = {name: ROOT / (name + '.py') for name in FILES}
        for package in PACKAGES:
            for path in (ROOT / package).rglob('*.py'):
                if path.name == '__main__.py':
                    continue  # CLI entry points assemble their own dependencies.
                name = '.'.join(path.relative_to(ROOT).with_suffix('').parts).removesuffix('.__init__')
                files[name] = path
        graph = TopologicalSorter()
        for name, path in files.items():
            owner = name.split('.')[0]
            package = '.'.join(path.parent.relative_to(ROOT).parts)
            for target in imports(path, package):
                if target not in files or target == name:
                    continue
                if name == 'roadwatch_config' and target == 'roadwatch_app.readiness':
                    continue  # Lazy compatibility wrapper for live_problem only.
                dependency = target.split('.')[0]
                edge = f'{name} imports {target}'
                if owner in {'roadwatch_records', 'roadwatch_config', 'incident_agents', 'roadwatch_time'}:
                    self.assertIn(dependency, {owner, 'roadwatch_time'}, edge)
                if owner not in {'server', 'roadwatch_app', 'agent_runtime'}:
                    self.assertNotIn(dependency, {'agent_runtime', 'roadwatch_app', 'server'}, edge)
                if owner in {'agent_runtime', 'incident_agents'}:
                    self.assertNotEqual(dependency, 'roadwatch_devices', edge)
                if owner == 'roadwatch_telemetry':
                    self.assertNotIn(dependency, {'roadwatch_sensors', 'robot_gateway', 'roadwatch_devices',
                                                  'roadwatch_work_orders', 'agent_runtime', 'incident_agents'}, edge)
                if dependency == 'roadwatch_telemetry':
                    self.assertIn(owner, {'roadwatch_app', 'roadwatch_telemetry'}, edge)
                if owner == 'agent_runtime':
                    self.assertNotIn(dependency, {'server', 'roadwatch_app'}, edge)
                if owner == 'roadwatch_rag':
                    self.assertNotEqual(dependency, 'robot_gateway', edge)
                if name == 'agent_runtime.provider':
                    self.assertNotEqual(target, 'roadwatch_rag.embeddings', edge)
                if owner == 'roadwatch_app' and name != 'roadwatch_app.assembly':
                    self.assertNotIn(target, {'roadwatch_app.assembly', 'server', 'agent_runtime.runtime'}, edge)
                if target.endswith('.api'):
                    self.assertEqual(name, 'roadwatch_app.transport', edge)
                graph.add(name, target)
        graph.prepare()

    def test_failed_start_closes_bound_listener_and_gateway(self):
        folder = Path(self.enterContext(TemporaryDirectory()))
        server = RoadWatchServer.__new__(RoadWatchServer)
        startup_error = RuntimeError('startup failed')
        with (patch('roadwatch_app.assembly.RobotGateway') as gateway,
              patch('roadwatch_app.assembly.startup', return_value='OK'),
              patch('agent_runtime.runtime.Runtime') as runtime):
            gateway.return_value.start.side_effect = startup_error
            gateway.return_value.close.side_effect = OSError('gateway cleanup failed')
            runtime.return_value.close.side_effect = OSError('runtime cleanup failed')
            with self.assertRaises(RuntimeError) as failure:
                server.__init__(('127.0.0.1', 0), RobotConfig(), settings=load(folder, {}))
            self.assertIs(failure.exception, startup_error)
            runtime.return_value.close.assert_called_once()
            gateway.return_value.close.assert_called_once()
            self.assertEqual(server.socket.fileno(), -1)

    def test_partial_gateway_start_joins_worker_and_allows_port_reuse(self):
        folder = Path(self.enterContext(TemporaryDirectory()))
        settings = load(folder, {})
        server = RoadWatchServer.__new__(RoadWatchServer)
        startup_error = RuntimeError('second worker could not start')
        start = threading.Thread.start
        started = []

        def start_one(thread):
            if started:
                raise startup_error
            start(thread)
            started.append(thread)

        def wait_until_stopped(gateway):
            gateway._stopped.wait()

        with (patch.object(threading.Thread, 'start', start_one),
              patch.object(RobotGateway, '_poll_status', wait_until_stopped)):
            with self.assertRaises(RuntimeError) as failure:
                server.__init__(('127.0.0.1', 0), RobotConfig(enabled=True), settings=settings)
        self.assertIs(failure.exception, startup_error)
        self.assertEqual(len(started), 1)
        self.assertFalse(started[0].is_alive())
        self.assertEqual(server.socket.fileno(), -1)
        with RoadWatchServer(server.server_address, RobotConfig(), settings=settings) as restarted:
            self.assertEqual(restarted.server_address, server.server_address)

    def test_concurrent_dashboard_instances(self):
        folder = Path(self.enterContext(TemporaryDirectory()))
        servers = [self.enterContext(running(RoadWatchServer(
            ('127.0.0.1', 0), RobotConfig(), settings=load(folder / str(index), {}))))
            for index in range(2)]

        def write(index):
            client = servers[index]
            self.assertEqual(json_request(client, 'POST', '/api/events', {
                'title': str(index), 'image': 'data:image/jpeg;base64,/9j/2Q==',
            })[0], 201)
            return json_request(client, 'POST', '/api/charts', {'action': 'reset', 'revision': 0})

        with ThreadPoolExecutor(2) as pool:
            results = list(pool.map(write, range(2)))
        self.assertEqual(results, [(200, {'charts': {}, 'revision': 1})] * 2)
        for index, client in enumerate(servers):
            events = json_request(client, 'GET', '/api/events')[1]['events']
            self.assertEqual([item['title'] for item in events], [str(index)])
            self.assertFalse(client.evidence.root.exists())
            self.assertIsNone(client.swarm)
            self.assertIsNone(client.rag_store)
