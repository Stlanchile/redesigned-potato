"""Build the opt-in local OpenAPI overlay. Never edit the stable provider contract."""

import json
import sys
from hashlib import sha256
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
PREFIX = '/api/backend-next/'
SCHEMAS = {}
EXAMPLES = []
COVERAGE = []
STRING = {'type': 'string', 'minLength': 1}
ID = dict(STRING, pattern='^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$')
N = dict(type='integer', minimum=0, maximum=2**53 - 1)
POSITIVE = dict(N, minimum=1)
BOOL = dict(type='boolean')
OBJECT = dict(type='object')
NULL = dict(type='null')
NUMBER = dict(type='number')
SHA = dict(type='string', pattern='^[a-f0-9]{64}$')
OPTIONAL_NUMBER = {'anyOf': [NUMBER, NULL]}
TIME = dict(STRING, pattern=r'^\d{4}-\d\d-\d\dT.+(?:Z|[+-]\d\d:\d\d)$')


def enum(values):
    return dict(type='string', enum=values.split())


def array(items, **attrs):
    return dict(type='array', items=items, **attrs)


def ref(key):
    return {'$ref': '#/components/schemas/Next' + key}


def define(key, spec):
    assert 'Next' + key not in SCHEMAS
    SCHEMAS['Next' + key] = spec
    return ref(key)


def obj(required_keys='', optional='', *, extra=False, **types):
    keys = required_keys.split() + optional.split()
    assert len(keys) == len(set(keys)) and types.keys() <= set(keys), (keys, types)
    return dict(
        type='object',
        required=required_keys.split(),
        additionalProperties=extra,
        properties={key: types.get(key, FIELDS.get(key, ID if key.endswith('_id') else STRING)) for key in keys},
    )


FIELDS = dict(
    id=ID,
    chainage_m=dict(NUMBER, minimum=0, maximum=1e9),
    expected_version=N,
    version=POSITIVE,
    order_version=POSITIVE,
    target_version=POSITIVE,
    operation_revision=POSITIVE,
    procedure_version=POSITIVE,
    workflow_version=POSITIVE,
    from_version=POSITIVE,
    expected_revision=POSITIVE,
    timeout_seconds=dict(POSITIVE, maximum=3600),
    observed_at=TIME,
    updated_at=TIME,
    created_at=TIME,
    sampled_at=TIME,
    start=TIME,
    end=TIME,
    sha256=SHA,
    input_sha256=SHA,
    revision_digest=SHA,
    scope=OBJECT,
    parameters=OBJECT,
    adapter=enum('model structured quality fixture'),
    stage=enum('edge central'),
    label=STRING,
    title=STRING,
    name=STRING,
    reason=dict(STRING, maxLength=800),
    passed=BOOL,
    attachment_ids=array(ID, uniqueItems=True, maxItems=10),
    retries=dict(N, maximum=3),
    progress=dict(POSITIVE, maximum=99),
    generation={'type': ['string', 'null']},
    origin=enum('manual synthetic'),
    content=dict(STRING, maxLength=11184812, pattern=r'^[A-Za-z0-9+/]*={0,2}$'),
    frequency=enum('once daily weekly monthly'),
    template=enum('exercise-five-v1 tuanshan-v1'),
    risk_level=enum('low medium high'),
    target_type=enum('order assessment'),
    kind=enum('image annotated video cloud map matrix thermal_image reading track attachment'),
    method=enum('visual audible on_site manual_signal'),
    due_at=TIME,
)
for identifier in ('detection_ids', 'history_ids', 'alarm_ids'):
    FIELDS[identifier] = array(ID, uniqueItems=True, maxItems=32)
FIELDS['targets'] = array(obj('target_id requirement'), minItems=1)
FIELDS['adjustments'] = array(
    obj('group dimension level reason', group=enum('risk priority'), level=FIELDS['risk_level']), maxItems=12
)
job = obj('mission_id input_id adapter', 'stage enhanced_id')
FIELDS['items'] = array(job, minItems=1, maxItems=12)
box = obj(
    'label bbox confidence', bbox=array(N, minItems=4, maxItems=4), confidence=dict(NUMBER, minimum=0, maximum=1)
)
FIELDS['result'] = define(
    'DetectionOutput',
    obj(
        'coordinates boxes',
        'meters lamps',
        coordinates={'const': 'pixel-xywh'},
        boxes=array(box, maxItems=100),
        meters=array(obj('id value unit', value=NUMBER, unit=enum('V A °C kPa MPa % mA kW')), maxItems=32),
        lamps=array(obj('id state', state=enum('on off unknown flashing')), maxItems=32),
    ),
)
FIELDS['cases'] = array(
    obj('site_id truth single enhanced', truth=BOOL, single=ID, enhanced=ID), minItems=1, maxItems=200
)
FLOW = array(
    obj(
        'role tool checkpoint',
        role=enum('sense analysis handle summarize'),
        checkpoint=BOOL,
        tool=enum('original.read risk.read citation.read order.read verification.read'),
    ),
    minItems=1,
    maxItems=5,
)
STEPS = array(
    obj(
        'device_id indicator',
        indicator=enum('off green amber'),
        device_id=enum('sim-success sim-refusal sim-timeout sim-ambiguous sim-mismatch'),
    ),
    minItems=1,
    maxItems=16,
)
METERS = obj(
    'temperature voltage current',
    **{
        name: obj('value unit', value=NUMBER, unit={'const': unit})
        for name, unit in [('temperature', '°C'), ('voltage', 'V'), ('current', 'A')]
    },
)
LAMPS = obj('green red spare', **{name: enum('on off') for name in ('green', 'red', 'spare')})
CHECKS = dict(
    road=obj('obstacle response result', response=enum('detour stop clear'), result=STRING),
    steps=obj('control passage parking', passage=enum('through detour')),
    crack=obj('evidence_id annotated_id review'),
    cabinet=obj('evidence_id meters lamps review', meters=METERS, lamps=LAMPS),
    gas=obj('event_id buzzer_id'),
    heat=obj('event_id evidence_id matrix_id'),
    smoke=obj('event_id buzzer_id evidence_id'),
)


def body(action, required, optional='', **overrides):
    prefix = 'action_id expected_version '
    if action:
        prefix += 'action '
        overrides['action'] = enum(action)
    if ('id' in required.split() and action != 'fork') or action in ('rectify', 'reinspect', 'close'):
        overrides['expected_version'] = POSITIVE
    return obj(prefix + required, optional, **overrides)


PLAN = 'title template terminal_id start frequency'
OPTIONS = 'timezone end category targets'
FILE = 'mission_id target_id kind source_id sampled_at name'
META = 'device_id origin parent_id processing_version chainage_m'
DECISION = 'mission_id observation_id'
BASIS = 'evidence_id risk_level detection_ids alarm_ids history_ids adjustments'
ORDER = 'order_id event_id reason'
DOC = 'title scope'
METHODS = [
    body('light activate', 'mission_id device_id method note'),
    body('verify_direction', 'mission_id device_id method note id direction'),
    body('restore confirm_source stop verify_silence', 'mission_id device_id method note id'),
]
WRITES = {
    'plans': [
        body('create', PLAN, OPTIONS, category=enum('routine special')),
        body('revise', 'id ' + PLAN, OPTIONS, category=enum('routine special')),
        body('pause resume', 'id'),
    ],
    'schedule': [body('', 'id')],
    'dispatches': [
        body('online offline', 'terminal_id'),
        body('send', 'mission_id terminal_id', 'timeout_seconds'),
        body('acknowledge complete', 'id'),
        body('progress', 'id progress'),
        body('fail cancel', 'id note'),
    ],
    'files': [
        body('upload', FILE + ' content sha256', META),
        body('retry', FILE + ' id content sha256', META),
        body('missing', FILE + ' reason', META),
    ],
    'bindings': [body('bind', 'mission_id target_id source_id generation'), body('unbind', 'id')],
    'detections': [
        body('create', 'mission_id input_id adapter', 'stage enhanced_id'),
        body('batch', 'items'),
        body('receive', 'id result model_version parameters input_sha256'),
        body('review', 'id result reason'),
        body('retry', 'id', 'adapter'),
    ],
    'evaluate': [body('', 'annotation_set label cases')],
    'assessments': [
        body('create', DECISION, BASIS),
        body('revise', 'id reason ' + DECISION, BASIS),
        body('supplement submit return invalidate', 'id reason'),
        body('confirm', 'id reason expected_revision'),
    ],
    'checks': [
        body('', 'mission_id code observation_id facts conclusion', 'reason', code={'const': k}, facts=v)
        for k, v in CHECKS.items()
    ],
    'reports': [
        body('create', 'mission_id title', 'previous reason follow_up_mission_id'),
        body('revise', 'id reason', 'title'),
        body('submit return approve archive', 'id reason'),
    ],
    'repairs': [
        body('transfer', ORDER + ' order_version title requirements owner_role', 'priority due_at'),
        body('feedback', ORDER + ' order_version after_id attachment_ids'),
    ],
    'verifications': [
        body('inspect reinspect', ORDER + ' after_id passed', 'attachment_ids'),
        body('rectify', ORDER + ' after_id', 'attachment_ids'),
        body('close', ORDER),
    ],
    'materials': [
        body(action, DOC + ' ' + source + extra, 'category')
        for source in ('body', 'file_id')
        for action, extra in [('case', ' verification_id'), ('register', ''), ('revise', ' id reason')]
    ],
    'citations': [
        body('link', 'target_type target_id target_version chunk_id revision_digest reason', chunk_id=STRING)
    ],
    'workflows': [
        body('create', 'name steps retries', steps=FLOW),
        body('revise', 'id name steps retries reason', steps=FLOW),
    ],
    'runs': [
        body('start', 'workflow_id workflow_version assessment_id', 'citation_id order_id'),
        body('approve reject', 'id checkpoint_id reason'),
        body('fork', 'id checkpoint_id from_version reason'),
    ],
    'procedures': [
        body('create', 'title steps timeout_seconds', steps=STEPS, timeout_seconds=dict(POSITIVE, maximum=300)),
        body(
            'revise',
            'id title steps timeout_seconds reason',
            steps=STEPS,
            timeout_seconds=dict(POSITIVE, maximum=300),
        ),
    ],
    'drills': [
        body('start', 'procedure_id procedure_version incident_id'),
        body('authorize abort recover', 'id reason'),
        body('dispatch', 'id operation_id operation_revision'),
    ],
    'manual-devices': METHODS,
}

LIST = 'id version offset limit '
COMMON = LIST + 'mission_id target_id status'
MEDIA = 'id mission_id target_id source_id device_id kind status origin from to min_m max_m limit offset'
QUERIES = {
    'capabilities': ('', ''),
    'catalog': ('', 'tunnel_id terminal_id target_id bore direction map_version'),
    'overview': ('', 'mission_id tunnel_id terminal_id source_id timezone from to'),
    'receipts': ('action_id', ''),
    'plans': ('', LIST + 'terminal_id status'),
    'dispatches': ('', COMMON),
    'files': ('', MEDIA),
    'timeline': ('', MEDIA),
    'files/content': ('id', 'mission_id'),
    'bindings': ('', COMMON + ' source_id'),
    'alarms': ('mission_id', 'source_id target_id frames offset limit'),
    'gas.csv': ('mission_id source_id', ''),
    'checks': ('mission_id', ''),
    'reports': ('', COMMON),
    'reports/export': ('id', ''),
    'detections': ('', COMMON + ' batch_id input_id stage meter_id'),
    'evaluate': ('', COMMON),
    'assessments': ('', COMMON),
    'repairs': ('', COMMON + ' event_id order_id'),
    'verifications': ('', COMMON + ' event_id order_id'),
    'materials': ('', LIST + 'mission_id target_id category'),
    'citations': ('', LIST + 'mission_id business_id target_type'),
    'answers': ('q', ''),
    'runs/stream': ('id', 'after follow'),
    **{k: ('', LIST + 'mission_id status incident_id workflow_id') for k in ('workflows', 'runs')},
    **{
        k: ('', LIST + 'mission_id status incident_id device_id procedure_id')
        for k in ('procedures', 'drills', 'manual-devices')
    },
}
CHECK = dict(
    capabilities='B09',
    catalog='B01',
    plans='B01',
    schedule='B01',
    dispatches='B01',
    receipts='B12',
    files='B06',
    timeline='B06',
    bindings='B02',
    alarms='B03 B04',
    detections='B07',
    evaluate='B07',
    assessments='B07',
    checks='B05',
    reports='B05',
    repairs='B08',
    verifications='B08',
    materials='B09',
    citations='B09',
    answers='B09',
    workflows='B09',
    runs='B09',
    procedures='B10',
    drills='B10',
    overview='B11',
)
CHECK.update(
    {
        'gas.csv': 'B03 B06',
        'files/content': 'B06',
        'manual-devices': 'B10',
        'runs/stream': 'B09',
        'reports/export': 'B05',
    }
)
RECORDS = {
    'plans': ('title template terminal_id start frequency timezone status', 'enabled paused'),
    'dispatches': ('status', 'offline online sent acknowledged running failed timeout cancelled completed'),
    'bindings': ('mission_id target_id source_id generation round_id start status', 'bound ended'),
    'files': ('mission_id target_id source_id kind name status sampled_at', 'ready missing'),
    'checks': ('mission_id target_id code facts evidence observation_id conclusion status', 'complete'),
    'reports': ('mission_id title mission_sha256 checks status', 'draft submitted returned approved archived'),
    'assessments': (
        'mission_id observation_id risk priority rule_version status',
        'draft needs_evidence submitted returned confirmed invalidated',
    ),
    'detections': (
        'mission_id input_id input_sha256 adapter stage status',
        'awaiting_results completed reviewed failed',
    ),
    'evaluate': ('annotation_set n counts cases', ''),
    'repairs': ('mission_id order_id event_id original_id order_receipt status', ''),
    'verifications': (
        'mission_id order_id event_id original_id status',
        'inspected returned rectified recheck_passed closed',
    ),
    'materials': ('revision title revision_digest scope extraction status', 'draft incomplete'),
    'citations': ('business_id business_version target_type citation', ''),
    'workflows': ('name steps retries read_only status', 'available'),
    'runs': (
        'workflow_id incident_id mission_id template checkpoint_id calls status read_only',
        'waiting_human rejected completed failed',
    ),
    'procedures': ('title steps timeout_seconds capability status', 'available'),
    'drills': (
        'incident_id procedure_id procedure step status',
        'pending_authorization ready dispatched timed_out failed aborted completed recovery_recorded',
    ),
    'manual-devices': (
        'mission_id device_id method note provenance status counts_as_onboard',
        'in_progress completed',
    ),
}


def dimensions(name, keys, priority=False):
    fields = 'name trigger basis rule missing suggestion level' + (' contribution order_basis' if priority else '')
    part = define(
        name + 'Dimension',
        obj(
            fields,
            extra=True,
            trigger={},
            basis={},
            missing=array(STRING),
            level={'anyOf': [enum('low medium high attention'), NULL]},
            **({'contribution': OPTIONAL_NUMBER, 'order_basis': {}} if priority else {}),
        ),
    )
    return define(name + 'Dimensions', obj(keys, **dict.fromkeys(keys.split(), part)))


RISK = dimensions('Risk', 'structure environment electrical traffic people trend')
PRIORITY = dimensions('Priority', 'safety business urgency extent recurrence complexity', True)
ROW_TYPES = dict(
    facts=OBJECT,
    evidence=OBJECT,
    mission_sha256=SHA,
    checks=OBJECT,
    risk=RISK,
    priority=PRIORITY,
    counts=OBJECT,
    n=POSITIVE,
    order_receipt=OBJECT,
    business_version=POSITIVE,
    citation=OBJECT,
    extraction=OBJECT,
    read_only=BOOL,
    procedure=OBJECT,
    calls=array(OBJECT),
    step=N,
    counts_as_onboard={'const': False},
    revision=STRING,
    cases=array(OBJECT),
)


def title(route):
    return route.replace('/', ' ').replace('-', ' ').replace('.', ' ').title().replace(' ', '')


def record(key):
    keys, status = RECORDS[key]
    attrs = {k: ROW_TYPES[k] for k in keys.split() if k in ROW_TYPES}
    if status:
        attrs['status'] = enum(status)
    if key == 'runs':
        attrs['template'] = OBJECT
    if key in ('workflows', 'procedures'):
        attrs['steps'] = FLOW if key == 'workflows' else STEPS
    return define(
        title(key) + 'Record', obj('id version action_id actor created_at updated_at ' + keys, extra=True, **attrs)
    )


def page(item):
    return obj('items total next_offset', extra=True, items=array(item), total=N, next_offset={'anyOf': [N, NULL]})


DOCS = {k: record(k) for k in RECORDS}
OUTPUTS = dict(DOCS, schedule=DOCS['plans'])
OUTPUTS['detections'] = {
    'oneOf': [
        DOCS['detections'],
        obj('action_id batch_id items failed', items=array(DOCS['detections']), failed=N),
    ]
}
READS = {k: {'oneOf': [spec, page(spec)]} for k, spec in DOCS.items()}
READS['detections']['oneOf'].append(obj('items', items=array(OBJECT)))
entry = define('IndexEntry', obj('mission_id target_id id sampled_at kind status', extra=True, kind=STRING))
for route in ('files', 'timeline'):
    READS[route] = {'oneOf': [entry, page(entry)]}
PORTION = define('Portion', obj('count total ratio', count=N, total=N, ratio=OPTIONAL_NUMBER))
DAYS = define(
    'Day',
    obj(
        'day reports orders missions',
        day=dict(STRING, pattern=r'^\d{4}-\d\d-\d\d$'),
        reports=N,
        orders=N,
        missions=N,
    ),
)
KPI = define(
    'TaskTotals',
    obj(
        'total completed active closed planned cancelled',
        total=N,
        completed=PORTION,
        active=N,
        closed=N,
        planned=N,
        cancelled=N,
    ),
)
PULSE = define(
    'TelemetryTotals',
    obj(
        'channel_alerts pending_review confirmed_buzzers pending_buzzers events bound',
        extra=True,
        channel_alerts=N,
        pending_review=N,
        confirmed_buzzers=N,
        pending_buzzers=N,
        events=OBJECT,
        bound=BOOL,
    ),
)
EPISODE = 'id kind binding_id mission_id target_id source_id first_seen first_seq last_seen last_seq alert_ids sample_ids evidence_conflict'
BASICS = dict(
    first_seen=TIME,
    first_seq=POSITIVE,
    last_seen=TIME,
    last_seq=POSITIVE,
    alert_ids=array(ID),
    sample_ids=array(POSITIVE),
    evidence_conflict=BOOL,
)
EVENT = define(
    'AlarmEvent',
    obj(
        EPISODE,
        'peak_c peak_xy matrix_id',
        extra=True,
        kind=enum('gas heat smoke'),
        peak_c=NUMBER,
        peak_xy={'anyOf': [array(N, minItems=2, maxItems=2), NULL]},
        matrix_id={'anyOf': [ID, NULL]},
        **BASICS,
    ),
)
BUZZER = define(
    'Buzzer',
    obj(
        EPISODE + ' confirmed causes status stopped_at centered_at',
        extra=True,
        kind={'const': 'buzzer'},
        confirmed=BOOL,
        causes=array(ID),
        status=enum('ringing stopped pending_review'),
        stopped_at={'anyOf': [TIME, NULL]},
        centered_at={'anyOf': [TIME, NULL]},
        **BASICS,
    ),
)
PROOF = define(
    'CheckStatus',
    obj(
        'code target_id completed selection missing follow_up',
        'recommendations recommended_matrix',
        code=enum(' '.join(CHECKS)),
        completed=BOOL,
        selection={'anyOf': [DOCS['checks'], NULL]},
        missing={'anyOf': [STRING, NULL]},
        follow_up={'anyOf': [STRING, NULL]},
        recommendations=array(ID),
        recommended_matrix={'anyOf': [ID, NULL]},
    ),
)
READS.update(
    capabilities=obj(
        'mode shared_seat shared_closure real_control live model_inference scheduler_healthy',
        extra=True,
        mode={'const': 'exercise'},
        shared_seat=BOOL,
        shared_closure=BOOL,
        real_control={'const': False},
        live=BOOL,
        model_inference={'const': False},
        scheduler_healthy=BOOL,
    ),
    receipts=obj('action_id', extra=True),
    catalog=obj(
        'items mode mappings template', items=array(OBJECT), mode={'const': 'exercise'}, mappings=array(OBJECT)
    ),
    overview=obj(
        'mission_ids as_of timezone missions today points checks orders storage telemetry trends risk incidents distance_m position',
        extra=True,
        mission_ids=array(ID),
        as_of=TIME,
        missions=KPI,
        today=KPI,
        points=PORTION,
        checks=PORTION,
        orders=OBJECT,
        storage=OBJECT,
        telemetry=PULSE,
        distance_m=OPTIONAL_NUMBER,
        position={'anyOf': [OBJECT, NULL]},
        trends=obj('7 30', **{str(n): array(DAYS, minItems=n, maxItems=n) for n in (7, 30)}),
        risk=OBJECT,
        incidents=N,
    ),
    checks=obj(
        'mission_id coverage required completed items missing recommended_events follow_ups',
        required={'const': 7},
        completed=dict(N, maximum=7),
        items=array(PROOF, minItems=7, maxItems=7),
        missing=array(enum(' '.join(CHECKS))),
        coverage=OBJECT,
        recommended_events=OBJECT,
        follow_ups=OBJECT,
    ),
    alarms=obj(
        'events buzzers alert_ids confirmed_count pending_review link',
        'frames',
        extra=True,
        events=array(EVENT),
        buzzers=array(BUZZER),
        alert_ids=array(ID),
        confirmed_count=N,
        pending_review=N,
        frames=page(OBJECT),
    ),
    answers=obj(
        'generation generated_answer excerpts reinspection_references',
        extra=True,
        generation={'const': 'unavailable'},
        generated_answer=NULL,
        excerpts=array(OBJECT),
        reinspection_references=array(STRING),
    ),
)
READS['reports/export'] = {
    'allOf': [
        DOCS['reports'],
        obj('snapshot sha256 status', extra=True, snapshot=OBJECT, status={'const': 'archived'}),
    ]
}
STREAM = define(
    'RunEvent',
    obj(
        'schema_version session_id incident_id sequence event_id timestamp type payload provenance',
        schema_version={'const': 1},
        sequence=POSITIVE,
        event_id=STRING,
        timestamp=TIME,
        payload=OBJECT,
        provenance=OBJECT,
    ),
)
BINARY = {
    'gas.csv': ['text/csv'],
    'runs/stream': ['text/event-stream'],
    'files/content': [
        'application/octet-stream',
        'image/jpeg',
        'image/png',
        'video/mp4',
        'application/pdf',
        'application/json',
        'text/markdown',
        'text/plain',
    ],
}


def argument(key):
    if key in ('version', 'limit', 'offset', 'after'):
        return dict(type='string', pattern=r'^\d{1,19}$')
    if key in ('frames', 'follow'):
        return enum('true false')
    if key in ('from', 'to'):
        return TIME
    return ID if key.endswith('_id') or key == 'id' else STRING


def example(schema, name=''):
    if '$ref' in schema:
        return example(SCHEMAS[schema['$ref'].split('/')[-1]], name)
    if 'const' in schema:
        return schema['const']
    if 'enum' in schema:
        return schema['enum'][0]
    if 'pattern' in schema and schema['pattern'] == TIME['pattern']:
        return '2026-01-02T03:00:00Z'
    if schema == SHA:
        return '0' * 64
    if schema.get('type') == 'object':
        return {k: example(schema['properties'][k], k) for k in schema.get('required', [])}
    if schema.get('type') == 'array':
        return [example(schema['items']) for _ in range(schema.get('minItems', 0))]
    if schema.get('type') == 'boolean':
        return True
    if schema.get('type') in ('number', 'integer'):
        return schema.get('minimum', 0)
    return {
        'action_id': 'demo-request-01',
        'source_id': 'TRON1-SIM',
        'generation': 'exercise-1',
        'terminal_id': 'TRON1-SIM',
        'content': 'b2s=',
        'mission_id': 'MIS-' + '0' * 32,
        'target_id': 'EX-ENV',
        'name': 'review.jpg',
        'title': '演练任务',
        'q': '复核原件',
        'chunk_id': 'ENG-Example@1#s1',
        'device_id': 'escape_light_6',
        'note': '人工核对',
        'reason': '复核证据和材料',
    }.get(name, 'example')


def samples(op, schema_name, variants):
    for i, variant in enumerate(variants, 1):
        value = example(variant)
        if 'action_id' in value:
            value['action_id'] = f'{op}-{i}'
        if op == 'nextPostFiles':
            value.update(name='sample.txt', kind='attachment')
            if 'content' in value:
                value['sha256'] = sha256(b'ok').hexdigest()
        if op == 'nextPostMaterials':
            value['scope'] = {'asset_ids': ['EX-CRACK']}
        if op == 'nextPostManualDevices':
            if value['action'] not in ('light', 'verify_direction', 'restore'):
                value.update(device_id='tunnel_alarm_7', method='on_site')
        broken = value.copy()
        if variant.get('required'):
            del broken[variant['required'][0]]
        else:
            broken['unexpected'] = 'blocked'
        for valid, data in [(True, value), (False, broken)]:
            EXAMPLES.append(
                dict(
                    operationId=op,
                    name=f'{op}-{i}-' + ('valid' if valid else 'invalid'),
                    schema=schema_name,
                    valid=valid,
                    value=data,
                )
            )


def generate():
    stable = json.loads((HERE.parent / 'openapi.json').read_text())
    recovery = stable['x-roadwatch-recovery']
    request_id = dict(required=True, schema=STRING)
    response_headers = {'X-Request-ID': request_id}
    fault_headers = dict(response_headers)
    for name, values in [('Error-Code', recovery), ('Recovery', dict.fromkeys(recovery.values()))]:
        fault_headers['X-RoadWatch-' + name] = dict(required=True, schema=dict(type='string', enum=list(values)))
    error = define('Error', obj('error', extra=True))
    fault = dict(
        description='请求被拒或服务暂不可用，按错误头恢复',
        headers=fault_headers,
        content={'application/json': dict(schema=error)},
    )
    paths = {}
    for method, routes in [('GET', QUERIES), ('POST', WRITES)]:
        for name in routes:
            path = PREFIX + name
            op = 'next' + method.title() + title(name)
            schema_name = 'Next' + op[4:] + ('Query' if method == 'GET' else 'Body')
            if method == 'GET':
                required, optional = QUERIES[name]
                params = list(dict.fromkeys((required + ' ' + optional).split()))
                schema = obj(required, optional, **{k: argument(k) for k in params})
                variants = [schema]
            else:
                variants = WRITES[name]
                schema = variants[0] if len(variants) == 1 else {'oneOf': variants}
            schema_ref = define(schema_name[4:], schema)
            samples(op, schema_name, variants)
            coverage = dict(
                operationId=op,
                method=method,
                path=path,
                level='python-http',
                tests=CHECK[name].split(),
                schema=schema_name,
                node_mock=False,
                browser=False,
            )
            COVERAGE.append(coverage)
            if name in BINARY:
                content = {mime: dict(schema={'type': 'string'}) for mime in BINARY[name]}
                if name == 'runs/stream':
                    content['text/event-stream']['x-event-schema'] = STREAM
            else:
                result = READS[name] if method == 'GET' else OUTPUTS[name]
                content = {'application/json': dict(schema=result)}
            success = dict(description='演练记录或查询结果', headers=response_headers, content=content)
            codes = (400, 403, 404, 409, 500, 503) + ((413, 415) if method == 'POST' else ())
            responses = {
                '200': success,
                **{str(code): {'$ref': '#/components/responses/NextFailure'} for code in codes},
            }
            item = dict(
                operationId=op,
                summary=('查询 ' if method == 'GET' else '登记 ') + name,
                security=[{'NextSeat': []}],
                responses=responses,
            )
            if method == 'GET':
                item['parameters'] = [
                    {'name': k, 'in': 'query', 'schema': argument(k), 'required': k in required.split()}
                    for k in params
                ]
                if name == 'runs/stream':
                    item['parameters'].append(
                        {'name': 'Last-Event-ID', 'in': 'header', 'schema': argument('after')}
                    )
                item['x-query-schema'] = schema_ref
            else:
                item['parameters'] = [{'name': 'Origin', 'in': 'header', 'required': True, 'schema': STRING}]
                item['requestBody'] = dict(required=True, content={'application/json': dict(schema=schema_ref)})
            paths.setdefault(path, {})[method.lower()] = item
    config = {
        'openapi': '3.1.1',
        'jsonSchemaDialect': stable['jsonSchemaDialect'],
        'info': dict(
            title='RoadWatch 仅本地演练候选增量',
            version='0.1.0-candidate',
            description='默认关闭。需启用 --backend-next。尚待 Mock、浏览器、SDK 双端联验。',
        ),
        'paths': paths,
        'components': dict(
            schemas=SCHEMAS,
            responses={'NextFailure': fault},
            securitySchemes={'NextSeat': {'type': 'apiKey', 'in': 'cookie', 'name': 'rw_session'}},
        ),
        'x-roadwatch-recovery': recovery,
    }
    return {'openapi': config, 'coverage': COVERAGE, 'examples': EXAMPLES, 'recovery': recovery}


def main():
    if sys.argv[1:] not in ([], ['--write']):
        raise SystemExit('Use --write to regenerate only this candidate overlay')
    for key, value in generate().items():
        path = HERE / (key + '.json')
        raw = json.dumps(value, ensure_ascii=False, indent=2) + '\n'
        if '--write' in sys.argv:
            path.write_text(raw)
        elif path.read_text() != raw:
            raise SystemExit(f'Candidate contract differs from {path.name}')
    print(f'{len(COVERAGE)} candidate operations, {len(SCHEMAS)} schemas, {len(EXAMPLES)} examples')


if __name__ == '__main__':
    main()
