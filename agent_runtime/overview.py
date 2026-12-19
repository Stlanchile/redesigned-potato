"""Read committed Swarm facts using the listener's single, bounded SQLite snapshot."""
import json
import re
import time

from incident_agents.handle import TRANSITIONS
from roadwatch_time import utc_now
from .overview_evidence import Evidence, identifier, risk


AGENTS = [
    dict(id='sense', name='感知', duty='采集、整理证据并记录缺口',
         inputs=['incident', 'evidence_request'], outputs=['evidence_bundle']),
    dict(id='analysis', name='研判', duty='核对依据、评估风险并提出建议',
         inputs=['evidence_bundle', 'knowledge_result'],
         outputs=['evidence_request', 'knowledge_request', 'plan', 'no_action', 'needs_review']),
    dict(id='handle', name='处置', duty='生成工单并跟踪人工处置进度',
         inputs=['plan', 'work_update'], outputs=['work_order']),
    dict(id='summarize', name='复盘', duty='整理验收结果、生成报告和候选经验',
         inputs=['work_order'], outputs=['incident_report']),
]
ROLES = {agent['id']: agent['name'] for agent in AGENTS}
PENDING = {'needs_review': '等待人工复核', 'waiting_evidence': '等待补拍', 'waiting_human': '等待人工处理工单'}
STATUSES = ('queued', 'running', *PENDING, 'failed', 'completed', 'cancelled')
STAGES = dict(sense='evidence_collection', analysis='assessment', handle='work_order',
              summarize='reporting', rag='knowledge_retrieval', human='human_action',
              submit_lesson='lesson_registration')
ORDER_STEPS = dict(draft='approve', approved='acknowledge', acknowledged='feedback',
                   awaiting_acceptance='accept')
ACTIONS = dict(approve='审批', reject='拒绝', acknowledge='签收', feedback='处置反馈',
               return_for_followup='退回跟进', accept='验收', request_review='请求复核',
               supply_photo='补拍', reassess='重新研判', record_review='登记复核结论')
LABELS = dict(approve='核对依据并审批工单', acknowledge='签收已审批工单',
              feedback='提交处置反馈和新的现场照片', accept='核对处置回执并验收或退回',
              supply_photo='提交同一点位的新照片', review='核对依据并登记复核结果',
              failure_recovery='核对失败记录后决定是否重试', queued='等待调度，无需人工操作',
              ended='本次会话无需继续操作', reported='查看事件报告', review_closed='复核已登记，无需继续操作',
              cancelled='无需继续操作', unknown='请核对当前中断')
MARKERS = ('session.started', 'session.failed', 'session.cancelled', 'session.completed',
           'agent.started', 'agent.completed', 'agent.failed', 'approval.required', 'approval.received')


class UnknownSession(Exception):
    pass


def check_time(deadline):
    if time.monotonic() >= deadline:
        raise TimeoutError


def identity(sid, incident):
    if not re.fullmatch('SWARM-[0-9a-f]{32}', sid) or not re.fullmatch('EVT-API-[A-F0-9]{12}', incident):
        raise ValueError
    return dict(session_id=sid, incident_id=incident)


def team(db, deadline):
    counts = dict.fromkeys(STATUSES, 0)
    for status, count in db.execute('SELECT status,count(*) FROM sessions GROUP BY status'):
        if status not in counts:
            raise ValueError
        counts[status] = count
    as_of = utc_now()
    loads = dict.fromkeys(ROLES, 0)
    # Only active turns need the last lifecycle marker. A start from an older
    # worker cannot survive a new session.started, even during checkpoint replay.
    rows = db.execute(f"""
        SELECT (SELECT CASE WHEN type='agent.started' THEN json_extract(payload,'$.agent') END
                FROM events WHERE sid=s.id AND type IN {MARKERS}
                AND seq > (SELECT max(seq) FROM events WHERE sid=s.id AND type='session.started')
                ORDER BY seq DESC LIMIT 1)
        FROM sessions s WHERE status='running' AND typeof(node_start) IN ('integer','real') AND node_start>0""")
    for (agent,) in rows:
        check_time(deadline)
        if agent in loads:
            loads[agent] += 1
    pending = []
    for sid, incident, status in db.execute("""
            SELECT id,incident,status FROM sessions WHERE status IN ('needs_review','waiting_evidence','waiting_human')
            ORDER BY CASE status WHEN 'needs_review' THEN 0 WHEN 'waiting_evidence' THEN 1 ELSE 2 END,id LIMIT 10"""):
        pending.append(dict(**identity(sid, incident), status=status, label=PENDING[status]))
    total = sum(counts[key] for key in PENDING)
    return dict(as_of=as_of, total_sessions=sum(counts.values()), session_counts=counts,
                agents=[dict(id=key, running_sessions=n) for key, n in loads.items()],
                human_pending_count=total, pending_items=pending, pending_truncated=total > len(pending))


def execution(db, sid, status, node_start, recorded, deadline):
    states = {role: 'unknown' if role in recorded else 'not_started' for role in ROLES}
    started = False
    node = None
    for kind, agent in db.execute(f"""
            SELECT type,json_extract(payload,'$.agent') FROM events
            WHERE sid=? AND type IN {MARKERS} ORDER BY seq""", (sid,)):
        check_time(deadline)
        if node in ROLES:
            states[node] = 'interrupted'
        node = None
        if kind.startswith('session.') or kind.startswith('approval.'):
            started = kind == 'session.started'
        elif kind == 'agent.started':
            if started and agent in STAGES:
                node = agent
            elif agent in ROLES:
                states[agent] = 'unknown'
        elif agent in ROLES:
            states[agent] = 'completed' if kind == 'agent.completed' else 'failed'
    if status != 'running' or not isinstance(node_start, (int, float)) or node_start <= 0:
        if node in ROLES:
            states[node] = 'interrupted'
        node = None
    if node in ROLES:
        states[node] = 'running'
    labels = dict(not_started='尚无执行记录', running='正在执行', completed='最近一轮已完成',
                  failed='最近一轮失败', interrupted='最近一轮中断', unknown='执行记录不完整')
    return node, [dict(id=k, state=v, summary=ROLES[k] + ' · ' + labels[v]) for k, v in states.items()]


def work_order(row, incident):
    if row['version'] is None:
        return None
    version, status = row['version'], row['order_status']
    if (row['order_id'] != 'WO-' + incident or status not in (*ORDER_STEPS, 'resolved', 'rejected', 'needs_review')
            or type(version) is not int or version < 1
            or row['receipts'] is not None and version != row['receipts'] + 1):
        raise ValueError
    accepted = (status == 'resolved' and row['last_action'] == 'accept'
                and row['previous_action'] == 'feedback' and bool(row['feedback']))
    return dict(order_id=row['order_id'], version=version, status=status, accepted=accepted)


def interruption(status, raw, order):
    pending = json.loads(raw or 'null')
    if status not in PENDING:
        if pending is not None:
            raise ValueError
        return None
    actions = pending['actions']
    if (not isinstance(actions, list) or not actions or not set(actions) <= ACTIONS.keys()
            or len(actions) != len(set(actions))):
        raise ValueError
    result = dict(interrupt_id=identifier(pending['interrupt_id']), actions=actions)
    if status == 'waiting_human':
        # Validate context without synthesizing any buttons from the transitions.
        if not order or any((order['status'], action) not in TRANSITIONS for action in actions):
            raise ValueError
        version = pending['expected_version']
        if (not order or type(version) is not int or version != order['version']
                or pending['work_order_id'] != order['order_id']):
            raise ValueError
        result.update(expected_version=version, work_order_id=order['order_id'])
    else:
        if 'expected_version' in pending or 'work_order_id' in pending:
            raise ValueError
        allowed = {'supply_photo', 'request_review'} if status == 'waiting_evidence' else {'record_review', 'reassess'}
        if not set(actions) <= allowed:
            raise ValueError
    return result


def position(status, node, order, report, reviewed):
    if status == 'running':
        return STAGES.get(node, 'processing'), node or 'between_steps'
    if status == 'waiting_human':
        return 'work_order', ORDER_STEPS[order['status']]
    if status == 'completed':
        return 'completed', 'review_closed' if reviewed else 'reported' if report else 'ended'
    return {
        'queued': ('scheduling', 'queued'), 'waiting_evidence': ('evidence_collection', 'supply_photo'),
        'needs_review': ('manual_review', 'review'), 'failed': ('failed', 'failure_recovery'),
        'cancelled': ('cancelled', 'cancelled'),
    }[status]


def guidance(status, step, pending, assessment, order):
    owner = ('runtime' if status in ('queued', 'running') else
             'none' if status in ('cancelled', 'completed') else 'operator')
    inputs = {a: ['note', 'evidence_refs'] if a in ('feedback', 'supply_photo') else ['note']
              for a in pending['actions']} if pending else {}
    label = LABELS.get(step, '等待当前步骤完成，无需人工操作')
    if status == 'needs_review' and assessment and assessment['finding'] == 'conflict':
        label = '核对冲突观测的来源和时间并登记复核结果'
    if status == 'completed':
        result = '工单已验收' if order and order['accepted'] else '会话已结束'
    elif status in ('failed', 'cancelled'):
        result = '本轮执行失败' if status == 'failed' else '会话已取消'
    elif assessment and assessment['basis'] == 'historical':
        result = '既往研判仅供回顾，当前风险待核实'
    elif assessment and assessment['finding'] == 'conflict':
        result = '传感观测存在冲突，当前风险尚未确认'
    elif assessment and assessment['decision'] == 'no_action':
        result = '研判建议暂不处置，需人工确认'
    elif assessment and assessment['decision'] == 'plan':
        level = dict(low='低', medium='中', high='高', unassessed='未评估')[assessment['severity']]
        result = '已记录处置建议，研判风险为' + level
    else:
        result = PENDING.get(status, '当前研判尚未确定')
    return result + '。' + label + '。', dict(owner=owner, label=label, required_inputs=inputs)


def mission(initial):
    binding = initial.get('mission_binding')
    if not binding:
        return None
    if (binding['evidence_id'] != initial['evidence_id'] or binding['target_id'] != initial['location']
            or binding['mode'] not in ('exercise', 'field')):
        raise ValueError
    return {key: identifier(binding[key]) for key in (
        'mission_id', 'mode', 'catalog_version', 'target_id', 'observation_id', 'observed_at',
        'category', 'evidence_id')}


def overview(db, sid, deadline):
    row = db.execute("""
        SELECT s.incident,s.status,s.node_start,s.pending,s.initial,o.version,
               json_extract(o.body,'$.order_id') AS order_id, json_extract(o.body,'$.status') AS order_status,
               json_array_length(o.body,'$.receipts') AS receipts,
               json_extract(o.body,'$.receipts[#-1].action') AS last_action,
               json_extract(o.body,'$.receipts[#-2].action') AS previous_action,
               json_array_length(o.body,'$.receipts[#-2].evidence_refs') AS feedback,
               EXISTS(SELECT 1 FROM reports WHERE sid=s.id) AS reported,
               (SELECT json_extract(result,'$.lesson_id') FROM turns
                WHERE sid=s.id AND node='submit_lesson') AS lesson,
               (SELECT coalesce(max(seq),0) FROM events WHERE sid=s.id) AS last_sequence
        FROM sessions s LEFT JOIN orders o ON o.sid=s.id WHERE s.id=?""", (sid,)).fetchone()
    if not row:
        raise UnknownSession
    as_of = utc_now()
    initial = json.loads(row['initial'])
    status, incident = row['status'], row['incident']
    if status not in STATUSES or initial.get('incident_id', incident) != incident or initial.get('session_id', sid) != sid:
        raise ValueError
    order = work_order(row, incident)
    pending = interruption(status, row['pending'], order)
    facts = Evidence(initial)
    facts.read(db, sid, incident, deadline)
    evidence, assessment = facts.project(status)
    reported = bool(row['reported'])
    if order:
        facts.senders.add('handle')
    if reported:
        facts.senders.add('summarize')
    node, agents = execution(db, sid, status, row['node_start'], facts.senders, deadline)
    stage, step = position(status, node, order, reported, facts.reviewed)
    summary, next_step = guidance(status, step, pending, assessment, order)
    if agents[0]['state'] == 'completed' and evidence['photos']:
        agents[0]['summary'] = '已整理原图和传感观测' if evidence['sensors'] else '已整理现场照片'
    if assessment and agents[1]['state'] == 'completed':
        agents[1]['summary'] = {
            'historical': '既往研判仅供回顾', 'conflict': '发现观测冲突，需人工复核',
            'corroborated': '已记录相互印证的观测', 'insufficient': '依据不足，需人工复核',
        }.get('historical' if assessment['basis'] == 'historical' else assessment['finding'], '已提交研判结果')
    if order and agents[2]['state'] == 'completed':
        agents[2]['summary'] = '工单已验收' if order['accepted'] else f"已登记工单第 {order['version']} 版"
    if reported and agents[3]['state'] == 'completed':
        agents[3]['summary'] = '已生成事件报告'
    return dict(**identity(sid, incident), mission_binding=mission(initial), as_of=as_of,
                last_sequence=row['last_sequence'], provenance=facts.provenance, status=status,
                stage=stage, current_step=step, active_agent=node if node in ROLES else None,
                summary=summary, agents=agents, initial_risk=risk(initial.get('risk')),
                assessment=assessment, evidence=evidence, work_order=order, report_available=reported,
                report_id='RPT-' + sid if reported else None,
                lesson_id=identifier(row['lesson']) if row['lesson'] else None,
                device_verification='unknown', hazard_verification='unknown',
                pending_action=pending, next_step=next_step)
