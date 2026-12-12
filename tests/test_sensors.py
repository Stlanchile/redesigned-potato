import copy
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from agent_runtime.graph import initial_state
from agent_runtime.runtime import limits
from incident_agents.contracts import EvidenceQuery
from roadwatch_config import load
from roadwatch_diagnostics import sensor_probe
from roadwatch_evaluation.sensors import incident, request
from roadwatch_sensors import SensorService, correlate
from roadwatch_sensors.contracts import MAX_BYTES, parse
from roadwatch_sensors.fixture import fixture, reading
from roadwatch_spatial import SpatialService
from roadwatch_spatial.dataset import binding_for
from roadwatch_spatial.fixture import PHOTO_TIME


class SensorData(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.store, self.record, self.batch = incident(self.root)
        self.config = load(self.root, {}, {'sensors.enabled': True, 'evidence.data_dir': str(self.store.root)})
        self.service = SensorService(self.store, SpatialService(self.config, self.store))
        self.state = initial_state('session', self.record, limits(self.config))

    def load(self, batch=None):
        data = json.dumps(batch or self.batch).encode()
        return self.service.import_bytes(data)

    def pin(self):
        self.state['sensor_pin'] = self.service.pin(self.record)
        return self.state['sensor_pin']

    def read(self, selector='alarm'):
        return self.service.query(self.state, EvidenceQuery(**request('P04-CAB', selector=selector)))

    def test_exact_original_idempotence_and_atomic_conflicts(self):
        raw = json.dumps(self.batch).encode()
        digest = hashlib.sha256(raw).hexdigest()
        self.assertEqual(self.load(), (digest, True))
        self.assertEqual(self.load(), (digest, False))
        with self.assertRaises(ValueError):
            self.service.import_bytes(raw + b' ')
        for field in ('value', 'observation_id', 'native_id'):
            new = fixture(binding_for(self.record), 2)
            new['observations'].append(reading('Z', 'M1', 'current', 5, 'A'))
            new['observations'][1][field] = 'clear' if field == 'value' else 'SN-changed'
            with self.subTest(field=field), self.assertRaises(ValueError):
                self.load(new)
        with self.store._db() as db:
            self.assertEqual([row[0] for row in db.execute('SELECT original FROM sensor_batches_v1')], [raw])
            self.assertEqual(db.execute('SELECT count(*) FROM sensor_observations_v1').fetchone()[0], 11)
        self.assertNotIn('sensor', json.dumps([self.store.list(10, 0), self.store.events()]))

    def test_highest_valid_revision_and_no_substitution(self):
        self.load()
        first = self.pin()
        self.load(fixture(binding_for(self.record), 3))
        self.load(fixture(binding_for(self.record), 2))
        self.assertEqual(self.service.resolve(self.state).revision, 1)
        self.assertEqual(self.service.pin(self.record)['revision'], 3)
        with self.store._db(write=True) as db:
            db.execute("UPDATE sensor_batches_v1 SET original=x'00' WHERE revision=3")
            db.execute("UPDATE sensor_observations_v1 SET asset_id='P04-VENT' WHERE digest=?", (first['digest'],))
        self.assertEqual(self.service.pin(self.record)['revision'], 2)
        self.assertIsNone(self.service.resolve(self.state))
        self.assertEqual(self.read().outcome, 'unavailable')
        self.assertEqual(sensor_probe(self.config)['store'], 'unavailable')

    def test_cached_snapshot_checks_bytes_index_and_binding_on_each_read(self):
        self.load()
        self.pin()
        self.service.resolve(self.state).binding.clear()
        self.assertIsNotNone(self.service.resolve(self.state))
        with self.store._db(write=True) as db:
            db.execute("UPDATE sensor_batches_v1 SET original=x'00'")
        self.assertIsNone(self.service.resolve(self.state))
        with self.store._db(write=True) as db:
            db.execute('UPDATE sensor_batches_v1 SET original=?', (json.dumps(self.batch).encode(),))
        self.assertIsNotNone(self.service.resolve(self.state))
        with self.store._db(write=True) as db:
            db.execute("UPDATE sensor_observations_v1 SET normalized='{}' WHERE observation_id='SN-I1'")
        self.assertIsNone(self.service.resolve(self.state))

    def test_nanosecond_query_and_latest_sample_per_metric(self):
        start = '2026-01-01T00:00:11.999999998Z'
        end = '2026-01-01T00:00:11.999999999Z'
        future = '2026-01-01T00:00:12.000000001Z'
        self.batch['sources'] = self.batch['sources'][:1]
        self.batch['observations'] = [
            reading('I1', 'M1', 'current', 1, 'A', at=end),
            reading('I2', 'M1', 'current', 9, 'A', at=future),
            reading('A1', 'M1', 'alarm', 'clear', kind='alarm', at=PHOTO_TIME),
        ]
        self.load()
        self.pin()
        query = EvidenceQuery(**dict(request('P04-CAB', selector='current'), start=start, end=end))
        self.assertTrue(query.contains(end))
        self.assertFalse(query.contains('2026-01-01T00:00:11.999999997Z'))
        self.assertFalse(query.contains(PHOTO_TIME))
        result = self.service.query(self.state, query)
        self.assertEqual([r.id for r in result.readings], ['SN-I1'])
        self.assertEqual([g['kind'] for g in result.data['gaps']], ['alarm_unchecked'])

    def test_disabled_cli_and_real_import_command(self):
        path = self.root / 'local.json'
        path.write_text(json.dumps(self.batch))
        env = dict(os.environ, ROADWATCH_EVIDENCE_DATA_DIR=str(self.store.root))
        command = [sys.executable, '-m', 'roadwatch_sensors', 'import', str(path)]
        result = subprocess.run(command, env=dict(env, ROADWATCH_SENSORS_ENABLED='false'),
                                capture_output=True, text=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIsNone(self.service.pin(self.record))
        env['ROADWATCH_SENSORS_ENABLED'] = 'true'
        for created in (True, False):
            receipt = json.loads(subprocess.check_output(command, env=env))
            self.assertEqual(receipt['imported'], created)
            self.assertEqual(receipt['sha256'], hashlib.sha256(path.read_bytes()).hexdigest())
        self.assertEqual(sensor_probe(self.config)['validated_batches'], 1)
        self.assertNotIn(str(path), json.dumps(self.pin()))

    def test_closed_schema_and_provenance(self):
        for field, value in [('schema_version', True), ('revision', 1.1), ('catalog_version', 'foreign'),
                             ('unknown', None), ('sources', []), ('observations', {})]:
            with self.subTest(field=field), self.assertRaises(ValueError):
                self.load(dict(self.batch, **{field: value}))
        for field, value in [('clock', 'sensor'), ('source_id', '/private'), ('freshness_s', False),
                             ('ready', 'true'), ('category', 'photo'), ('metrics', ['voltage', 'alarm', 'voltage']),
                             ('provenance', 'physical'), ('asset_id', 'P03-DRAIN')]:
            new = copy.deepcopy(self.batch)
            new['sources'][0][field] = value
            with self.subTest(field=field), self.assertRaises(ValueError):
                self.load(new)
        for field, value in [('value', float('nan')), ('value', True), ('value', float('inf')),
                             ('uncertainty', -1), ('unit', 'kg'), ('kind', 'alarm'), ('parents', ['unknown']),
                             ('observed_at', '2026-01-01'), ('received_at', '2025-01-01T00:00:00Z'),
                             ('quality', 'unknown'), ('native_id', 'https://invalid'), ('path', '/private')]:
            new = copy.deepcopy(self.batch)
            new['observations'][4][field] = value
            with self.subTest(field=field), self.assertRaises(ValueError):
                self.load(new)
        with self.assertRaises(ValueError):
            parse(b'{"revision":1,"revision":2,' + json.dumps(self.batch).encode()[1:])
        self.assertIsNone(self.service.pin(self.record))

    def test_binding_entire_identity_and_photo_integrity(self):
        for key in binding_for(self.record):
            bad = copy.deepcopy(self.batch)
            bad['binding'][key] = '0' * 64 if key == 'sha256' else 'foreign'
            with self.subTest(key=key), self.assertRaises(ValueError):
                self.load(bad)
        (self.store.root / self.record['file_path']).write_bytes(b'corrupt')
        with self.assertRaises(OSError):
            self.load()
        self.assertIsNone(self.service.pin(self.record))

    def test_boundaries_and_exact_query_window(self):
        self.batch['observations'] = [reading(str(i), 'M1', 'current', i, 'mA') for i in range(10_000)]
        raw = json.dumps(self.batch).encode().ljust(MAX_BYTES)
        self.assertTrue(self.service.import_bytes(raw)[1])
        with self.assertRaises(ValueError):
            parse(raw + b' ')
        self.batch['observations'].append(reading('extra', 'M1', 'current', 1, 'A'))
        with self.assertRaises(ValueError):
            parse(json.dumps(self.batch).encode())
        self.pin()
        result = self.read('current')
        self.assertTrue(result.data['truncated'])
        self.assertLessEqual(len(result.readings), self.state['limits']['evidence_items'] - 1)
        self.assertLess(len(json.dumps(result.data)), 50_000)
        self.assertNotIn('original', json.dumps(result.data))
        for start, end in [('2025-12-31T00:00:11.999999999Z', PHOTO_TIME),
                           ('2026-01-01T00:00:00Z', '2026-01-01T00:00:12.000000001Z')]:
            query = dict(request('P04-CAB'), start=start, end=end)
            self.assertEqual(self.service.query(self.state, EvidenceQuery(**query)).reason, 'window')

    def test_transitive_lineage_and_cycles(self):
        rows = self.batch['observations']
        rows[2].update(kind='derived', parents=['SN-A1'])
        rows.insert(0, reading('A3', 'M2', 'alarm', 'active', kind='derived', parents=['SN-A2']))
        rows[2].update(kind='derived', parents=['SN-A3'])
        with self.assertRaises(ValueError):
            self.load()
        rows[2].update(kind='alarm', parents=[])
        self.load()
        self.pin()
        result = self.read()
        self.assertEqual(result.readings[-1].metadata['roots'], ['M1'])
        self.assertNotIn('corroborated', {c['kind'] for c in result.data['comparisons']})

    def test_untimed_event_uses_labeled_report_context(self):
        store, record, batch = incident(self.root, timed=False)
        service = SensorService(store, SpatialService(self.config, store))
        service.import_bytes(json.dumps(batch).encode())
        pin = service.pin(record)
        self.assertEqual((pin['time_basis'], pin['reference_time']), ('report_context', record['reported_at']))
        output = correlate(pin, [], [])
        self.assertIn({'kind':'capture_time_unknown'}, output['uncertainties'])
        self.assertIsNone(store.get(record['evidence_id'])['source_capture_time'])

    def test_derived_reading_cannot_refresh_a_stale_parent(self):
        self.batch['sources'][0]['freshness_s'] = 1
        self.batch['observations'][2].update(kind='derived', parents=['SN-A0'])
        self.load()
        self.pin()
        result = self.read()
        self.assertEqual(result.readings[-1].id, 'SN-A2')
        self.assertEqual(result.readings[-1].status, 'stale')
        self.assertNotIn('corroborated', {c['kind'] for c in result.data['comparisons']})

    def test_only_pinned_metadata_used_for_discovery(self):
        from agent_runtime.tools import build_registry
        self.load()
        self.pin()
        registry = build_registry(None, sensors=self.service)
        with patch.object(self.store, '_db', side_effect=AssertionError):
            capabilities = {c['tool']: c for c in registry.discover('analysis', self.state)}
        self.assertTrue(capabilities['sensor.electricity']['available'])
        self.assertEqual(capabilities['sensor.electricity']['sources'][0]['end'], PHOTO_TIME)
        self.assertFalse(capabilities['sensor.water']['available'])
        self.assertFalse(capabilities['sensor.lidar']['available'])
        self.assertNotIn('sha256', json.dumps(capabilities))
