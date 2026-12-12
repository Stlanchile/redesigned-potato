import math
from pathlib import Path
import tempfile
import unittest

from roadwatch_spatial.catalog import semantic
from roadwatch_spatial.dataset import Dataset, MAX_BYTES, recording, replay_dataset
from roadwatch_spatial.fixture import PHOTO_TIME, fixture, pose
from roadwatch_spatial.geometry import Pose, timestamp


class SpatialContracts(unittest.TestCase):
    def test_explicit_membership(self):
        self.assertEqual(semantic('P03-JOINT', True)['point_id'], 'P03')
        self.assertIsNone(semantic('P04-VENT', False))
        self.assertIsNone(semantic('another', True))

    def test_transform_and_grid_round_trip(self):
        d = replay_dataset()
        self.assertEqual(d.grid.cell(d.grid.origin), (0, 0))
        self.assertIsNone(d.grid.cell(d.grid.origin.apply(Pose(20, 0))))
        for yaw in (0, math.pi/2, -1.1, math.pi):
            transform = Pose(50, -100, yaw)
            p = Pose(.0001, 253, -.5)
            back = transform.inverse().apply(transform.apply(p))
            self.assertLess(math.hypot(p.x-back.x, p.y-back.y), 1e-6)
            self.assertAlmostEqual(p.yaw, back.yaw)
        for x, y, expected in [(0, 0, 255), (156, 10, 100), (72, 36, 0), (159, 67, 255)]:
            self.assertEqual(d.grid.cell(d.grid.center(x, y)), (x, y))
            self.assertEqual(d.cells[y*d.grid.width+x], expected)
        self.assertIsNone(d.grid.cell(d.grid.center(-1, 0)))
        self.assertEqual(d.grid.cell(Pose(**{k:d.samples[12][k] for k in ('x','y')})), (72, 36))

    def test_temporal_limits_and_exact_nanoseconds(self):
        d = replay_dataset()
        self.assertEqual(d.locate(d.start-1, 2)['status'], 'unavailable')
        self.assertEqual(d.locate(d.end, 1)['status'], 'available')
        self.assertEqual(d.locate(d.end+1, 1)['status'], 'stale')
        self.assertIsNone(d.association(None))
        self.assertIsNone(d.association(PHOTO_TIME.replace('Z', '.000000001Z')))
        self.assertEqual(d.association(PHOTO_TIME)['method'], 'exact_source_time')
        raw = fixture()
        raw['transforms'][0]['valid_until'] = PHOTO_TIME
        limited = Dataset(raw, 'hash', replay=True)
        self.assertIsNotNone(limited.association(PHOTO_TIME))
        self.assertEqual(limited.locate(timestamp(PHOTO_TIME)+10**9, 2)['status'], 'unavailable')
        raw['transforms'] = []
        self.assertIsNone(Dataset(raw, 'hash', replay=True).association(PHOTO_TIME))

    def test_inverse_tf_and_stamped_map_pose(self):
        raw = fixture()
        edge = raw['transforms'][0]
        inverse = Pose.parse(edge['transform'], transform=True).inverse()
        transform = pose(inverse.x, inverse.y, inverse.yaw)
        edge['header']['frame_id'] = 'odom'
        edge.update(child_frame_id='map', transform=dict(translation=transform['position'],
                                                        rotation=transform['orientation']))
        expected = replay_dataset().association(PHOTO_TIME)
        result = Dataset(raw, 'hash', replay=True).association(PHOTO_TIME)
        for key in ('x', 'y', 'yaw'):
            self.assertAlmostEqual(result[key], expected[key], places=6)
        sample = raw['poses'][12]
        del sample['child_frame_id']
        sample['pose'] = pose(expected['x'], expected['y'], expected['yaw'])
        sample['header']['frame_id'] = 'map'
        raw['transforms'] = []
        stamped = Dataset(raw, 'hash', replay=True)
        self.assertEqual(stamped.association(PHOTO_TIME)['x'], expected['x'])
        self.assertIsNone(stamped.association(raw['poses'][13]['header']['stamp']))

    def test_grid_and_trajectory_limits(self):
        raw = fixture()
        raw['grid']['info'].update(width=1024, height=1024)
        raw['grid']['data'] = [-1] * 1_048_576
        sample = raw['poses'][0]
        raw['poses'] = [dict(sample, header=dict(sample['header'], stamp=f'2026-01-01T00:00:00.{i:04d}Z'))
                        for i in range(10_000)]
        data = Dataset(raw, 'hash', replay=True)
        self.assertEqual(len(data.cells), 1_048_576)
        self.assertEqual(data.locate(data.start + 999_900_000, 0)['status'], 'available')
        self.assertLess(len(str(data.summary(2, []))), 4096)

    def test_malformed_exports(self):
        for mutate in [
            lambda r: r['grid']['info'].update(width=1048577),
            lambda r: r['poses'][12]['pose']['covariance'].__setitem__(0, 10000),
            lambda r: r['grid']['data'].__setitem__(0, 101),
            lambda r: r['grid']['data'].__setitem__(0, True),
            lambda r: r['poses'][0]['header'].update(clock='wrong'),
            lambda r: r['poses'][0]['header'].update(frame_id='camera'),
            lambda r: r['transforms'][0]['header'].update(map_version='other'),
            lambda r: r['poses'][0]['pose']['pose']['orientation'].update(w=0),
            lambda r: r['registration']['assets'].update({'P03-JOINT': dict(x=0,y=0)}),
            lambda r: r.update(poses=[r['poses'][0]]*10001),
            lambda r: r['grid']['info'].update(resolution=float('nan')),
            lambda r: r['poses'][1]['header'].update(stamp=r['poses'][0]['header']['stamp']),
        ]:
            raw = fixture()
            mutate(raw)
            with self.assertRaises(ValueError):
                Dataset(raw, 'hash', replay=True)
        path = Path(self.enterContext(tempfile.TemporaryDirectory())) / 'large'
        with path.open('wb') as stream:
            stream.truncate(MAX_BYTES+1)
        with self.assertRaises(ValueError):
            recording(path)
