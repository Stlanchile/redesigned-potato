"""Calendar schedules produce normal missions, never terminal commands."""

import json
from calendar import monthrange
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from roadwatch_records import (
    Refusal,
    append,
    check_version,
    current,
    ensure,
    fields,
    found,
    identifier,
    integer,
    latest,
    listing,
    require,
    text,
    token,
)
from roadwatch_spatial.exercise import TERMINAL, VERSION

from .exercise import instance, scope
from .store import VERSION as STATIONS
from .store import catalog, timestamp


def initialize(db):
    db.execute("""CREATE TABLE IF NOT EXISTS next_instances (
        plan_id TEXT NOT NULL, due_at TEXT NOT NULL, mission_id TEXT UNIQUE NOT NULL REFERENCES missions_v1,
        terminal_id TEXT NOT NULL, snapshot TEXT NOT NULL, PRIMARY KEY(plan_id,due_at))""")
    db.execute("""CREATE TABLE IF NOT EXISTS next_due (
        plan_id TEXT PRIMARY KEY, ordinal INTEGER NOT NULL, due_at TEXT)""")
    db.execute('CREATE INDEX IF NOT EXISTS next_due_date ON next_due(due_at)')


def zone(name):
    try:
        return ZoneInfo(text(name, 80))
    except (ValueError, ZoneInfoNotFoundError) as exc:
        raise Refusal(message='无效时区') from exc


def occurrence(plan, n):
    """Anchor each calculation on the original day, including after a short February."""
    start = datetime.fromisoformat(plan['start']).astimezone(zone(plan['timezone']))
    frequency = plan['frequency']
    if n == 0:
        return plan['start']
    if frequency == 'once':
        return None
    if frequency == 'monthly':
        year, month = divmod(start.year * 12 + start.month - 1 + n, 12)
        if year > 9999:
            return None
        when = start.replace(year=year, month=month + 1, day=min(start.day, monthrange(year, month + 1)[1]))
    else:
        try:
            when = start + timedelta(days=n * (7 if frequency == 'weekly' else 1))
        except OverflowError:
            return None
    due = timestamp(when.isoformat())
    return due if not plan['end'] or due <= plan['end'] else None


def after(plan, now):
    local = datetime.fromisoformat(now).astimezone(zone(plan['timezone']))
    start = datetime.fromisoformat(plan['start']).astimezone(local.tzinfo)
    n = max(
        0,
        {
            'once': 0,
            'daily': (local.date() - start.date()).days,
            'weekly': (local.date() - start.date()).days // 7,
            'monthly': (local.year - start.year) * 12 + local.month - start.month,
        }[plan['frequency']],
    )
    while (due := occurrence(plan, n)) and due <= now:
        n += 1
    return n, due


def schedule(db, now, key=None):
    created = []
    for row in db.execute(
        """SELECT * FROM next_due WHERE due_at<=? AND (? IS NULL OR plan_id=?)
                              ORDER BY due_at,plan_id""",
        (now, key, key),
    ).fetchall():
        plan = current(db, 'plans', row['plan_id'])
        if plan['status'] != 'enabled':
            continue
        n, due = row['ordinal'], row['due_at']
        while due and due <= now and len(created) < 100:
            created.append(instance(db, plan, due, now))
            n += 1
            due = occurrence(plan, n)
        db.execute('UPDATE next_due SET ordinal=?,due_at=? WHERE plan_id=?', (n, due, plan['id']))
    return created


def change(db, data, aid, expected, now):
    action = data.get('action')
    require(action in ('create', 'revise', 'pause', 'resume'))
    creating = action == 'create'
    key = identifier('PLN') if creating else token(data.get('id'))
    prior = None if creating else found(current(db, 'plans', key))
    check_version(prior, expected)
    if prior:
        # Due work belongs to the old edition. Never silently drop a backlog.
        schedule(db, now, key)
        ensure(
            not db.execute('SELECT 1 FROM next_due WHERE plan_id=? AND due_at<=?', (key, now)).fetchone(),
            '请先完成到期批次',
        )
    if action in ('pause', 'resume'):
        fields(data, 'id action')
        ensure(prior['status'] == ('enabled' if action == 'pause' else 'paused'))
        patch = dict(status='paused' if action == 'pause' else 'enabled', action=action)
    else:
        fields(
            data,
            'action title template terminal_id start frequency' + ('' if creating else ' id'),
            'timezone end category targets',
        )
        require(
            data['template'] in (VERSION, STATIONS) and data['terminal_id'] == TERMINAL, '需显式选择目录和模拟终端'
        )
        selected = []
        if data['template'] == STATIONS:
            available = catalog('exercise')
            require(isinstance(data.get('targets'), list) and 0 < len(data['targets']) <= len(available))
            for target in data['targets']:
                fields(target, 'target_id requirement')
                tid = token(target['target_id'])
                require(tid in available and not any(s['target_id'] == tid for s in selected))
                selected.append(dict(available[tid], requirement=text(target['requirement'], 300)))
        else:
            require('targets' not in data)
        require(data['frequency'] in ('once', 'daily', 'weekly', 'monthly'))
        require(data.get('category', 'routine') in ('routine', 'special'))
        start = timestamp(data['start'])
        end = timestamp(data['end']) if 'end' in data else None
        require(not end or start <= end)
        tz = zone(data.get('timezone', 'Asia/Shanghai'))
        patch = dict(
            title=text(data['title'], 100),
            template=data['template'],
            terminal_id=TERMINAL,
            targets=selected,
            start=start,
            timezone=tz.key,
            end=end,
            frequency=data['frequency'],
            category=data.get('category', 'routine'),
            action=action,
            status=prior['status'] if prior else 'enabled',
        )
    item = append(db, 'plans', key, expected, patch, aid, now=now)
    n, due = (0, item['start']) if creating else after(item, now)
    db.execute(
        """INSERT INTO next_due VALUES(?,?,?) ON CONFLICT(plan_id)
                  DO UPDATE SET ordinal=excluded.ordinal, due_at=excluded.due_at""",
        (key, n, due if item['status'] == 'enabled' else None),
    )
    return item


def plans(db, query):
    result = listing(db, 'plans', query, 'terminal_id status')
    for plan in [result] if 'id' in result else result['items']:
        plan['next_due'] = db.execute('SELECT due_at FROM next_due WHERE plan_id=?', (plan['id'],)).fetchone()[0]
        plan['instances'] = [
            dict(mission_id=r['mission_id'], **json.loads(r['snapshot']))
            for r in db.execute('SELECT * FROM next_instances WHERE plan_id=? ORDER BY due_at', (plan['id'],))
        ]
    return result


def trigger(db, data, expected, now):
    fields(data, 'id')
    key = token(data['id'])
    check_version(found(current(db, 'plans', key)), expected)
    schedule(db, now, key)
    return plans(db, {'id': key})


OPEN = ('sent', 'acknowledged', 'running')


def expire(db, now):
    for d in latest(db, 'dispatches'):
        if d['status'] in OPEN and d['deadline'] <= now:
            append(
                db,
                'dispatches',
                d['id'],
                d['version'],
                dict(status='timeout', action='timeout'),
                'timeout.' + d['id'],
                actor='调度服务',
                now=now,
            )


def dispatch(db, data, aid, expected, now):
    action = data.get('action')
    if action in ('online', 'offline'):
        fields(data, 'action terminal_id')
        require(data['terminal_id'] == TERMINAL)
        return append(db, 'terminals', TERMINAL, expected, dict(status=action, simulated=True), aid, now=now)
    if action == 'send':
        fields(data, 'action mission_id terminal_id', 'timeout_seconds')
        mid = data['mission_id']
        scope(db, mid, active=True)
        terminal = token(data['terminal_id'])
        ensure(
            db.execute(
                'SELECT 1 FROM next_instances WHERE mission_id=? AND terminal_id=?', (mid, terminal)
            ).fetchone(),
            '终端与任务不符',
        )
        ensure((current(db, 'terminals', terminal) or {}).get('status') == 'online', '终端离线')
        expire(db, now)
        ensure(
            not any(
                d['mission_id'] == mid or (d['terminal_id'] == terminal and d['status'] in OPEN)
                for d in latest(db, 'dispatches')
            ),
            '终端占用或任务已派发',
        )
        deadline = datetime.fromisoformat(now) + timedelta(
            seconds=integer(data.get('timeout_seconds', 120), 1, 3600)
        )
        key = identifier('DSP')
        patch = dict(
            mission_id=mid,
            terminal_id=terminal,
            status='sent',
            delivery_id=key,
            simulated=True,
            action=action,
            progress=0,
            deadline=timestamp(deadline.isoformat()),
        )
    else:
        extra = ' progress' if action == 'progress' else ' note' if action in ('fail', 'cancel') else ''
        fields(data, 'action id' + extra)
        key = token(data['id'])
        item = found(current(db, 'dispatches', key))
        check_version(item, expected)
        require(action in ('acknowledge', 'progress', 'complete', 'fail', 'cancel'))
        if action == 'progress':
            integer(data['progress'], 1, 99)
        if action in ('fail', 'cancel'):
            text(data['note'])
        if item['status'] not in OPEN or now >= item['deadline']:
            patch = dict(
                action='late', late_receipt=data, status='timeout' if item['status'] in OPEN else item['status']
            )
        else:
            if action != 'cancel':
                ensure(current(db, 'terminals', item['terminal_id'])['status'] == 'online', '终端离线')
            if action == 'acknowledge':
                ensure(item['status'] == 'sent')
            if action in ('progress', 'complete'):
                ensure(item['status'] in ('acknowledged', 'running'))
            patch = dict(
                action=action,
                status={
                    'acknowledge': 'acknowledged',
                    'progress': 'running',
                    'complete': 'completed',
                    'fail': 'failed',
                    'cancel': 'cancelled',
                }[action],
            )
            if action == 'progress':
                patch['progress'] = integer(data.get('progress'), item['progress'] + 1, 99)
            if action == 'complete':
                patch['progress'] = 100
            if action in ('cancel', 'fail'):
                patch['note'] = text(data.get('note'))
    return append(db, 'dispatches', key, expected, patch, aid, now=now)
