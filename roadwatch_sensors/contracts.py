"""Closed v1 wire format. Only validated, bounded values can become model evidence."""
from dataclasses import asdict, dataclass
from decimal import Decimal
from functools import cached_property
from graphlib import TopologicalSorter
import hashlib
import json
import math
import re

from incident_agents.contracts import Observation
from roadwatch_spatial.catalog import ASSETS, CATALOG, section_for
from roadwatch_spatial.dataset import BINDING_KEYS
from roadwatch_spatial.geometry import timestamp

MAX_BYTES = 16 * 1024 * 1024
MAX_RECORDS = 10_000
ORIGINS = ('synthetic', 'simulation', 'recording', 'physical')
FAMILIES = {
    'environment': ('temperature', 'humidity', 'co2'),
    'electricity': ('current', 'voltage', 'power', 'alarm'),
    'water': ('water_level', 'flow', 'pump', 'alarm'),
    'iot': ('lighting', 'illuminance', 'ventilation', 'door', 'device', 'battery', 'alarm'),
    'external': ('report', 'alarm'),
}
# Quantity-specific, linear conversions. Relative water fill cannot be converted
# into a height without tank geometry.
UNITS = {
    'temperature': {'C': ('C', 1), 'F': ('C', Decimal(5) / 9)},
    'humidity': {'%': ('%', 1)}, 'co2': {'ppm': ('ppm', 1)},
    'current': {'A': ('A', 1), 'mA': ('A', Decimal('.001'))},
    'voltage': {'V': ('V', 1), 'kV': ('V', 1000)},
    'power': {'W': ('W', 1), 'kW': ('W', 1000)},
    'water_level': {'m': ('m', 1), 'cm': ('m', Decimal('.01')), 'mm': ('m', Decimal('.001')), '%': ('%', 1)},
    'flow': {'L/s': ('L/s', 1), 'L/min': ('L/s', Decimal(1) / 60)},
    'illuminance': {'lx': ('lx', 1)}, 'battery': {'%': ('%', 1)},
}
STATES = {
    'alarm': ('active', 'clear'), 'pump': ('on', 'off'), 'lighting': ('on', 'off'),
    'ventilation': ('on', 'off'), 'door': ('open', 'closed'), 'device': ('online', 'offline'),
    'report': ('water_seen', 'smoke_seen', 'light_out', 'no_issue'),
}


def require(ok, detail='invalid sensor batch'):
    if not ok:
        raise ValueError(detail)


def fields(value, names):
    require(isinstance(value, dict) and value.keys() == set(names))


def identifier(value):
    require(isinstance(value, str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_-]{0,63}', value))
    return value


def time_ns(value):
    ns = timestamp(value)
    require(-(2 ** 63) <= ns < 2 ** 63)
    return ns


def unique(pairs):
    obj = dict(pairs)
    require(len(obj) == len(pairs), 'duplicate JSON key')
    return obj


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), allow_nan=False)


@dataclass(frozen=True)
class Source:
    source_id: str
    category: str
    equipment: str
    asset_id: str
    metrics: tuple[str, ...]
    provenance: str
    clock: str
    freshness_s: int
    ready: bool
    alarm_code: str | None = None

    @classmethod
    def parse(cls, item, section):
        item = {'alarm_code': None, **item}
        fields(item, cls.__annotations__)
        identifier(item['source_id'])
        identifier(item['equipment'])
        asset = item['asset_id']
        require(asset in ASSETS and section_for(asset) == section, 'unrelated sensor asset')
        category, metrics = item['category'], item['metrics']
        require(category in FAMILIES and isinstance(metrics, list) and 0 < len(metrics) <= 16)
        require(all(m in FAMILIES[category] for m in metrics) and len(metrics) == len(set(metrics)))
        if 'alarm' in metrics:
            identifier(item['alarm_code'])
        else:
            require(item['alarm_code'] is None)
        require(item['provenance'] in ORIGINS and item['provenance'] != 'physical', 'unsupported origin')
        require(item['clock'] == 'utc' and type(item['ready']) is bool)
        require(type(item['freshness_s']) is int and 0 < item['freshness_s'] <= 86400)
        return cls(**{**item, 'metrics': tuple(metrics)})


@dataclass(frozen=True)
class Reading:
    observation_id: str
    source: Source
    native_id: str
    kind: str
    metric: str
    value: str | int | float
    unit: str
    normalized_value: str | int | float
    normalized_unit: str
    uncertainty: float | None
    normalized_uncertainty: float | None
    observed_at: str
    received_at: str
    quality: str
    parents: tuple[str, ...]
    roots: tuple[str, ...]
    valid_until_ns: int

    @cached_property
    def observed_ns(self):
        return time_ns(self.observed_at)

    def row(self, digest):
        return (digest, self.observation_id, self.source.source_id, self.native_id,
                self.source.asset_id, self.observed_ns, canonical(asdict(self)))

    def project(self, pin):
        source = self.source
        age = time_ns(pin['reference_time']) - self.observed_ns
        require(age >= 0)
        stale = time_ns(pin['reference_time']) > self.valid_until_ns
        status = 'invalid' if self.quality != 'valid' else 'stale' if stale else 'available'
        metadata = dict(schema_version=1, source_id=source.source_id, equipment=source.equipment,
                        asset_id=source.asset_id, catalog_version=pin['catalog_version'],
                        provenance=source.provenance, clock=source.clock, freshness_s=source.freshness_s,
                        age_s=age / 1e9, freshness='stale' if stale else 'fresh',
                        batch_digest=pin['digest'], revision=pin['revision'],
                        reference_time=pin['reference_time'], time_basis=pin['time_basis'],
                        native_id=self.native_id, metric=self.metric, kind=self.kind,
                        alarm_code=source.alarm_code if self.metric == 'alarm' else None,
                        value=self.value, unit=self.unit, normalized_value=self.normalized_value,
                        normalized_unit=self.normalized_unit, quality=self.quality,
                        uncertainty=self.uncertainty, normalized_uncertainty=self.normalized_uncertainty,
                        received_at=self.received_at, parents=list(self.parents), roots=list(self.roots))
        return Observation(self.observation_id, source.category, source.source_id + '/' + self.native_id,
                           pin['inspection_point_id'], self.observed_at,
                           f'{self.metric} {self.normalized_value} {self.normalized_unit}'.strip(),
                           True, status=status, metadata=metadata)


def normalize(row, source, parents):
    fields(row, ('observation_id', 'source_id', 'native_id', 'kind', 'metric', 'value', 'unit',
                 'observed_at', 'received_at', 'quality', 'uncertainty', 'parents'))
    identifier(row['native_id'])
    metric, value, unit, error = (row[key] for key in ('metric', 'value', 'unit', 'uncertainty'))
    require(metric in source.metrics and row['quality'] in ('valid', 'invalid'))
    observed = time_ns(row['observed_at'])
    require(time_ns(row['received_at']) >= observed)
    require(all(p.source.asset_id == source.asset_id and time_ns(p.observed_at) <= observed
                for p in parents), 'invalid lineage')
    roots = sorted({s for p in parents for s in p.roots}) if parents else [source.source_id]
    kind = {'alarm': 'alarm', 'report': 'operator_report'}.get(
        metric, 'measurement' if metric in UNITS else 'equipment_state')
    require(row['kind'] == ('derived' if parents else kind))
    if metric in UNITS:
        require(type(value) in (int, float) and math.isfinite(value) and unit in UNITS[metric])
        require(error is None or type(error) in (int, float) and math.isfinite(error) and error >= 0)
        normalized_unit, scale = UNITS[metric][unit]
        normalized = float((Decimal(str(value)) - (32 if unit == 'F' else 0)) * scale)
        bound = None if error is None else float(Decimal(str(error)) * scale)
        require(math.isfinite(normalized) and (bound is None or math.isfinite(bound)))
    else:
        require(unit == '' and error is None and value in STATES[metric])
        normalized, normalized_unit, bound = value, '', None
    quality = row['quality']
    if any(p.quality != 'valid' or not p.source.ready for p in parents):
        quality = 'invalid'
    valid_until = min([observed + source.freshness_s * 10**9, *(p.valid_until_ns for p in parents)])
    return Reading(row['observation_id'], source, row['native_id'], row['kind'], metric, value, unit,
                   normalized, normalized_unit, error, bound, row['observed_at'], row['received_at'],
                   quality, tuple(row['parents']), tuple(roots), valid_until)


@dataclass(frozen=True)
class Batch:
    digest: str
    batch_id: str
    revision: int
    binding: dict
    sources: tuple[Source, ...]
    readings: tuple[Reading, ...]

    def latest(self, reference_time):
        """Latest sample per stream, including invalid samples, before the incident."""
        end = time_ns(reference_time)
        latest = {}
        for item in self.readings:
            at = item.observed_ns
            if 0 <= end - at <= 86400 * 10**9:
                key = item.source.source_id, item.metric
                latest[key] = max(at, latest.get(key, at))
        return latest

    def pin(self, record):
        capture = record['source_capture_time']
        reference = capture or record['reported_at']
        end = time_ns(reference)
        coverage = {s.source_id: [] for s in self.sources}
        alarms = {}
        for item in self.readings:
            key = item.source.source_id
            coverage[key].append(item)
            if item.metric == 'alarm' and 0 <= end - item.observed_ns <= 86400 * 10**9:
                if key not in alarms or item.observed_ns >= alarms[key].observed_ns:
                    alarms[key] = item
        sources = []
        for source in self.sources:
            items = coverage[source.source_id]
            alarm = alarms.get(source.source_id)
            sources.append(dict(asdict(source), metrics=list(source.metrics),
                                alarm_at=alarm.observed_at if alarm else None,
                                start=min(items, key=lambda r: r.observed_ns).observed_at if items else None,
                                end=max(items, key=lambda r: r.observed_ns).observed_at if items else None))
        return dict(**self.binding, digest=self.digest, revision=self.revision,
                    catalog_version=CATALOG['version'], sources=sources, reference_time=reference,
                    time_basis='capture' if capture else 'report_context')


def parse(raw):
    require(isinstance(raw, bytes) and 0 < len(raw) <= MAX_BYTES, 'invalid batch size')
    try:
        obj = json.loads(raw.decode('utf8'), object_pairs_hook=unique)
        fields(obj, ('schema_version', 'batch_id', 'revision', 'catalog_version', 'binding',
                     'sources', 'observations'))
        require(type(obj['schema_version']) is int and obj['schema_version'] == 1)
        require(type(obj['revision']) is int and 0 < obj['revision'] < 2**63)
        identifier(obj['batch_id'])
        binding = obj['binding']
        fields(binding, BINDING_KEYS)
        require(all(isinstance(v, str) and 0 < len(v.strip()) <= 100 for v in binding.values()))
        require(re.fullmatch('[0-9a-f]{64}', binding['sha256']))
        section = section_for(binding['inspection_point_id'])
        require(section and obj['catalog_version'] == CATALOG['version'])
        require(isinstance(obj['sources'], list) and 1 <= len(obj['sources']) <= 64)
        sources = {}
        for item in obj['sources']:
            source = Source.parse(item, section)
            require(source.source_id not in sources, 'duplicate source')
            sources[source.source_id] = source
        items = obj['observations']
        require(isinstance(items, list) and len(items) <= MAX_RECORDS)
        records, natives, graph = {}, set(), TopologicalSorter()
        for item in items:
            key = identifier(item['observation_id'])
            require(key.startswith('SN-') and key not in records, 'invalid observation ID')
            native = (item['source_id'], item['native_id'])
            require(native not in natives, 'duplicate native ID')
            natives.add(native)
            parents = item['parents']
            require(isinstance(parents, list) and len(parents) <= 8 and len(set(parents)) == len(parents))
            graph.add(key, *parents)
            records[key] = item
        validated = {}
        for key in graph.static_order():
            item = records[key]
            validated[key] = normalize(item, sources[item['source_id']], [validated[p] for p in item['parents']])
        return Batch(hashlib.sha256(raw).hexdigest(), obj['batch_id'], obj['revision'], binding,
                     tuple(sources.values()), tuple(validated[k] for k in sorted(validated)))
    except (KeyError, TypeError, AttributeError, RecursionError, OverflowError, ValueError):
        # Do not put untrusted fields, paths or native parser errors into logs.
        raise ValueError('invalid sensor batch v1') from None
