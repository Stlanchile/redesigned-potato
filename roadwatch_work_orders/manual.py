"""Manual work orders are coordination records. They cannot authorize field actions."""
from datetime import datetime, timezone
import json
from uuid import uuid4

from incident_agents.handle import TRANSITIONS
from .common import EVENT, MISSION, OPERATOR, ORDER, Problem, consistent, missing, require, valid
from .store import canonical, insert_notice
from .swarm import FLOW

PRIORITIES = ('low', 'normal', 'high', 'urgent')
EDITABLE = {'title', 'requirements', 'owner_role', 'priority', 'due_at'}
LINKS = {'mission_id', 'target_id', 'related_incident_id', 'related_order_id', 'relation', 'reason'}


def text(value, limit=100):
    require(isinstance(value, str) and 0 < len(value) <= limit and value.strip()
            and not any(ord(c) < 32 and c not in '\n\r\t' for c in value)
            and '<' not in value and '>' not in value, f'请填写不超过 {limit} 字的纯文本')
    return value.strip()


def due(value):
    if value is None:
        return None
    require(valid(value, r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)'))
    try:
        when = datetime.fromisoformat(value).astimezone(timezone.utc)
        return when.isoformat(timespec='milliseconds').replace('+00:00', 'Z')
    except (ValueError, OverflowError) as exc:
        raise Problem(400, '截止时间无效') from exc


def editable(data):
    require(data.get('priority', 'normal') in PRIORITIES, '优先级无效')
    return dict(title=text(data.get('title'), 120), requirements=text(data.get('requirements'), 2000),
                owner_role=text(data.get('owner_role'), 64), priority=data.get('priority', 'normal'),
                due_at=due(data.get('due_at')))


def options(status):
    allowed = [action for state, action in TRANSITIONS if state == status and action != 'request_review']
    if status == 'draft':
        allowed.insert(0, 'edit')
    return dict(allowed_actions=allowed, pending=bool(allowed),
                required_inputs={a: ['note', 'changes'] if a == 'edit' else ['note'] for a in allowed})


def summary(body):
    return dict({key: value for key, value in body.items() if key not in ('requirements', 'reason')},
                **options(body['status']))


def snapshot(row):
    consistent(row['body'] is not None)
    body = json.loads(row['body'])
    consistent(body['order_id'] == row['id'] and body['source'] == 'manual' and body['version'] == row['version']
               and body['status'] in FLOW and body['status'] != 'needs_review'
               and body['accepted'] == (body['status'] == 'resolved'))
    return body


def current(db, oid):
    row = db.execute("""
        SELECT v.body,o.version,o.id FROM dispatch_orders_v1 o
        LEFT JOIN dispatch_versions_v1 v ON v.order_id=o.id AND v.version=o.version WHERE o.id=?
    """, (oid,)).fetchone() if db else None
    if not row:
        missing()
    return snapshot(row)


def check_version(obj, version):
    if obj['version'] != version:
        raise Problem(409, '工单版本已变化，请重新确认', 'REVISION_CONFLICT')


def persist(db, body, action, aid, note, refs):
    oid, version = body['order_id'], body['version']
    now, status = body['updated_at'], body['status']
    nid = f'N-M-{oid[7:]}-V{version}'
    audit = dict(action_id=aid, order_id=oid, action=action, previous_version=version-1, version=version,
                 at=now, actor=OPERATOR, note=note, evidence_refs=refs, status=status,
                 registration='人工登记', mission_id=body['mission_id'], target_id=body['target_id'],
                 related_order_id=body['related_order_id'], related_incident_id=body['related_incident_id'])
    db.execute("""INSERT INTO dispatch_versions_v1(order_id,version,body,audit) VALUES(?,?,?,?)""",
               (oid, version, canonical(body), canonical(audit)))
    insert_notice(db, dict(notification_id=nid, type='work_order', source='manual', order_id=oid,
                           status=status, version=version, created_at=now, action=action,
                           title=('草稿已修改' if action == 'edit' else '工单' + FLOW[status]) + ' · ' + body['title'],
                           mission_id=body['mission_id'], owner_role=body['owner_role'],
                           session_id=None, incident_id=None))
    return dict(order_id=oid, version=version, previous_version=version-1, status=status,
                action=action, notification_id=nid)


class Manual:
    def __init__(self, store, relations, resolve):
        self.store, self.relations, self.resolve = store, relations, resolve

    def links(self, data):
        mid, point = data.get('mission_id'), data.get('target_id')
        event, oid = data.get('related_incident_id'), data.get('related_order_id')
        require(mid is None or valid(mid, MISSION))
        require(point is None or valid(point, r'[\w.-]{1,100}'))
        fixture = None
        relation = data.get('relation')
        if relation == 'supplement':
            text(data.get('reason'), 500)
            require(('related_incident_id' in data) != ('related_order_id' in data)
                    and (event is None) != (oid is None), '补充协作单需要一个明确的关联对象')
            if oid is not None:
                require(valid(oid, ORDER))
                parent = self.resolve(oid)
                require(parent.get('relation') != 'supplement', '请直接关联原单')
                event = parent['incident_id']
            else:
                require(valid(event, EVENT))
                parent = self.relations.event(event)
            require(mid is None or mid == parent['mission_id'], '关联任务不符')
            require(point is None or point == parent['target_id'], '关联点位不符')
            mid, point, fixture = parent['mission_id'], parent['target_id'], parent['fixture']
        else:
            require(not data.keys() & {'related_incident_id', 'related_order_id', 'reason', 'relation'},
                    '事件关联须明确创建补充协作单并说明原因')
        if mid:
            fixture = self.relations.mission(mid, point)
        return dict(mission_id=mid, target_id=point, fixture=fixture, relation=relation,
                    reason=data.get('reason'), related_incident_id=event, related_order_id=oid)

    def create(self, data):
        require(data.keys() <= EDITABLE | LINKS | {'action_id'})
        fields = editable(data)
        return self.prepare_create(data, fields, self.links(data))

    @staticmethod
    def prepare_create(data, fields, links):
        def commit(db, now):
            oid = 'WO-MAN-' + uuid4().hex
            body = dict(**fields, **links, order_id=oid, source='manual', version=1, status='draft',
                        incident_id=None, session_id=None, session_status=None, unavailable_reason=None,
                        accepted=False, created_at=now, updated_at=now)
            db.execute("""INSERT INTO dispatch_orders_v1 VALUES
                          (:order_id,:version,:created_at,:mission_id,:target_id,:related_incident_id,:related_order_id)""", body)
            return persist(db, body, 'create', data['action_id'], links['reason'] or '创建人工工单', [])

        return commit

    def change(self, oid, data):
        action, version = data.get('action'), data.get('expected_version')
        require(isinstance(action, str) and type(version) is int and 0 < version <= 9007199254740991)
        required = {'action', 'action_id', 'expected_version', 'note'}
        fields = {'edit': {'changes'}, 'feedback': {'evidence_refs'}}
        require(data.keys() <= required | fields.get(action, set()))
        note = text(data.get('note'), 2000)
        refs = data.get('evidence_refs', [])
        with self.store.read() as db:
            body = current(db, oid)
        check_version(body, version)
        if action not in options(body['status'])['allowed_actions']:
            raise Problem(409, '当前状态不能执行该操作', 'STATE_CONFLICT')
        if action == 'edit':
            changes = data.get('changes')
            require(isinstance(changes, dict) and changes and changes.keys() <= EDITABLE)
            updated = editable(body | changes)
            require(any(updated[k] != body[k] for k in updated), '草稿没有变化')
            body.update(updated)
        else:
            body['status'] = TRANSITIONS[body['status'], action]
        require(isinstance(refs, list) and len(refs) <= 10 and all(valid(ref, 'EV-[A-F0-9]{32}') for ref in refs)
                and len(set(refs)) == len(refs), '证据编号无效或重复')
        if refs:
            self.relations.references(body, refs)

        def commit(db, now):
            check_version(current(db, oid), version)
            body.update(version=version+1, updated_at=now, accepted=body['status'] == 'resolved')
            db.execute('UPDATE dispatch_orders_v1 SET version=? WHERE id=?', (version+1, oid))
            return persist(db, body, action, data['action_id'], note, refs)

        return commit

    def detail(self, oid, *, timeline=False):
        with self.store.read() as db:
            body = current(db, oid)
            rows = db.execute("""SELECT version,audit,body FROM dispatch_versions_v1
                                 WHERE order_id=? ORDER BY version""", (oid,))
            if timeline:
                return [dict(sequence=str(r['version']), type='manual.committed',
                             **json.loads(r['audit']), snapshot=json.loads(r['body'])) for r in rows]
            receipts = [json.loads(r['audit']) for r in rows if r['version'] > 1]
            consistent(len(receipts) == body['version']-1)
            return dict(body, **options(body['status']), receipts=receipts, report_id=None, lesson_id=None,
                        mission_binding=None, pending_action=None, registration=None)

    def publish(self, data):
        require(data.keys() <= {'title', 'content', 'owner_role', 'action_id', 'order_id', 'mission_id'})
        title, content = text(data.get('title'), 120), text(data.get('content'), 2000)
        role = text(data['owner_role'], 64) if 'owner_role' in data else None
        mid, oid = data.get('mission_id'), data.get('order_id')
        require(not ('mission_id' in data and 'order_id' in data), '请选择一种站内定位')
        if 'order_id' in data:
            require(valid(oid, ORDER))
            mid = self.resolve(oid)['mission_id']
        elif 'mission_id' in data:
            require(valid(mid, MISSION))
            self.relations.mission(mid, None)

        def commit(db, now):
            nid = 'N-P-' + uuid4().hex
            insert_notice(db, dict(notification_id=nid, type='announcement', source='manual', title=title,
                                   content=content, owner_role=role, created_at=now, order_id=oid, mission_id=mid,
                                   actor=OPERATOR, version=None, session_id=None, incident_id=None, status=None, action=None))
            return dict(notification_id=nid)

        return commit
