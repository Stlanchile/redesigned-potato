"""Draft an internal work order and track externally supplied progress records."""

from copy import deepcopy

from .analysis import knowledge_records, validate_plan
from .contracts import (
    BOOLEAN, STRING, ContractError, IncidentContext, Message, array, choices, instant, object_schema,
    reply, validate,
)
from .sense import evidence_records


UPDATE = object_schema(order_id=STRING, action=choices(
    'approve', 'acknowledge', 'feedback', 'return_for_followup', 'accept', 'reject', 'request_review',
), actor=STRING, at=STRING, note=STRING, evidence_refs=array(STRING), fixture=BOOLEAN)
TRANSITIONS = {
    ('draft', 'reject'): 'rejected',
    **{(s, 'request_review'): 'needs_review' for s in ('draft', 'approved', 'acknowledged', 'awaiting_acceptance')},
    ('draft', 'approve'): 'approved',
    ('approved', 'acknowledge'): 'acknowledged',
    ('acknowledged', 'feedback'): 'awaiting_acceptance',
    ('awaiting_acceptance', 'return_for_followup'): 'acknowledged',
    ('awaiting_acceptance', 'accept'): 'resolved',
}


def handle_turn(context: IncidentContext, incoming: Message) -> Message:
    context.check(incoming, 'handle', ('analysis', 'plan'), ('operator', 'work_update'))
    messages = context.messages(incoming)
    orders = [m for m in context.history if (m.sender, m.kind) == ('handle', 'work_order')]
    previous = orders[-1] if orders else None
    if incoming.kind == 'plan':
        if previous is not None:
            raise ContractError('Incident already has a work order')
        if context.governed and incoming.payload.get('version') != 2:
            raise ContractError('A grounded field plan is required')
        validate_plan(incoming.payload, evidence_records(messages), knowledge_records(messages))
        order = {
            'order_id': f'WO-{context.incident_id}', 'plan_message_id': incoming.id,
            'plan': deepcopy(incoming.payload), 'status': 'draft', 'receipts': [],
        }
        return reply(incoming, 'operator', 'work_order', '工单草案待审批。', order)

    update = incoming.payload
    validate(UPDATE, update)
    if previous is None or incoming.reply_to != previous.id:
        raise ContractError('Work update must reply to the latest work-order message')
    prior = previous.payload
    if prior['order_id'] != update['order_id']:
        raise ContractError('Work update refers to a different work order')
    status = TRANSITIONS.get((prior['status'], update['action']))
    if status is None:
        raise ContractError('Work update is out of order')
    receipts = prior['receipts']
    updated_at = instant(update['at'])
    if receipts and updated_at < instant(receipts[-1]['at']):
        raise ContractError('Work update predates the preceding receipt')
    refs = update['evidence_refs']
    if any(ref.startswith('SN-') for ref in refs):
        raise ContractError('Sensor readings cannot replace returned photographs')
    if len(set(refs)) != len(refs) or (update['action'] == 'feedback' and not refs):
        raise ContractError('Feedback requires distinct returned evidence references')
    order = {**prior, 'status': status, 'receipts': [*receipts, deepcopy(update)]}
    if status == 'resolved':
        return reply(incoming, 'summarize', 'work_order', '操作员已验收，等待生成事件报告。', order)
    messages_by_status = {
        'rejected': '当前方案已拒绝。', 'needs_review': '工单已转人工复核。',
        'approved': '工单已审批，等待签收。', 'acknowledged': '等待处置反馈。',
        'awaiting_acceptance': '已登记处置反馈和证据，等待验收。',
    }
    return reply(incoming, 'operator', 'work_order', messages_by_status[status], order)
