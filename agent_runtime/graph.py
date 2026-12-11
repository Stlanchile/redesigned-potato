"""Durable, single-path graph over the RoadWatch domain message contract."""

import sqlite3
from dataclasses import asdict
from typing import TypedDict
from uuid import uuid4

from langgraph.graph import StateGraph, START, END
from langgraph.types import interrupt

from incident_agents import sense_turn, analysis_turn, handle_turn, summarize_turn
from incident_agents.contracts import ContractError, IncidentContext, Message, reply
from .policy import review_reason
from roadwatch_rag import RagError, EmbeddingError, IndexNotReady, answer_request
from roadwatch_rag.store import NoEligibleKnowledge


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


def initial_state(session, record, limits):
    start = Message(record['event_id'], uuid4().hex, 'operator', 'sense', 'start', '开始现场证据研判')
    return IncidentState(
        session_id=session,
        incident_id=start.incident_id,
        evidence_id=record['evidence_id'],
        location=record['inspection_point_id'],
        risk=record['risk_level'],
        fixture=record['source_type'] == 'mock_robot',
        messages=[asdict(start)],
        limits=limits,
    )


def pending(state):
    latest = state['messages'][-1]
    if latest['kind'] == 'evidence_request' and latest['payload']['source'] == 'photo':
        return {'actions': ['supply_photo', 'request_review'], 'reason': latest['text']}
    if latest['kind'] == 'work_order' and latest['payload']['status'] in ('rejected', 'needs_review'):
        return {'actions': ['record_review'], 'reason': '登记人工复核结论并结束本次会话'}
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

    def turn(name, state):
        history = tuple(Message(**m) for m in state['messages'])
        incoming = history[-1]
        observations = service.observations(state) if name in ('sense', 'analysis') else ()
        context = IncidentContext(
            state['incident_id'],
            state['evidence_id'],
            state['location'],
            observations,
            history,
            state['limits']['evidence'],
        )
        reason = ''
        if name == 'sense':
            result = sense_turn(context, incoming, service.read)
        elif name == 'analysis':
            result = analysis_turn(context, incoming, service.model(name, state))
            reason = review_reason(result, history, state)
        elif name == 'rag':
            try:
                result = answer_request(
                    service.rag(), incoming, include_fixture=state['fixture'], require_corpus=True
                )
            except (RagError, sqlite3.Error) as exc:
                reasons = {
                    IndexNotReady: '知识索引尚未初始化',
                    NoEligibleKnowledge: '知识库缺少可用的已审核资料',
                    EmbeddingError: 'Embedding 服务不可用',
                }
                detail = reasons.get(type(exc), '知识库暂不可用')
                if isinstance(exc, EmbeddingError) and str(exc) == 'data_policy_denied':
                    detail = '部署策略未授权发送检索资料'
                result = reply(incoming, 'analysis', 'knowledge_result', detail, {'excerpts': []})
        elif name == 'handle':
            result = handle_turn(context, incoming)
        elif name == 'summarize':
            result = summarize_turn(context, incoming, service.model(name, state))
        else:
            raise ContractError('Unknown agent')
        return {'messages': [*state['messages'], asdict(result)], 'review_reason': reason}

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
        if m['kind'] == 'evidence_request' and m['payload']['source'] == 'photo':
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
    graph.add_node(
        'submit_lesson',
        lambda s: service.run(
            'submit_lesson',
            s,
            lambda: {
                'lesson_id': service.rag().submit_lesson(s['messages'][-1]['payload']['lesson_candidate'])
            },
        ),
    )
    graph.add_edge('submit_lesson', END)
    graph.add_edge(START, 'sense')
    return graph.compile(checkpointer=saver)
