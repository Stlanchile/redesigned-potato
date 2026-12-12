"""Deterministic synthetic P04 survey, independent of the schematic drawing."""
import math

from .catalog import CATALOG
from .geometry import Pose

START = '2026-01-01T00:00:00Z'
PHOTO_TIME = '2026-01-01T00:00:12Z'


def pose(x, y, yaw=0):
    return dict(position=dict(x=x, y=y, z=0),
                orientation=dict(x=0, y=0, z=math.sin(yaw/2), w=math.cos(yaw/2)))


def fixture(binding=None):
    def header(frame='map', second=0):
        return dict(frame_id=frame, stamp=f'2026-01-01T00:00:{second:02}Z',
                    clock='utc', map_version='P04-v1')

    def cell(x, y):
        if not (3 <= x <= 156 and 5 <= y <= 34 or 46 <= x <= 117 and 34 <= y <= 63):
            return -1
        if (x in (3, 156) or y in (5, 63) or y >= 34 and x in (46, 117)
                or y == 34 and not 66 <= x <= 80
                or 55 <= y <= 59 and (53 <= x <= 64 or 78 <= x <= 89 or 100 <= x <= 110)
                or 9 <= y <= 12 and x % 30 < 4):
            return 100
        return 0

    origin = Pose(-10, -4, .18)
    def world(x, y):
        p = origin.apply(Pose(x, y))
        return dict(x=p.x, y=p.y)

    samples = []
    for i in range(21):
        x, y, yaw = (2 + .875*i, 2.5, 0) if i < 8 else (9, 2.5 + .5*min(8, i-8), math.pi/2)
        samples.append(dict(header=header('odom', i), child_frame_id='base_link',
                            valid=True, uncertainty_m=.08,
                            pose=dict(pose=pose(x, y, yaw), covariance=[.0064 if j in (0, 7) else 0 for j in range(36)])))
    base = pose(origin.x, origin.y, origin.yaw)
    route = [dict(header=header(), pose=pose(**world(x, y))) for x, y in [(2, 2.5), (9.25, 2.5), (9.25, 6.5)]]
    return dict(schema_version=1, dataset_id='p04-demo', source='simulation' if binding else 'demo',
                map_version='P04-v1', clock='utc', catalog_version=CATALOG['version'],
                binding=binding, end_time=header(second=21)['stamp'],
                grid=dict(header=header(), info=dict(width=160, height=68, resolution=.125, origin=base),
                          data=[cell(x, y) for y in range(68) for x in range(160)]),
                registration=dict(header=header(), revision='sim-v1', provenance='synthetic',
                                  assets={key: world(x, y) for key, x, y in [
                                      ('P04-CAB', 10.5, 7.1), ('P04-CABLE', 7.3, 7.1),
                                      ('P04-VENT', 13, 7.1), ('P04-FIRE', 11.6, 1.3),
                                      ('P04-SENSOR', 15.3, 1.3), ('P04-ROOM', 6.5, 4.8)]}),
                transforms=[dict(header=header(), child_frame_id='odom', valid_until=header(second=21)['stamp'],
                                 transform=dict(translation=base['position'], rotation=base['orientation']))],
                trajectory_id='observed-01', poses=samples, path=dict(id='planned-01', header=header(), poses=route))
