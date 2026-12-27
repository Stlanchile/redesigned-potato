"""Local repairs reuse manual orders. Field verification has its own audit and authority."""

from roadwatch_records import (
    append,
    check_version,
    current,
    ensure,
    fields,
    identifier,
    integer,
    latest,
    listing,
    permit,
    require,
    text,
    token,
)
from roadwatch_time import utc_now

from . import manual


def prepare(dispatch, kind, data, aid, version, evidence, closure):
    """Verify the cross-store snapshot before taking the dispatch writer lock."""
    oid = token(data.get('order_id'))
    order = dispatch.detail(oid)
    event = order['incident_id'] or order.get('related_incident_id')
    permit(order['fixture'] and event and order['mission_id'])
    require(event == data.get('event_id'))
    mid, target = order['mission_id'], order['target_id']
    action = data.get('action')
    reason = text(data.get('reason'), 500)
    proof = evidence(order, event, data)
    base = dict(
        order_id=oid,
        event_id=event,
        mission_id=mid,
        target_id=target,
        action=action,
        reason=reason,
        order_version=order['version'],
        **proof,
    )
    operation = None
    if kind == 'repairs':
        ensure(version == 0, '维修及反馈记录为新增记录', 'REVISION_CONFLICT')
        manual.check_version(order, integer(data.get('order_version'), 1))
        if action == 'transfer':
            fields(
                data,
                'action order_id event_id reason order_version title requirements owner_role',
                'priority due_at',
            )
            ensure(order['status'] not in ('rejected', 'needs_review'))
            links = dict(
                mission_id=mid,
                target_id=target,
                fixture=True,
                relation='supplement',
                reason=reason,
                related_incident_id=event,
                related_order_id=oid,
            )
            operation = manual.Manual.prepare_create(dict(action_id=aid), manual.editable(data), links)
        else:
            fields(data, 'action order_id event_id reason order_version after_id attachment_ids')
            require(action == 'feedback' and order['source'] == 'manual')
            operation = dispatch.manual.change(
                oid,
                dict(
                    action_id=aid,
                    action='feedback',
                    note=reason,
                    expected_version=order['version'],
                    evidence_refs=[proof['original_id']],
                ),
            )
    else:
        ensure(order['status'] == 'resolved' and order['accepted'], '工单尚未验收')
        if action == 'close':
            fields(data, 'action event_id order_id reason')
            permit(closure)
        else:
            require(action in ('inspect', 'reinspect', 'rectify'))
            fields(
                data,
                'action event_id order_id reason after_id' + (' passed' if action != 'rectify' else ''),
                'attachment_ids',
            )
            if action != 'rectify':
                require(type(data.get('passed')) is bool)
                base['passed'] = data['passed']

    def commit(db):
        now = utc_now()
        if order['source'] == 'manual':
            manual.check_version(manual.current(db, oid), order['version'])
        verification = current(db, 'verifications', event)
        if verification:
            ensure(verification['status'] != 'closed', '已销号，保留核实记录')
        if 'after_id' in proof and action != 'close':
            used = db.execute(
                """SELECT 1 FROM next_versions WHERE kind IN ('repairs','verifications')
                    AND mission_id=? AND json_extract(body,'$.after_id')=? LIMIT 1""",
                (mid, proof['after_id']),
            )
            ensure(not used.fetchone(), '本次反馈或核实须使用新抓拍', 'EVIDENCE_CONFLICT')
        if kind == 'repairs':
            if action == 'transfer':
                transfers = [i for i in latest(db, kind, mid) if i['action'] == 'transfer']
                ensure(
                    not any(i['order_id'] == oid or i['child_id'] == oid for i in transfers),
                    '已转维修或该单本身为维修子单',
                )
            response = operation(db, now)
            base.update(status=response['status'], order_receipt=response, simulated_delivery=True)
            if action == 'transfer':
                base['child_id'] = response['order_id']
            return append(db, kind, identifier('REP'), version, base, aid, now=now)
        check_version(verification, version)
        before = verification['status'] if verification else None
        if verification:
            ensure(verification['order_id'] == oid)
        if action == 'close':
            ensure(before == 'recheck_passed', '须先复检通过')
            for item in latest(db, 'repairs', mid):
                if item['event_id'] == event and item['action'] == 'transfer':
                    ensure(manual.current(db, item['child_id'])['accepted'], '关联维修子单未验收')
            base.update(
                status='closed',
                authority='local_exercise_explicit',
                independent_reviewer_verified=False,
                warning='共享席操作，无法证明异人复核',
            )
        else:
            ensure(
                not verification or proof['captured_at'] >= verification['updated_at'],
                '请在上次核实或整改后重新抓拍',
                'EVIDENCE_CONFLICT',
            )
            if action == 'inspect':
                ensure(before is None)
                base['status'] = 'inspected' if data['passed'] else 'returned'
            elif action == 'rectify':
                ensure(before == 'returned', '仅退回后可登记整改')
                base['status'] = 'rectified'
                base['passed'] = None
            else:
                ensure(before in ('rectified', 'inspected'), '核实未通过时须先整改')
                base['status'] = 'recheck_passed' if data['passed'] else 'returned'
        return append(db, kind, event, version, base, aid, now=now)

    return commit


def read(store, kind, query, dispatch):
    with store.read() as db:
        result = listing(db, kind, query, 'mission_id target_id status event_id order_id')
        if 'event_id' in query:
            verification = current(db, 'verifications', query['event_id'])
            result['site_status'] = verification['status'] if verification else 'unverified'
    if kind == 'repairs' and 'event_id' in query:
        event = token(query['event_id'])
        orders, _, _, locator = dispatch.swarm.read(event=event)
        with store.read() as db:
            from .service import local_orders

            related = local_orders(db, {'related_incident_id': event})[0]
        permit(all(row['fixture'] for row in orders + related))
        result.update(primary=locator, orders=orders + related)
    if kind == 'repairs':
        for item in [result] if 'id' in result else result['items']:
            if 'child_id' in item:
                child = dispatch.detail(item['child_id'])
                item['child'] = {
                    k: child[k] for k in ('order_id', 'version', 'status', 'accepted', 'related_order_id')
                }
    return result
