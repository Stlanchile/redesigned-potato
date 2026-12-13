"""Read the existing Swarm journal without loading LangGraph or starting workers."""
from contextlib import closing, contextmanager
import json
import sqlite3

from roadwatch_sensors import SensorStore
from roadwatch_sensors.contracts import time_ns
from roadwatch_spatial import SpatialService
from roadwatch_spatial.catalog import ASSETS


UNAVAILABLE_JOURNAL = object()


@contextmanager
def journal(path, *, serialize=False):
    # Same lock order as Swarm feedback (operations, then evidence). Never create
    # an empty journal on a machine running just the inspection service.
    if path is None:
        yield None
        return
    unavailable = UNAVAILABLE_JOURNAL if serialize else None
    try:
        path.lstat()
    except FileNotFoundError:
        yield None
        return
    except OSError:
        yield unavailable
        return
    if not path.is_file():
        yield unavailable
        return
    try:
        mode = 'rw' if serialize else 'ro'
        conn = sqlite3.connect(path.resolve().as_uri() + '?mode=' + mode, uri=True, timeout=10)
    except (OSError, sqlite3.Error):
        yield unavailable
        return
    with closing(conn):
        conn.row_factory = sqlite3.Row
        try:
            conn.execute('BEGIN IMMEDIATE' if serialize else 'BEGIN')
            conn.execute('SELECT id,status,initial,incident FROM sessions LIMIT 0')
            conn.execute('SELECT sid,seq,at,type,payload FROM events LIMIT 0')
            if serialize:
                conn.execute('SELECT sid,version,body FROM orders LIMIT 0')
        except sqlite3.Error as exc:
            if getattr(exc, 'sqlite_errorcode', None) in (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED):
                raise
            yield unavailable
            return
        yield conn


def last(conn, sid, types, cutoff):
    marks = ','.join('?' for _ in types)
    return conn.execute(f"""
        SELECT at,payload FROM events WHERE sid=? AND type IN ({marks})
        AND (? IS NULL OR at<=?) ORDER BY seq DESC LIMIT 1
    """, (sid, *types, cutoff, cutoff)).fetchone()


def incident(conn, event, *, cutoff=None, evidence=None, settings=None, measurements=False):
    result = dict(session_id=None, session_status='unavailable', order=None, report=None,
                  hazard_verification='unverified', spatial=None, sensor=None)
    if conn is None:
        return result
    try:
        session = conn.execute('SELECT id,status,initial FROM sessions WHERE incident=?', (event,)).fetchone()
        if not session:
            return dict(result, session_status='not_started')
        sid = session['id']
        created = last(conn, sid, ('session.created',), None)
        if not created:
            return result
        if cutoff and created['at'] > cutoff:
            return dict(result, session_status='not_started')
        state = json.loads(session['initial'])
        if state['incident_id'] != event or state['session_id'] != sid:
            return result
        order = last(conn, sid, ('workorder.created', 'workorder.updated'), cutoff)
        if cutoff is None:
            # A missing or inconsistent order event must not erase outstanding work.
            current = conn.execute('SELECT version,body FROM orders WHERE sid=?', (sid,)).fetchone()
            if bool(current) != bool(order):
                return result
        if order:
            body = json.loads(order['payload'])
            if cutoff is None and (json.loads(current['body']) != body
                                   or current['version'] != len(body['receipts']) + 1):
                return result
            if not isinstance(body['receipts'], list) or body['order_id'] != 'WO-' + event:
                return result
            if body['status'] == 'resolved' and (not body['receipts'] or body['receipts'][-1]['action'] != 'accept'):
                return result
            receipts = [{k: r[k] for k in ('at', 'action', 'evidence_refs')} for r in body['receipts']]
            result['order'] = dict(order_id=body['order_id'], status=body['status'], version=len(receipts)+1,
                                   accepted=body['status'] == 'resolved', recorded_at=order['at'], receipts=receipts)
        report = last(conn, sid, ('report.created',), cutoff)
        if report:
            result['report'] = dict(report_id='RPT-' + sid, recorded_at=report['at'],
                                    message_id=json.loads(report['payload'])['message_id'])
        result.update(session_id=sid, session_status='historical' if cutoff else session['status'],
                      session_created_at=created['at'])
        if evidence:
            if pin := state.get('spatial_pin'):
                data, refs = SpatialService(settings, evidence).resolve(state)
                result['spatial'] = dict(pin=pin, available=data is not None, associations=refs)
            if pin := state.get('sensor_pin'):
                batch = SensorStore(evidence).resolve(state)
                result['sensor'] = dict(pin=pin, available=batch is not None)
                if measurements and batch:
                    result['sensor']['readings'] = readings(batch, pin)
        return result
    except (KeyError, ValueError, TypeError, sqlite3.Error):
        return dict(result, session_status='unavailable', order=None, report=None)


def readings(batch, pin):
    # Only the latest usable sample per compatible stream is offered for comparison.
    end = time_ns(pin['reference_time'])
    target = pin['inspection_point_id']
    selected = {}
    for item in batch.readings:
        if target in ASSETS and item.source.asset_id != target:
            continue
        if (not item.source.ready or item.quality != 'valid' or time_ns(item.observed_at) > end
                or time_ns(item.received_at) > end):
            continue
        projected = item.project(pin)
        if projected.status != 'available':
            continue
        meta = projected.metadata
        key = stream_key(meta)
        if key not in selected or time_ns(selected[key]['observed_at']) < time_ns(item.observed_at):
            selected[key] = dict(meta, event_id=pin['event_id'], observation_id=item.observation_id,
                                 observed_at=item.observed_at, historical=True)
    return list(selected.values())


def stream_key(meta):
    return tuple(meta[k] for k in ('asset_id', 'metric', 'unit', 'source_id', 'equipment', 'provenance',
                                   'catalog_version', 'kind', 'alarm_code'))
