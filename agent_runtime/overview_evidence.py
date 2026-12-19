"""Allow-listed references from one incident journal. No evidence or RAG store access."""
import json
import math
import re
import time

from incident_agents.contracts import SEVERITIES, SOURCES


GAPS = frozenset("""
    missing stale invalid conflicting unavailable empty denied failed invalid_quality no_samples item_limit
    batch_unavailable sensor_unavailable tool_budget invalid_arguments stale_guidance invalid_support invalid_lesson
    no_match integrity_failure index_not_ready service_error no_corpus data_policy_denied knowledge_conflict
    unaligned shared_source incompatible unresolved uncorroborated_alarm alarm_unchecked latest_unchecked
    capture_time_unknown no_readings conflict
""".split())
STATES = {'active', 'clear', 'on', 'off', 'open', 'closed', 'online', 'offline',
          'water_seen', 'smoke_seen', 'light_out', 'no_issue'}
UNITS = {'', 'C', 'F', '%', 'ppm', 'A', 'mA', 'V', 'kV', 'W', 'kW', 'm', 'cm', 'mm', 'L/s', 'L/min', 'lx'}


def identifier(value):
    if not isinstance(value, str) or not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9@#_.:+-]{0,199}', value):
        raise ValueError
    return value


def risk(value):
    return value if value in SEVERITIES else None


def references(values):
    return list(dict.fromkeys(identifier(v) for v in values))


def sensor(item, pin):
    meta = item.get('metadata', {})
    if not pin or not meta.get('batch_digest'):
        return None
    if not all(meta.get(k) for k in ('source_id', 'asset_id', 'metric', 'revision')) or not item.get('observed_at'):
        return None
    if meta['batch_digest'] != pin['digest'] or meta.get('revision') != pin['revision']:
        raise ValueError
    if pin.get('sources') and not any(
            entry['source_id'] == meta['source_id'] and entry['asset_id'] == meta['asset_id']
            and entry['category'] == item.get('source') and meta['metric'] in entry['metrics']
            for entry in pin['sources']):
        raise ValueError
    value = meta.get('value')
    if not (value in STATES or type(value) in (int, float) and math.isfinite(value)):
        return None
    if meta.get('unit') not in UNITS:
        return None
    return dict(id=identifier(item['id']), source_id=identifier(meta['source_id']),
                asset_id=identifier(meta['asset_id']), metric=identifier(meta['metric']),
                value=value, unit=meta['unit'], observed_at=identifier(item['observed_at']),
                status=item['status'] if item.get('status') in ('available', 'invalid', 'stale', 'conflicting') else 'unknown',
                batch_digest=identifier(pin['digest']), revision=pin['revision'])


class Evidence:
    def __init__(self, initial):
        self.senders = set()
        self.provenance = dict(execution=None, evidence=None)
        self.pin = initial.get('sensor_pin')
        if self.pin and any(self.pin.get(k, initial.get(k)) != initial.get(k) for k in ('robot_id', 'evidence_id')):
            raise ValueError
        self.original = initial.get('evidence_id')
        self.photos = {}
        if self.original:
            self.photos[identifier(self.original)] = 'observed'
        self.sensors = {}
        self.knowledge = {}
        self.gaps = {}
        self.pairs = {}
        self.unchecked = []
        self.decision = None
        self.historical = False
        self.reviewed = False
        self.truncated = False

    def gap(self, kind, refs=(), source=None):
        code = kind if kind in GAPS else 'unknown'
        source = source if source in (*SOURCES, 'knowledge') else None
        refs = references(refs)
        # A review can repeat the RAG outcome "conflict". Only a recorded
        # sensor comparison identifies a pair that a client can dereference.
        if code == 'conflict' and self.pairs.get(tuple(sorted(refs))) != 'conflict':
            if ('knowledge_conflict', (), 'knowledge') in self.gaps:
                return
            code = 'unknown'
        self.gaps[code, tuple(refs), source] = dict(kind=code, evidence_refs=refs, source=source)

    def observe(self, records):
        for item in records:
            key = identifier(item['id'])
            if item.get('source') == 'photo':
                self.photos.setdefault(key, 'observed')
            elif record := sensor(item, self.pin):
                if self.sensors.setdefault(key, record) != record:
                    raise ValueError
            else:
                self.gap('missing', source=item.get('source'))

    def tool(self, payload):
        data = payload.get('data', {})
        self.observe(data.get('observations', []))
        self.truncated |= bool(data.get('truncated'))
        # These two checks describe the accumulated selection at that turn.
        # A later sensor read can complete the coverage.
        if data.get('observations'):
            self.unchecked = []
        for gap in data.get('gaps', []):
            kind = gap.get('kind')
            if kind in ('alarm_unchecked', 'latest_unchecked'):
                self.unchecked.append(kind)
            elif kind != 'conflict':
                self.gap(kind, gap.get('evidence_refs', ()))
        for comparison in data.get('comparisons', []):
            kind = comparison.get('kind')
            if kind in ('history', 'transition'):
                continue
            pair = references(comparison.get('evidence_refs', ()))
            if len(pair) != 2 or not self.sensors.keys() >= set(pair):
                self.gap('missing')
                continue
            if kind == 'corroborated':
                for key in pair:
                    self.gaps.pop(('uncorroborated_alarm', (key,), None), None)
            if kind in ('conflict', 'corroborated'):
                if self.pairs.setdefault(tuple(sorted(pair)), kind) != kind:
                    raise ValueError
            if kind != 'corroborated':
                self.gap(kind, pair)

    def message(self, msg, incident):
        if msg.get('incident_id', incident) != incident:
            raise ValueError
        sender, kind, data = msg.get('sender'), msg.get('kind'), msg.get('payload', {})
        self.senders.add(sender)
        if kind == 'evidence_bundle' and sender == 'sense':
            self.observe(data.get('observations', []))
            for gap in data.get('gaps', []):
                if gap.get('status') != 'conflict':
                    self.gap(gap.get('status'), source=gap.get('source'))
        elif kind == 'knowledge_result' and sender == 'rag':
            if not data.get('excerpts'):
                reason = data.get('outcome', 'missing')
                self.gap('knowledge_conflict' if reason == 'conflict' else reason, source='knowledge')
            for hit in data.get('excerpts', []):
                key = identifier(hit['id'])
                record = {k: identifier(str(hit[k])) if hit.get(k) is not None else None
                          for k in ('document_id', 'version', 'revision_digest')}
                self.knowledge[key] = dict(id=key, **record)
        elif sender == 'analysis' and kind in ('plan', 'no_action', 'needs_review'):
            self.decision = dict(decision=kind, recorded_severity=risk(data.get('severity')),
                                 message_id=identifier(msg['id']),
                                 evidence_refs=references(data.get('evidence_refs', [])),
                                 knowledge_refs=references(data.get('knowledge_refs', [])))
            self.historical = False
            for reason in data.get('gaps', []):
                self.gap(reason)
        elif kind in ('needs_review', 'start', 'evidence_request'):
            self.historical = True
            for reason in data.get('gaps', []):
                self.gap(reason)
        elif kind == 'review_record' and sender == 'operator':
            self.reviewed = True

    def read(self, db, sid, incident, deadline):
        if self.pin and self.pin.get('event_id', incident) != incident:
            raise ValueError
        # The event orders each committed message relative to later human input.
        # Exclude work-order copies, reports and history tools from the projection.
        rows = db.execute("""
            SELECT e.type, CASE WHEN e.type='agent.message' THEN m.body ELSE e.payload END
            FROM events e LEFT JOIN messages m ON e.type='agent.message' AND m.sid=e.sid
                AND m.id=json_extract(e.payload,'$.id')
            WHERE e.sid=? AND (
                e.type IN ('session.created','evidence.created','approval.received')
                OR (e.type IN ('tool.completed','tool.unavailable','tool.failed','tool.rejected')
                    AND json_extract(e.payload,'$.tool') LIKE 'sensor.%')
                OR (e.type='agent.message' AND json_extract(e.payload,'$.kind') IN
                    ('start','evidence_bundle','evidence_request','knowledge_result','plan',
                     'no_action','needs_review','review_record')))
            ORDER BY e.seq""", (sid,))
        for kind, raw in rows:
            if time.monotonic() >= deadline:
                raise TimeoutError
            if raw is None:
                self.gap('missing')
                self.historical = True
                continue
            payload = json.loads(raw)
            if kind == 'session.created':
                if self.original and payload.get('evidence_id', self.original) != self.original:
                    raise ValueError
                if payload.get('execution') in ('mock_model', 'real_model'):
                    self.provenance['execution'] = payload['execution']
                if payload.get('source_type') in ('mock_robot', 'real_robot'):
                    self.provenance['evidence'] = payload['source_type']
            elif kind == 'agent.message':
                self.message(payload, incident)
            elif kind.startswith('tool.'):
                self.tool(payload)
            elif kind == 'evidence.created':
                self.photos[identifier(payload['id'])] = 'observed'
            elif kind == 'approval.received':
                if payload.get('action') in ('reassess', 'supply_photo', 'request_review', 'reject'):
                    self.historical = True
                # The receipt commits before the worker records the review.
                # Leaving needs_review cannot validate the previous advice.
                if payload.get('action') == 'record_review':
                    self.reviewed = True
                if payload.get('action') == 'feedback':
                    for key in payload['update']['evidence_refs']:
                        self.photos[identifier(key)] = 'receipt'

    def project(self, status):
        for kind in self.unchecked:
            self.gap(kind)
        if not self.photos:
            self.gap('missing', source='photo')
        decision = self.decision
        cited = decision['evidence_refs'] if decision else []
        documents = decision['knowledge_refs'] if decision else []
        conflicts = [pair for pair, kind in self.pairs.items() if kind == 'conflict']
        confirmed = any(kind == 'corroborated' and set(pair) <= set(cited)
                        and all(self.sensors[r]['status'] == 'available' for r in pair)
                        for pair, kind in self.pairs.items())
        # Reserve complete pairs before single references. Never split a pair to
        # fill the last slot, and never emit dangling references after trimming.
        selected = {}
        for pair in conflicts:
            if len(selected.keys() | set(pair)) <= 64:
                selected.update(dict.fromkeys(pair))
        paired = set(selected)
        omitted = {r for pair in conflicts for r in pair} - paired
        for key in [*cited, *self.photos, *self.sensors]:
            if key not in omitted and len(selected) < 64 and (key in self.photos or key in self.sensors):
                selected[key] = None
        if len(selected) < len(self.photos) + len(self.sensors):
            self.truncated = True
        photos = [dict(id=k, source=self.provenance['evidence'], usage='cited' if k in cited else self.photos[k])
                  for k in selected if k in self.photos]
        sensors = [dict(self.sensors[k], usage='conflict' if k in paired else 'cited' if k in cited else 'observed')
                   for k in selected if k in self.sensors]
        keys = sorted(self.knowledge, key=lambda k: k not in documents)[:16]
        knowledge = [dict(self.knowledge[k], usage='cited' if k in documents else 'retrieved') for k in keys]
        if decision:
            if (not set(cited) <= self.photos.keys() | self.sensors.keys()
                    or any(not self.knowledge.get(key, {}).get('version')
                           or not self.knowledge[key]['document_id'] for key in documents)):
                self.gap('missing')
                self.historical = True
            review = decision['decision'] == 'needs_review'
            historical = self.historical or (not review and (
                self.reviewed or status in ('needs_review', 'cancelled') or bool(conflicts)))
            finding = ('conflict' if conflicts else 'insufficient' if review else
                       'corroborated' if confirmed else 'unknown')
            severity = 'unassessed' if historical or review else decision['recorded_severity'] or 'unassessed'
            decision.update(basis='historical' if historical else 'recorded', finding=finding, severity=severity,
                            evidence_refs=[k for k in selected if k in cited or k in paired],
                            knowledge_refs=[k for k in documents if k in keys])
        gaps = sorted(self.gaps.values(), key=lambda g: g['kind'] != 'conflict')
        visible = [g for g in gaps if set(g['evidence_refs']) <= selected.keys()][:16]
        return dict(photos=photos, sensors=sensors, knowledge=knowledge, gaps=visible,
                    truncated=self.truncated or len(visible) < len(gaps) or len(keys) < len(self.knowledge)), decision
