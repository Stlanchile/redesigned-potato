"""Managed binary records. Blob, provenance and receipt commit or roll back together."""

import base64
import json
import math
import re
import subprocess
from datetime import datetime, timezone
from io import BytesIO

from PIL import Image, UnidentifiedImageError

from roadwatch_records import (
    Refusal,
    append,
    current,
    digest,
    ensure,
    fields,
    found,
    identifier,
    integer,
    latest,
    number,
    page,
    require,
    text,
    token,
)

from .exercise import original, scope

MAX_BYTES = 8 * 1024 * 1024
MIMES = {
    'jpg': 'image/jpeg',
    'jpeg': 'image/jpeg',
    'png': 'image/png',
    'mp4': 'video/mp4',
    'ply': 'application/octet-stream',
    'pcd': 'application/octet-stream',
    'json': 'application/json',
    'txt': 'text/plain',
    'md': 'text/markdown',
    'pdf': 'application/pdf',
}
IMAGES = ('jpg', 'jpeg', 'png')
FORMATS = {
    'image': IMAGES,
    'annotated': IMAGES,
    'thermal_image': IMAGES,
    'video': ('mp4',),
    'cloud': ('pcd', 'ply'),
    'map': ('json',),
    'matrix': ('json',),
    'track': ('json',),
    'reading': ('json',),
    'attachment': (*IMAGES, 'md', 'txt', 'pdf'),
}


def initialize(db):
    db.execute('CREATE TABLE IF NOT EXISTS next_blobs (sha256 TEXT PRIMARY KEY, content BLOB NOT NULL)')


def decoded(raw, mime):
    try:
        with Image.open(BytesIO(raw), formats=('PNG', 'JPEG')) as image:
            require(
                image.width * image.height <= 12_000_000
                and image.width > 0
                and image.height > 0
                and Image.MIME[image.format] == mime
                and not getattr(image, 'is_animated', False)
            )
            image.verify()
        with Image.open(BytesIO(raw), formats=('PNG', 'JPEG')) as image:
            return image.convert('RGB')
    except (OSError, UnidentifiedImageError, Image.DecompressionBombError, SyntaxError, ValueError) as exc:
        raise Refusal(message='图像无法完整解码') from exc


def acquired(value):
    # Never round a matrix into another thermal frame's acquisition time.
    require(
        isinstance(value, str)
        and re.fullmatch(
            r'[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,6})?(?:Z|[+-](?:[01][0-9]|2[0-3]):[0-5][0-9])',
            value,
        )
    )
    return (
        datetime.fromisoformat(value)
        .astimezone(timezone.utc)
        .isoformat(timespec='microseconds')
        .replace('+00:00', 'Z')
    )


def matrix(obj, info):
    fields(obj, 'sampled_at source_id unit coordinates values reference_c')
    require(
        obj['unit'] == '°C'
        and obj['coordinates'] == 'top-left-xy'
        and info['source_id'] == obj['source_id']
        and info['sampled_at'] == acquired(obj['sampled_at'])
    )
    grid = obj['values']
    require(
        isinstance(grid, list)
        and len(grid) == 24
        and all(isinstance(row, list) and len(row) == 32 for row in grid)
    )
    values = [number(value, -273.15, 2000) for row in grid for value in row]
    peak = max(values)
    pos = values.index(peak)
    ref = number(obj['reference_c'], -273.15, 2000)
    return dict(
        width=32,
        height=24,
        unit='°C',
        coordinates=obj['coordinates'],
        peak_xy=[pos % 32, pos // 32],
        peak_c=peak,
        min_c=min(values),
        mean_c=math.fsum(values) / len(values),
        reference_c=ref,
        delta_c=peak - ref,
        over_threshold=peak > 45.0,
        rule='exercise-peak-v1',
    )


def points(raw, fmt):
    # Restrict the exercise importer to unambiguous ASCII XYZ point clouds.
    lines = raw.decode('ascii').splitlines()
    require(lines)
    if fmt == 'ply':
        end = lines.index('end_header')
        require(lines[:2] == ['ply', 'format ascii 1.0'] and end < 50)
        header = [v for v in lines[2:end] if not v.startswith('comment ')]
        require(
            len(header) == 4
            and re.fullmatch('element vertex [0-9]+', header[0])
            and header[1:] == ['property float ' + k for k in 'xyz']
        )
        count = int(header[0].split()[-1])
    else:
        end = lines.index('DATA ascii')
        header = dict(line.split(' ', 1) for line in lines[:end] if line and not line.startswith('#'))
        require(
            end < 50
            and header.get('FIELDS') == 'x y z'
            and header.get('TYPE') == 'F F F'
            and header.get('SIZE') == '4 4 4'
            and header.get('COUNT', '1 1 1') == '1 1 1'
        )
        count = int(header['POINTS'])
        require(int(header['WIDTH']) * int(header['HEIGHT']) == count)
    require(0 < count <= 200000 and len(lines) == end + 1 + count)
    for line in lines[end + 1 :]:
        values = line.split()
        require(len(values) == 3 and all(math.isfinite(float(v)) for v in values))
    return dict(points=count, fields=['x', 'y', 'z'], encoding='ascii')


def video(raw):
    require(raw[4:8] == b'ftyp')
    try:
        result = subprocess.run(
            [
                'ffprobe',
                '-v',
                'error',
                '-protocol_whitelist',
                'pipe',
                '-f',
                'mov',
                '-select_streams',
                'v:0',
                '-count_packets',
                '-show_entries',
                'stream=width,height,codec_name,nb_read_packets,duration',
                '-of',
                'json',
                'pipe:0',
            ],
            input=raw,
            capture_output=True,
            timeout=5,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise Refusal(503, 'SERVICE_UNAVAILABLE', '本地视频检查器不可用') from exc
    require(result.returncode == 0)
    (stream,) = json.loads(result.stdout)['streams']
    require(
        stream.get('codec_name')
        and stream['width'] > 0
        and stream['height'] > 0
        and int(stream.get('nb_read_packets', '0')) > 0
    )
    return stream


def preview(info, raw):
    fmt = info['name'].rsplit('.', 1)[-1].lower()
    kind = info['kind']
    require(fmt in FORMATS[kind])
    if fmt in IMAGES:
        image = decoded(raw, MIMES[fmt])
        meta = dict(width=image.width, height=image.height)
    elif fmt == 'mp4':
        meta = video(raw)
    elif fmt in ('pcd', 'ply'):
        meta = points(raw, fmt)
    elif fmt == 'pdf':
        from pypdf import PdfReader
        from pypdf.errors import PyPdfError

        try:
            pdf = PdfReader(BytesIO(raw), strict=True)
            require(not pdf.is_encrypted and 1 <= len(pdf.pages) <= 500)
            meta = dict(pages=len(pdf.pages))
        except (PyPdfError, OSError) as exc:
            raise Refusal(message='PDF 无法读取') from exc
    elif fmt in ('md', 'txt'):
        data = text(raw.decode('utf-8'), 2_000_000)
        meta = dict(characters=len(data))
    else:
        obj = json.loads(raw.decode('utf-8'))
        if kind == 'matrix':
            meta = matrix(obj, info)
        elif kind == 'map':
            fields(obj, 'version frame width height resolution_m cells')
            size = integer(obj['width'], 1, 2048) * integer(obj['height'], 1, 2048)
            require(
                isinstance(obj['cells'], list)
                and len(obj['cells']) == size
                and all(type(v) is int and -1 <= v <= 100 for v in obj['cells'])
            )
            meta = dict(
                map_version=token(obj['version']),
                frame=token(obj['frame']),
                width=obj['width'],
                height=obj['height'],
                resolution_m=number(obj['resolution_m'], 0.0001, 100),
            )
        elif kind == 'track':
            fields(obj, 'map_version frame poses')
            require(isinstance(obj['poses'], list) and 0 < len(obj['poses']) <= 50000)
            last = ''
            previous, distance = None, 0.0
            for pose in obj['poses']:
                fields(pose, 'at x_m y_m')
                stamp = acquired(pose['at'])
                require(last < stamp <= info['sampled_at'])
                last = stamp
                xy = number(pose['x_m']), number(pose['y_m'])
                if previous is not None:
                    from math import dist

                    distance += dist(xy, previous)
                previous = xy
            meta = dict(
                map_version=token(obj['map_version']),
                frame=token(obj['frame']),
                count=len(obj['poses']),
                start_at=acquired(obj['poses'][0]['at']),
                end_at=last,
                path_length_m=distance,
                trusted_odometer=False,
            )
        else:
            fields(obj, 'channel value unit')
            units = dict(ch4='%LEL', o2='%VOL', co='ppm', h2s='ppm', smoke='boolean')
            require(units.get(token(obj['channel'])) == obj['unit'] and obj['unit'])
            if obj['channel'] == 'smoke':
                require(type(obj['value']) is bool)
            else:
                number(obj['value'], 0)
            meta = dict(obj, quality='uploaded', eligible_for_alarm=False)
    return MIMES[fmt], meta


def store(db, info, raw, aid, *, key=None, expected=0):
    if not 0 < len(raw) <= MAX_BYTES:
        raise Refusal(413, 'BODY_SIZE_INVALID', '文件为空或超过 8 MiB')
    checksum = digest(raw)
    ensure(checksum == info.get('sha256', checksum), '文件摘要不符', 'EVIDENCE_CONFLICT')
    mime, meta = preview(info, raw)
    db.execute('INSERT OR IGNORE INTO next_blobs VALUES (?,?)', (checksum, raw))
    ensure(
        digest(db.execute('SELECT content FROM next_blobs WHERE sha256=?', (checksum,)).fetchone()[0]) == checksum,
        '已有文件损坏',
        'EVIDENCE_CONFLICT',
    )
    key = key or identifier('FIL')
    data = dict(
        info,
        sha256=checksum,
        size=len(raw),
        mime=mime,
        preview=meta,
        status='ready',
        download_url='/api/backend-next/files/content?id=' + key,
        original_eligible=False,
    )
    return append(db, 'files', key, expected, data, aid)


def upload(db, evidence, data, aid, expected):
    fields(
        data,
        'action mission_id target_id kind source_id sampled_at name',
        'id content sha256 device_id origin parent_id processing_version reason chainage_m',
    )
    mid, point, kind = data['mission_id'], token(data['target_id']), token(data['kind'])
    scope(db, mid, point)
    require(kind in FORMATS and data['action'] in ('missing', 'upload', 'retry'))
    name = text(data['name'], 128)
    require(
        re.fullmatch(r'[\w-][\w .-]*\.[a-zA-Z0-9]+', name)
        and '..' not in name
        and name.rsplit('.', 1)[1].lower() in FORMATS[kind]
    )
    info = dict(
        mission_id=mid,
        target_id=point,
        name=name,
        kind=kind,
        sampled_at=acquired(data['sampled_at']),
        source_id=token(data['source_id']),
        origin=data.get('origin', 'manual'),
        device_id=token(data.get('device_id', data['source_id'])),
    )
    require(
        datetime.fromisoformat(info['sampled_at']) <= datetime.now(timezone.utc)
        and info['origin'] in ('synthetic', 'manual')
    )
    if 'chainage_m' in data:
        info.update(chainage_m=number(data['chainage_m'], 0), chainage_source='declared')
    if kind == 'annotated':
        parent, _ = original(db, evidence, mid, data.get('parent_id'), point)
        info.update(
            parent_id=parent['evidence_id'],
            parent_sha256=parent['sha256'],
            processing_version=text(data.get('processing_version'), 80),
        )
    else:
        require(not data.keys() & {'parent_id', 'processing_version'})
    key = None
    if data['action'] == 'retry':
        key = token(data.get('id'))
        prior = found(current(db, 'files', key))
        ensure(prior['status'] == 'missing' and all(prior[k] == v for k, v in info.items()))
    else:
        require('id' not in data)
    if data['action'] == 'missing':
        require('content' not in data and 'sha256' not in data)
        return append(
            db,
            'files',
            identifier('FIL'),
            expected,
            dict(info, reason=text(data.get('reason')), status='missing'),
            aid,
        )
    raw = base64.b64decode(text(data.get('content'), 12 * 1024 * 1024), validate=True)
    info.update(sha256=text(data.get('sha256'), 64))
    return store(db, info, raw, aid, key=key, expected=expected)


def content(db, key, mid=None, point=None, kind=None):
    item = found(current(db, 'files', token(key)))
    found(item if (not mid or item['mission_id'] == mid) and (not point or item['target_id'] == point) else None)
    ensure(
        item['status'] == 'ready' and (not kind or item['kind'] == kind), '材料类型或状态不符', 'EVIDENCE_CONFLICT'
    )
    row = db.execute('SELECT content FROM next_blobs WHERE sha256=?', (item['sha256'],)).fetchone()
    ensure(
        row and digest(row[0]) == item['sha256'] and len(row[0]) == item['size'],
        '材料校验失败',
        'EVIDENCE_CONFLICT',
    )
    return item, row[0]


def managed(db, mid=None):
    return [
        dict(
            r,
            kind='original',
            id=r['evidence_id'],
            origin='synthetic',
            status='ready',
            download_url='/api/evidence/' + r['evidence_id'] + '/image',
            original_eligible=r['purpose'] == 'observation',
        )
        for r in db.execute(
            """
        SELECT m.*,e.file_size AS size,e.received_at AS sampled_at,e.robot_id AS device_id,
               e.robot_id AS source_id,e.mime_type AS mime,ev.id AS event_id
        FROM mission_evidence_v1 m JOIN evidence e USING(evidence_id) JOIN missions_v1 t USING(mission_id)
        LEFT JOIN evidence_events ev USING(evidence_id)
        WHERE t.mode='exercise' AND e.source_type='mock_robot' AND (? IS NULL OR m.mission_id=?)""",
            (mid, mid),
        )
    ]


def event_index(db, mid):
    for row in db.execute(
        """SELECT p.mission_id,p.target_id,ev.id,ev.reported_at AS sampled_at,
            e.evidence_id,e.category,e.risk_level,e.robot_id AS device_id FROM evidence_events ev
            JOIN evidence e USING(evidence_id) JOIN mission_evidence_v1 p USING(evidence_id)
            JOIN missions_v1 m ON m.mission_id=p.mission_id WHERE m.mode='exercise'
            AND (? IS NULL OR p.mission_id=?)""",
        (mid, mid),
    ):
        yield dict(row, origin='synthetic', source_id=row['device_id'], kind='event', status='reported')
    for job in latest(db, 'detections', mid):
        base = {
            k: job[k]
            for k in ('mission_id', 'target_id', 'device_id', 'sampled_at', 'input_id', 'version', 'status')
        }
        reviewed = job.get('human_result')
        result = reviewed or job.get('result') or {}
        base.update(
            source_id='operator' if reviewed else job['adapter'],
            origin='manual' if reviewed else 'synthetic',
            detection_id=job['id'],
        )
        yield dict(base, id=job['id'], kind='detection', stage=job['stage'], model_version=job['model_version'])
        for label in ('meters', 'lamps'):
            if result.get(label):
                yield dict(base, id=job['id'] + '.' + label, kind=label, preview=result[label])
    for selection in latest(db, 'checks', mid):
        if selection['code'] == 'cabinet':
            for label in ('meters', 'lamps'):
                yield dict(
                    mission_id=selection['mission_id'],
                    target_id=selection['target_id'],
                    id=selection['id'] + '.' + label,
                    kind=label,
                    sampled_at=selection['updated_at'],
                    source_id='operator',
                    origin='manual',
                    status='reviewed',
                    preview=selection['facts'][label],
                    evidence_id=selection['facts']['evidence_id'],
                )


def index(db, query, events=()):
    keys = 'mission_id target_id source_id device_id kind status origin'
    fields(query, '', keys + ' id from to min_m max_m limit offset')
    mid = query.get('mission_id')
    items = managed(db, mid) + latest(db, 'files', mid) + list(event_index(db, mid)) + list(events)
    start = acquired(query['from']) if 'from' in query else ''
    end = acquired(query['to']) if 'to' in query else 'Z'
    require(start < end)
    low, high = number(float(query.get('min_m', -1e9))), number(float(query.get('max_m', 1e9)))
    require(low <= high)

    def matches(item):
        if 'min_m' in query or 'max_m' in query:
            metres = item.get('chainage_m')
            if metres is None or not low <= metres <= high:
                return False
        return (
            all(item.get(k) == query[k] for k in keys.split() if k in query)
            and start <= acquired(item['sampled_at']) < end
        )

    if 'id' in query:
        key = token(query['id'])
        return found(next((v for v in items if v['id'] == key and matches(v)), None))
    selected = sorted(
        (v for v in items if matches(v)), key=lambda i: (acquired(i['sampled_at']), i['id']), reverse=True
    )
    sizes = {item['sha256']: item['size'] for item in selected if 'sha256' in item and 'size' in item}
    return dict(
        page(selected, query),
        storage=dict(
            logical_bytes=sum(i.get('size', 0) for i in selected),
            distinct_bytes=sum(sizes.values()),
            distinct_contents=len(sizes),
            missing=sum(i['status'] == 'missing' for i in selected),
        ),
    )
