"""Deterministic comparisons of scoped evidence. No threshold or causal inference."""
from collections import defaultdict
from decimal import Decimal
from itertools import combinations

from incident_agents.contracts import sensor_key

from .contracts import time_ns


def compare(left, right):
    a, b = left['metadata'], right['metadata']
    x, y = a['normalized_value'], b['normalized_value']
    if a['normalized_unit'] != b['normalized_unit']:
        return 'incompatible'
    # The export supplies no synchronization tolerance. Freshness alone cannot
    # establish that two independent samples describe the same instant.
    if time_ns(left['observed_at']) != time_ns(right['observed_at']):
        return 'unaligned'
    if x != y:
        if isinstance(x, str):
            return 'conflict'
        bounds = a['normalized_uncertainty'], b['normalized_uncertainty']
        if None in bounds:
            return 'unresolved'
        if abs(Decimal(str(x)) - Decimal(str(y))) > sum(Decimal(str(v)) for v in bounds):
            return 'conflict'
    if a['source_id'] == b['source_id'] or set(a['roots']).intersection(b['roots']):
        return 'shared_source'
    return 'corroborated'


def correlate(pin, records, results, *, batch=None):
    facts, comparisons, uncertainties, gaps = [], [], [], []
    series = defaultdict(list)
    by_condition = defaultdict(list)
    current = set()
    latest_by_stream = batch.latest(pin['reference_time']) if batch else {}
    checked = {sensor_key(r['tool'], r['data']): r for r in results if r['tool'].startswith('sensor.')}
    for result in checked.values():
        tool = result['tool']
        data = result['data']
        if result['outcome'] not in ('success', 'conflict'):
            gaps.append(dict(kind=result['reason'] or result['outcome'], tool=tool,
                             selector=data.get('selector'), start=data.get('start'), end=data.get('end')))
        gaps.extend(data.get('source_gaps', []))
        if data.get('truncated'):
            gaps.append(dict(kind='item_limit', tool=tool))
    if pin['time_basis'] == 'report_context':
        uncertainties.append(dict(kind='capture_time_unknown'))
    for record in records:
        meta = record.get('metadata', {})
        if meta.get('batch_digest') != pin['digest']:
            continue
        facts.append(dict(id=record['id'], metric=meta['metric'], asset_id=meta['asset_id'],
                          alarm_code=meta['alarm_code'], source_id=meta['source_id'],
                          value=meta['normalized_value'], unit=meta['normalized_unit'],
                          observed_at=record['observed_at'], status=record['status']))
        series[(meta['asset_id'], meta['metric'], meta['source_id'])].append(record)
    if not facts and not gaps:
        gaps.append(dict(kind='no_readings'))
    for source in pin['sources']:
        # An explicit alarm cannot disappear from review by selecting only a different metric.
        latest = source.get('alarm_at')
        if latest and not any(time_ns(r['observed_at']) == time_ns(latest) for r in series.get(
                (source['asset_id'], 'alarm', source['source_id']), ())):
            gaps.append(dict(kind='alarm_unchecked', source_id=source['source_id']))
    for (asset, metric, source), items in series.items():
        items.sort(key=lambda r: (time_ns(r['observed_at']), r['id']))
        latest = latest_by_stream.get((source, metric))
        if latest != time_ns(items[-1]['observed_at']):
            gaps.append(dict(kind='latest_unchecked', source_id=source, metric=metric))
        previous = None
        for r in items:
            at = time_ns(r['observed_at'])
            if r['status'] != 'available':
                issue = dict(kind=r['status'], evidence_refs=[r['id']])
                uncertainties.append(issue)
                if at == latest:
                    gaps.append(issue)
            if r['status'] == 'invalid':
                continue
            if previous and time_ns(previous['observed_at']) < at:
                a, b = previous['metadata'], r['metadata']
                change = dict(kind='history', evidence_refs=[previous['id'], r['id']])
                if a['normalized_unit'] != b['normalized_unit']:
                    change['kind'] = 'incompatible'
                    gaps.append(change)
                elif isinstance(b['normalized_value'], str):
                    change.update(kind='transition', before=a['value'], after=b['value'])
                else:
                    change.update(before=a['normalized_value'], after=b['normalized_value'],
                                  unit=b['normalized_unit'])
                comparisons.append(change)
            previous = r
            by_condition[(asset, metric, r['metadata']['alarm_code'])].append(r)
            if at == latest and r['status'] == 'available':
                current.add(r['id'])
    for (_, metric, _), items in by_condition.items():
        confirmed = set()
        for left, right in combinations(items, 2):
            refs = [left['id'], right['id']]
            historical = not current.issuperset(refs)
            if historical and time_ns(left['observed_at']) != time_ns(right['observed_at']):
                continue
            kind = compare(left, right)
            # Earlier simultaneous contradictions remain inspectable. They must
            # never count as independent confirmation of a current alarm.
            if historical and kind in ('corroborated', 'shared_source'):
                continue
            comparison = dict(kind=kind, evidence_refs=refs)
            comparisons.append(comparison)
            if kind in ('conflict', 'incompatible', 'unresolved', 'unaligned'):
                gaps.append(comparison)
            if kind in ('unresolved', 'unaligned'):
                uncertainties.append(comparison)
            if kind == 'corroborated':
                confirmed.update(refs)
        if metric == 'alarm':
            for item in items:
                if item['id'] in current and item['metadata']['value'] == 'active' and item['id'] not in confirmed:
                    gaps.append(dict(kind='uncorroborated_alarm', evidence_refs=[item['id']]))
    for fact in facts:
        fact['current'] = fact['id'] in current
    verification = []
    if gaps:
        verification.append('核实缺口涉及的来源、时钟、单位及质量，补查同资产的独立观测。')
    if pin['time_basis'] == 'report_context':
        verification.append('核对原图采集时刻。上报时间仅提供事件背景。')
    return dict(reference_time=pin['reference_time'], time_basis=pin['time_basis'], facts=facts,
                comparisons=comparisons, uncertainties=uncertainties, gaps=gaps, verification=verification)
