"""Reproducible exercise decisions. No unapproved weighting or automatic incident filing."""

from roadwatch_records import (
    append,
    check_version,
    current,
    digest,
    ensure,
    fields,
    found,
    identifier,
    integer,
    require,
    strings,
    text,
    token,
)
from roadwatch_time import utc_now

from .exercise import observation, original, scope
from .history import recurrence, window
from .store import binding, canonical

RULE = 'exercise-review-v1'
RISK = {
    'structure': ('结构', ('lining_crack', 'lining_damage', 'water_leak'), '复核衬砌原件和变化'),
    'environment': ('环境', ('environment_anomaly', 'fire_facility'), '复核烟雾、气体和通风'),
    'electrical': (
        '机电',
        (
            'equipment_overtemperature',
            'lighting',
            'electrical_anomaly',
            'meter_reading_anomaly',
            'indicator_anomaly',
        ),
        '复核仪表、灯态与温升',
    ),
    'traffic': ('通行', ('road_obstacle', 'evacuation_passage'), '核对通行净空'),
    'people': ('人员', (), '补充人员暴露记录'),
    'trend': ('趋势', (), '核对同点位同类别历史'),
}
PRIORITY = {
    'safety': ('安全影响', '核对现场安全影响'),
    'business': ('业务影响', '核对中断记录'),
    'urgency': ('处置紧迫性', '确认响应时限'),
    'extent': ('影响范围', '核查受影响区间'),
    'recurrence': ('历史复发性', '复核近期同类记录'),
    'complexity': ('处置复杂度', '确认资源与工种'),
}
LEVELS = ('low', 'medium', 'high')


def dimensions(context, adjustments):
    category = context['category']
    cases = context['recurrence']
    output = {}
    for group, spec in [('risk', RISK), ('priority', PRIORITY)]:
        parts = {}
        for key, cfg in spec.items():
            trigger, source = None, None
            if group == 'risk' and category in cfg[1]:
                trigger, source = category, context['observation_id']
            elif key in ('trend', 'recurrence') and cases and cases['recurring']:
                trigger, source = cases['occurrences'], 'same-target-category-30d'
            elif key == 'environment' and context['telemetry']:
                trigger = [row['kind'] for row in context['telemetry']]
                source = [row['id'] for row in context['telemetry']]
            elif key == 'safety' and context['risk_level']:
                trigger, source = context['risk_level'], 'operator_preliminary_level'
            parts[key] = dict(
                name=cfg[0],
                trigger=trigger,
                basis=source,
                rule=RULE,
                missing=[] if source else ['待补' + cfg[0] + '依据'],
                suggestion=cfg[-1],
                level='attention' if source else None,
            )
            if group == 'priority':
                parts[key].update(contribution=None, order_basis=source)
        output[group] = parts
    require(isinstance(adjustments, list) and len(adjustments) <= 12)
    used = set()
    for change in adjustments:
        fields(change, 'group dimension level reason')
        group, key = token(change['group']), token(change['dimension'])
        require(
            group in output and key in output[group] and change['level'] in LEVELS and (group, key) not in used
        )
        used.add((group, key))
        part = output[group][key]
        part.update(before=part['level'], level=change['level'], adjustment_reason=text(change['reason'], 500))
    return dict(
        **output,
        rule_version=RULE,
        rule_source='演练规则，观察分类、有效通道与现有30日复发口径',
        weights=None,
        score=None,
        score_unavailable='未核定正式权重',
        priority_score=None,
    )


def context(db, evidence, spec, alarms):
    mid, oid = spec['mission_id'], spec['observation_id']
    mission = scope(db, mid, active=True)
    obs = observation(db, mid, oid)
    ensure(obs['result'] == 'abnormal', '仅可研判有效异常观察')
    point, eid = obs['target_id'], spec.get('evidence_id')
    missing, photo = [], None
    if eid:
        photo, _ = original(db, evidence, mid, eid, point)
        ensure(photo['observation_id'] == oid, '异常与原件不匹配', 'EVIDENCE_CONFLICT')
    else:
        missing.append('observation_original')
    if spec.get('risk_level') is not None:
        require(spec['risk_level'] in LEVELS)
    else:
        missing.append('risk_level')
    jobs = []
    for key in strings(spec.get('detection_ids', [])):
        job = found(current(db, 'detections', token(key)))
        ensure(
            job['mission_id'] == mid
            and job['target_id'] == point
            and job['status'] == 'reviewed'
            and job['input_id'] == eid
            and job['input_sha256'] == photo['sha256'],
            '检测必须经复核且对应同一原件',
            'EVIDENCE_CONFLICT',
        )
        jobs.append(dict(id=key, version=job['version'], sha256=digest(job)))
    telemetry = []
    for key in strings(spec.get('alarm_ids', [])):
        event = found(next((item for item in alarms['events'] if item['id'] == key), None))
        ensure(
            event['mission_id'] == mid and event['target_id'] == point and not event['evidence_conflict'],
            '遥测范围或质量不符',
            'EVIDENCE_CONFLICT',
        )
        telemetry.append(event)
    prior = []
    for event in strings(spec.get('history_ids', [])):
        link = found(binding(db, token(event)))
        ensure(
            link['mission_id'] != mid
            and link['mode'] == mission['mode']
            and link['target_id'] == point
            and link['catalog_version'] == mission['catalog_version']
            and link['observed_at'] < obs['observed_at'],
            '只能引用同点位早先事件',
            'EVIDENCE_CONFLICT',
        )
        prior.append(dict(link, event_id=event))
    history = recurrence(
        db, window(dict(mission, target_id=point, observed_at=obs['observed_at'], category=obs['category']))
    )
    return dict(
        mission_id=mid,
        target_id=point,
        observation_id=oid,
        category=obs['category'],
        evidence_id=eid,
        sha256=photo['sha256'] if photo else None,
        missing=missing,
        detections=jobs,
        telemetry=telemetry,
        history=prior,
        recurrence=history,
        risk_level=spec.get('risk_level'),
    )


def confirm(db, missions, judgment, revision, aid):
    mid = judgment['mission_id']
    mission = scope(db, mid, active=True)
    ensure(mission['revision'] == integer(revision, 1), '任务已变更，请刷新', 'REVISION_CONFLICT')
    refs = {k: judgment[k] for k in ('observation_id', 'evidence_id', 'risk_level')}
    old = db.execute(
        """SELECT i.event_id,i.evidence_id,e.risk_level FROM mission_incidents_v1 i
        JOIN evidence e USING(evidence_id) WHERE observation_id=? ORDER BY i.evidence_id=? DESC LIMIT 1""",
        (refs['observation_id'], refs['evidence_id']),
    ).fetchone()
    if old:
        ensure(
            old['evidence_id'] == refs['evidence_id'] and old['risk_level'] == refs['risk_level'],
            '已有事件的原件或等级不符，请核对原上报',
            'EVIDENCE_CONFLICT',
        )
        return dict(event_id=old['event_id'], linked_existing=True, mission_revision=revision)
    now = utc_now()
    operation = 'review.' + digest([judgment['id'], aid])
    request = canonical(['incidents', mid, dict(refs, action_id=operation, expected_revision=revision)])
    ensure(not missions._retry(db, operation, request))
    result = missions._incident(db, mission, refs, now)
    mission['revision'] += 1
    missions.record_action(db, mission, now, result, operation, revision, request, 'incidents')
    return dict(event_id=result['event_id'], linked_existing=False, mission_revision=mission['revision'])


def mutate(db, missions, data, aid, expected, alarms):
    action = data.get('action')
    key = identifier('ASM') if action == 'create' else token(data.get('id'))
    prior = None if action == 'create' else found(current(db, 'assessments', key))
    check_version(prior, expected)
    if action in ('create', 'revise'):
        fields(
            data,
            'action mission_id observation_id' + (' id reason' if prior else ''),
            'evidence_id risk_level detection_ids alarm_ids history_ids adjustments',
        )
        if prior:
            ensure(
                prior['status'] in ('draft', 'needs_evidence', 'returned')
                and prior['mission_id'] == data['mission_id']
                and prior['observation_id'] == data['observation_id']
            )
            text(data['reason'], 500)
        spec = {k: v for k, v in data.items() if k not in ('id', 'action', 'reason')}
        facts = context(db, missions.store, spec, alarms(spec['mission_id']))
        patch = dict(
            facts,
            **dimensions(facts, spec.get('adjustments', [])),
            inputs=spec,
            status='draft',
            action=action,
            reason=data.get('reason'),
        )
    else:
        fields(data, 'id action reason', 'expected_revision' if action == 'confirm' else '')
        transitions = {
            ('draft', 'supplement'): 'needs_evidence',
            ('submitted', 'supplement'): 'needs_evidence',
            ('draft', 'submit'): 'submitted',
            ('submitted', 'confirm'): 'confirmed',
            ('submitted', 'return'): 'returned',
        }
        status = transitions.get((prior['status'], action))
        if action == 'invalidate' and prior['status'] != 'invalidated':
            status = 'invalidated'
        ensure(status)
        patch = dict(status=status, reason=text(data['reason'], 500), action=action)
        if action in ('confirm', 'submit'):
            facts = context(db, missions.store, prior['inputs'], alarms(prior['mission_id']))
            ensure(not facts['missing'], '必须补齐受管原件与风险等级', 'ASSESSMENT_BLOCKED')
            ensure(all(facts[k] == prior[k] for k in facts), '来源已变化，请退回重新评估', 'EVIDENCE_CONFLICT')
        if action == 'confirm':
            patch.update(confirm(db, missions, prior, data.get('expected_revision'), aid))
    return append(db, 'assessments', key, expected, patch, aid)
