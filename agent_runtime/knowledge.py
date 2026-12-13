"""Field context and permission checks shared by retrieval, model dispatch and human gates."""

import sqlite3
from contextlib import ExitStack, contextmanager

from incident_agents.analysis import assessment, knowledge_records, validate_plan
from incident_agents.contracts import ContractError, Message
from incident_agents.grounding import check_support
from incident_agents.sense import evidence_records
from roadwatch_rag import RagError
from roadwatch_spatial.catalog import ASSETS, semantic

from .history import project_history

STALE = '引用依据已失效、存在冲突或权限发生变化，请转人工复核'


class KnowledgeDenied(ContractError):
    category = 'knowledge_transmission_denied'


def governed(state):
    return state.get('knowledge_policy') == 2 and not state['fixture']


def scope(service, state):
    """No model-supplied selector or proximity inference participates in applicability."""
    row = service.evidence.incident_record(state['incident_id'])
    location = state['location']
    if (
        not row
        or row['evidence_id'] != state['evidence_id']
        or row['inspection_point_id'] != location
        or row['robot_id'] != state['robot_id']
        or (row['source_type'] == 'mock_robot') != state['fixture']
    ):
        raise ContractError('Invalid incident scope')
    bound = semantic(location, state['fixture'])
    assets = {location} if bound and location in ASSETS else set()
    spatial = set()
    if state.get('spatial_pin') and bound:
        _, associations = service.spatial.resolve(state)
        if any(a['evidence_id'] == state['evidence_id'] for a in associations):
            spatial.add(bound['section_id'])
    pin = state.get('sensor_pin')
    if pin and service.sensors and service.sensors.resolve(state):
        known = {(s['source_id'], s['asset_id']) for s in pin['sources'] if s['ready']}
        for msg in state['messages']:
            if msg['kind'] != 'evidence_bundle' or msg['sender'] != 'sense':
                continue
            for item in msg['payload']['observations']:
                meta = item.get('metadata', {})
                if (
                    item['status'] == 'available'
                    and item['fixture'] == state['fixture']
                    and meta.get('batch_digest') == pin['digest']
                    and (meta.get('source_id'), meta.get('asset_id')) in known
                ):
                    assets.add(meta['asset_id'])
    return dict(
        locations=[location],
        categories=[row['category']],
        asset_ids=sorted(assets),
        spatial_ids=sorted(spatial),
    )


def authorize(service, db, state, records):
    url = service.settings['model.base_url'].rstrip('/')
    if not url or service.settings['model.trusted_base_url'].rstrip('/') != url:
        return False
    return service.rag().valid(
        db, records, scope(service, state), endpoint=url, require_permission=True,
        include_fixture=state['fixture'], legacy=state.get('knowledge_policy') != 2,
        exclude_incident_id=state['incident_id'],
    )


@contextmanager
def projection(service, state, inputs):
    """Resolve all copies against the journal, and send only a bounded excerpt once."""
    history = tuple(Message(**m) for m in state['messages'])
    knowledge = knowledge_records(assessment(history) if governed(state) else history)
    supplied = inputs.get('knowledge', []) + inputs.get('latest_message', {}).get('excerpts', [])
    if any(knowledge.get(h.get('id')) != h for h in supplied):
        raise KnowledgeDenied('知识快照不匹配')
    # Only public bundled demonstrations have no private transmission rights.
    managed = {
        h['id']: h
        for h in supplied
        if not (state['fixture'] and h['fixture'] and h['document_id'].startswith(('KB-', 'HIS-')))
    }

    def project(value):
        if isinstance(value, dict):
            if 'document_id' in value and 'text' in value:
                if value not in supplied:
                    raise KnowledgeDenied('知识快照不匹配')
                if value['id'] in managed and value['id'].endswith('#1'):
                    return {'id': value['id'], 'fixture': value['fixture']}
                return {k: value[k] for k in ('id', 'text', 'role', 'fixture', 'category') if k in value}
            return {k: project(v) for k, v in value.items() if k not in ('matches', 'excerpts')}
        if isinstance(value, list):
            return [project(v) for v in value]
        return value

    # History is local evidence for this check. Only the current turn's explicit
    # inputs may go on the wire, even if a caller adds a raw journal for context.
    safe = project({k: v for k, v in inputs.items() if k not in ('history', 'messages', 'previous_messages')})
    if 'excerpts' in inputs.get('latest_message', {}):
        safe['latest_message']['excerpts'] = [k['id'] for k in inputs['latest_message']['excerpts']]
    with ExitStack() as locks:
        if managed:
            try:
                db = locks.enter_context(service.rag()._db(write=True))
                if not authorize(service, db, state, managed.values()):
                    raise KnowledgeDenied('资料未授权发送至当前模型或已失效，请人工复核')
            except (RagError, sqlite3.Error, OSError):
                raise KnowledgeDenied('无法核对知识授权，请人工复核') from None
        yield project_history(service, state, safe)


def decision_valid(service, locks, state, payload):
    """Serialize release changes with the operations commit, including after recovery."""
    try:
        messages = tuple(Message(**m) for m in state['messages'])
        records = knowledge_records(assessment(messages))
        observed = evidence_records(messages)
        if 'steps' in payload:
            if payload.get('version') != 2:
                return False
            validate_plan(payload, observed, records)
        else:
            check_support(payload, observed, records)
        # Verify original files again, even when recovering a committed decision.
        photos = {o.id: o.record() for o in service.observations(state)}
        if not photos or any(photos.get(k) != o for k, o in observed.items() if o['source'] == 'photo'):
            return False
        db = locks.enter_context(service.rag()._db(write=True))
        return authorize(service, db, state, [records[k] for k in payload['knowledge_refs']])
    except (RagError, sqlite3.Error, KeyError, OSError, ValueError):
        return False
