"""Business timeline over the v1 sequence space, independent of the SSE page size."""
import json

from .overview import ACTIONS, STAGES, STATUSES, UnknownSession, check_time, identity
from .overview_evidence import identifier, references


SESSION = {
    'session.created': '已建立协作会话', 'session.started': '开始执行',
    'session.completed': '会话已结束', 'session.failed': '本轮执行失败，可核对后重试',
    'session.cancelled': '会话已取消',
}
MESSAGES = {
    'evidence_request': ('evidence.requested', '研判请求补充证据'),
    'evidence_bundle': ('evidence.collected', '感知已整理证据并交给研判'),
    'knowledge_request': ('knowledge.requested', '研判请求检索资料'),
    'knowledge_result': ('knowledge.retrieved', '已将检索版本交给研判'),
    'plan': ('assessment.plan', '研判已提出处置建议'),
    'no_action': ('assessment.no_action', '研判建议暂不处置，待人工确认'),
    'needs_review': ('assessment.needs_review', '依据待核实，已转人工复核'),
}
ORDER = dict(draft='已起草工单', approved='工单已审批', acknowledged='待提交现场反馈',
             awaiting_acceptance='已登记反馈，等待验收', resolved='工单已验收',
             rejected='工单已拒绝', needs_review='工单已转人工复核')

# Prefix reads return only identities. This keeps deduplication stable across
# arbitrary cursors without replaying old bodies or persisting client state.
KEYS = """
    SELECT seq,at,type,
           CASE type WHEN 'agent.message' THEN json_extract(payload,'$.id')
                     WHEN 'approval.required' THEN json_extract(payload,'$.interrupt_id')
                     WHEN 'approval.received' THEN json_extract(payload,'$.action_id')
                     WHEN 'lesson.pending_review' THEN json_extract(payload,'$.lesson_id')
                     WHEN 'report.created' THEN json_extract(payload,'$.message_id')
                     WHEN 'workorder.created' THEN json_extract(payload,'$.order_id')
                     WHEN 'workorder.updated' THEN json_extract(payload,'$.order_id')
                     ELSE json_extract(payload,'$.call_id') END,
           CASE WHEN type LIKE 'workorder.%' THEN json_array_length(payload,'$.receipts')+1 END,
"""
FILTER = """
    FROM events WHERE sid=? AND seq>? AND seq<=? AND (
        type IN ('session.created','session.started','session.failed','session.cancelled','session.completed',
                 'approval.required','approval.received','workorder.created','workorder.updated',
                 'report.created','lesson.pending_review')
        OR (type='agent.message' AND json_extract(payload,'$.kind') IN
            ('evidence_request','evidence_bundle','knowledge_request','knowledge_result','plan','no_action','needs_review'))
        OR (type IN ('tool.completed','tool.unavailable','tool.failed','tool.rejected')
            AND json_extract(payload,'$.tool') LIKE 'sensor.%'))
    ORDER BY seq
"""


def message(payload, incident):
    if payload.get('incident_id', incident) != incident:
        raise ValueError
    kind, data = payload['kind'], payload.get('payload', {})
    actor = payload.get('sender')
    if actor not in STAGES and actor != 'operator':
        actor = 'unknown'
    if actor == 'operator' or data.get('operation') in ('incident.history', 'mission.history'):
        return None
    event, summary = MESSAGES[kind]
    refs = data.get('evidence_refs', [])
    knowledge = data.get('knowledge_refs', [])
    if kind == 'evidence_bundle':
        if 'operational_result' in data:
            return None  # History and operational context are not current evidence.
        refs = [o['id'] for o in data.get('observations', [])]
        if not refs:
            event, summary = 'evidence.gap', '感知记录了证据缺口'
    elif kind == 'knowledge_result':
        knowledge = [k['id'] for k in data.get('excerpts', [])]
        if not knowledge:
            event, summary = 'knowledge.unavailable', '未取得可用知识依据'
    elif kind == 'evidence_request' and data.get('source') == 'photo':
        summary = '研判请求人工补拍'
    result = dict(type=event, actor=actor, summary=summary, message_id=identifier(payload['id']),
                  evidence_refs=references(refs)[:64])
    if knowledge:
        result['knowledge_refs'] = references(knowledge)[:16]
    if payload.get('recipient') in (*STAGES, 'operator'):
        result['recipient'] = payload['recipient']
    return result


def project(kind, payload, version, incident, previous):
    actor, summary, extra = 'runtime', None, {}
    if kind in SESSION:
        summary = SESSION[kind]
        if kind == 'session.started':
            summary = {'session.failed': '开始重试', 'session.started': '恢复执行',
                       'approval.received': '接续人工操作'}.get(previous, summary)
    elif kind == 'agent.message':
        return message(payload, incident)
    elif kind.startswith('tool.'):
        data = payload.get('data', {})
        actor = 'sense'
        conflicts = [p['evidence_refs'] for p in data.get('comparisons', [])
                     if p.get('kind') == 'conflict' and len(set(p.get('evidence_refs', []))) == 2]
        if conflicts:
            kind, summary = 'evidence.conflict', '传感观测存在冲突'
            extra['evidence_refs'] = references(r for pair in conflicts for r in pair)[:64]
        elif payload.get('outcome') not in ('success', 'conflict') or data.get('gaps'):
            kind, summary = 'evidence.gap', '传感核查记录了证据缺口'
            extra['evidence_refs'] = references(r for g in data.get('gaps', []) for r in g.get('evidence_refs', []))[:64]
        else:
            return None  # Observations are on the corresponding evidence_bundle.
    elif kind == 'approval.required':
        actor, summary = 'operator', '等待操作席处理工单'
        if 'supply_photo' in payload['actions']:
            kind, summary = 'evidence.required', '等待人工补拍'
        elif 'record_review' in payload['actions']:
            kind, summary = 'review.required', '等待人工复核'
    elif kind == 'approval.received':
        actor = 'operator'
        summary = '已登记人工操作：' + ACTIONS[payload['action']]
        extra.update(action=payload['action'], evidence_refs=references(payload.get('update', {}).get('evidence_refs', []))[:64])
    elif kind.startswith('workorder.'):
        if payload['order_id'] != 'WO-' + incident:
            raise ValueError
        actor, summary = 'handle', ORDER[payload['status']]
        extra.update(order_id=payload['order_id'], version=version, status=payload['status'])
    elif kind == 'report.created':
        actor, summary = 'summarize', '已生成事件报告'
    elif kind == 'lesson.pending_review':
        actor, summary = 'submit_lesson', '已登记候选经验，等待审核'
        extra['lesson_id'] = identifier(payload['lesson_id'])
    return dict(type=kind, actor=actor, summary=summary, **extra)


def timeline(db, sid, after, limit, deadline):
    session = db.execute("""
        SELECT incident,status,(SELECT coalesce(max(seq),0) FROM events WHERE sid=s.id)
        FROM sessions s WHERE s.id=?""", (sid,)).fetchone()
    if not session:
        raise UnknownSession
    incident, status, last = session
    if status not in STATUSES:
        raise ValueError
    items = []
    result = dict(**identity(sid, incident), last_sequence=last, items=items,
                  next_after=max(after, last), has_more=False)
    if after >= last:
        return result
    seen, previous = set(), None
    # Project order changes in SQL. Their embedded plans and receipt texts are
    # unnecessary even on the returned page.
    body_sql = """CASE WHEN type IN ('workorder.created','workorder.updated')
                       THEN json_object('status',json_extract(payload,'$.status'),
                                        'order_id',json_extract(payload,'$.order_id'))
                       ELSE payload END"""
    for start, end, body in ((0, after, 'NULL'), (after, last, body_sql)):
        if start == end:
            continue
        cursor = db.execute(KEYS + body + FILTER, (sid, start, end))
        while rows := cursor.fetchmany(64):
            for seq, at, kind, key, version, raw in rows:
                check_time(deadline)
                if key:
                    family = 'order' if version else 'tool' if kind.startswith('tool.') else kind
                    business_id = (family, key, version)
                    if business_id in seen:
                        continue
                    seen.add(business_id)
                prior = previous
                if kind in SESSION or kind == 'approval.received':
                    previous = kind
                if raw is None:
                    continue
                item = project(kind, json.loads(raw), version, incident, prior)
                if not item:
                    continue
                if len(items) == limit:
                    result.update(next_after=seq-1, has_more=True)
                    return result
                items.append(dict(id=f'{sid}/{seq}', sequence=seq, timestamp=identifier(at), **item))
    return result
