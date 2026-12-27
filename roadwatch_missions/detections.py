"""Local quality processing and explicit, versioned structured observations."""

from io import BytesIO

from PIL import ImageDraw, ImageFilter, ImageOps, ImageStat

from roadwatch_records import (
    append,
    canonical,
    check_version,
    current,
    digest,
    ensure,
    fields,
    found,
    identifier,
    integer,
    latest,
    number,
    require,
    text,
    token,
)

from . import media
from .exercise import original, scope

ALGORITHM = 'offline-contrast-v1'


def quality(image):
    gray = image.convert('L')
    stats = ImageStat.Stat(gray)
    hist = gray.histogram()
    return dict(
        mean=stats.mean[0],
        contrast=stats.stddev[0],
        edge_variance=ImageStat.Stat(gray.filter(ImageFilter.FIND_EDGES)).var[0],
        clipped_fraction=(hist[0] + hist[255]) / (gray.width * gray.height),
    )


def validate_result(obj, width, height):
    fields(obj, 'coordinates boxes', 'meters lamps')
    require(obj['coordinates'] == 'pixel-xywh' and isinstance(obj['boxes'], list) and len(obj['boxes']) <= 100)
    for box in obj['boxes']:
        fields(box, 'label bbox confidence')
        text(box['label'], 64)
        number(box['confidence'], 0, 1)
        require(isinstance(box['bbox'], list) and len(box['bbox']) == 4)
        x, y, w, h = box['bbox']
        integer(x, 0, width - 1)
        integer(y, 0, height - 1)
        integer(w, 1, width - x)
        integer(h, 1, height - y)
    for key in ('meters', 'lamps'):
        items = obj.get(key, [])
        require(isinstance(items, list) and len(items) <= 32)
        ids = set()
        for item in items:
            if key == 'meters':
                fields(item, 'id value unit')
                number(item['value'])
                require(item['unit'] in ('V', 'A', '°C', 'kPa', 'MPa', '%', 'mA', 'kW'))
            else:
                fields(item, 'id state')
                require(item['state'] in ('on', 'off', 'unknown', 'flashing'))
            require(token(item['id']) not in ids)
            ids.add(item['id'])


def save_image(db, entry, image, aid, algorithm, output):
    buf = BytesIO()
    image.save(buf, format='PNG')
    info = dict(
        kind='annotated',
        name=output + '.png',
        mission_id=entry['mission_id'],
        target_id=entry['target_id'],
        sampled_at=entry['sampled_at'],
        parent_id=entry['input_id'],
        parent_sha256=entry['input_sha256'],
        origin='synthetic',
        source_id='local-processor',
        device_id=entry['device_id'],
        processing_version=algorithm,
        output=output,
    )
    return media.store(db, info, buf.getvalue(), aid)['id']


def inputs(db, evidence, mid, key, enhanced_id=None):
    if key.startswith('EV-'):
        meta, raw = original(db, evidence, mid, key)
        if enhanced_id:
            enhanced, raw = media.content(db, enhanced_id, mid, meta['target_id'], 'annotated')
            ensure(
                enhanced['parent_id'] == key
                and enhanced['parent_sha256'] == meta['sha256']
                and enhanced.get('output') == 'enhanced',
                '增强输入不匹配',
                'EVIDENCE_CONFLICT',
            )
        image = media.decoded(raw, 'image/png' if enhanced_id else meta['mime_type'])
        data = dict(
            sampled_at=meta['received_at'],
            width=image.width,
            height=image.height,
            device_id=meta['robot_id'],
            enhanced_id=enhanced_id,
        )
    else:
        require(not enhanced_id)
        meta, raw = media.content(db, key, mid, kind='matrix')
        image = None
        data = dict(sampled_at=meta['sampled_at'], device_id=meta['device_id'], **meta['preview'])
    return dict(
        data,
        mission_id=mid,
        input_id=key,
        target_id=meta['target_id'],
        input_sha256=meta['sha256'],
        processed_sha256=digest(raw),
    ), image


def process(db, evidence, spec, aid, *, parent=None):
    fields(spec, 'mission_id input_id adapter', 'stage enhanced_id batch_id')
    mid, adapter = spec['mission_id'], spec['adapter']
    scope(db, mid)
    require(adapter in ('quality', 'structured', 'model', 'fixture'))
    stage = spec.get('stage', 'central')
    require(stage in ('edge', 'central'))
    entry, image = inputs(db, evidence, mid, token(spec['input_id']), spec.get('enhanced_id'))
    if parent:
        ensure(entry['processed_sha256'] == parent['processed_sha256'], '检测输入已变化', 'EVIDENCE_CONFLICT')
    entry.update(
        adapter=adapter,
        stage=stage,
        batch_id=spec.get('batch_id'),
        model_version=None,
        parameters=None,
        error=None,
        retryable=False,
        status='awaiting_results',
        result=None,
        simulated=adapter == 'fixture',
    )
    if adapter == 'model':
        entry.update(status='failed', error='MODEL_UNAVAILABLE', retryable=True)
    elif adapter == 'quality':
        if image is None:
            entry.update(
                model_version='matrix-statistics-v1',
                status='completed',
                parameters={},
                result={
                    k: entry[k] for k in ('peak_xy', 'peak_c', 'min_c', 'mean_c', 'delta_c', 'over_threshold')
                },
            )
        else:
            contrast = ImageOps.autocontrast(image, cutoff=1)
            enhanced = contrast.filter(ImageFilter.UnsharpMask(radius=1, percent=110, threshold=3))
            entry.update(
                model_version=ALGORITHM,
                parameters=dict(cutoff=1, radius=1, percent=110, threshold=3),
                status='completed',
                before=quality(image),
                after=quality(enhanced),
                output_id=save_image(db, entry, enhanced, aid, ALGORITHM, 'enhanced'),
            )
    elif adapter == 'fixture':
        # A deterministic fixture is never reported as real inference.
        entry.update(
            model_version='fixture-only-v1',
            parameters={},
            status='completed',
            result=dict(
                coordinates='pixel-xywh',
                boxes=[
                    dict(
                        label='synthetic',
                        bbox=[0, 0, min(16, entry['width']), min(16, entry['height'])],
                        confidence=1.0,
                    )
                ],
            ),
        )
    key = parent['id'] if parent else identifier('DET')
    return append(db, 'detections', key, parent['version'] if parent else 0, entry, aid)


def mutate(db, evidence, data, aid, expected):
    action = data.pop('action', None)
    if action == 'batch':
        fields(data, 'items')
        check_version(None, expected)
        require(isinstance(data['items'], list) and 0 < len(data['items']) <= 12)
        batch = identifier('BAT')
        jobs = []
        for spec in data['items']:
            require(isinstance(spec, dict) and 'batch_id' not in spec)
            jobs.append(process(db, evidence, dict(spec, batch_id=batch), aid))
        return dict(batch_id=batch, items=jobs, failed=sum(j['status'] == 'failed' for j in jobs))
    if action == 'create':
        check_version(None, expected)
        require('batch_id' not in data)
        return process(db, evidence, data, aid)
    prior = found(current(db, 'detections', token(data.get('id'))))
    check_version(prior, expected)
    if action == 'retry':
        fields(data, 'id', 'adapter')
        ensure(prior['status'] == 'failed')
        spec = {k: prior[k] for k in ('mission_id', 'input_id', 'stage', 'batch_id', 'enhanced_id') if k in prior}
        return process(db, evidence, dict(spec, adapter=data.get('adapter', prior['adapter'])), aid, parent=prior)
    require(action in ('receive', 'review'))
    result = data.get('result')
    validate_result(result, prior['width'], prior['height'])
    entry, image = inputs(db, evidence, prior['mission_id'], prior['input_id'], prior.get('enhanced_id'))
    ensure(entry['processed_sha256'] == prior['processed_sha256'], '原件摘要不符', 'EVIDENCE_CONFLICT')
    if action == 'receive':
        fields(data, 'id result model_version parameters input_sha256')
        ensure(prior['status'] == 'awaiting_results')
        ensure(data['input_sha256'] == prior['processed_sha256'], '模型输入不符', 'EVIDENCE_CONFLICT')
        parameters = data['parameters']
        require(isinstance(parameters, dict) and len(canonical(parameters)) <= 4000)
        patch = dict(
            model_version=text(data['model_version']),
            parameters=parameters,
            result=result,
            status='completed',
            origin='structured_upload',
        )
    else:
        fields(data, 'id result reason')
        ensure(prior['status'] in ('completed', 'reviewed'))
        patch = dict(status='reviewed', human_result=result, reason=text(data['reason'], 800))
    if image is not None:
        draw = ImageDraw.Draw(image)
        for box in result['boxes']:
            x, y, w, h = box['bbox']
            draw.rectangle([x, y, x + w - 1, y + h - 1], outline='red', width=2)
        patch['annotation_id'] = save_image(db, entry, image, aid, patch.get('model_version', 'human-v1'), 'boxes')
    return append(db, 'detections', prior['id'], expected, patch, aid)


def meter_history(db, key, target):
    result = []
    for job in latest(db, 'detections', target=target):
        record = job.get('human_result') or job.get('result') or {}
        for item in record.get('meters', []):
            if item['id'] == key:
                result.append(
                    dict(
                        item,
                        detection_id=job['id'],
                        version=job['version'],
                        stage=job['stage'],
                        mission_id=job['mission_id'],
                        sampled_at=job['sampled_at'],
                        reviewed=job['status'] == 'reviewed',
                    )
                )
    return dict(items=sorted(result, key=lambda item: item['sampled_at']))


def evaluate(db, data, aid, expected):
    fields(data, 'annotation_set label cases')
    require(isinstance(data['cases'], list) and 0 < len(data['cases']) <= 200)
    label = text(data['label'], 64)
    seen, inputs_used = set(), set()
    counts = {k: dict(tp=0, fp=0, tn=0, fn=0) for k in ('single', 'enhanced')}
    references = []
    for case in data['cases']:
        fields(case, 'site_id truth single enhanced')
        require(type(case['truth']) is bool and token(case['site_id']) not in seen, '同一病害点只计一次')
        seen.add(case['site_id'])
        pair = [found(current(db, 'detections', token(case[k]))) for k in counts]
        left, right = pair
        require(
            left['input_id'] == right['input_id']
            and left['input_sha256'] not in inputs_used
            and not left.get('enhanced_id')
            and right.get('enhanced_id')
            and left['stage'] == right['stage']
            and left['adapter'] == right['adapter']
            and left['model_version'] == right['model_version']
            and left['parameters'] == right['parameters']
        )
        inputs_used.add(left['input_sha256'])
        references.append(dict(case, versions=[job['version'] for job in pair]))
        for key, job in zip(counts, pair, strict=True):
            require(job['status'] in ('completed', 'reviewed') and job['adapter'] in ('structured', 'fixture'))
            predicted = any(box['label'] == label for box in job['result']['boxes'])
            counts[key][('t' if predicted == case['truth'] else 'f') + ('p' if predicted else 'n')] += 1
    for values in counts.values():
        tp, fp, fn = (values[k] for k in ('tp', 'fp', 'fn'))
        values.update(precision=tp / (tp + fp) if tp + fp else None, recall=tp / (tp + fn) if tp + fn else None)
    return append(
        db,
        'evaluations',
        identifier('CMP'),
        expected,
        dict(
            annotation_set=token(data['annotation_set']),
            label=label,
            n=len(seen),
            counts=counts,
            cases=references,
            limitation='合成或外部标注样本，分母为零时不可计算',
        ),
        aid,
    )
