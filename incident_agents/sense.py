"""Collect and label evidence for Analysis through a read-only adapter."""

from .contracts import (
    SOURCES, STRING, ContractError, EvidenceQuery, EvidenceReader, EvidenceUnavailable,
    IncidentContext, Message, Observation, choices, instant, object_schema, reply, validate,
)


OPERATIONS = ('inspection.context', 'spatial.snapshot', 'incident.history', 'mission.history', 'robot.status', 'work_order.status')
OPERATION = object_schema(operation=choices(*OPERATIONS))
QUERY = object_schema(source=choices(*SOURCES),
                      location=STRING, start=STRING, end=STRING,
                      question=STRING)


def sense_turn(context: IncidentContext, incoming: Message,
               read: EvidenceReader | None = None) -> Message:
    """Return observed facts and gaps. Source adapters supply sensor summaries."""
    context.check(incoming, 'sense', ('operator', 'start'), ('analysis', 'evidence_request'))
    gaps = []
    sensor_result = None
    if incoming.kind == 'start':
        observations = [o for o in context.initial_evidence if o.source in ('photo', 'lidar')]
        for source in ('photo', 'lidar'):
            if not any(o.source == source for o in observations):
                gaps.append({'source': source, 'status': 'missing', 'detail': '未随事件上报'})
    elif 'operation' in incoming.payload:
        validate(OPERATION, incoming.payload)
        if not context.operational_results:
            raise ContractError('Missing operational result')
        outcome = context.operational_results[-1]
        if outcome['tool'] != incoming.payload['operation']:
            raise ContractError('Operational result mismatch')
        return reply(incoming, 'analysis', 'evidence_bundle', outcome['summary'], {
            'evidence_id': context.evidence_id, 'observations': [], 'gaps': [],
            'operational_result': outcome,
        })
    else:
        validate(QUERY, incoming.payload)
        query = EvidenceQuery(**incoming.payload)
        if not context.location or query.location != context.location:
            raise ContractError('Evidence request must use the incident location')
        observations = []
        try:
            readings = read(query) if read is not None else ()
        except EvidenceUnavailable:
            readings = ()
        if context.sensor_pin:
            sensor_result = context.operational_results[-1]
            if sensor_result['tool'] != 'sensor.' + query.source:
                raise ContractError('Unexpected sensor result')
            if sensor_result['outcome'] != 'success':
                gaps.append(dict(source=query.source, status=sensor_result['outcome'],
                                 detail=sensor_result['reason'] or sensor_result['summary']))
            if sensor_result['data'].get('truncated'):
                gaps.append(dict(source=query.source, status='item_limit', detail='证据额度不足，未返回全部观测'))
            for gap in sensor_result['data'].get('source_gaps', ()):
                detail = '时段内缺少观测' if gap['kind'] == 'no_samples' else '来源不可用'
                gaps.append(dict(source=query.source, status=gap['kind'], detail=gap['source_id'] + ' · ' + detail))
        for reading in readings:
            if reading.source != query.source or reading.location != query.location:
                raise ContractError('Evidence adapter returned a different source')
            if context.sensor_pin:
                meta = reading.metadata
                if (not reading.fixture or meta.get('batch_digest') != context.sensor_pin['digest']
                        or not any(s['source_id'] == meta.get('source_id') and s['ready']
                                   and s['category'] == query.source and s['asset_id'] == meta.get('asset_id')
                                   and meta.get('metric') in s['metrics'] for s in context.sensor_pin['sources'])):
                    raise ContractError('Sensor evidence outside pinned scope')
            if reading.observed_at is None:
                gaps.append({'source': query.source, 'status': 'missing',
                             'detail': '来源未提供测量时间，无法确认查询范围'})
                continue
            if not instant(query.start) <= instant(reading.observed_at) <= instant(query.end):
                gaps.append({'source': query.source, 'status': 'stale',
                             'detail': '读数超出请求时间窗口'})
                continue
            observations.append(reading)
        if not observations and not gaps:
            gaps.append({'source': query.source, 'status': 'missing', 'detail': '来源不可用或无读数'})

    records = {}
    for observation in observations:
        if observation.id in records and records[observation.id] != observation:
            raise ContractError('Conflicting observations share an ID')
        records[observation.id] = observation
    text = f'已整理 {len(records)} 条证据，记录 {len(gaps)} 项缺口。'
    return reply(incoming, 'analysis', 'evidence_bundle', text, {
        'evidence_id': context.evidence_id,
        'observations': [observation.record() for observation in records.values()],
        'gaps': gaps,
        **({'sensor_result': sensor_result} if sensor_result else {}),
    })


def evidence_records(messages: tuple[Message, ...]) -> dict[str, dict]:
    records: dict[str, dict] = {}
    for message in messages:
        if (message.sender, message.kind) != ('sense', 'evidence_bundle'):
            continue
        for observation in message.payload['observations']:
            key = observation['id']
            if key in records and records[key] != observation:
                raise ContractError('Observation ID changed between rounds')
            records[key] = observation
    return records
