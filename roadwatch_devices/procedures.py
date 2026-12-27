"""Versioned simulated drills. No alternate adapter, dispatch path or hold release."""

import json
import sqlite3
from contextlib import contextmanager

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
    initialize,
    integer,
    latest,
    listing,
    permit,
    receipt,
    replay,
    require,
    text,
    token,
)

from .context import resolve
from .service import ACTIVE, Problem, later, load
from .simulation import VALUES, registry
from .summary import REVIEWABLE

ROUTES = ('procedures', 'drills', 'manual-devices')
MANUAL = {
    'escape_light_6': ('light', 'verify_direction', 'restore'),
    'tunnel_alarm_7': ('activate', 'confirm_source', 'stop', 'verify_silence'),
}


@contextmanager
def transaction(devices):
    permit(devices is not None)
    try:
        with devices.transaction() as db:
            db.row_factory = sqlite3.Row
            yield db
    except Problem as exc:
        raise rejection(exc) from exc


def rejection(exc):
    if exc.status == 503:
        return Refusal(503, 'SERVICE_UNAVAILABLE', '模拟设备库不可用')
    if exc.status == 404:
        return Refusal(404, 'NOT_FOUND', '未登记设备或提案')
    conflicts = dict(
        device_conflict='DEVICE_CONFLICT',
        expired='AUTHORIZATION_INVALID',
        revision_conflict='REVISION_CONFLICT',
        assessment_blocked='ASSESSMENT_BLOCKED',
        action_conflict='ACTION_ID_CONFLICT',
        invalid_evidence='INVALID_EVIDENCE',
    )
    return Refusal(
        exc.status,
        conflicts.get(exc.code, 'STATE_CONFLICT' if exc.status == 409 else 'INVALID_REQUEST'),
        '请核对原设备提案、授权及回执',
    )


def setup(devices):
    with transaction(devices) as db:
        initialize(db)
        db.execute("""CREATE TABLE IF NOT EXISTS next_command_links(
            operation_id TEXT PRIMARY KEY, drill_id TEXT NOT NULL, step INTEGER NOT NULL,
            command_id TEXT UNIQUE NOT NULL, UNIQUE(drill_id,step))""")
    sweep(devices)


def sweep(devices):
    """Observe only. A recovered nonterminal intent is never delivered again."""
    if devices is None:
        return
    with transaction(devices) as db:
        now = devices.clock()
        for run in latest(db, 'drills'):
            state = run['status']
            if state in ('pending_authorization', 'ready') and now >= run['expires_at']:
                change = dict(status='timed_out', reason='步骤授权或执行超时', action='expire')
            elif state == 'dispatched':
                op = load(db, 'operations', run['operation_id'])
                devices.advance(db, op, now)
                if op['state'] in ACTIVE:
                    continue
                ensure(
                    op['state'] in (*REVIEWABLE, 'verified') and op['command']['command_id'] == run['command_id']
                )
                summary = found(
                    db.execute(
                        'SELECT body FROM verification_summaries WHERE id=?', (run['operation_id'],)
                    ).fetchone()
                )
                terminal = json.loads(summary[0])
                ensure(
                    terminal['command_id'] == run['command_id'] and terminal['terminal_revision'] == op['revision']
                )
                change = dict(
                    action='observe', outcome=op['state'], verification=terminal, reason=terminal['reason_code']
                )
                if op['state'] == 'verified':
                    done = run['step'] + 1
                    change.update(
                        step=done,
                        status='completed' if done == len(run['procedure']['steps']) else 'ready',
                        expires_at=later(now, run['procedure']['timeout_seconds']),
                    )
                else:
                    change['status'] = 'timed_out' if op['state'] == 'timed_out' else 'failed'
            else:
                continue
            append(
                db, 'drills', run['id'], run['version'], change, identifier('OBSERVE'), actor='simulator', now=now
            )


def read(devices, kind, query):
    with transaction(devices) as db:
        return listing(db, kind, query, 'mission_id status incident_id device_id procedure_id')


def define(db, data, aid, version):
    action = data.get('action')
    require(action in ('create', 'revise'))
    fields(data, 'action title steps timeout_seconds' + (' id reason' if action == 'revise' else ''))
    if action == 'revise':
        key = token(data['id'])
        found(current(db, 'procedures', key))
        text(data['reason'], 500)
    else:
        key = identifier('PROC')
    integer(data['timeout_seconds'], 1, 300)
    require(isinstance(data['steps'], list) and 1 <= len(data['steps']) <= 16)
    available = {item['device_id'] for item in registry() if item['available']}
    for step in data['steps']:
        fields(step, 'device_id indicator')
        permit(token(step['device_id']) in available)
        require(step['indicator'] in VALUES)
    return append(
        db,
        'procedures',
        key,
        version,
        dict(
            data,
            status='available',
            title=text(data['title']),
            capability='set_indicator',
            provenance='simulation',
        ),
        aid,
    )


def manual(db, data, aid, version):
    action = token(data.get('action'))
    fields(
        data,
        'action mission_id device_id method note' + (' id' if version else ''),
        'direction' if action == 'verify_direction' else '',
    )
    device = token(data['device_id'])
    require(device in MANUAL)
    actions = MANUAL[device]
    require(data['method'] in ('visual', 'audible', 'on_site', 'manual_signal'))
    if action == 'verify_direction':
        text(data.get('direction'), 100)
        require(data['method'] != 'audible')
    if action in ('confirm_source', 'verify_silence'):
        require(data['method'] in ('audible', 'on_site'))
    mid = token(data['mission_id'])
    if version:
        key = token(data['id'])
        old = found(current(db, 'manual-devices', key))
        ensure(old['device_id'] == device and old['mission_id'] == mid)
        check_version(old, version)
    else:
        ensure(
            all(
                row['status'] == 'completed' for row in latest(db, 'manual-devices') if row['device_id'] == device
            ),
            '请先核对未结束的人工记录',
        )
        key = identifier('HUMAN')
    ensure(version < len(actions) and action == actions[version], '请按人工操作和核实顺序记录')
    state = 'completed' if version + 1 == len(actions) else 'in_progress'
    return append(
        db,
        'manual-devices',
        key,
        version,
        dict(
            data,
            note=text(data['note'], 500),
            status=state,
            actor_identity_verified=False,
            provenance='manual_attestation',
            readback=None,
            counts_as_onboard=False,
        ),
        aid,
    )


def mutate(devices, db, kind, data, aid, version, context=None):
    if kind == 'manual-devices':
        return manual(db, data, aid, version)
    if kind == 'procedures':
        return define(db, data, aid, version)
    action, now = data.get('action'), devices.clock()
    if action == 'start':
        fields(data, 'action procedure_id procedure_version incident_id')
        key = identifier('DRILL')
        plan = found(current(db, 'procedures', token(data['procedure_id']), integer(data['procedure_version'], 1)))
        document = dict(
            procedure_id=plan['id'],
            procedure=plan,
            step=0,
            incident_id=data['incident_id'],
            mission_id=(context['mission'] or {}).get('mission_id'),
            context=context,
            action=action,
            provenance='simulation',
            status='pending_authorization',
            expires_at=later(now, plan['timeout_seconds']),
        )
    else:
        fields(data, 'action id reason')
        key = token(data['id'])
        old = found(current(db, 'drills', key))
        check_version(old, version)
        status = old['status']
        document = dict(action=action, reason=text(data['reason'], 500))
        if action == 'authorize':
            ensure(status == 'pending_authorization' and now < old['expires_at'])
            document.update(status='ready', authorized_at=now, authorization_id=aid)
        elif action == 'abort':
            ensure(status in ('pending_authorization', 'ready'), '已下发的步骤须先核查执行结果')
            document.update(status='aborted')
        else:
            require(action == 'recover')
            ensure(status in ('aborted', 'failed', 'timed_out'))
            # Recovery records the human disposition only. It cannot lift a
            # hold, override the verification or replay a past command.
            if old.get('outcome') in REVIEWABLE:
                reviews = db.execute(
                    'SELECT body FROM device_reviews WHERE id=? ORDER BY seq', (old['operation_id'],)
                ).fetchall()
                ensure(reviews, '请先通过设备核查入口登记意见')
                document.update(reviews=[json.loads(r[0])['review_id'] for r in reviews])
            document.update(status='recovery_recorded', resumed=False)
    return append(db, kind, key, version, document, aid, now=now)


def context(devices, evidence, incident):
    permit(devices is not None)
    with evidence._db() as db:
        db.execute('BEGIN')
        return found(resolve(evidence, db, token(incident)))


def dispatch(devices, data, aid, version, fingerprint):
    """Use the native authorize/dispatch fence and enlist the drill before delivery."""
    permit(devices is not None)
    fields(data, 'action id operation_id operation_revision')
    key, oid = token(data['id']), token(data['operation_id'])
    revision = integer(data['operation_revision'], 1)
    with transaction(devices) as db:
        run = found(current(db, 'drills', key))
        check_version(run, version)
        permit(run['status'] == 'ready' and load(db, 'operations', oid)['state'] == 'authorized')

    def enlist(db, operation, now):
        run = found(current(db, 'drills', key))
        check_version(run, version)
        permit(run['status'] == 'ready' and now < run['expires_at'])
        step = run['procedure']['steps'][run['step']]
        proposal, auth = operation['proposal'], operation['authorization']
        command = operation['command']['command_id']
        permit(
            proposal['device_id'] == step['device_id']
            and proposal['parameters']['indicator'] == step['indicator']
            and proposal['incident_id'] == run['incident_id']
            and auth['at'] >= run['updated_at']
            and auth['consumed_by'] == command
            and proposal['context'] == run['context']
        )
        db.execute('INSERT INTO next_command_links VALUES(?,?,?,?)', (oid, key, run['step'], command))
        value = append(
            db,
            'drills',
            key,
            version,
            dict(
                status='dispatched',
                operation_id=oid,
                command_id=command,
                action='dispatch',
                step_authorization=auth['authorization_id'],
                outcome=None,
                verification=None,
            ),
            aid,
            now=now,
        )
        receipt(db, aid, fingerprint, value)

    request = dict(action='dispatch', action_id='drill.' + digest([key, aid]), expected_revision=revision)
    try:
        devices.mutate(oid, request, enlist=enlist)
    except Problem as exc:
        raise rejection(exc) from exc
    with transaction(devices) as db:
        result = replay(db, aid, fingerprint)
        ensure(result is not None, '操作号已被其他设备操作使用', 'ACTION_ID_CONFLICT')
    sweep(devices)
    return result
