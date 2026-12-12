"""Planar ROS poses. Grid row zero is at the origin, positive y points up."""
from dataclasses import dataclass
from datetime import datetime, timezone
import math
import re


def require(condition):
    if not condition:
        raise ValueError('invalid spatial data')


def number(value, limit=1e7):
    require(type(value) in (float, int) and -limit <= value <= limit)
    return value


def timestamp(value):
    """Exact nanoseconds, including sub-microsecond acquisition times."""
    require(isinstance(value, str))
    match = re.fullmatch(r'(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?Z', value)
    require(match)
    seconds = datetime.fromisoformat(match[1]).replace(tzinfo=timezone.utc).timestamp()
    return int(seconds) * 10**9 + int((match[2] or '').ljust(9, '0'))


@dataclass(frozen=True)
class Pose:
    x: float
    y: float
    yaw: float = 0

    @classmethod
    def parse(cls, raw, transform=False):
        p = raw['translation' if transform else 'position']
        q = raw['rotation' if transform else 'orientation']
        require(number(p['z']) == number(q['x']) == number(q['y']) == 0)
        z, w = number(q['z']), number(q['w'])
        require(abs(math.hypot(z, w) - 1) <= 1e-6)
        return cls(number(p['x']), number(p['y']), math.remainder(2 * math.atan2(z, w), math.tau))

    def apply(self, point):
        c, s = math.cos(self.yaw), math.sin(self.yaw)
        return Pose(self.x + c * point.x - s * point.y, self.y + s * point.x + c * point.y,
                    math.remainder(self.yaw + point.yaw, math.tau))

    def inverse(self):
        return Pose(0, 0, -self.yaw).apply(Pose(-self.x, -self.y))


@dataclass(frozen=True)
class Grid:
    width: int
    height: int
    resolution: float
    origin: Pose

    def cell(self, point):
        delta = Pose(point.x - self.origin.x, point.y - self.origin.y)
        offset = Pose(0, 0, -self.origin.yaw).apply(delta)

        def index(n):
            cell = n / self.resolution
            # Suppress floating point noise exactly on rotated cell edges.
            return round(cell) if abs(cell - round(cell)) < 1e-10 else math.floor(cell)

        x, y = index(offset.x), index(offset.y)
        if 0 <= x < self.width and 0 <= y < self.height:
            return x, y
        return None

    def center(self, x, y):
        return self.origin.apply(Pose((x + .5) * self.resolution, (y + .5) * self.resolution))
