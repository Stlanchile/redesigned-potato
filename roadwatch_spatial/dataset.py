"""Bounded read-only providers and a common projection for HTTP and agent tools."""
from bisect import bisect_right
from dataclasses import asdict
from functools import lru_cache
import hashlib
import json
import math
from pathlib import Path
import re

from .catalog import ADJACENCY, ASSETS, CATALOG, section_for
from .fixture import fixture
from .geometry import Grid, Pose, number, require, timestamp

MAX_CELLS = 1_048_576
MAX_SAMPLES = 10_000
MAX_BYTES = 16 * 1024 * 1024
BINDING_KEYS = ('event_id', 'robot_id', 'mission_id', 'inspection_point_id', 'evidence_id', 'sha256')


def identifier(value):
    require(isinstance(value, str) and re.fullmatch(r'[A-Za-z0-9_.-]{1,80}', value))
    return value


def bounded(items, limit):
    require(isinstance(items, list) and len(items) <= limit)
    return items


def binding_for(record):
    return {key: record[key] for key in BINDING_KEYS}


class Dataset:
    def __init__(self, raw, digest, *, replay=False):
        require(type(raw['schema_version']) is int and raw['schema_version'] == 1)
        require(raw['catalog_version'] == CATALOG['version'])
        self.source = raw['source']
        require(self.source == 'demo' if replay else self.source in ('simulation', 'recording'))
        self.binding = raw['binding']
        self.section = section_for('P04')
        if not replay:
            require(isinstance(self.binding, dict) and set(self.binding) == set(BINDING_KEYS))
            for value in self.binding.values():
                require(isinstance(value, str) and 0 < len(value.strip()) <= 100)
            require(re.fullmatch('[0-9a-f]{64}', self.binding['sha256']))
            self.section = section_for(self.binding['inspection_point_id'])
            require(self.section)
        self.version = identifier(raw['map_version'])
        self.clock = identifier(raw['clock'])
        reg = raw['registration']
        self.pin = dict(dataset_id=identifier(raw['dataset_id']), sha256=digest, map_version=self.version,
                        catalog_version=CATALOG['version'], registration_revision=identifier(reg['revision']))
        self.provenance = identifier(reg['provenance'])
        grid = raw['grid']
        self.start = self.header(grid, 'map')
        self.end = timestamp(raw['end_time'])
        require(0 <= self.end - self.start <= 86400 * 10**9)
        info = grid['info']
        width, height = info['width'], info['height']
        require(all(type(n) is int and 0 < n <= 16384 for n in (width, height)))
        require(width * height <= MAX_CELLS and .0001 <= number(info['resolution']) <= 100)
        cells = bounded(grid['data'], MAX_CELLS)
        require(len(cells) == width * height and all(type(v) is int and -1 <= v <= 100 for v in cells))
        self.cells = bytes(v & 255 for v in cells)
        self.grid = Grid(width, height, info['resolution'], Pose.parse(info['origin']))

        require(self.header(reg, 'map') <= self.start)
        self.assets = []
        require(isinstance(reg['assets'], dict) and 0 < len(reg['assets']) <= 128)
        for key, xy in reg['assets'].items():
            require(key in ASSETS and section_for(key) == self.section)
            point = Pose(number(xy['x']), number(xy['y']))
            require(self.grid.cell(point) is not None)
            self.assets.append(dict(id=key, name=ASSETS[key]['name'], x=point.x, y=point.y))
        if not replay and self.binding['inspection_point_id'] in ASSETS:
            require(self.binding['inspection_point_id'] in reg['assets'])

        # Intervals are inclusive, sorted, non-overlapping. Normalize either TF direction.
        self.transforms = []
        self.starts = []
        for edge in bounded(raw['transforms'], MAX_SAMPLES):
            start, end = self.header(edge), timestamp(edge['valid_until'])
            require(start <= end and (not self.transforms or start > self.transforms[-1][0]))
            parent, child = edge['header']['frame_id'], edge['child_frame_id']
            require({parent, child} == {'map', 'odom'})
            tf = Pose.parse(edge['transform'], transform=True)
            self.transforms.append((end, tf if parent == 'map' else tf.inverse()))
            self.starts.append(start)

        self.trajectory_id = identifier(raw['trajectory_id'])
        self.times, self.samples = [], []
        for row in bounded(raw['poses'], MAX_SAMPLES):
            stamp = self.header(row)
            require(self.start <= stamp <= self.end and (not self.times or stamp > self.times[-1]))
            require(type(row['valid']) is bool and number(row['uncertainty_m']) >= 0)
            p = self.project(row, stamp)
            sample = dict(stamp=row['header']['stamp'], t=(stamp-self.start)/1e9,
                          valid=bool(row['valid'] and p), uncertainty_m=row['uncertainty_m'])
            if sample['valid']:
                sample.update(asdict(p))
            self.samples.append(sample)
            self.times.append(stamp)
        path = raw.get('path')
        self.path = None
        if path is not None:
            require(self.header(path, 'map') <= self.end and identifier(path['id']) != self.trajectory_id)
            points = []
            for item in bounded(path['poses'], MAX_SAMPLES):
                require('child_frame_id' not in item)
                p = self.project(item, self.header(item, 'map'))
                require(p is not None)
                points.append(asdict(p))
            self.path = dict(id=path['id'], points=points)

    def header(self, obj, frame=None):
        header = obj['header']
        require(header['map_version'] == self.version and header['clock'] == self.clock)
        require(header['frame_id'] in ('map', 'odom') and (frame is None or frame == header['frame_id']))
        return timestamp(header['stamp'])

    def project(self, row, stamp):
        pose = row['pose']
        if 'child_frame_id' in row:
            require(row['child_frame_id'] == 'base_link')
            covariance = bounded(pose['covariance'], 36)
            require(len(covariance) == 36)
            for i, item in enumerate(covariance):
                require(number(item) >= 0 or i % 7 != 0)
            xx, xy, yy = covariance[0], covariance[1], covariance[7]
            require(xy == covariance[6] and xx * yy >= xy * xy)
            # Upper principal horizontal standard deviation, invariant under planar rotation.
            variance = (xx + yy + math.hypot(xx - yy, 2 * xy)) / 2
            require(number(row['uncertainty_m']) >= math.sqrt(variance))
            pose = pose['pose']
        point = Pose.parse(pose)
        if row['header']['frame_id'] == 'odom':
            i = bisect_right(self.starts, stamp) - 1
            if i < 0 or self.transforms[i][0] < stamp:
                return None
            point = self.transforms[i][1].apply(point)
        return point if self.grid.cell(point) is not None else None

    def locate(self, stamp, freshness):
        index = bisect_right(self.times, stamp) - 1
        if index < 0 or not self.samples[index]['valid']:
            return dict(status='unavailable')
        age = (stamp - self.times[index]) / 1e9
        return dict(status='stale' if age > freshness else 'available', age_s=age, **self.samples[index])

    def association(self, acquired):
        if not acquired or self.clock != 'utc':
            return None
        pose = self.locate(timestamp(acquired), 0)
        if pose['status'] != 'available':
            return None
        return dict(**self.pin, frame='map', clock=self.clock, source=self.source,
                    registration_provenance=self.provenance, acquisition_time=acquired,
                    pose_time=pose['stamp'], method='exact_source_time', uncertainty_m=pose['uncertainty_m'],
                    x=pose['x'], y=pose['y'], yaw=pose['yaw'])

    def summary(self, freshness, evidence):
        loc = self.locate(self.end, freshness)
        nearby = []
        if loc['status'] == 'available':
            for asset in self.assets:
                distance = math.hypot(asset['x'] - loc['x'], asset['y'] - loc['y'])
                if distance <= 10:
                    nearby.append(dict(id=asset['id'], name=asset['name'], distance_m=round(distance, 3)))
        nearby.sort(key=lambda a: a['distance_m'])
        section = self.section['id']
        edges = [dict(source=a['id'], kind='in_section', target=section) for a in nearby[:8]]
        return dict(**self.pin, source=self.source, historical=True, clock=self.clock, frame='map',
                    registration_provenance=self.provenance, section_id=section, grid=asdict(self.grid),
                    localization=loc, nearby_assets=nearby[:8], relationships=edges + ADJACENCY[section],
                    associated_evidence=evidence, trajectory=dict(id=self.trajectory_id, samples=len(self.samples),
                    valid_samples=sum(p['valid'] for p in self.samples), duration_s=(self.end-self.start)/1e9,
                    planned_id=self.path['id'] if self.path else None))

    def playback(self, freshness, evidence):
        return dict(**self.summary(freshness, evidence), assets=self.assets, samples=self.samples,
                    path=self.path, freshness_s=freshness)


def unique_pairs(pairs):
    result = dict(pairs)
    require(len(result) == len(pairs))
    return result


@lru_cache(maxsize=1)
def replay_dataset():
    raw = fixture()
    digest = hashlib.sha256(json.dumps(raw, sort_keys=True).encode()).hexdigest()
    return Dataset(raw, digest, replay=True)


def recording(path):
    path = Path(path)
    require(path.is_file() and path.stat().st_size <= MAX_BYTES)
    with path.open('rb') as stream:
        data = stream.read(MAX_BYTES + 1)
    require(len(data) <= MAX_BYTES)
    return parse_recording(data)


@lru_cache(maxsize=1)
def parse_recording(data):
    # Cache only validated bytes. Every lookup still reopens and compares the complete file.
    raw = json.loads(data.decode('utf8'), object_pairs_hook=unique_pairs)
    return Dataset(raw, hashlib.sha256(data).hexdigest())
