"""Exercise bindings and edge detection within the sole scalar writer transaction."""

import csv
import json
import re
from io import StringIO

from roadwatch_records import (
    append,
    canonical,
    check_version,
    ensure,
    fields,
    found,
    identifier,
    initialize,
    require,
    token,
)
from roadwatch_records import current as revision

from .snapshot import UNITS, current, instant, mapping, utc

# V2.1 simulator tick() thresholds. Never apply these to a physical deployment.
LIMITS = {'ch4': (None, 25), 'o2': (19.5, 23.5), 'co': (None, 24), 'h2s': (None, 10), 'thermal': (None, 45.0)}
GAS = tuple(k for k in LIMITS if k != 'thermal')


def measurement(row, now):
    channel = row['channel']
    low, high = LIMITS[channel]
    sample = current(row, now)
    valid = sample['available']
    value = sample['value']
    return dict(
        channel=channel,
        unit=row['unit'],
        sampled_at=row['sampled_at'],
        received_at=row['received_at'],
        raw_value=row['value'],
        value=value,
        quality=row['quality'],
        module_status=row['module_status'],
        freshness=sample['freshness'],
        available=valid,
        lower=low,
        upper=high,
        rule='exercise-peak-v1' if channel == 'thermal' else 'V2.1-simulator',
        exceeded=(value > high or (low is not None and value < low)) if valid else None,
    )


def initialize_tables(db):
    initialize(db)
    db.execute("""CREATE TABLE IF NOT EXISTS next_bindings (
        id TEXT PRIMARY KEY, scope TEXT NOT NULL, mission_id TEXT NOT NULL, target_id TEXT NOT NULL,
        start TEXT NOT NULL, end TEXT, UNIQUE(scope,start))""")
    db.execute('CREATE UNIQUE INDEX IF NOT EXISTS next_open ON next_bindings(scope) WHERE end IS NULL')
    db.execute("""CREATE TABLE IF NOT EXISTS next_frames (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT NOT NULL, binding_id TEXT, at TEXT NOT NULL,
        stamp TEXT, outcome TEXT NOT NULL, body TEXT NOT NULL)""")
    db.execute('CREATE INDEX IF NOT EXISTS next_frame_range ON next_frames(binding_id,seq)')
    db.execute("""CREATE TABLE IF NOT EXISTS next_measures (
        sample_id INTEGER PRIMARY KEY, binding_id TEXT NOT NULL, channel TEXT NOT NULL, stamp TEXT NOT NULL,
        body TEXT NOT NULL, UNIQUE(binding_id,channel,stamp))""")
    db.execute("""CREATE TABLE IF NOT EXISTS next_conflicts (
        sample_id INTEGER PRIMARY KEY, at TEXT NOT NULL)""")
    db.execute("""CREATE TABLE IF NOT EXISTS next_edges (
        binding_id TEXT PRIMARY KEY, watermark TEXT, body TEXT NOT NULL)""")
    db.execute("""CREATE TABLE IF NOT EXISTS next_episodes (
        id TEXT PRIMARY KEY, binding_id TEXT NOT NULL, kind TEXT NOT NULL, body TEXT NOT NULL)""")
    db.execute('CREATE INDEX IF NOT EXISTS next_episode_group ON next_episodes(binding_id,kind)')


def active(db, scope, at):
    return db.execute(
        """SELECT * FROM next_bindings WHERE scope=? AND start<=? AND (end IS NULL OR end>?)
                         ORDER BY start DESC LIMIT 1""",
        (scope, at, at),
    ).fetchone()


def bind(db, source, scope, data, aid, expected, now):
    action = data.get('action')
    if action == 'bind':
        fields(data, 'action source_id generation mission_id target_id')
        require(
            data['source_id'] == source['source_id'] and data['generation'] == source['generation'],
            '来源或代次未登记',
        )
        ensure(
            not db.execute(
                'SELECT 1 FROM next_bindings WHERE scope=? AND (end IS NULL OR end>?)', (scope, now)
            ).fetchone(),
            '来源已有绑定，请先结束原区间',
        )
        key = identifier('BND')
        check_version(None, expected)
        db.execute(
            'INSERT INTO next_bindings VALUES (?,?,?,?,?,NULL)',
            (key, scope, data['mission_id'], data['target_id'], now),
        )
        patch = dict(
            source,
            mission_id=data['mission_id'],
            target_id=data['target_id'],
            start=now,
            end=None,
            round_id=data['mission_id'],
            status='bound',
        )
    else:
        fields(data, 'action id')
        require(action == 'unbind')
        key = token(data['id'])
        check_version(found(revision(db, 'bindings', key)), expected)
        ensure(
            db.execute(
                'UPDATE next_bindings SET end=? WHERE id=? AND scope=? AND end IS NULL AND start<?',
                (now, key, scope, now),
            ).rowcount,
            '绑定已结束或时间不可靠',
        )
        patch = dict(end=now, status='ended')
    return append(db, 'bindings', key, expected, patch, aid, now=now)


class Observer:
    def __init__(self, store, mission_end):
        self.store, self.mission_end = store, mission_end

    def initialize(self, db):
        initialize_tables(db)
        # The first control after downtime cannot establish a new rising
        # edge without an upstream identifier or an observed quiet sample.
        db.execute(
            """UPDATE next_edges SET body=json_set(body,'$.uncertain',json('true'))
                      WHERE binding_id IN (SELECT id FROM next_bindings WHERE scope=? AND end IS NULL)""",
            (self.store.scope,),
        )

    @staticmethod
    def begin(now):
        return dict(start=utc(now))

    def feedback(self, context, payload):
        # Fetch an application-owned snapshot without holding the telemetry writer.
        with self.store.transaction() as db:
            opened = db.execute(
                'SELECT * FROM next_bindings WHERE scope=? AND end IS NULL', (self.store.scope,)
            ).fetchone()
        if opened and (end := self.mission_end(opened['mission_id'])):
            context['closed'] = opened['id'], max(opened['start'], utc(instant(end)))
        raw = mapping(payload.get('controls'))
        key = raw.get('event_id')
        context['upstream_id'] = key if isinstance(key, str) and re.fullmatch(r'[\w.-]{1,100}', key) else None
        context['centered'] = raw.get('centered') if type(raw.get('centered')) is bool else None
        try:
            context['device_at'] = utc(instant(raw.get('time')))
        except (ValueError, OverflowError):
            context['device_at'] = None

    def source_at(self, db, context, data, now, link):
        scope = self.store.scope
        if 'closed' in context:
            key, end = context['closed']
            if db.execute('UPDATE next_bindings SET end=? WHERE id=? AND end IS NULL', (end, key)).rowcount:
                previous = revision(db, 'bindings', key)
                append(
                    db,
                    'bindings',
                    key,
                    previous['version'],
                    dict(end=end, status='ended'),
                    'closed.' + key,
                    actor='任务结束',
                    now=end,
                )
        start, end = active(db, scope, context['start']), active(db, scope, utc(now))
        source = self.store.source
        # A late sample can still belong to a closed interval. Resolve the
        # scalar separately even when there is no current control assignment.
        if (
            not start
            and not end
            and not db.execute('SELECT 1 FROM next_bindings WHERE scope=? LIMIT 1', (scope,)).fetchone()
        ):
            return source
        changed = not start or not end or start['id'] != end['id']
        binding = end or start
        device = context['device_at']
        if device and device <= utc(now):
            owner = active(db, scope, device)
            if owner:
                binding = owner
        readings = {}
        for k in UNITS:
            m = measurement(data['channels'][k], now)
            stamp = m['sampled_at']
            owner = active(db, scope, stamp) if stamp and stamp <= utc(now) else None
            sample = db.execute(
                'SELECT id FROM samples WHERE scope=? AND channel=? AND sampled_at=?', (scope, k, stamp)
            ).fetchone()
            m['sample_id'] = sample[0] if sample else None
            m['binding_id'] = owner['id'] if owner else None
            if owner and sample:
                if m['quality'] == 'conflict':
                    db.execute('INSERT OR IGNORE INTO next_conflicts VALUES (?,?)', (sample[0], utc(now)))
                db.execute(
                    'INSERT OR IGNORE INTO next_measures VALUES (?,?,?,?,?)',
                    (sample[0], owner['id'], k, stamp, canonical(m)),
                )
            if not owner or not binding or owner['id'] != binding['id']:
                # Do not leak the old round's values in the new round's frames.
                m.update(
                    available=False,
                    exceeded=None,
                    value=None,
                    raw_value=None,
                    sample_id=None,
                    binding_id=None,
                    quality='outside_interval' if stamp else m['quality'],
                )
            readings[k] = m
        if not binding:
            return source
        stamps = [v['sampled_at'] for v in readings.values() if v['available']]
        stamp = device or max(stamps, default=None)
        previous = db.execute('SELECT * FROM next_edges WHERE binding_id=?', (binding['id'],)).fetchone()
        watermark = previous['watermark'] if previous else None
        state = json.loads(previous['body']) if previous else {}
        outcome = 'accepted'
        if link != 'connected':
            outcome = link
        elif (changed and not device) or (device and not active(db, scope, device)):
            outcome = 'switch_pending'
        elif (
            not stamp
            or stamp > utc(now)
            or stamp < binding['start']
            or (binding['end'] and stamp >= binding['end'])
        ):
            outcome = 'time_pending'
        elif device and (now - instant(device)).total_seconds() > min(
            r['ttl_seconds'] for r in data['channels'].values() if r['channel'] in UNITS
        ):
            outcome = 'time_pending'
        elif watermark and stamp <= watermark:
            outcome = 'replayed' if stamp == watermark else 'late'
        elif not data['controls']['alarms_complete'] or data['recording'] is not True:
            outcome = 'feedback_pending'
        context.update(binding=dict(binding), measurements=readings, stamp=stamp, outcome=outcome, state=state)
        if outcome != 'accepted':
            return source
        return dict(source, mission_id=binding['mission_id'], target_id=binding['target_id'])

    def record(self, db, context, data, link, now, interruption):
        if 'binding' not in context:
            return
        binding = context['binding']
        key, at = binding['id'], utc(now)
        outcome = context['outcome']
        state = context['state']
        if interruption:
            state['uncertain'] = True
        if outcome in ('late', 'replayed'):
            # Persist the outcome without retaining an unbounded series of
            # identical polls. Never promote replays to new edges.
            last = db.execute(
                'SELECT stamp,outcome FROM next_frames WHERE binding_id=? ORDER BY seq DESC LIMIT 1', (key,)
            ).fetchone()
            if last and last['stamp'] == context['stamp'] and last['outcome'] == outcome:
                return
        ids = {
            r['channel']: r['alert_id']
            for r in db.execute(
                'SELECT channel,alert_id,body FROM alerts WHERE scope=? AND active=1', (self.store.scope,)
            )
            if json.loads(r['body'])['source']['mission_id'] == binding['mission_id']
            and json.loads(r['body'])['first_seen'] >= binding['start']
        }
        frame = dict(
            observed_at=at,
            device_at=context['device_at'],
            upstream_id=context['upstream_id'],
            controls=data['controls'],
            centered=context['centered'],
            channel_alerts=ids,
            recording=data['recording'],
            link=link,
            measurements=context['measurements'],
            interrupted_at=utc(interruption[0]) if interruption else None,
        )
        seq = db.execute(
            'INSERT INTO next_frames(scope,binding_id,at,stamp,outcome,body) VALUES(?,?,?,?,?,?)',
            (self.store.scope, key, at, context['stamp'], outcome, canonical(frame)),
        ).lastrowid
        frame['seq'] = seq
        if outcome not in ('accepted', 'late', 'replayed'):
            state['uncertain'] = True
        elif outcome == 'accepted':
            self._edges(db, key, frame, state)
            state['watermark'] = context['stamp']
        db.execute(
            """INSERT INTO next_edges VALUES (?,?,?) ON CONFLICT(binding_id)
                      DO UPDATE SET watermark=excluded.watermark,body=excluded.body""",
            (key, state.get('watermark'), canonical(state)),
        )

    @staticmethod
    def _edges(db, key, frame, state):
        controls = frame['controls']
        at, seq = frame['observed_at'], frame['seq']
        readings = frame['measurements']
        triggers = set(controls['alarms'])
        gas_known = all(readings[k]['available'] for k in GAS)
        exceeded = [k for k in GAS if readings[k]['exceeded']]
        heat = readings['thermal']['exceeded']
        smoke = 'smoke' in triggers
        buzzer = controls['buzzer']
        upstream = frame['upstream_id']

        def event(kind):
            old = state.get(kind)
            if old:
                return json.loads(db.execute('SELECT body FROM next_episodes WHERE id=?', (old,)).fetchone()[0])
            return dict(
                id=identifier('BZR' if kind == 'buzzer' else 'ALM'),
                kind=kind,
                binding_id=key,
                first_seen=at,
                first_seq=seq,
                device_at=frame['device_at'],
                upstream_id=upstream,
                alert_ids=[],
                sample_ids=[],
                cleared_at=None,
                scanned_at=None,
                centering_at=None,
                centered_at=None,
            )

        def save(item):
            if controls['gimbal'] is True and not item['scanned_at']:
                item['scanned_at'] = at
            if controls['centering'] is True and not item['centering_at']:
                item['centering_at'] = at
            if frame['centered'] is True and not item['centered_at'] and buzzer is False and item['cleared_at']:
                item['centered_at'] = at
            item.update(last_seen=at, last_seq=seq)
            db.execute(
                """INSERT INTO next_episodes VALUES (?,?,?,?) ON CONFLICT(id)
                          DO UPDATE SET body=excluded.body""",
                (item['id'], key, item['kind'], canonical(item)),
            )
            state[item['kind']] = None if item['cleared_at'] else item['id']

        conditions = dict(gas=bool(exceeded or triggers.intersection(GAS)), heat=heat, smoke=smoke)
        if not conditions['gas'] and not gas_known:
            conditions['gas'] = None
        # A thermal trigger may withdraw just as the first qualifying peak
        # arrives. Keep its identity without treating it as the temperature.
        if 'thermal' in frame['channel_alerts']:
            state['thermal_alert'] = frame['channel_alerts']['thermal']
        elif not heat and heat is not None and 'thermal' not in triggers:
            state.pop('thermal_alert', None)
        for kind, signal in conditions.items():
            if signal is None or (not signal and not state.get(kind)):
                continue
            obj = event(kind)
            channels = GAS if kind == 'gas' else ('thermal',) if kind == 'heat' else ('smoke',)
            obj['alert_ids'] = sorted(
                set(obj['alert_ids'])
                | {frame['channel_alerts'][k] for k in channels if k in frame['channel_alerts']}
            )
            for k in channels:
                if k in readings and readings[k]['exceeded']:
                    obj.setdefault('threshold_samples', {}).setdefault(k, readings[k])
                    obj['sample_ids'] = sorted(
                        set(obj['sample_ids']) | {r['sample_id'] for r in obj['threshold_samples'].values()}
                    )
            if kind == 'gas' and gas_known and exceeded and 'gas_basis' not in obj:
                obj['gas_basis'] = {k: readings[k] for k in GAS}
                obj['sample_ids'] = sorted(set(obj['sample_ids']) | {readings[k]['sample_id'] for k in GAS})
            if kind == 'heat':
                if state.get('thermal_alert'):
                    obj['alert_ids'] = sorted(set(obj['alert_ids']) | {state['thermal_alert']})
                peak = readings['thermal']['value']
                if signal and buzzer is False and not obj.get('silent_at'):
                    obj.update(silent_at=at, silent_seq=seq, silent_sample_id=readings['thermal']['sample_id'])
                if signal and peak > obj.get('peak_c', -1e9):
                    obj.update(
                        peak_c=peak,
                        peak_at=readings['thermal']['sampled_at'],
                        peak_xy=None,
                        peak_sample_id=readings['thermal']['sample_id'],
                        delta_c=None,
                        matrix_id=None,
                        buzzer_at_peak=buzzer,
                    )
                obj['sample_ids'] = sorted(
                    {
                        r
                        for r in (
                            obj.get('peak_sample_id'),
                            obj.get('silent_sample_id'),
                            obj['threshold_samples']['thermal']['sample_id'],
                        )
                        if r is not None
                    }
                )
            if not signal:
                obj.update(cleared_at=at, cleared_seq=seq)
            save(obj)

        if frame['centered'] is True and not buzzer and state.get('awaiting_center'):
            delayed = json.loads(
                db.execute(
                    'SELECT body FROM next_episodes WHERE id=?', (state.pop('awaiting_center'),)
                ).fetchone()[0]
            )
            delayed.update(centered_at=at, centered_seq=seq)
            save(delayed)
        if buzzer is True:
            new = not state.get('buzzer')
            episode = event('buzzer')
            causes = [state[k] for k in ('gas', 'smoke') if state.get(k)]
            if new:
                episode['sample_ids'] = [readings[k]['sample_id'] for k in exceeded]
            if new:
                state.pop('awaiting_center', None)
                same = bool(
                    upstream
                    and db.execute(
                        """SELECT 1 FROM next_episodes WHERE binding_id=?
                    AND kind='buzzer' AND json_extract(body,'$.upstream_id')=?""",
                        (key, upstream),
                    ).fetchone()
                )
                confirmed = bool(
                    causes
                    and (exceeded or smoke)
                    and (upstream or state.get('quiet'))
                    and not same
                    and (not state.get('uncertain') or upstream)
                )
                episode.update(
                    confirmed=confirmed,
                    confirmed_at=at if confirmed else None,
                    status='ringing' if confirmed else 'pending_review',
                    stopped_at=None,
                    causes=causes,
                    deviation=None if confirmed else 'unproven_edge_or_cause',
                )
            episode['causes'] = sorted(set(episode['causes'] + causes))
            episode['alert_ids'] = sorted(
                set(episode['alert_ids'])
                | {v for k, v in frame['channel_alerts'].items() if k in GAS or k == 'smoke'}
            )
            save(episode)
            state['quiet'] = False
        elif buzzer is False:
            # Missing/faulty gas is never a stop witness for an active gas alarm.
            sound = state.get('buzzer')
            if sound and (gas_known or not state.get('gas')):
                episode = event('buzzer')
                episode.update(
                    stopped_at=at,
                    cleared_at=at,
                    stopped_seq=seq,
                    status='stopped' if episode['confirmed'] else 'pending_review',
                )
                save(episode)
                if not episode['centered_at']:
                    state['awaiting_center'] = episode['id']
            if not state.get('buzzer'):
                state.update(quiet=True, uncertain=False)
        else:
            state['uncertain'] = True


def conflicts(db):
    return {
        r[0]
        for r in db.execute('SELECT id FROM samples WHERE conflict=1 UNION SELECT sample_id FROM next_conflicts')
    }


def channel_items(db, mid=None, source_id=None, target_id=None, scope=None):
    for row in db.execute(
        """SELECT a.body FROM alerts a
        JOIN next_bindings b ON b.scope=a.scope AND b.mission_id=json_extract(a.body,'$.source.mission_id')
        AND b.target_id=json_extract(a.body,'$.source.target_id')
        WHERE json_extract(a.body,'$.first_seen')>=b.start
        AND (b.end IS NULL OR json_extract(a.body,'$.first_seen')<b.end)
        AND (? IS NULL OR b.mission_id=?) AND (? IS NULL OR b.target_id=?)
        AND (? IS NULL OR json_extract(b.scope,'$[1]')=?)
        AND (? IS NULL OR b.mission_id IN (SELECT value FROM json_each(?))) ORDER BY a.id""",
        (mid, mid, target_id, target_id, source_id, source_id, scope, scope),
    ):
        yield json.loads(row[0])


def summaries(db, mid=None, source_id=None, target_id=None, *, scope=None):
    rows = db.execute(
        """SELECT b.scope,b.mission_id,b.target_id,e.body FROM next_episodes e
        JOIN next_bindings b ON b.id=e.binding_id WHERE (? IS NULL OR b.mission_id=?)
        AND (? IS NULL OR b.target_id=?) AND (? IS NULL OR b.mission_id IN (SELECT value FROM json_each(?)))
        ORDER BY e.rowid""",
        (mid, mid, target_id, target_id, scope, scope),
    )
    items = [
        dict(
            json.loads(row['body']),
            mission_id=row['mission_id'],
            target_id=row['target_id'],
            source_id=json.loads(row['scope'])[1],
            generation=json.loads(row['scope'])[2],
        )
        for row in rows
        if source_id is None or json.loads(row['scope'])[1] == source_id
    ]
    invalid = conflicts(db)
    for item in items:
        item['evidence_conflict'] = bool(invalid.intersection(item['sample_ids']))
    conflicted = {item['id'] for item in items if item['evidence_conflict']}
    for item in items:
        if item['kind'] == 'buzzer' and (item['evidence_conflict'] or conflicted.intersection(item['causes'])):
            item.update(
                confirmed=False, status='pending_review', deviation='evidence_conflict', evidence_conflict=True
            )
    # Channel matters include early triggers even when there is never a
    # qualifying business event. A terminal's open issue is never rebound.
    channels = list(channel_items(db, mid, source_id, target_id, scope))
    return dict(
        events=[i for i in items if i['kind'] != 'buzzer'],
        buzzers=[i for i in items if i['kind'] == 'buzzer'],
        confirmed_count=sum(i['kind'] == 'buzzer' and i['confirmed'] for i in items),
        pending_review=sum(c['reviewed_at'] is None for c in channels),
        alert_ids=[c['alert_id'] for c in channels],
    )


def frames(db, mid, source_id=None, target_id=None):
    for row in db.execute(
        """SELECT f.*,b.target_id FROM next_frames f JOIN next_bindings b ON b.id=f.binding_id
                              WHERE b.mission_id=? ORDER BY f.seq""",
        (mid,),
    ):
        origin, source, generation = json.loads(row['scope'])
        if (source_id and source != source_id) or (target_id and row['target_id'] != target_id):
            continue
        yield dict(
            json.loads(row['body']),
            seq=row['seq'],
            outcome=row['outcome'],
            binding_id=row['binding_id'],
            target_id=row['target_id'],
            source_id=source,
            generation=generation,
            origin=origin,
        )


def index(db, mid):
    for row in db.execute(
        """SELECT t.*,b.scope,b.mission_id,b.target_id,
            (c.sample_id IS NOT NULL OR s.conflict=1) AS conflict FROM next_measures t
            JOIN next_bindings b ON t.binding_id=b.id LEFT JOIN samples s ON s.id=t.sample_id
            LEFT JOIN next_conflicts c ON c.sample_id=t.sample_id
            WHERE (? IS NULL OR b.mission_id=?)""",
        (mid, mid),
    ):
        origin, source, generation = json.loads(row['scope'])
        sample = json.loads(row['body'])
        if row['conflict']:
            sample.update(quality='conflict', value=None, available=False, exceeded=None)
        yield dict(
            mission_id=row['mission_id'],
            target_id=row['target_id'],
            id='SMP-' + str(row['sample_id']),
            sampled_at=row['stamp'],
            kind='thermal' if row['channel'] == 'thermal' else 'gas',
            origin=origin,
            source_id=source,
            generation=generation,
            device_id=source,
            status=sample['quality'],
            preview=sample,
        )
    for alert in channel_items(db, mid):
        source = alert['source']
        yield dict(
            mission_id=source['mission_id'],
            target_id=source['target_id'],
            id=alert['alert_id'],
            sampled_at=alert['first_seen'],
            kind='channel_alert',
            channel=alert['channel'],
            status=alert['state'],
            source_id=source['source_id'],
            device_id=source['robot_id'],
            origin=source['origin'],
            generation=source['generation'],
            preview=alert,
        )
    data = summaries(db, mid)
    for item in data['events'] + data['buzzers']:
        yield dict(
            item,
            origin='synthetic',
            sampled_at=item['first_seen'],
            device_id=item['source_id'],
            status=item.get('status', 'cleared' if item['cleared_at'] else 'active'),
        )


def gas_csv(db, mid, source_id, files):
    stream = StringIO(newline='')
    writer = csv.writer(stream)
    writer.writerow(
        (
            'mission_id',
            'source_id',
            'generation',
            'binding_id',
            'seq',
            'channel',
            'unit',
            'sampled_at',
            'observed_at',
            'synthetic',
            'measured',
            'manual',
            'quality',
            'freshness',
            'gap',
            'lower_exclusive',
            'upper_exclusive',
            'exceeded',
            'rule',
            'origin',
            'record_id',
        )
    )
    seen = set()
    invalid = conflicts(db) if db is not None else set()
    for frame in frames(db, mid, source_id) if db is not None else ():
        for k in GAS:
            row = frame['measurements'][k]
            sid = row['sample_id']
            if sid and (sid in seen or row['binding_id'] != frame['binding_id']):
                continue
            if sid:
                seen.add(sid)
            gap = (
                frame['outcome']
                if frame['outcome'] != 'accepted'
                else (
                    row['quality'] if row['quality'] != 'ok' else row['freshness'] if not row['available'] else ''
                )
            )
            if sid in invalid:
                gap = 'conflict'
                row.update(quality='conflict', exceeded=None)
            writer.writerow(
                (
                    mid,
                    frame['source_id'],
                    frame['generation'],
                    frame['binding_id'],
                    frame['seq'],
                    k,
                    row['unit'],
                    row['sampled_at'],
                    frame['observed_at'],
                    row['raw_value'],
                    None,
                    None,
                    row['quality'],
                    row['freshness'],
                    gap,
                    row['lower'],
                    row['upper'],
                    row['exceeded'],
                    row['rule'],
                    frame['origin'],
                    'SMP-' + str(sid) if sid else None,
                )
            )
    for item in reversed(files):
        if item['kind'] != 'reading' or item['source_id'] != source_id or item['status'] != 'ready':
            continue
        preview = item['preview']
        if preview['channel'] not in GAS:
            continue
        # Uploaded values do not have a witnessed device transition or a live TTL.
        manual = item['origin'] == 'manual'
        writer.writerow(
            (
                mid,
                source_id,
                None,
                None,
                None,
                preview['channel'],
                preview['unit'],
                item['sampled_at'],
                item['created_at'],
                None if manual else preview['value'],
                None,
                preview['value'] if manual else None,
                'uploaded',
                'unknown',
                None,
                None,
                None,
                None,
                'unverified_upload',
                item['origin'],
                item['id'],
            )
        )
    return stream.getvalue().encode('utf-8')
