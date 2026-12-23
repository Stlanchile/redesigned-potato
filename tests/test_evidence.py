import base64
import hashlib
import json
import os
import socket
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import patch

from mock_robot import JPEG, PNG, MockRobot
from robot_gateway import RobotConfig
from server import RoadWatchServer
from http_support import request, running

REPORT = {
    'mission_id': 'M-026', 'inspection_point_id': 'P02-LIN', 'category': 'lining_crack',
    'description': '右侧边墙有一处疑似裂纹，需现场复核。', 'risk_level': 'medium',
    'reported_by': '值班员甲',
}


class EvidenceTests(unittest.TestCase):
    @contextmanager
    def fixture(self, scenario='jpeg', source='mock', enabled=True):
        with tempfile.TemporaryDirectory() as temporary, running(MockRobot(scenario=scenario)) as robot:
            root = Path(temporary) / 'evidence'
            config = RobotConfig(robot_id='TRON1-01', enabled=enabled, source=source,
                                 base_url=f'http://127.0.0.1:{robot.server_port}',
                                 connect_timeout=0.3, read_timeout=1, status_interval=0.1)
            with running(RoadWatchServer(('127.0.0.1', 0), config, root)) as server:
                yield robot, server, root

    def request(self, server, path, method='GET', data=None, *, raw=False, headers=None):
        body = None
        if data is not None:
            headers = {**(headers or {}), 'Content-Type': 'application/json'}
            body = json.dumps(data)
        status, meta, result = request(server, method, path, headers, body, timeout=8)
        return status, meta.get('Content-Type'), result if raw else json.loads(result)

    def capture(self, server):
        return self.request(server, '/api/robots/TRON1-01/capture', 'POST',
                            headers={'X-RoadWatch-Capture': '1'})

    def listing(self, server):
        return self.request(server, '/api/evidence')[2]['evidence']

    def test_catalog_and_report_round_trip(self):
        with self.fixture() as (_, server, _):
            categories = self.request(server, '/api/evidence')[2]['categories']
            schemas = json.loads((Path(__file__).parents[1] / 'contracts/openapi.json').read_text())['components']['schemas']
            self.assertEqual(list(categories), schemas['AnomalyCategory']['enum'])
            self.assertEqual(len(categories), 13)
            self.assertEqual(list(categories)[-1], 'other')
            for code, label in categories.items():
                with self.subTest(category=code):
                    ref = self.capture(server)[2]['evidence_id']
                    path = '/api/evidence/' + ref
                    values = dict(REPORT, category=code)
                    self.assertEqual(self.request(server, path, 'PATCH', values)[0], 200)
                    self.assertEqual(self.request(server, path)[2]['category'], code)
                    status, _, body = self.request(server, '/api/events', 'POST', dict(values, evidence_id=ref))
                    self.assertEqual(status, 201)
                    self.assertEqual(body['event']['category_label'], label)
                    self.assertEqual(self.request(server, path)[2]['event_id'], body['id'])

    def test_original_jpeg_and_png_and_provenance(self):
        for scenario, payload, mime, extension in (('jpeg', JPEG, 'image/jpeg', '.jpg'),
                                                   ('png', PNG, 'image/png', '.png')):
            with self.subTest(scenario=scenario), self.fixture(scenario) as (robot, server, root):
                code, _, record = self.capture(server)
                self.assertEqual(code, 201, record)
                self.assertEqual(robot.frame_requests, 1)
                self.assertEqual(record['source_type'], 'mock_robot')
                self.assertEqual(record['source_topic'], '/camera0/color/image_raw/compressed')
                self.assertIsNone(record['source_capture_time'])
                self.assertNotIn('frame_seq', record)
                self.assertGreaterEqual(record['received_at'], record['capture_requested_at'])
                self.assertTrue(record['received_at'].endswith('Z'))
                self.assertEqual(record['sha256'], hashlib.sha256(payload).hexdigest())
                self.assertEqual(record['file_size'], len(payload))
                path = root / record['file_path']
                self.assertEqual(path.parts[-3], 'TRON1-01')
                self.assertEqual(path.parts[-2], record['received_at'][:10])
                self.assertRegex(path.stem, r'^\d{4}-\d\d-\d\d-\d\d-\d\d-\d\d$')
                self.assertEqual(path.suffix, extension)
                self.assertEqual(path.read_bytes(), payload)
                self.assertEqual(self.request(server, record['image_url'], raw=True), (200, mime, payload))
                self.assertEqual(self.listing(server), [record])
                event_feed = self.request(server, '/api/events')[2]['events']
                self.assertFalse(any(event.get('evidence_id') == record['evidence_id'] for event in event_feed))

    def test_concurrent_captures_same_second_do_not_replace_files(self):
        with self.fixture() as (robot, server, root), patch('robot_gateway.utc_now', return_value='2026-12-09T17:10:30.123Z'):
            with ThreadPoolExecutor(4) as pool:
                results = list(pool.map(lambda _: self.capture(server), range(4)))
            self.assertEqual([row[0] for row in results], [201] * 4)
            self.assertEqual(robot.frame_requests, 4)
            records = [row[2] for row in results]
            self.assertEqual(len({item['evidence_id'] for item in records}), 4)
            self.assertEqual({Path(item['file_path']).name for item in records}, {
                '2026-12-09-17-10-30.jpg', '2026-12-09-17-10-30_01.jpg',
                '2026-12-09-17-10-30_02.jpg', '2026-12-09-17-10-30_03.jpg',
            })
            for item in records:
                self.assertEqual((root / item['file_path']).read_bytes(), JPEG)
            page = self.request(server, '/api/evidence?limit=2&offset=2')[2]
            self.assertEqual(len(page['evidence']), 2)
            self.assertIn('lighting', page['categories'])

    def test_rejects_stale_empty_invalid_and_oversize(self):
        cases = {
            'idle': (409, 'no_image'), 'capture-stale': (409, 'stale'),
            'capture-empty': (502, 'invalid_image'), 'capture-invalid': (502, 'invalid_image'),
            'capture-type': (502, 'invalid_image'), 'capture-too-large': (502, 'too_large'),
            'capture-frame-unavailable': (409, 'no_image'),
        }
        for scenario, expected in cases.items():
            with self.subTest(scenario=scenario), self.fixture(scenario) as (robot, server, root):
                code, _, result = self.capture(server)
                self.assertEqual((code, result.get('code')), expected)
                self.assertEqual(self.listing(server), [])
                self.assertFalse(any(root.glob('*/*/*')))
                if scenario in ('idle', 'capture-stale'):
                    self.assertEqual(robot.frame_requests, 0)

    def test_disabled_and_offline(self):
        with self.fixture(enabled=False) as (robot, server, _):
            self.assertEqual(self.capture(server)[2]['code'], 'disabled')
            self.assertEqual(robot.frame_requests, 0)
        # Keep the offline address reserved so the dashboard cannot bind it and answer its own probes.
        with socket.socket() as offline, tempfile.TemporaryDirectory() as root:
            offline.bind(('127.0.0.1', 0))
            port = offline.getsockname()[1]
            config = RobotConfig(enabled=True, base_url=f'http://127.0.0.1:{port}',
                                 connect_timeout=0.3, read_timeout=1)
            with running(RoadWatchServer(('127.0.0.1', 0), config, root)) as server:
                self.assertNotEqual(server.server_port, port)
                code, _, result = self.capture(server)
                self.assertEqual((code, result['code']), (503, 'offline'))

    def test_capture_requires_a_non_simple_same_origin_request(self):
        with self.fixture() as (robot, server, _):
            path = '/api/robots/TRON1-01/capture'
            same_origin = f'http://127.0.0.1:{server.server_port}'
            marker = {'X-RoadWatch-Capture': '1'}
            for headers in ({}, {**marker, 'Origin': 'null'},
                            {**marker, 'Origin': 'http://127.0.0.1:1'},
                            {**marker, 'Sec-Fetch-Site': 'cross-site'},
                            {**marker, 'Sec-Fetch-Site': 'same-site'}):
                code, _, response = self.request(server, path, 'POST', headers=headers)
                self.assertEqual((code, response['code']), (403, 'capture_origin'))
            self.assertEqual(robot.frame_requests, 0)
            headers = {**marker, 'Origin': same_origin, 'Sec-Fetch-Site': 'same-origin'}
            self.assertEqual(self.request(server, path, 'POST', headers=headers)[0], 201)
            self.assertEqual(robot.frame_requests, 1)

    def test_storage_failure_does_not_register_partial_file(self):
        with self.fixture() as (_, server, root):
            with patch('evidence_store.os.fsync', side_effect=OSError('fixture disk write failed')):
                code, _, result = self.capture(server)
            self.assertEqual((code, result['code']), (500, 'storage_error'))
            self.assertEqual(self.listing(server), [])
            images = list(root.glob('*/*/*'))
            self.assertEqual(images, [])
            self.assertEqual(self.capture(server)[0], 201)

    def test_report_is_idempotent_and_linked_in_one_transaction(self):
        with self.fixture(source='robot') as (_, server, _):
            _, _, record = self.capture(server)
            self.assertEqual(record['source_type'], 'real_robot')
            evidence_id = record['evidence_id']
            path = '/api/evidence/' + evidence_id
            code, _, draft = self.request(server, path, 'PATCH', {'mission_id': REPORT['mission_id']})
            self.assertEqual(code, 200)
            self.assertIsNone(draft['event_id'])
            data = {'evidence_id': evidence_id, **REPORT}
            with ThreadPoolExecutor(4) as pool:
                results = list(pool.map(lambda _: self.request(server, '/api/events', 'POST', data), range(4)))
            self.assertEqual(sorted(row[0] for row in results), [200, 200, 200, 201])
            ids = {row[2]['id'] for row in results}
            self.assertEqual(len(ids), 1)
            event_id = ids.pop()
            code, _, reported = self.request(server, path)
            self.assertEqual(code, 200)
            self.assertEqual(reported['event_id'], event_id)
            self.assertEqual(reported['status'], 'reported')
            self.assertEqual(reported['location_source'], 'manual')
            self.assertEqual(reported['description'], REPORT['description'])
            self.assertEqual(self.request(server, path, 'PATCH', {'description': '改写'})[0], 409)
            different = {**data, 'risk_level': 'low'}
            self.assertEqual(self.request(server, '/api/events', 'POST', different)[0], 409)
            feed = self.request(server, '/api/events')[2]['events']
            matching = [item for item in feed if item['id'] == event_id]
            self.assertEqual(len(matching), 1)
            event = matching[0]
            self.assertEqual(event['status'], 'pending_review')
            self.assertEqual(event['risk_label'], '中')
            self.assertEqual(event['image_url'], record['image_url'])
            self.assertNotIn('confidence', event)
            self.assertNotIn('image', event)
            self.assertEqual(self.request(server, event['image_url'], raw=True)[2], JPEG)

    def test_report_failure_preserves_original_and_draft_for_retry(self):
        with self.fixture() as (_, server, root):
            _, _, record = self.capture(server)
            evidence_id = record['evidence_id']
            path = '/api/evidence/' + evidence_id
            self.request(server, path, 'PATCH', {'description': '已保存的原始登记'})
            with sqlite3.connect(root / 'evidence.sqlite3') as db:
                db.executescript("""
                    CREATE TRIGGER reject_event BEFORE INSERT ON evidence_events
                    BEGIN SELECT RAISE(ABORT, 'fixture report failure'); END;
                """)
            data = {'evidence_id': evidence_id, **REPORT}
            self.assertEqual(self.request(server, '/api/events', 'POST', data)[0], 500)
            saved = self.request(server, path)[2]
            self.assertEqual(saved['description'], '已保存的原始登记')
            self.assertEqual(saved['status'], 'captured')
            self.assertEqual(self.request(server, saved['image_url'], raw=True)[2], JPEG)
            with sqlite3.connect(root / 'evidence.sqlite3') as db:
                db.execute('DROP TRIGGER reject_event')
            self.assertEqual(self.request(server, '/api/events', 'POST', data)[0], 201)

    def test_first_report_requires_an_intact_original(self):
        with self.fixture() as (_, server, root):
            _, _, record = self.capture(server)
            path = root / record['file_path']
            data = {'evidence_id': record['evidence_id'], **REPORT}
            path.unlink()
            for substitute in (None, bytes(len(JPEG))):
                if substitute is not None:
                    path.write_bytes(substitute)
                code, _, result = self.request(server, '/api/events', 'POST', data)
                self.assertEqual((code, result['code']), (409, 'evidence_image_invalid'))
                self.assertIsNone(self.listing(server)[0]['event_id'])
            path.write_bytes(JPEG)
            code, _, created = self.request(server, '/api/events', 'POST', data)
            self.assertEqual(code, 201)
            path.unlink()
            code, _, replay = self.request(server, '/api/events', 'POST', data)
            self.assertEqual((code, replay['id']), (200, created['id']))

    def write_legacy_event(self, server):
        payload = {'image': 'data:image/png;base64,' + base64.b64encode(PNG).decode()}
        code, _, result = self.request(server, '/api/events', 'POST', payload)
        self.assertEqual(code, 201)
        return result['id']

    def test_evidence_db_failure_does_not_break_the_legacy_feed(self):
        with self.fixture() as (_, server, root):
            root.mkdir()
            database = root / 'evidence.sqlite3'
            database.write_text('corrupt evidence database')
            legacy_id = self.write_legacy_event(server)
            for query in ('', '?after=0'):
                code, _, feed = self.request(server, '/api/events' + query)
                self.assertEqual(code, 200)
                self.assertEqual(feed['evidence_error'], 'storage_error')
                self.assertIn(legacy_id, {item['id'] for item in feed['events']})
            self.assertEqual(feed['next_cursor'], 0)
            database.unlink()
            _, _, record = self.capture(server)
            self.assertEqual(self.request(server, '/api/events', 'POST',
                                          {'evidence_id': record['evidence_id'], **REPORT})[0], 201)
            _, _, recovered = self.request(server, '/api/events?after=0&legacy_after=' + legacy_id)
            self.assertNotIn('evidence_error', recovered)
            self.assertEqual([item['evidence_id'] for item in recovered['events']], [record['evidence_id']])

    def test_event_feed_uses_independent_evidence_and_legacy_cursors(self):
        with self.fixture() as (_, server, _):
            reported = []
            for _ in range(3):
                _, _, record = self.capture(server)
                code, _, result = self.request(server, '/api/events', 'POST',
                                               {'evidence_id': record['evidence_id'], **REPORT})
                self.assertEqual(code, 201)
                reported.append(result['id'])
            legacy_id = self.write_legacy_event(server)
            start = self.request(server, '/api/events?after=0&limit=2')[2]
            self.assertTrue(start['has_more'])
            self.assertEqual(start['legacy_cursor'], legacy_id)
            self.assertEqual([item['id'] for item in start['events'] if 'evidence_id' in item], reported[:2])
            legacy = next(item for item in start['events'] if item['id'] == legacy_id)
            self.assertTrue(legacy['time_utc'].endswith('Z'))
            next_query = f"/api/events?after={start['next_cursor']}&legacy_after={legacy_id}"
            page = self.request(server, next_query)[2]
            self.assertFalse(page['has_more'])
            self.assertEqual([item['id'] for item in page['events']], reported[2:])
            empty_query = f"/api/events?after={page['next_cursor']}&legacy_after={legacy_id}"
            self.assertEqual(self.request(server, empty_query)[2]['events'], [])
            new_legacy = self.write_legacy_event(server)
            self.assertEqual([item['id'] for item in self.request(server, empty_query)[2]['events']],
                             [new_legacy])
            # Losing the cursor outside the retained legacy buffer replays the remaining window.
            old_cursor = f"/api/events?after={page['next_cursor']}&legacy_after=EVT-API-000000000000"
            self.assertIn(new_legacy, [item['id'] for item in self.request(server, old_cursor)[2]['events']])
            self.assertEqual(self.request(server, '/api/events?after=-1')[0], 400)
            snapshot = self.request(server, '/api/events')[2]
            self.assertCountEqual([item['id'] for item in snapshot['events'] if 'evidence_id' in item], reported)

    def test_restart_and_legacy_upload_client(self):
        with tempfile.TemporaryDirectory() as temporary, running(MockRobot(scenario='png')) as robot:
            root = Path(temporary)
            config = RobotConfig(enabled=True, source='mock', base_url=f'http://127.0.0.1:{robot.server_port}')
            with running(RoadWatchServer(('127.0.0.1', 0), config, root)) as server:
                _, _, record = self.capture(server)
                request = {'evidence_id': record['evidence_id'], **REPORT}
                _, _, reported = self.request(server, '/api/events', 'POST', request)
            with running(RoadWatchServer(('127.0.0.1', 0), RobotConfig(), root)) as restarted:
                source = root / 'legacy.png'
                source.write_bytes(PNG)
                script = Path(__file__).resolve().parents[1] / 'send_image.py'
                response = subprocess.check_output([
                    sys.executable, str(script), str(source), '--source', 'LEGACY-COMPAT',
                    '--url', f'http://127.0.0.1:{restarted.server_port}/api/events',
                ], env={**os.environ, 'PYTHONDONTWRITEBYTECODE': '1'})
                legacy_id = json.loads(response)['id']
                feed = self.request(restarted, '/api/events')[2]['events']
                by_id = {item['id']: item for item in feed}
                self.assertTrue(by_id[legacy_id]['image'].startswith('data:image/png;base64,'))
                self.assertEqual(by_id[reported['id']]['image_url'], record['image_url'])
                self.assertEqual(self.listing(restarted)[0]['event_id'], reported['id'])
                self.assertEqual(self.request(restarted, record['image_url'], raw=True)[2], PNG)

    def test_routes_reject_invalid_metadata_and_traversal(self):
        with self.fixture() as (_, server, _root):
            _, _, record = self.capture(server)
            evidence_id = record['evidence_id']
            for path in ('/api/evidence/../evidence.sqlite3', '/api/evidence/%2e%2e/image',
                         '/api/robots/other/capture'):
                method = 'POST' if 'capture' in path else 'GET'
                self.assertEqual(self.request(server, path, method)[0], 404)
            self.assertEqual(self.request(server, '/api/evidence?limit=101')[0], 400)
            for fields in ({'evidence_id': '../image'}, {'evidence_id': evidence_id},
                           {'evidence_id': evidence_id, **REPORT, 'category': 'unknown'},
                           {'evidence_id': evidence_id, **REPORT, 'image_url': 'http://invalid'}):
                self.assertEqual(self.request(server, '/api/events', 'POST', fields)[0], 400)
