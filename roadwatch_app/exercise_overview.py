"""Batch exercise projections. One snapshot per authority, no loopback requests."""

import json
from collections import Counter
from datetime import datetime, timedelta

from roadwatch_missions.checks import valid_telemetry
from roadwatch_missions.schedule import zone
from roadwatch_missions.store import timestamp
from roadwatch_records import canonical, current, fields, latest, require, token
from roadwatch_spatial.catalog import CATALOG
from roadwatch_spatial.exercise import CHECKS, TERMINAL, TUNNEL, VERSION
from roadwatch_telemetry import onboard
from roadwatch_time import utc_now


def portion(count, total):
    return dict(count=count, total=total, ratio=count / total if total else None)


def tasks(rows):
    counts = Counter(r['status'] for r in rows)
    return dict(
        total=len(rows),
        completed=portion(counts['closed'], len(rows)),
        **{key: counts[key] for key in ('closed', 'active', 'planned', 'cancelled')},
    )


def dates(rows, key, day):
    return Counter(day(row[key]) for row in rows)


def tickets(dispatch, scope):
    # Reuse committed projections, including Swarm's disabled and partial-source states.
    queue = dispatch._list(False, {})
    inbox = dispatch._list(True, {})
    selected = [r for r in queue['items'] if r['mission_id'] in scope and r['fixture']]
    notices = [r for r in inbox['items'] if r['mission_id'] in scope]
    done = [r for r in selected if r['status'] == 'resolved']
    seconds = [
        (datetime.fromisoformat(r['updated_at']) - datetime.fromisoformat(r['created_at'])).total_seconds()
        for r in done
    ]
    return selected, dict(
        total=len(selected),
        resolved=len(done),
        acceptance=portion(len(done), len(selected)),
        pending=sum(r['pending'] for r in selected),
        partial=queue['partial'],
        duration_count=len(seconds),
        mean_seconds=sum(seconds) / len(seconds) if seconds else None,
        sources=queue['sources'],
        inbox_partial=inbox['partial'],
        unread=None if inbox['unread_count'] is None else sum(r['unread'] for r in notices),
    )


def telemetry(tx, scope, source, feed, facts):
    selected = canonical(sorted(scope))
    result = dict(
        channel_alerts=0,
        pending_review=0,
        confirmed_buzzers=0,
        pending_buzzers=0,
        events={},
        latest_observed_at=None,
        link=None,
        channels={},
        bound=False,
    )
    if tx is None:
        return result
    args = dict(scope=selected, source=source)
    prefix = """WITH eligible AS (
        SELECT * FROM next_bindings WHERE mission_id IN (SELECT value FROM json_each(:scope))
        AND (:source IS NULL OR json_extract(scope,'$[1]')=:source)) """
    result.update(
        channel_alerts=len(facts['alert_ids']),
        pending_review=facts['pending_review'],
        confirmed_buzzers=facts['confirmed_count'],
        pending_buzzers=len(facts['buzzers']) - facts['confirmed_count'],
        events=dict(Counter(i['kind'] for i in facts['events'])),
    )
    result['latest_observed_at'] = tx.execute(
        prefix
        + """
        SELECT max(f.at) FROM next_frames f JOIN eligible b ON b.id=f.binding_id
        WHERE f.outcome='accepted'""",
        args,
    ).fetchone()[0]
    live = feed.get('source') or {}
    active = tx.execute(
        prefix
        + """SELECT 1 FROM eligible WHERE end IS NULL
        AND json_extract(scope,'$[1]')=:live AND json_extract(scope,'$[2]')=:generation""",
        dict(args, live=live.get('source_id'), generation=live.get('generation')),
    ).fetchone()
    if active:
        result.update(
            bound=True,
            link=feed.get('link'),
            source_id=live['source_id'],
            channels={
                k: {f: r.get(f) for f in ('freshness', 'age_seconds', 'available', 'sampled_at')}
                for k, r in feed['channels'].items()
            },
        )
    return result


def summary(service, query):
    fields(query, '', 'mission_id tunnel_id terminal_id source_id from to timezone')
    tz = zone(query.get('timezone', 'Asia/Shanghai'))
    now = utc_now()
    start = timestamp(query['from']) if 'from' in query else ''
    end = timestamp(query['to']) if 'to' in query else 'Z'
    require(start < end)
    for key in ('mission_id', 'tunnel_id', 'terminal_id', 'source_id'):
        if key in query:
            token(query[key])
    source = query.get('source_id')

    def day(value):
        return datetime.fromisoformat(value).astimezone(tz).date()

    anchor = (
        day(now) if end == 'Z' else (datetime.fromisoformat(end) - timedelta(milliseconds=1)).astimezone(tz).date()
    )
    with service.evidence._db() as db, service.sensors() as tx:
        db.execute('BEGIN')
        missions = db.execute(
            """SELECT m.mission_id,m.status,m.created_at,m.catalog_version,n.terminal_id
            FROM missions_v1 m LEFT JOIN next_instances n USING(mission_id)
            WHERE m.mode='exercise' AND m.created_at>=? AND m.created_at<?
            ORDER BY m.rowid DESC""",
            (start, end),
        ).fetchall()
        photos = db.execute("""SELECT p.mission_id,p.purpose,p.evidence_id,e.file_size,e.robot_id,e.sha256
            FROM mission_evidence_v1 p JOIN missions_v1 m USING(mission_id)
            JOIN evidence e USING(evidence_id)
            WHERE m.mode='exercise' AND e.source_type='mock_robot' AND p.sha256=e.sha256""").fetchall()
        files = latest(db, 'files')
        from_source = {p['mission_id'] for p in photos if p['robot_id'] == source}
        from_source.update(v['mission_id'] for v in files if v['source_id'] == source)
        if tx is not None and source:
            from_source.update(
                r[0]
                for r in tx.execute(
                    "SELECT DISTINCT mission_id FROM next_bindings WHERE json_extract(scope,'$[1]')=?", (source,)
                )
            )
        terminal = query.get('terminal_id')
        from_device = {p['mission_id'] for p in photos if p['robot_id'] == terminal}
        tunnels = {VERSION: TUNNEL, CATALOG['version']: CATALOG['tunnel_id']}
        included = [
            r
            for r in missions
            if (not source or r['mission_id'] in from_source)
            and (not terminal or r['terminal_id'] == terminal or r['mission_id'] in from_device)
            and ('mission_id' not in query or r['mission_id'] == query['mission_id'])
            and ('tunnel_id' not in query or tunnels.get(r['catalog_version']) == query['tunnel_id'])
        ]
        scope = {r['mission_id'] for r in included}
        ids = canonical(sorted(scope))
        filtered = ' IN (SELECT value FROM json_each(?))'
        points = db.execute(
            """SELECT count(*),coalesce(sum(EXISTS (
              SELECT 1 FROM mission_observations_v1 o WHERE o.mission_id=t.mission_id AND o.target_id=t.target_id
          )),0) FROM mission_targets_v1 t WHERE t.sequence IS NOT NULL AND t.mission_id"""
            + filtered,
            (ids,),
        ).fetchone()
        abnormal = db.execute(
            """SELECT o.observation_id,o.mission_id,o.target_id,o.category,o.observed_at,
              m.catalog_version FROM mission_observations_v1 o JOIN missions_v1 m USING(mission_id)
              WHERE o.result='abnormal' AND NOT EXISTS (
              SELECT 1 FROM mission_observations_v1 c WHERE c.supersedes=o.observation_id)
              AND o.mission_id"""
            + filtered
            + ' ORDER BY o.observed_at,o.rowid',
            (ids,),
        ).fetchall()
        incidents = db.execute(
            """SELECT ev.id,ev.reported_at,e.risk_level FROM mission_incidents_v1 i
              JOIN evidence_events ev ON ev.id=i.event_id AND ev.evidence_id=i.evidence_id
              JOIN evidence e ON e.evidence_id=i.evidence_id JOIN mission_evidence_v1 p ON p.evidence_id=e.evidence_id
              WHERE e.source_type='mock_robot' AND p.purpose='observation' AND p.sha256=e.sha256
              AND p.mission_id"""
            + filtered,
            (ids,),
        ).fetchall()
        follow = db.execute(
            """SELECT count(*) FROM mission_followups_v1 WHERE reviewed_at IS NULL
                               AND mission_id"""
            + filtered,
            (ids,),
        ).fetchone()[0]
        special = {
            r['mission_id'] for r in included if r['catalog_version'] == VERSION and r['status'] != 'cancelled'
        }
        facts = onboard.summaries(tx, scope=ids) if tx else dict(events=[], buzzers=[])
        by_id = {e['id']: e for e in facts['events'] + facts['buzzers']}
        checks = db.execute(
            """SELECT v.body FROM next_versions v WHERE v.kind='checks'
            AND NOT EXISTS (SELECT 1 FROM next_versions n WHERE n.kind=v.kind AND n.id=v.id AND n.version>v.version)
            AND NOT EXISTS (SELECT 1 FROM mission_observations_v1 c
                            WHERE c.supersedes=json_extract(v.body,'$.observation_id'))
            AND v.mission_id"""
            + filtered,
            (canonical(sorted(special)),),
        )
        complete = sum(valid_telemetry(json.loads(row[0]), by_id) for row in checks)
        if tx and source:
            facts = onboard.summaries(tx, source_id=source, scope=ids)
        alarms = telemetry(tx, scope, source, service.telemetry.latest(), facts)
        fleet = current(db, 'terminals', TERMINAL) if any(r['terminal_id'] == TERMINAL for r in included) else None
        deliveries = [r for r in latest(db, 'dispatches') if r['mission_id'] in scope]
    orders, office = tickets(service.server.dispatch, scope)
    with service.office.read() as db:
        verified = [r for r in latest(db, 'verifications') if r['mission_id'] in scope]
    previous, recurring = {}, []
    for row in abnormal:
        if not row['category'] or row['category'] == 'other':
            continue
        group = (row['catalog_version'], row['target_id'], row['category'])
        stamp = datetime.fromisoformat(row['observed_at'])
        last = previous.setdefault(group, {})
        if any(mid != row['mission_id'] and stamp - t <= timedelta(days=30) for mid, t in last.items()):
            recurring.append(row['observation_id'])
        last[row['mission_id']] = stamp
    selected = [p for p in photos if p['mission_id'] in scope]
    contents = [(p['sha256'], p['file_size']) for p in selected]
    matches = [item for item in files if item['mission_id'] in scope]
    contents += [(m['sha256'], m['size']) for m in matches if m['status'] == 'ready']
    tracks = [m for m in matches if m['kind'] == 'track' and m['status'] == 'ready']
    storage = dict(
        records=len(selected) + len(matches),
        logical_bytes=sum(n for _, n in contents),
        distinct_bytes=sum(dict(contents).values()),
        missing=sum(m['status'] == 'missing' for m in matches),
    )
    reported, opened, created = (
        dates(incidents, 'reported_at', day),
        dates(orders, 'created_at', day),
        dates(included, 'created_at', day),
    )
    days = [anchor - timedelta(days=i) for i in reversed(range(30))]
    trend = [dict(day=d.isoformat(), reports=reported[d], orders=opened[d], missions=created[d]) for d in days]
    return dict(
        as_of=now,
        timezone=tz.key,
        filters=query,
        mode='exercise',
        selection='mission_created_at [from,to), source selects rounds, orders and inbox are mission-linked',
        mission_ids=sorted(scope),
        missions=tasks(included),
        today=tasks([m for m in included if day(m['created_at']) == day(now)]),
        points=portion(points[1], points[0]),
        checks=portion(complete, len(CHECKS) * len(special)),
        abnormal_observations=len(abnormal),
        follow_ups=follow,
        originals=sum(p['purpose'] == 'observation' for p in selected),
        incidents=len(incidents),
        risk=dict(Counter(r['risk_level'] or 'unknown' for r in incidents)),
        recurring_observations=recurring,
        recurrence_window_days=30,
        orders=office,
        site_status=dict(Counter(r['status'] for r in verified)),
        telemetry=alarms,
        terminal=fleet,
        dispatches=[
            {k: r[k] for k in ('id', 'status', 'mission_id', 'progress', 'terminal_id')} for r in deliveries
        ],
        position=None,
        distance_m=None,
        distance_reason='未接入可信实时定位与里程',
        historical_tracks=[
            {k: m[k] for k in ('id', 'mission_id', 'preview', 'origin', 'download_url')} for m in tracks
        ],
        storage=storage,
        trends={'7': trend[-7:], '30': trend},
    )
