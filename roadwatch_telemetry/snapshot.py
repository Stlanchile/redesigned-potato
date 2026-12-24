"""Strict projection of the Pi's status snapshot. Never retain an image or a raw error."""
from datetime import datetime, timezone
import math
import re

UNITS = {'ch4': '%LEL', 'o2': '%VOL', 'co': 'ppm', 'h2s': 'ppm', 'thermal': '°C'}
RGB = ('rgb1', 'rgb2')
SOURCES = (*UNITS, 'smoke')
MEASURING = {'normal', 'warning', 'low_alarm', 'high_alarm', 'stel_alarm', 'twa_alarm'}
STATUS = MEASURING | {'warming', 'data_error', 'sensor_fault', 'access_fault', 'over_range',
                      'calibration_required', 'timeout', 'reserved', 'communication_fault', 'read_error'}
STAMP = re.compile(r'[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}'
                   r'(?:\.[0-9]{1,6})?(?:Z|[+-](?:[01][0-9]|2[0-3]):[0-5][0-9])')


def utc(dt):
    return dt.astimezone(timezone.utc).isoformat(timespec='microseconds').replace('+00:00', 'Z')


def instant(value):
    if not isinstance(value, str) or not STAMP.fullmatch(value):
        raise ValueError('Timezone required')
    # Support the standard-library probe on Python 3.10 too.
    value = re.sub(r'\.(\d{1,6})', lambda m: '.' + m[1].ljust(6, '0'), value)
    return datetime.fromisoformat(value.replace('Z', '+00:00')).astimezone(timezone.utc)


def mapping(value):
    return value if isinstance(value, dict) else {}


def number(value):
    if type(value) in (int, float) and -1e9 <= value <= 1e9 and math.isfinite(value):
        return value
    return None


def gas_reading(item, key):
    status, unit = item.get('status'), item.get('unit')
    status = status if isinstance(status, str) and status in STATUS else 'unknown'
    reported = unit if unit in ('%LEL', '%VOL', 'ppm', 'mg/m3', 'ppb') else None
    # Only preserve the presence of upstream free text. It can contain serial errors.
    hint = isinstance(item.get('message'), str) and bool(item['message'].strip())
    value = item.get('value')
    if isinstance(value, str) and re.fullmatch(r'[0-9]{1,9}(?:\.[0-9]{1,6})?', value):
        value = float(value)
    if not item:
        quality = 'missing'
    elif status == 'warming':
        quality = 'warming'
    elif status not in MEASURING:
        quality = 'module_fault'
    elif unit != UNITS[key]:
        quality = 'unit_mismatch'
    elif value is None:
        quality = 'null_value'
    elif number(value) is None or value < 0:
        quality = 'invalid_value'
    else:
        quality = 'ok'
    return dict(module_status=status, reported_unit=reported, hint=hint, quality=quality,
                value=value if quality == 'ok' else None)


def age(row, now):
    if not row['sampled_at']:
        return 'unknown', None
    delta = (now - instant(row['sampled_at'])).total_seconds()
    return ('future' if delta < 0 else 'stale' if delta > row['ttl_seconds'] else 'fresh'), delta


def current(row, now):
    freshness, seconds = age(row, now)
    available = freshness == 'fresh' and row['quality'] == 'ok'
    return dict(row, available=available, age_seconds=seconds, freshness=freshness,
                value=row['value'] if available else None, fps=row['fps'] if available else None)


def channel(key, payload, now, settings):
    rgb = key in RGB
    image = rgb or key == 'thermal'
    group = 'rgb' if rgb else 'thermal' if image else 'gas'
    item = dict(channel=key, unit=UNITS.get(key), value=None, fps=None, module_status=None, hint=False,
                reported_unit=None, quality='missing', sampled_at=None, original_time=None,
                received_at=utc(now), lag_seconds=None, ttl_seconds=settings[f'telemetry.{group}_ttl'])
    if image:
        images = mapping(payload.get('images'))
        if images.get(key) is not True:
            return item
        stamp = mapping(images.get('times')).get(key)
        item['quality'] = 'ok'
        if rgb:
            fps = number(mapping(images.get('fps')).get(key))
            item['fps'] = fps if fps is not None and fps >= 0 else None
        else:
            raw = images.get('maximum_c')
            item['value'] = number(raw)
            if item['value'] is None:
                item['quality'] = 'null_value' if raw is None else 'invalid_value'
    else:
        gas = mapping(payload.get('gas'))
        reading = mapping(mapping(gas.get('readings')).get(key))
        if not reading:
            return item
        item.update(gas_reading(reading, key))
        stamp = gas.get('time')
    try:
        dt = instant(stamp)
    except (ValueError, OverflowError):
        return dict(item, quality='invalid_time', value=None, fps=None)
    lag = (now - dt).total_seconds()
    item.update(sampled_at=utc(dt), original_time=stamp, lag_seconds=lag)
    if lag < 0:
        item.update(quality='clock_future', value=None, fps=None)
    return item


def normalize(payload, now, settings):
    controls = mapping(payload.get('controls'))
    alarms = controls.get('alarms')
    complete = isinstance(alarms, list) and all(k in SOURCES for k in alarms)
    known = sorted({k for k in alarms if k in SOURCES}) if isinstance(alarms, list) else []
    state = {k: controls[k] if type(controls.get(k)) is bool else None
             for k in ('buzzer', 'gimbal', 'pending', 'centering')}
    recording = payload.get('recording')
    return dict(recording=recording if type(recording) is bool else None,
                controls=dict(state, alarms=known if complete or known else None, alarms_complete=complete),
                channels={k: channel(k, payload, now, settings) for k in (*UNITS, *RGB)})
