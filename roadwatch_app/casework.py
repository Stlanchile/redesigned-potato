"""Resolve and verify cross-domain references before taking destination locks."""

from roadwatch_missions import media
from roadwatch_missions.exercise import original, scope
from roadwatch_missions.store import binding
from roadwatch_rag import materials
from roadwatch_records import current, ensure, found, permit, require, strings, token
from roadwatch_work_orders import field


class Casework:
    def __init__(self, server, closure):
        self.server, self.closure = server, closure
        self.office, self.evidence = server.dispatch_store, server.evidence

    def proof(self, order, event, data):
        mid, point = order['mission_id'], order['target_id']
        previous = None
        if data.get('action') == 'close':
            permit(self.closure)
            with self.office.read() as office:
                previous = current(office, 'verifications', event)
                ensure(
                    previous
                    and previous['status'] == 'recheck_passed'
                    and previous['order_id'] == order['order_id'],
                    '须先对同一工单复检通过',
                )
            data = dict(after_id=previous['after_id'], attachment_ids=[a['id'] for a in previous['attachments']])
        with self.evidence._db() as db:
            db.execute('BEGIN')
            scope(db, mid, point)
            linked = found(binding(db, event))
            ensure(
                linked['mission_id'] == mid and linked['target_id'] == point, '事件与工单不符', 'EVIDENCE_CONFLICT'
            )
            before, _ = original(db, self.evidence, mid, linked['evidence_id'], point)
            result = dict(
                original_id=before['evidence_id'],
                original_sha256=before['sha256'],
                original_url='/api/evidence/' + before['evidence_id'] + '/image',
            )
            if 'after_id' in data:
                after, _ = original(db, self.evidence, mid, data['after_id'], point, purpose='feedback')
                ensure(
                    after['feedback_for'] == event
                    and after['robot_id'] == before['robot_id']
                    and after['capture_requested_at'] >= order['updated_at'],
                    '应在本次办理后为同一事件重新抓拍',
                    'EVIDENCE_CONFLICT',
                )
                result.update(
                    after_id=after['evidence_id'],
                    after_sha256=after['sha256'],
                    captured_at=after['capture_requested_at'],
                    attachments=[],
                )
                for fid in strings(data.get('attachment_ids', []), 10):
                    attachment, _ = media.content(db, fid, mid, point, 'attachment')
                    result['attachments'].append(
                        {k: attachment[k] for k in ('id', 'sha256', 'name', 'download_url')}
                    )
            if previous:
                ensure(
                    all(previous[k] == v for k, v in result.items()),
                    '复检资料与已核实快照不符',
                    'EVIDENCE_CONFLICT',
                )
            return result

    def prepare(self, name, body, aid, expected, rag):
        if name in ('repairs', 'verifications'):
            return field.prepare(self.server.dispatch, name, body, aid, expected, self.proof, self.closure)
        if name == 'materials':
            source = {}
            attachment = None
            if body.get('action') == 'case':
                event = token(body.get('verification_id'))
                with self.office.read() as db:
                    item = found(current(db, 'verifications', event))
                    ensure(item['status'] in ('recheck_passed', 'closed'), '需复检通过后形成经验草稿')
                    source = {
                        k: item[k]
                        for k in (
                            'event_id',
                            'order_id',
                            'mission_id',
                            'target_id',
                            'original_id',
                            'original_sha256',
                            'after_id',
                            'after_sha256',
                            'version',
                        )
                    }
            else:
                require('verification_id' not in body)
            with self.evidence._db() as db:
                db.execute('BEGIN')
                if source:
                    for prefix, purpose in [('original', 'observation'), ('after', 'feedback')]:
                        record, _ = original(
                            db,
                            self.evidence,
                            source['mission_id'],
                            source[prefix + '_id'],
                            source['target_id'],
                            purpose=purpose,
                        )
                        ensure(record['sha256'] == source[prefix + '_sha256'], '案例原件不符', 'EVIDENCE_CONFLICT')
                if 'file_id' in body:
                    attachment = media.content(db, body['file_id'], kind='attachment')
            register = materials.prepare(body, expected, aid, source, attachment)
            return lambda tx: register(tx, rag)
        require(name == 'citations')
        key = token(body.get('target_id'))
        if body.get('target_type') == 'order':
            order = self.server.dispatch.detail(key)
            permit(order['fixture'])
            ensure(
                order['status'] in ('draft', 'approved', 'acknowledged', 'awaiting_acceptance')
                and order['target_id']
            )
            event = order['incident_id'] or order.get('related_incident_id')
            with self.evidence._db() as db:
                business = dict(order, category=found(binding(db, event))['category'] if event else None)
        else:
            with self.evidence._db() as db:
                business = found(current(db, 'assessments', key))
                ensure(business['status'] != 'invalidated')
        return lambda tx: materials.cite(tx, rag, body, business, aid, expected)

    def projection(self, refs, allowed, rag):
        """Pass verified values to local tools, never a DB, provider or mutation callback."""
        require(('citation_id' in refs) == ('citation.read' in allowed))
        require(('order_id' in refs) == ('order.read' in allowed))
        facts = {}
        with self.evidence._db() as db:
            db.execute('BEGIN')
            decision = found(current(db, 'assessments', refs['assessment_id']))
            ensure(decision['status'] == 'confirmed', '只可会商已确认的研判')
            mid, point, event = decision['mission_id'], decision['target_id'], decision['event_id']
            scope(db, mid, point)
            incident = found(binding(db, event))
            ensure(
                incident['observation_id'] == decision['observation_id']
                and incident['evidence_id'] == decision['evidence_id']
            )
            photo, _ = original(db, self.evidence, mid, incident['evidence_id'], point)
            ensure(photo['sha256'] == decision['sha256'])
            if 'original.read' in allowed:
                facts['original.read'] = dict(incident, sha256=photo['sha256'], event_id=event)
            if 'risk.read' in allowed:
                facts['risk.read'] = {
                    k: decision[k]
                    for k in (
                        'id',
                        'version',
                        'risk_level',
                        'risk',
                        'priority',
                        'rule_version',
                        'score_unavailable',
                    )
                }
        if 'order.read' in allowed:
            order = self.server.dispatch.detail(refs['order_id'])
            permit(
                order['fixture']
                and order['mission_id'] == mid
                and order['target_id'] == point
                and event in (order['incident_id'], order.get('related_incident_id'))
            )
            facts['order.read'] = {
                k: order[k] for k in ('order_id', 'version', 'status', 'accepted', 'updated_at')
            }
        if 'verification.read' in allowed:
            with self.office.read() as db:
                item = found(current(db, 'verifications', event))
                ensure(item['original_id'] == incident['evidence_id'])
                facts['verification.read'] = {
                    k: item[k] for k in ('id', 'version', 'order_id', 'status', 'after_id', 'after_sha256')
                }
        if 'citation.read' in allowed:
            store = rag()
            with store._db() as db:
                item = found(current(db, 'citations', refs['citation_id']))
                permit(
                    item['target_type'] == 'assessment'
                    and item['business_id'] == decision['id']
                    and item['business_version'] == decision['version']
                )
                selected = item['citation']
                actual, _ = materials.published(db, store, decision, selected['id'], selected['revision_digest'])
                ensure(actual == selected, '引文已变化', 'REVIEW_CONFLICT')
                facts['citation.read'] = selected
        return facts, mid, event
