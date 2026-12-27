"""The candidate overlay has its own complete inventory and negative HTTP tests."""

import json
import subprocess
import sys
from pathlib import Path
from unittest import TestCase

from backend_next_support import PREFIX, Scene

from roadwatch_app.candidate import Candidate
from roadwatch_app.http_trace import RECOVERY

FOLDER = Path(__file__).resolve().parents[1] / 'contracts' / 'backend-next'


def read(name):
    return json.loads((FOLDER / (name + '.json')).read_text())


class Contracts(TestCase):
    def test_inventory_and_examples(self):
        subprocess.run([sys.executable, '-B', str(FOLDER / 'build.py')], check=True)
        prior, overlay = read('../openapi'), read('openapi')
        self.assertEqual(
            (len(read('../coverage')), len(prior['components']['schemas']), len(read('../examples'))),
            (76, 246, 168),
        )
        self.assertEqual(overlay['x-roadwatch-recovery'], RECOVERY)
        self.assertEqual(read('recovery'), RECOVERY)
        self.assertFalse(overlay['paths'].keys() & prior['paths'].keys())
        for category, items in overlay['components'].items():
            self.assertFalse(items.keys() & prior['components'].get(category, {}).keys())
        routes = {(method, PREFIX + name) for method, names in Candidate.routes.items() for name in names}
        defined = {(method.upper(), name) for name, item in overlay['paths'].items() for method in item}
        self.assertEqual(routes, defined)
        manifest = read('coverage')
        self.assertEqual(len(routes), len(manifest))
        self.assertEqual({(item['method'], item['path']) for item in manifest}, defined)
        op_ids = set()
        stable = {row['operationId'] for row in read('../coverage')}
        for row in manifest:
            action = overlay['paths'][row['path']][row['method'].lower()]
            name = action['operationId']
            self.assertEqual(name, row['operationId'])
            self.assertNotIn(name, op_ids | stable)
            self.assertTrue(row['tests'])
            self.assertEqual(action['security'], [{'NextSeat': []}])
            op_ids.add(name)
            self.assertEqual({e['valid'] for e in read('examples') if e['operationId'] == name}, {False, True})

    def test_all_candidate_operations_reject_invalid_or_anonymous_requests(self):
        scene = Scene(self)
        seat = scene.a
        for row in read('coverage'):
            path = row['path']
            with self.subTest(route=row['operationId']):
                post = row['method'] == 'POST'
                seat.call(path, {} if post else None, 403, headers={'Cookie': ''}, reason='AUTH_REQUIRED')
                seat.call(
                    path if post else path + '?unexpected=blocked',
                    {} if post else None,
                    400,
                    reason='INVALID_REQUEST',
                )
        seat.call('missing', status=404)
        seat.call('capabilities', body={}, status=404)
        seat.call('plans?limit=0', status=400, reason='INVALID_CURSOR')
        seat.call('plans?limit=2&limit=3', status=400, reason='INVALID_REQUEST')
        seat.call('runs/stream?id=a&after=-1', status=400, reason='INVALID_CURSOR')
