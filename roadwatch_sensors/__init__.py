"""Pinned, in-process reads. Discovery and preflight use only bounded session metadata."""
from dataclasses import dataclass

from incident_agents.contracts import EvidenceQuery, Observation
from roadwatch_spatial.catalog import CATALOG
from .contracts import FAMILIES, time_ns
from .store import SensorStore
from .fusion import correlate


def scoped(state):
    pin = state.get('sensor_pin')
    return bool(state['fixture'] and pin and pin['event_id'] == state['incident_id']
                and pin['robot_id'] == state['robot_id'] and pin['evidence_id'] == state['evidence_id']
                and pin['inspection_point_id'] == state['location']
                and pin['catalog_version'] == CATALOG['version'])


def discovery(state, family):
    if not scoped(state):
        return {}
    pin = state['sensor_pin']
    return dict(reference_time=pin['reference_time'], time_basis=pin['time_basis'],
                catalog_version=pin['catalog_version'], lookback_s=86400,
                sources=[s for s in pin['sources'] if s['category'] == family])


def readiness(state, family):
    if not state.get('sensor_pin'):
        return 'sensor_unavailable'
    if not scoped(state):
        return 'scope'
    sources = discovery(state, family)['sources']
    return '' if any(s['ready'] for s in sources) else 'sensor_unavailable'


def select(state, query):
    """A selector is one declared metric or *, optionally narrowed to a registered asset."""
    family = query.source
    try:
        start, end = time_ns(query.start), time_ns(query.end)
    except (TypeError, ValueError, OverflowError):
        return (), 'invalid_arguments', 'window'
    try:
        metric, asset = query.sensor_selector()
    except ValueError:
        return (), 'invalid_arguments', 'selector'
    if family not in FAMILIES or metric != '*' and metric not in FAMILIES[family]:
        return (), 'unsupported', 'measurement'
    if query.location != state['location'] or not scoped(state):
        return (), 'denied', 'scope'
    reference = time_ns(state['sensor_pin']['reference_time'])
    if not reference - 86400 * 10**9 <= start < end <= reference:
        return (), 'invalid_arguments', 'window'
    sources = discovery(state, family)['sources']
    if asset:
        sources = [s for s in sources if asset == s['asset_id']]
        if not sources:
            return (), 'denied', 'scope'
    sources = [s for s in sources if metric == '*' or metric in s['metrics']]
    if not sources:
        return (), 'unsupported', 'measurement'
    if not any(s['ready'] for s in sources):
        return (), 'unavailable', 'sensor_unavailable'
    return sources, '', ''


def accumulated(state):
    return {o['id']: o for msg in state['messages'] if msg['kind'] == 'evidence_bundle'
            for o in msg['payload']['observations']}


def remaining_items(state):
    # Preserve a slot for mandatory photographic feedback.
    return max(0, state['limits']['evidence_items'] - len(accumulated(state)) - 1)


@dataclass(frozen=True)
class QueryResult:
    outcome: str
    reason: str
    readings: tuple[Observation, ...]
    data: dict


class SensorService(SensorStore):
    def __init__(self, evidence, spatial):
        super().__init__(evidence)
        self.spatial = spatial

    def query(self, state, query: EvidenceQuery):
        sources, outcome, reason = select(state, query)
        if reason:
            return QueryResult(outcome, reason, (), {})
        batch = self.resolve(state)
        data = dict(selector=query.question, start=query.start, end=query.end)
        if batch is None:
            return QueryResult('unavailable', 'batch_unavailable', (), data)
        pin = state['sensor_pin']
        start, end = time_ns(query.start), time_ns(query.end)
        metric = query.question.partition('@')[0]
        ready = {s['source_id'] for s in sources if s['ready']}
        items = [r for r in batch.readings if r.source.source_id in ready
                 and (metric == '*' or r.metric == metric) and start <= time_ns(r.observed_at) <= end]
        returned = {r.source.source_id for r in items}
        data['source_gaps'] = [dict(kind='no_samples' if s['ready'] else 'sensor_unavailable',
                                    source_id=s['source_id'], selector=query.question)
                               for s in sources if s['source_id'] not in returned]
        if not items:
            data['gaps'] = data['source_gaps']
            return QueryResult('empty', 'no_samples', (), data)
        prior = accumulated(state)
        capacity = remaining_items(state)
        selected = []
        # Prefer current samples from each stream over a high-frequency source's history.
        items.sort(key=lambda r: (-time_ns(r.observed_at), r.observation_id))
        streams = set()
        current, history = [], []
        for item in items:
            key = item.source.source_id, item.metric
            (history if key in streams else current).append(item)
            streams.add(key)
        for item in current + history:
            if item.observation_id not in prior:
                if not capacity:
                    continue
                capacity -= 1
            selected.append(item.project(pin))
        data['truncated'] = len(selected) < len(items)
        if not selected:
            return QueryResult('denied', 'item_limit', (), data)
        readings = tuple(sorted(selected, key=lambda r: (time_ns(r.observed_at), r.id)))
        records = [r.record() for r in readings]
        prior.update({r['id']: r for r in records})
        fusion = correlate(pin, prior.values(), ())
        ids = {r.id for r in readings}
        comparisons = [c for c in fusion['comparisons'] if ids.intersection(c['evidence_refs'])]
        gaps = [g for g in fusion['gaps'] if not g.get('evidence_refs') or ids.intersection(g['evidence_refs'])]
        gaps.extend(data['source_gaps'])
        if data['truncated']:
            gaps.append(dict(kind='item_limit'))
        data.update(observations=records, comparisons=comparisons, gaps=gaps,
                    reference_time=pin['reference_time'], time_basis=pin['time_basis'])
        # No model-supplied coordinates. Map lookup is optional and stays out of the stable record.
        registered = {}
        data['spatial_required'] = bool(state.get('spatial_pin'))
        if state.get('spatial_pin'):
            spatial, _ = self.spatial.resolve(state)
            if spatial:
                registered = {a['id']: spatial.pin['sha256'] for a in spatial.assets}
        data['assets'] = [dict(id=asset, catalog_version=pin['catalog_version'],
                               spatial_digest=registered.get(asset))
                          for asset in sorted({r.metadata['asset_id'] for r in readings})]
        if any(c['kind'] in ('conflict', 'incompatible') for c in comparisons):
            outcome = 'conflict'
        elif all(r.status == 'invalid' for r in readings):
            outcome = 'invalid_quality'
        elif all(r.status != 'available' for r in readings):
            outcome = 'stale'
        else:
            outcome = 'success'
        return QueryResult(outcome, '', readings, data)
