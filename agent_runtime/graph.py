"""Durable, single-path graph over the RoadWatch domain message contract."""

from dataclasses import asdict
from typing import TypedDict
from uuid import uuid4

from langgraph.graph import StateGraph, START, END
from langgraph.types import interrupt

from incident_agents import sense_turn, analysis_turn, handle_turn, summarize_turn
from incident_agents.contracts import ContractError, IncidentContext, Message, reply
from incident_agents.sense import evidence_records
from roadwatch_rag.store import validate_lesson
from roadwatch_sensors import correlate, remaining_items
from .policy import review_reason
from .knowledge import governed, KnowledgeDenied
from .provider import ModelError
from .tools import Context, Request


class IncidentState(TypedDict, total=False):
    session_id: str
    incident_id: str
    evidence_id: str
    location: str
    risk: str
    fixture: bool
    messages: list[dict]
    lesson_id: str
    review_reason: str
    limits: dict
    robot_id: str
    tool_results: list[dict]
    spatial_pin: dict
    sensor_pin: dict
    knowledge_policy: int
    mission_binding: dict


def initial_state(session, record, limits):
    start = Message(record['event_id'], uuid4().hex, 'operator', 'sense', 'start', '开始现场证据研判')
    return IncidentState(
        session_id=session,
        incident_id=start.incident_id,
        evidence_id=record['evidence_id'],
        location=record['inspection_point_id'],
        robot_id=record.get('robot_id'),
        risk=record['risk_level'],
        fixture=record['source_type'] == 'mock_robot',
        messages=[asdict(start)],
        limits=limits,
    )


def pending(state):
    latest = state['messages'][-1]
    if latest['kind'] == 'evidence_request' and latest['payload'].get('source') == 'photo':
        return {'actions': ['supply_photo', 'request_review'], 'reason': latest['text']}
    if latest['kind'] == 'work_order' and latest['payload']['status'] in ('rejected', 'needs_review'):
        return {'actions': ['record_review'], 'reason': '登记人工复核结论并结束本次会话'}
    if latest['kind'] == 'needs_review' and any(
            m['kind'] == 'work_order' for m in state['messages']):
        return {'actions': ['record_review'], 'reason': latest['text']}
    if state.get('review_reason') or latest['kind'] in ('needs_review', 'no_action'):
        return {
            'actions': ['reassess', 'record_review'],
            'reason': state.get('review_reason') or latest['text'],
        }
    order = latest['payload']
    actions = {
        'draft': ['approve', 'reject'],
        'approved': ['acknowledge'],
        'acknowledged': ['feedback'],
        'awaiting_acceptance': ['accept', 'return_for_followup'],
    }
    return {
        'actions': [*actions[order['status']], 'request_review'],
        'work_order_id': order['order_id'],
        'expected_version': len(order['receipts']) + 1,
    }


def build_graph(service, saver):
    graph = StateGraph(IncidentState)

    def invalid_lesson(state):
        reason = '候选经验不符合存储要求，请人工复核并登记结论'
        review = reply(Message(**state['messages'][-1]), 'operator', 'needs_review', reason,
                       dict(severity='unassessed', evidence_refs=[], gaps=['invalid_lesson']))
        return dict(messages=[*state['messages'], asdict(review)], review_reason=reason)

    def turn(name, state):
        history = tuple(Message(**m) for m in state['messages'])
        incoming = history[-1]
        events = []
        outcomes = list(state.get('tool_results', ()))
        observations = ()
        readings = ()
        limits = state['limits']
        budgets = {}
        catalog = ()
        pin = state.get('sensor_pin')
        fusion = {}

        def invoke(tool, arguments=None, message=incoming):
            ctx = Context(state, name, message, events)
            result = service.registry.invoke(ctx, Request(tool, arguments or {}))
            projection = result.public()
            if tool.startswith('sensor.'):
                # Readings live in evidence bundles. Do not repeat them in every model request.
                projection['data'] = {k: v for k, v in result.data.items()
                                      if k in ('selector', 'truncated', 'start', 'end', 'source_gaps')}
                if pin:
                    projection['data'].update(selector=message.payload['question'], start=message.payload['start'],
                                              end=message.payload['end'])
            outcomes.append(dict(tool=tool, **projection))
            return result

        if name == 'sense':
            if incoming.kind == 'start':
                observations = invoke('evidence.load').observations
                if not observations:
                    raise ContractError('事件图像不可用')
            elif 'operation' in incoming.payload:
                invoke(incoming.payload['operation'])
            else:
                readings = invoke('sensor.' + incoming.payload['source'], incoming.payload).observations
        if pin and name in ('analysis', 'summarize'):
            records = evidence_records(history)
            has_readings = any(o['source'] != 'photo' for o in records.values())
            batch = service.sensors.resolve(state) if has_readings and service.sensors else None
            if has_readings and not batch:
                if name == 'summarize':
                    raise ContractError('绑定的传感记录不可用，请恢复原批次后重试')
                reason = '绑定的传感记录不可用，需要人工复核'
                review = reply(incoming, 'operator', 'needs_review', reason, dict(
                    severity='unassessed', evidence_refs=[], gaps=[reason]))
                return dict(messages=[*state['messages'], asdict(review)], review_reason=reason)
            fusion = correlate(pin, records.values(), outcomes, batch=batch)
        if name == 'analysis':
            catalog = tuple(service.registry.discover('analysis', state))
            budgets = {
                'evidence': max(0, limits['evidence'] - sum(m.kind == 'evidence_request' for m in history)),
                'knowledge': max(0, limits['knowledge'] - sum(m.kind == 'knowledge_result' for m in history)),
                'tools': service.remaining_tools(state),
            }
            # Recheck SHA-256 and byte limits immediately before every vision call.
            observations = service.observations(state)
            if pin:
                budgets['sensor_items'] = remaining_items(state)
        context = IncidentContext(
            state['incident_id'], state['evidence_id'], state['location'], observations, history,
            limits['evidence'], catalog, tuple(outcomes), budgets, fusion, pin or {}, governed(state),
        )
        reason = ''
        if name == 'sense':
            result = sense_turn(context, incoming, lambda query: readings)
        elif name == 'analysis' and incoming.kind == 'knowledge_result' and incoming.payload.get('outcome') in (
                'conflict', 'integrity_failure', 'index_not_ready', 'service_error', 'no_corpus'):
            reason = incoming.text
            result = reply(incoming, 'operator', 'needs_review', reason, dict(
                severity='unassessed', evidence_refs=[], gaps=[incoming.payload['outcome']]))
        elif name == 'analysis':
            try:
                result = analysis_turn(context, incoming, service.model(name, state))
            except (ContractError, ModelError) as exc:
                if isinstance(exc, ModelError) and exc.category != 'schema_validation_error':
                    raise
                if not context.governed and not isinstance(exc, KnowledgeDenied):
                    raise
                reason = str(exc) if isinstance(exc, KnowledgeDenied) else '依据不足或引用、建议未通过校验，请人工复核'
                result = reply(incoming, 'operator', 'needs_review', reason, dict(
                    severity='unassessed', evidence_refs=[], gaps=[getattr(exc, 'category', 'invalid_support')]))
            reason = reason or review_reason(result, history, state, fusion)
            if (pin or context.governed) and reason and result.kind in ('plan', 'no_action'):
                result = reply(incoming, 'operator', 'needs_review', reason, dict(
                    severity=result.payload['severity'], evidence_refs=result.payload['evidence_refs'],
                    gaps=[reason]))
            if result.kind == 'evidence_request' and result.payload.get('source') == 'photo':
                if invoke('photo.request', message=result).outcome != 'success':
                    raise ContractError('人工补拍申请无效')
        elif name == 'rag':
            found = invoke('knowledge.search', incoming.payload)
            failure = {'excerpts': []}
            if state.get('knowledge_policy') == 2:
                failure.update(contract='2', outcome=found.reason or 'service_error', matches=[])
            result = found.answer or reply(incoming, 'analysis', 'knowledge_result', found.summary, failure)
        elif name == 'handle':
            result = handle_turn(context, incoming)
        elif name == 'summarize':
            try:
                result = summarize_turn(context, incoming, service.model(name, state))
            except KnowledgeDenied as exc:
                reason = str(exc)
                result = reply(incoming, 'operator', 'needs_review', reason, dict(
                    severity='unassessed', evidence_refs=[], gaps=[exc.category]))
            else:
                try:
                    validate_lesson(result.payload['lesson_candidate'])
                except ValueError:
                    return invalid_lesson(state)
        elif name == 'submit_lesson':
            lesson = invoke('lesson.submit')
            if lesson.outcome != 'success':
                raise ContractError('候选经验尚未获准登记')
            return {'lesson_id': lesson.data['lesson_id'], '_tool_events': events}
        else:
            raise ContractError('Unknown agent')
        return {'messages': [*state['messages'], asdict(result)], 'review_reason': reason,
                'tool_results': outcomes, '_tool_events': events}

    def human(state):
        action = interrupt(pending(state))
        return service.run('human', state, lambda: apply_action(state, action))

    def apply_action(state, action):
        prior = Message(**state['messages'][-1])
        if action['action'] == 'record_review':
            msg = Message(
                prior.incident_id,
                action['action_id'],
                'operator',
                'operator',
                'review_record',
                action['note'],
                reply_to=prior.id,
            )
        elif prior.kind == 'evidence_request' and action['action'] == 'request_review':
            msg = Message(
                prior.incident_id,
                action['action_id'],
                'operator',
                'operator',
                'needs_review',
                action['note'],
                reply_to=prior.id,
            )
        elif action['action'] in ('reassess', 'supply_photo'):
            msg = Message(
                prior.incident_id,
                action['action_id'],
                'operator',
                'sense',
                'start',
                action['note'],
                reply_to=prior.id,
            )
        else:
            msg = Message(
                prior.incident_id,
                action['action_id'],
                'operator',
                'handle',
                'work_update',
                action['note'],
                action['update'],
                prior.id,
            )
        return {'messages': [*state['messages'], asdict(msg)], 'review_reason': ''}

    def route(state):
        if state.get('review_reason'):
            return 'human'
        m = state['messages'][-1]
        if m['kind'] == 'work_order' and m['payload']['status'] in ('rejected', 'needs_review'):
            return 'human'
        if m['kind'] == 'evidence_request' and m['payload'].get('source') == 'photo':
            return 'human'
        routes = {
            ('operator', 'review_record'): END,
            ('sense', 'start'): 'sense',
            ('sense', 'evidence_request'): 'sense',
            ('analysis', 'evidence_bundle'): 'analysis',
            ('analysis', 'knowledge_result'): 'analysis',
            ('rag', 'knowledge_request'): 'rag',
            ('handle', 'plan'): 'handle',
            ('handle', 'work_update'): 'handle',
            ('operator', 'work_order'): 'human',
            ('summarize', 'work_order'): 'summarize',
            ('operator', 'no_action'): 'human',
            ('operator', 'needs_review'): 'human',
            ('operator', 'incident_report'): 'submit_lesson',
        }
        return routes[m['recipient'], m['kind']]

    for name in ('sense', 'analysis', 'rag', 'handle', 'summarize'):

        def execute(state, name=name):
            return service.run(name, state, lambda: turn(name, state))

        graph.add_node(name, execute)
        graph.add_conditional_edges(name, route)
    graph.add_node('human', human)
    graph.add_conditional_edges('human', route)

    def submit(state):
        # A legacy checkpoint may already contain an unstorable report.
        try:
            validate_lesson(state['messages'][-1]['payload']['lesson_candidate'])
        except (KeyError, TypeError, ValueError):
            return invalid_lesson(state)
        return service.run('submit_lesson', state, lambda: turn('submit_lesson', state))

    graph.add_node('submit_lesson', submit)
    graph.add_conditional_edges('submit_lesson', lambda s: 'human' if s.get('review_reason') else END)
    graph.add_edge(START, 'sense')
    return graph.compile(checkpointer=saver)
