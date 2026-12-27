"""Seven material checks and separately reviewed report editions."""

from evidence_store import EvidenceImageError
from roadwatch_records import (
    Refusal,
    append,
    check_version,
    current,
    digest,
    ensure,
    fields,
    found,
    identifier,
    latest,
    number,
    require,
    text,
    token,
    versions,
)
from roadwatch_spatial.exercise import CHECKS, VERSION

from . import media, reports
from .exercise import observation, original, scope
from .store import coverage, rows


def validate_cabinet(meters, lamps):
    fields(meters, 'temperature voltage current')
    for key, unit in [('temperature', '°C'), ('voltage', 'V'), ('current', 'A')]:
        fields(meters[key], 'value unit')
        number(meters[key]['value'])
        require(meters[key]['unit'] == unit)
    fields(lamps, 'green red spare')
    require(all(v in ('on', 'off') for v in lamps.values()))


def qualify(db, evidence, mid, code, oid, facts, alarms):
    point = CHECKS[code]
    obs = observation(db, mid, oid, point)
    snapshot = dict(observation=obs)
    if code == 'road':
        fields(facts, 'obstacle response result')
        text(facts['obstacle'])
        require(facts['response'] in ('detour', 'stop', 'clear'))
        text(facts['result'])
    elif code == 'steps':
        fields(facts, 'control passage parking')
        require(facts['passage'] in ('through', 'detour'))
        text(facts['control'])
        text(facts['parking'])
    if code in ('crack', 'cabinet', 'heat', 'smoke'):
        photo, _ = original(db, evidence, mid, facts.get('evidence_id'), point)
        ensure(photo['observation_id'] == oid, '原图与复核观察不符', 'EVIDENCE_CONFLICT')
        snapshot['original'] = dict(photo, image_url='/api/evidence/' + photo['evidence_id'] + '/image')
    if code == 'crack':
        fields(facts, 'evidence_id annotated_id review')
        item, _ = media.content(db, facts['annotated_id'], mid, point, 'annotated')
        ensure(
            item.get('output') != 'enhanced'
            and item['parent_id'] == photo['evidence_id']
            and item['parent_sha256'] == photo['sha256'],
            '标注图与原件不一致',
            'EVIDENCE_CONFLICT',
        )
        snapshot['annotation'] = item
        text(facts['review'], 800)
    if code == 'cabinet':
        fields(facts, 'evidence_id meters lamps review')
        validate_cabinet(facts['meters'], facts['lamps'])
        text(facts['review'], 800)
    if code in ('gas', 'heat', 'smoke'):
        event = found(
            next(
                (
                    e
                    for e in alarms['events']
                    if e['kind'] == code
                    and e['target_id'] == point
                    and e['mission_id'] == mid
                    and e['id'] == facts.get('event_id')
                ),
                None,
            )
        )
        ensure(not event['evidence_conflict'], '原始遥测存在冲突', 'EVIDENCE_CONFLICT')
        snapshot['event'] = event
        if code == 'heat':
            fields(facts, 'event_id evidence_id matrix_id')
            matrix, _ = media.content(db, facts['matrix_id'], mid, point, 'matrix')
            meta = matrix['preview']
            ensure(
                matrix['source_id'] == event['source_id']
                and matrix['sampled_at'] == event['peak_at']
                and meta['peak_c'] == event['peak_c']
                and meta['over_threshold']
                and event.get('silent_at'),
                '峰值、来源、采样时刻或静音依据不符',
                'EVIDENCE_CONFLICT',
            )
            snapshot['thermal'] = matrix
        else:
            fields(facts, 'event_id buzzer_id' + (' evidence_id' if code == 'smoke' else ''))
            buzzer = found(
                next(
                    (
                        b
                        for b in alarms['buzzers']
                        if b['id'] == facts['buzzer_id']
                        and event['id'] in b['causes']
                        and b['binding_id'] == event['binding_id']
                    ),
                    None,
                )
            )
            ensure(
                buzzer['confirmed'] and buzzer['stopped_at'] and event['cleared_at'] and buzzer['centered_at'],
                '鸣响、解除、停响或归中仍待核实',
                'ASSESSMENT_BLOCKED',
            )
            snapshot['buzzer'] = buzzer
            if code == 'gas':
                ensure(event.get('threshold_samples') and event.get('gas_basis'), '缺四通道与超限依据')
                snapshot['curve'] = dict(
                    source_id=event['source_id'],
                    binding_id=event['binding_id'],
                    first_seq=event['first_seq'],
                    end_seq=buzzer['stopped_seq'],
                    url=f'/api/backend-next/gas.csv?mission_id={mid}&source_id={event["source_id"]}',
                )
    return snapshot


def record(db, evidence, data, aid, expected, alarms):
    fields(data, 'mission_id code observation_id facts conclusion', 'reason')
    mid, code = data['mission_id'], token(data['code'])
    ensure(scope(db, mid, active=True)['catalog_version'] == VERSION)
    require(code in CHECKS and isinstance(data['facts'], dict))
    key = mid + '.' + code
    check_version(current(db, 'checks', key), expected)
    reason = text(data.get('reason'), 500) if expected else '首次选材'
    evidence_set = qualify(db, evidence, mid, code, data['observation_id'], data['facts'], alarms)
    return append(
        db,
        'checks',
        key,
        expected,
        dict(
            data,
            target_id=CHECKS[code],
            status='complete',
            conclusion=text(data['conclusion'], 800),
            reason=reason,
            evidence=evidence_set,
        ),
        aid,
    )


def valid_telemetry(check, facts):
    selection = check['evidence']
    if 'event' not in selection:
        return True
    event = facts.get(selection['event']['id'])
    if not event or event['evidence_conflict']:
        return False
    if check['code'] == 'heat':
        matrix = selection['thermal']
        return (
            matrix['sampled_at'] == event['peak_at']
            and matrix['preview']['peak_c'] == event['peak_c']
            and bool(event.get('silent_at'))
        )
    buzzer = facts.get(selection['buzzer']['id'])
    return bool(buzzer and buzzer['confirmed'] and not buzzer['evidence_conflict'])


def progress(db, mid, evidence, alarms, *, recommend=False):
    mission = scope(db, mid)
    ensure(mission['catalog_version'] == VERSION, '仅适用于显式选择的七项模板')
    items = []
    facts = {e['id']: e for e in alarms['events'] + alarms['buzzers']}
    selected = {i['code']: i for i in latest(db, 'checks', mid)}
    photos = media.managed(db, mid) if recommend else []
    matrices = (
        [v for v in latest(db, 'files', mid) if v['kind'] == 'matrix' and v['status'] == 'ready']
        if recommend
        else []
    )
    for code, point in CHECKS.items():
        check = selected.get(code)
        valid = (
            check
            and not db.execute(
                'SELECT 1 FROM mission_observations_v1 WHERE supersedes=?', (check['observation_id'],)
            ).fetchone()
        )
        missing = '观察已更正，需复核材料' if check else '缺少核对材料或结论'
        if valid and not valid_telemetry(check, facts):
            valid, missing = False, '遥测已变化、冲突或无法核实'
        if valid:
            try:
                qualify(db, evidence, mid, code, check['observation_id'], check['facts'], alarms)
            except (Refusal, EvidenceImageError):
                valid, missing = False, '选定材料已缺失或无法核验'
        item = dict(
            code=code,
            target_id=point,
            completed=bool(valid),
            selection=check,
            missing=None if valid else missing,
            follow_up=None if valid else '/api/missions/follow-ups',
        )
        if recommend:
            item['recommendations'] = [
                p['id']
                for p in reversed(photos)
                if p['target_id'] == point and p['original_eligible'] and p['observation_id']
            ]
            if code == 'heat':
                item['recommended_matrix'] = max(
                    (m for m in matrices if m['target_id'] == point),
                    key=lambda m: m['preview']['peak_c'],
                    default={},
                ).get('id')
        items.append(item)
    return dict(
        mission_id=mid,
        coverage=coverage(db, mid),
        completed=sum(i['completed'] for i in items),
        required=len(items),
        items=items,
        missing=[i['code'] for i in items if not i['completed']],
    )


def close_checks(db, mission, evidence, alarms):
    mid = mission['mission_id']
    summary = progress(db, mid, evidence, alarms)
    for item in summary['items']:
        if item['completed']:
            continue
        # Even when all three checks at EX-ENV are missing each needs a
        # separate decision. Keep the legacy follow-up path and evidence rules.
        fid = identifier('FU')
        db.execute(
            """INSERT INTO mission_followups_v1(follow_up_id,mission_id,target_id,reason,created_at)
                      VALUES (?,?,?,'missed',?)""",
            (fid, mid, item['target_id'], mission['ended_at']),
        )
        db.execute('INSERT INTO next_missing VALUES (?,?,?)', (mid, item['code'], fid))


def verify_edition(db, old, evidence, alarms):
    groups = [(old['mission_id'], old['checks']['items'])]
    if linked := old['checks'].get('follow_up'):
        groups.append((linked['mission_id'], linked['items']))
    for mid, items in groups:
        actual = progress(db, mid, evidence, alarms(mid))
        valid = {i['selection']['id']: i['selection']['version'] for i in actual['items'] if i['completed']}
        ensure(
            all(not i['completed'] or valid.get(i['selection']['id']) == i['selection']['version'] for i in items),
            '所选材料无法再核实，需重新编制报告',
            'EVIDENCE_CONFLICT',
        )


def report(db, data, aid, expected, orders, evidence, alarms):
    action = data.get('action')
    if action == 'create':
        fields(data, 'action mission_id title', 'previous reason follow_up_mission_id')
        mid = data['mission_id']
        ensure(scope(db, mid)['status'] == 'closed', '须先封存任务快照')
        if 'previous' in data:
            prior = found(current(db, 'reports', token(data['previous'])))
            ensure(prior['status'] == 'archived' and prior['mission_id'] == mid)
            text(data.get('reason'))
        elif 'follow_up_mission_id' in data:
            text(data.get('reason'))
        key = identifier('RPT')
        summary = progress(db, mid, evidence, alarms(mid))
        supplement = data.get('follow_up_mission_id')
        if supplement:
            ensure(scope(db, supplement)['status'] == 'closed')
            linked = rows(
                db,
                """SELECT f.target_id,f.follow_up_id,f.reviewed_observation_id,
                    f.reviewer,f.reviewed_at,f.outcome,n.code FROM mission_links_v1 l
                JOIN mission_followups_v1 f USING(follow_up_id)
                JOIN next_missing n ON n.follow_up_id=f.follow_up_id AND n.mission_id=f.mission_id
                JOIN mission_observations_v1 o ON o.observation_id=f.reviewed_observation_id
                WHERE l.mission_id=? AND f.mission_id=? AND o.mission_id=?""",
                (supplement, mid, supplement),
            )
            reviewed = {(row['code'], row['reviewed_observation_id']) for row in linked}
            completed = [
                i
                for i in progress(db, supplement, evidence, alarms(supplement))['items']
                if i['completed'] and (i['code'], i['selection']['observation_id']) in reviewed
            ]
            ensure(completed, '只能选用已核实且材料齐全的后续复检')
            missing = [i for i in summary['missing'] if i not in {v['code'] for v in completed}]
            summary['follow_up'] = dict(
                mission_id=supplement,
                mission_sha256=reports.report(db, supplement)['sha256'],
                links=linked,
                items=completed,
                remaining=missing,
                combined_completed=summary['required'] - len(missing),
            )
        archive = reports.report(db, mid)
        doc = dict(
            mission_id=mid,
            title=text(data['title']),
            status='draft',
            checks=summary,
            action=action,
            previous=data.get('previous'),
            reason=data.get('reason'),
            mission_sha256=archive['sha256'],
            incidents=archive['snapshot']['incidents'],
            orders=orders,
            follow_ups=archive['snapshot']['follow_ups'],
            missed_targets=archive['snapshot']['missed_targets'],
            close_reason=archive['snapshot']['reason'],
        )
    else:
        fields(data, 'action id reason', 'title')
        key = token(data['id'])
        old = found(current(db, 'reports', key))
        transitions = {
            ('draft', 'submit'): 'submitted',
            ('returned', 'revise'): 'draft',
            ('submitted', 'return'): 'returned',
            ('submitted', 'approve'): 'approved',
            ('approved', 'archive'): 'archived',
        }
        status = transitions.get((old['status'], action))
        ensure(status)
        doc = dict(status=status, action=action, reason=text(data['reason'], 800))
        if 'title' in data:
            require(action == 'revise')
            doc['title'] = text(data['title'])
        if action in ('submit', 'approve', 'archive'):
            verify_edition(db, old, evidence, alarms)
        if action == 'archive':
            reviews = [
                {
                    k: r.get(k)
                    for k in ('action', 'version', 'actor', 'updated_at', 'reason', 'status', 'action_id')
                }
                for r in versions(db, 'reports', key)
            ]
            doc['snapshot'] = dict(old, review_history=reviews)
            doc['sha256'] = digest(doc['snapshot'])
    return append(db, 'reports', key, expected, doc, aid)
