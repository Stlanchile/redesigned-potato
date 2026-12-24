"""Re-read the delivery archive and verify QoL observations separately from the SDK journey."""
import hashlib
import json
import math
import re
import tarfile

from .verification import identity

TARBALL = 'package/roadwatch-sdk-0.10.8.tgz'
PAYLOAD = {
    TARBALL, 'verify.mjs', 'README.md', 'examples/team.mts',
    *(f'examples/{name}.mjs' for name in ('assistant', 'connect', 'dashboard', 'diagnostics',
                                         'doctor', 'doctor-core', 'doctor-browser', 'operator', 'workbench')),
    *(f'docs/{name}.md' for name in ('compatibility', 'quickstart', 'scenarios', 'troubleshooting')),
}
ROLES = ['sense', 'analysis', 'handle', 'summarize']
READS = ['getHealth', 'getCapabilities', 'getReadiness', 'getRuntimeStatus', 'listAgents', 'getAgentTeamStatus']
STEPS = ['platform', 'sdk', 'identity', 'runtime.health', 'runtime.capabilities', 'runtime.ready',
         'runtime.status', 'agents.list', 'agents.status']


def require(condition, message):
    if not condition:
        raise ValueError('Invalid QoL evidence: ' + message)


def same(actual, expected):
    # Reject booleans in place of counts and NaN in place of timings.
    return json.dumps(actual, sort_keys=True, allow_nan=False) == json.dumps(expected, sort_keys=True, allow_nan=False)


def parts(mode):
    return (['documents', 'ide', 'diagnostics', 'manual', 'mock', 'mock-session']
            + ([] if mode == '--mock' else ['python', 'python-session']) + ['launch', 'delivery', 'guards'])


def archive(folder, delivery):
    build = delivery['build']
    require(re.fullmatch('[a-f0-9]{16}', build), 'build identifier')
    name = 'roadwatch-sdk-0.10.8-qol-' + build
    output = folder / 'delivery'
    package = output / (name + '.tar.gz')
    require(output.stat().st_mode & 0o777 == 0o700 and output.resolve() == output, 'output permissions')
    checksum = output / (package.name + '.sha256')
    require(not package.is_symlink() and not checksum.is_symlink(), 'linked delivery')
    digest = hashlib.sha256(package.read_bytes()).hexdigest()
    require({path.name for path in output.iterdir()} == {name, package.name, checksum.name},
            'unexpected delivery entry')
    require(digest == delivery['sha256'] and package.stat().st_size == delivery['archiveBytes']
            and checksum.read_text() == f'{digest}  {package.name}\n', 'archive hash')
    files = PAYLOAD | {'version.json', 'SHA256SUMS'}
    dirs = {name, name + '/docs', name + '/examples', name + '/package'}
    tree = {path.relative_to(output).as_posix() for path in (output / name).rglob('*')}
    require(tree | {name} == dirs | {name + '/' + path for path in files}, 'unpacked tree')
    with tarfile.open(package, 'r:gz') as tar:
        members = tar.getmembers()
        require(len(members) == len(files) + len(dirs)
                and {m.name for m in members if m.isdir()} == dirs
                and {m.name for m in members if m.isfile()} == {name + '/' + path for path in files}, 'file list')
        contents = {}
        for path in files:
            target = output / name / path
            data = tar.extractfile(name + '/' + path).read()
            require(data and target.resolve() == target and target.read_bytes() == data, 'delivered file')
            contents[path] = data

    def sums(paths):
        return ''.join(f'{hashlib.sha256(contents[p]).hexdigest()}  {p}\n' for p in sorted(paths)).encode()

    require(contents['SHA256SUMS'] == sums(PAYLOAD | {'version.json'}), 'inner checksums')
    require(contents[TARBALL] == (folder / TARBALL).read_bytes()
            and hashlib.sha256(contents[TARBALL]).hexdigest() == delivery['packageSha256'], 'candidate mismatch')
    version = json.loads(contents['version.json'])
    source = version['source']
    prefix = json.dumps([version['base'], source], separators=(',', ':')).encode() + b'\n'
    require(version['build'] == build == hashlib.sha256(prefix + sums(PAYLOAD)).hexdigest()[:16]
            and re.fullmatch('[a-f0-9]{64}', version['base']) and re.fullmatch('[a-f0-9]{64}', source['sha256'])
            and type(source['dirty']) is bool and (source['revision'], source['dirty']) == identity()
            and version['sdk'] == dict(version='0.10.8', bytes=len(contents[TARBALL]), sha256=delivery['packageSha256'])
            and version['compatibility'] == dict(app='V0.11.2', http='V0.11.2', sse='v1', mapped=14, native=62, total=76),
            'version and source')


def completion(folder, mode):
    def read(path):
        path = folder / path
        require(path.resolve() == path, 'linked evidence')
        return json.loads(path.read_text())

    result = read('qol.json')
    for key in parts(mode):
        require(same(result[key], read('qol/' + key + '.json')), key)
    require(same(result['launch'], read('qol/launcher.json')), 'launcher')
    for provider in (['mock'] if mode == '--mock' else ['mock', 'python']):
        require(same(result[provider + '-session'], read('browser/' + provider + '-doctor.json')), 'session')
    try:
        archive(folder, result['delivery'])
    except (tarfile.TarError, EOFError) as error:
        raise ValueError('Unreadable QoL delivery archive') from error
    return result


def doctor(row, auth):
    requests = row['requests']
    require(same(row['exitCode'], 0) and row['changed'] is False
            and same(row['deployment'], dict(auth=auth, live=True, replay=True))
            and row['sdkVersion'] == ('0.10.8' if auth == 'local_trusted' else None)
            and row['hardware'] == 'untested' and row['components']['model']['state'] == 'unknown'
            and row['roles'] == ROLES and same(row['team'], dict(sessions=0, pending=0))
            and [c['name'] for c in row['checks']] == STEPS and all(c['state'] == 'passed' for c in row['checks'])
            and [c.get('reason') for c in row['checks'][5:7]] == ['OK', 'OK']
            and [r['operationId'] for r in requests] == READS
            and len({r['requestId'] for r in requests}) == len(READS)
            and all(r['status'] == 200 and same(r['attempt'], 1) and r['kind'] is None
                    and r['code'] is None and r['recovery'] is None and type(r['durationMs']) is int and r['durationMs'] >= 0
                    and re.fullmatch('[a-f0-9]{32}', r['requestId']) for r in requests), auth + ' doctor')


def receipt_reads(row, *, busy):
    attempts = row['attempts']
    retries = len(attempts) - 3
    require(0 <= retries <= 2 and row['reads'] == ['overview'] * (retries + 1) + ['session', 'stream'],
            'S07 receipt reads')
    if busy:
        require(retries == 1 and attempts[0]['code'] == 'STORAGE_BUSY', 'S07 busy fixture')
    ids = {row['requestId']}
    operations = ['getSwarmOverview'] * (retries + 1) + ['getSwarmSession', 'getSwarmStream']
    for i, (op, trace) in enumerate(zip(operations, attempts, strict=True)):
        request_id = trace['requestId']
        require(re.fullmatch('[a-f0-9]{32}', request_id) and request_id not in ids, 'S07 request ID')
        ids.add(request_id)
        expected = dict(operationId=op, attempt=i + 1 if i <= retries else 1, requestId=request_id,
                        status=200, kind=None, code=None, recovery=None)
        if i < retries:
            require(trace['code'] in ('STORAGE_BUSY', 'CHECK_TIMEOUT'), 'S07 transient error')
            expected.update(status=503, kind='http', code=trace['code'], recovery='RETRY_LATER')
        require(same(trace, expected), 'S07 receipt attempt')


def scenarios(rows, provider):
    require(set(rows) == {f'S0{i}' for i in range(1, 8)}, 'scenario list')
    empty, off, failed, denied = (rows[f'S0{i}'] for i in range(1, 5))
    require(same(empty['code'], 0) and empty['statuses'] == [200]*6 and empty['roles'] == ROLES
            and same(empty['team'], dict(sessions=0, pending=0)) and empty['hardware'] == 'untested'
            and empty['model'] == 'unknown', 'S01')
    require(off['code'] == 2 and off['reason'] == 'LIVE_DISABLED' and off['team'] is None
            and off['statuses'] == [200, 200, 503, 200, 200, 503] and off['replay'] is True, 'S02')
    require(same(failed['code'], 1) and failed['reason'] == 'CHECK_FAILED' and failed['offline'] == [None]
            and failed['statuses'] == [200, 200, 503, 503, 200, 503 if provider == 'mock' else 200]
            and same(failed['team'], None if provider == 'mock' else dict(sessions=0, pending=0)), 'S03')
    for name, code in [('denied', 'AUTH_REQUIRED'), ('origin', 'ORIGIN_REJECTED')]:
        row = denied[name]
        require(row['code'] == 3 and row['last'] == code and row['statuses'] == [200, 200, 403], 'S04')
    stream = rows['S05']
    start, resume = map(int, stream['connects'])
    seq = stream['sequences']
    require(0 < int(stream['pageAfter']) < start and resume == start + 1 and len(seq) > 1
            and seq == [str(resume + i) for i in range(len(seq))] and seq[-1] == stream['last']
            and stream['states'] == ['loading', 'connecting', 'open', 'interrupted', 'connecting', 'recovered']
            and stream['receipts'] == ['request_review'], 'S05')
    require(same(rows['S06'], dict(stale='stale', stalePosts=0, racePosts=1, status=409,
                                   code='STALE_ACTION_CONTEXT', approvals=1)), 'S06')
    lost = rows['S07']
    require(lost['proof']['requestId'] != lost['pending']['requestId'], 'S07 request IDs')
    for case in ('proof', 'pending'):
        row = lost[case]
        pending = case == 'pending'
        receipt_reads(row, busy=provider == 'mock' and pending)
        require(re.fullmatch('[a-f0-9]{32}', row['requestId']) and row['lost'] == 202
                and row['checked'] == ('check_result' if pending else 'registered')
                and same(row['originalPosts'], 1)
                and same(row['replayPosts'], int(pending)) and row['sameBytes'] is (True if pending else None)
                and same(row['receipts'], 1), 'S07 ' + case)


def tools(result, mode):
    ide = result['ide']
    require(ide['typescript'] == '5.9.3' and ide['negatives'] == 24 and '浏览器同源' in ide['browserEntry']
            and 'Node 服务端' in ide['nodeEntry'], 'IDE entrypoints')
    for key, method, keyword in [('browser', 'overview', '会话概览'), ('node', 'ready', '接单')]:
        hint = ide[key]
        require(hint['method'] == method and method in hint['completions'] and keyword in hint['hover'], 'IDE ' + key)
    diag = result['diagnostics']
    for key, code, count in [('normal', 0, 6), ('denied', 3, 3), ('unavailable', 1, 6), ('changed', 2, 6),
                             ('session', 3, 2), ('html', 1, 1), ('malformed', 1, 1), ('invalid', 1, 1), ('missing', 1, 1)]:
        require(same(diag[key], dict(code=code, reads=count)), key)
    require(same(diag['active'], dict(sessions=1, pending=1))
            and same(diag['stop'], dict(timeout=1, cancelled=130, closed=2))
            and same(diag['business']['requestsPerFailure'], 1) and diag['business']['examples'] == 3
            and len(set(diag['business']['requestIds'])) == len(diag['business']['requestIds']) == 3
            and all(re.fullmatch('[a-f0-9]{32}', uid) for uid in diag['business']['requestIds'])
            and diag['knownCodes'] == 29 and diag['local'] == ['missing-sdk', 'identity', 'exception'], 'diagnostics')
    require(same(result['manual'], dict(codes=[0, 2, 1, 3]*2,
            scenarios=['S05', 'S06', 'S06-race', 'S07', 'S07-pending', 'S07-quit'],
            states=['registered', 'stale', 'rejected', 'check_result'], refreshFailure='registered',
            handoffAfter='9223372036854775807', reopened='no-handle')), 'operator console')
    launch = result['launch']
    require(same(launch['browser'], dict(engine='Electron 45.7.0', displayed=True, profile=True, existingService=True))
            and launch['mock']['starts'] == 2 and launch['mock']['auth'] == 'local_trusted'
            and launch['mock']['exit'] == 130
            and launch['failures'] == ['invalid', 'duplicate', 'missing-browser', 'missing-npm', 'conflict', 'lock'],
            'launcher')
    ports = [launch['mock']['port']]
    if mode == '--integration':
        dev, backend = launch['dev'], launch['backend']
        require(dev['auth'] == 'session' and dev['login'] is True and dev['earlyExit'] == 2
                and backend['auth'] == 'local_trusted' and backend['exit'] == 130 and type(backend['built']) is bool,
                'integration launcher')
        ports += [dev['port'], dev['backend'], backend['port']]
    require(len(set(ports)) == len(ports) and all(type(port) is int and 0 < port <= 65535 for port in ports),
            'launcher ports')


def check_execution(value, stop):
    """Refuse a skip or cancellation marker anywhere in a completion record."""
    if isinstance(value, list):
        for item in value:
            check_execution(item, stop)
    if isinstance(value, dict):
        require(not value.keys() & {'skipped', 'not_run', 'failed', 'todo'}
                and ('cancelled' not in value or value is stop)
                and value.get('status') not in ('skipped', 'not_run', 'failed', 'cancelled'), 'skipped execution')
        for item in value.values():
            check_execution(item, stop)


def validate(result, mode, sdk, operations):
    try:
        expected = parts(mode)
        require(result['mode'] == mode and result['sha256'] == sdk['sha256'] and result['files'] == len(PAYLOAD) + 2
                and result['completed'] == expected
                and set(result) == set(expected) | {'mode', 'sha256', 'files', 'completed'}, 'completion list')
        check_execution(result, result['diagnostics']['stop'])
        docs = result['documents']
        require(docs['guides'] == 8 and docs['original'] == 62 and len(docs['mapped']) == 14
                and set(docs['mapped']) == operations, 'documentation')
        tools(result, mode)
        for provider in (['mock'] if mode == '--mock' else ['mock', 'python']):
            scenarios(result[provider], provider)
            doctor(result[provider + '-session'], 'session')
        delivery = result['delivery']
        require(delivery['packageSha256'] == sdk['sha256'] and same(delivery['sample'], sdk['sample'])
                and delivery['sharedSession'] is True
                and re.fullmatch('[a-f0-9]{16}', delivery['build'])
                and re.fullmatch('[a-f0-9]{64}', delivery['sha256'])
                and delivery['archiveBytes'] > sdk['size']['packageBytes'], 'delivery candidate')
        elapsed, phases = delivery['firstTeamMs'], delivery['phases']
        require(type(elapsed) is int and 0 < elapsed < 900000
                and set(phases) == {'receive', 'extract', 'verify', 'install', 'doctor'}
                and all(type(n) in (int, float) and math.isfinite(n) and n > 0 for n in phases.values())
                and abs(sum(phases.values()) - elapsed) < 1.01, 'first protected read')
        doctor(delivery['doctor'], 'local_trusted')
        require(result['guards'] == ['tamper', 'missing', 'extra', 'symlink', 'inside', 'traversal', 'existing', 'cleanup'],
                'delivery guards')
    except (KeyError, AttributeError, IndexError, TypeError, OverflowError) as error:
        raise ValueError('Missing QoL completion evidence') from error
