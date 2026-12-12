"""Collect and label evidence for Analysis through a read-only adapter."""

from .contracts import (
    SOURCES, STRING, ContractError, EvidenceQuery, EvidenceReader, EvidenceUnavailable,
    IncidentContext, Message, Observation, choices, instant, object_schema, reply, validate,
)


OPERATIONS = ('inspection.context', 'spatial.snapshot', 'incident.history', 'robot.status', 'work_order.status')
OPERATION = object_schema(operation=choices(*OPERATIONS))
QUERY = object_schema(source=choices(*SOURCES),
                      location=STRING, start=STRING, end=STRING,
                      question=STRING)


def sense_turn(context: IncidentContext, incoming: Message,
               read: EvidenceReader | None = None) -> Message:
    """Return observed facts and gaps. Source adapters supply sensor summaries."""
    context.check(incoming, 'sense', ('operator', 'start'), ('analysis', 'evidence_request'))
    gaps = []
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
        for reading in readings:
            if reading.source != query.source or reading.location != query.location:
                raise ContractError('Evidence adapter returned a different source')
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
