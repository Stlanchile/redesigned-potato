"""Verify SDK evidence independently from the npm scripts and browser launcher."""

import hashlib
import json
import re

from . import qol_verification
from .isolated_dev import ROOT
from .verification import test_count

MOCK = ['node', 'scripts/sdk_check.mjs', '--mock']
INTEGRATION = ['node', 'scripts/sdk_check.mjs', '--integration']
COMMANDS = (MOCK, INTEGRATION)
DASHBOARDS = ('empty', 'disabled', 'outage')
BROWSER_MODES = (*DASHBOARDS, 'business')
OPERATIONS = {
    'getHealth', 'getCapabilities', 'getReadiness', 'getRuntimeStatus', 'listAgents', 'getAgentTeamStatus',
    'listSwarmSessions', 'createSwarmSession', 'getSwarmSession', 'getSwarmOverview', 'getSwarmTimeline',
    'getSwarmStream', 'getSwarmReport', 'postSwarmAction',
}


def completion(folder):
    def read(path):
        return json.loads((folder / path).read_text())

    result = read('sdk.json')
    package = folder / 'package/roadwatch-sdk-0.10.8.tgz'
    if (result['sha256'] != hashlib.sha256(package.read_bytes()).hexdigest()
            or result['size']['packageBytes'] != package.stat().st_size
            or result['files'] != len(read('package/files.json'))
            or result['size'] != read('package/size.json')
            or result['tests'] != read('node.json')
            or result['injected'] != read('injected.json')
            or result['suites'] != (folder / 'browser/browser').read_text().splitlines()
            or result['browser'] != [read(f'browser/{p}-{mode}-browser.json')
                                     for p in (['mock'] if result['mode'] == '--mock' else ['mock', 'python'])
                                     for mode in BROWSER_MODES]):
        raise ValueError('Inconsistent SDK artifacts')
    return result


def positive(value):
    return type(value) is int and value > 0


def dashboard(row, browser):
    mode = row['mode']
    ops = row['sdk']['operations']
    ready = {'empty': '200', 'disabled': '503 LIVE_DISABLED', 'outage': '503 SERVICE_UNAVAILABLE'}[mode]
    expected = {name: {'200': 1} for name in ('getHealth', 'getCapabilities', 'listAgents')}
    expected['getReadiness'] = {ready: 1}
    expected['getRuntimeStatus'] = {ready if mode == 'outage' else '200': 1}
    if mode != 'outage':
        expected['getAgentTeamStatus'] = {ready: 1}
    if (row['auth'] != ('session' if browser else 'local_trusted') or row[mode] is not True
            or row['fixtureRequests'] != 0 or ops != expected or row['sdk']['requests'] != len(expected)):
        raise ValueError('Missing SDK dashboard evidence')


def journey(row, routes, browser):
    data = row['business']
    ops = row['sdk']['operations']
    paths = row['sdk']['paths']
    if (ops.keys() != OPERATIONS or paths.keys() != set(routes.values())
            or not positive(row['sdk']['requests']) or sum(paths.values()) != row['sdk']['requests']):
        raise ValueError('Missing SDK operations')
    for name, counts in ops.items():
        path = routes[name]
        success = {'postSwarmAction': '202', 'createSwarmSession': '201'}.get(name, '200')
        if (not positive(paths[path]) or not positive(counts.get(success))
                or not all(positive(n) for n in counts.values()) or sum(counts.values()) != paths[path]):
            raise ValueError('Incorrect SDK method, path or execution count')
    trace = data['reconciliation']
    stream = data['subscription']
    if (data['assistant'] != 1 or data['actionPosts'] != 6 or not positive(data['citations'])
            or data['receipts'] != ['supply_photo', 'approve', 'acknowledge', 'feedback', 'accept']
            or ops['postSwarmAction'] != {'202': 4, '202 WRITE_RESULT_UNKNOWN': 2}
            or ops['createSwarmSession']['201'] != 2 or ops['getSwarmReport'].get('404 NOT_FOUND') != 1
            or trace['checked'] != 'registered' or trace['unproven'] != 'check_result'
            or trace['replay'] != 'registered' or trace['stale'] != 'stale'
            or trace['proofId'] == trace['replayId']
            or any(not re.fullmatch(r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}', trace[k])
                   for k in ('proofId', 'replayId'))
            or row['sameBytes'] is not True or not positive(row['fixtureRequests'])
            or not positive(stream['updates']) or stream['updates'] < 2 or 'open' not in stream['states'] or stream['last'] != 'completed'):
        raise ValueError('Incomplete SDK journey')
    if row['provider'] == 'python' and (data['initialSessions'] != 1
                                       or data['conflict'] != dict(sources=2, severity='unassessed')):
        raise ValueError('Missing initial review')
    if browser:
        if row['auth'] != 'session' or ops['getSwarmStream'] != {'200': 3}:
            raise ValueError('Missing browser proof streams')
    else:
        if ops['getSwarmStream'] != {'200': 4} or ops['getAgentTeamStatus'].get('403 AUTH_REQUIRED') != 1:
            raise ValueError('Missing Node authentication or proof streams')
        resume = row['resume']
        if (int(resume['consumed']) != int(resume['after']) + 1 or resume['reconnected'] != resume['consumed']
                or 'interrupted' not in stream['states'] or 'recovered' not in stream['states']):
            raise ValueError('Missing SDK stream recovery evidence')
        if (row['auth'] != 'token' or len(row['truncated202']) != 2 or len(set(row['truncated202'])) != 2
                or any(not re.fullmatch('[0-9a-f]{32}', x) for x in row['truncated202'])):
            raise ValueError('Missing TCP fault evidence')
        if row['provider'] == 'python':
            store = data['storage']
            counts = data['restart'].copy()
            approvals = counts.pop('approvals')
            if ([r['action'] for r in approvals] != data['receipts']
                    or len({r['client_action_id'] for r in approvals}) != 5
                    or approvals[0]['client_action_id'] != trace['proofId']
                    or approvals[1]['client_action_id'] != trace['replayId']
                    or int(approvals[0]['sequence']) <= int(trace['after'])
                    or int(approvals[1]['sequence']) <= int(trace['replayAfter'])):
                raise ValueError('Missing durable SDK approval receipts')
            if (store['lateConflict'] <= 200 or store['historicalEvents'] < store['lateConflict']
                    or store['emptyAdvanced'] is not True or store['appended'] != 1 or store['int64'] != 4
                    or store['missingOriginal'] != 409 or ops['createSwarmSession'].get('409 EVIDENCE_CONFLICT') != 1
                    or [(r['status'], r['code']) for r in store['held']] !=
                    [(503, 'STORAGE_BUSY'), (503, 'STORAGE_BUSY'), (200, None)]
                    or counts != {'actions': 5, 'approval.received': 5, 'report.created': 1,
                                   'session.completed': 1}):
                raise ValueError('Incomplete SDK storage evidence')


def validate(command, result, qol):
    try:
        providers = ['mock'] if command == MOCK else ['mock', 'python']
        test_count(result['tests'], 'node', 50)
        spec = json.loads((ROOT / 'contracts/openapi.json').read_text())
        errors = {op['operationId']: {s for s in op['responses'] if int(s) >= 400}
                  for path in spec['paths'].values() for op in path.values() if op['operationId'] in OPERATIONS}
        if ({name: set(row.keys()) for name, row in result['injected'].items()} != errors
                or sum(map(len, errors.values())) != 46
                or any(c not in spec['x-roadwatch-recovery'] for row in result['injected'].values() for c in row.values())):
            raise ValueError('Missing SDK error branch checks')
        size = result['size']
        if (result['sample'] != dict(entries=3, registered=5, fixtureRequests=5)
                or result['mode'] != command[-1] or not re.fullmatch('[a-f0-9]{64}', result['sha256'])
                or result['files'] != 30 or result['fresh'] is not True or result['installed'] is not True
                or result['types'] != '5.9.3' or not positive(result['firstReadMs']) or result['firstReadMs'] >= 900000
                or size['vite'] != '8.4.2' or not positive(size['packageBytes']) or not positive(size['gzip'])
                or size['gzip'] > 30720 or not positive(size['raw']) or not size['chunks']
                or size['raw'] != sum(chunk['bytes'] for chunk in size['chunks'])
                or size['gzip'] != sum(chunk['gzip'] for chunk in size['chunks'])
                or any(not positive(c['bytes']) or not positive(c['gzip']) for c in size['chunks'])):
            raise ValueError('Invalid SDK package, size or installation evidence')
        if ([(r['provider'], r['mode']) for r in result['node']] !=
                [(p, scenario) for p in providers for scenario in (*DASHBOARDS, 'token')]
                or [(r['provider'], r['mode']) for r in result['browser']] !=
                [(p, mode) for p in providers for mode in BROWSER_MODES]
                or result['suites'] != ['tests/sdk_browser.cjs'] * len(result['browser'])):
            raise ValueError('Missing SDK provider')
        routes = {row['operationId']: row['method'] + ' ' + row['path']
                  for row in json.loads((ROOT / 'contracts/coverage.json').read_text())
                  if row['operationId'] in OPERATIONS}
        for row in result['node']:
            if row['mode'] == 'token':
                journey(row, routes, False)
            else:
                dashboard(row, False)
        for row in result['browser']:
            if (row['sandbox'] is not True or row['httpOnly'] is not True or row['electron'] != '45.7.0'
                    or not row['chrome'] or row['fixtureLogins'] != 1
                    or row['apiRequests'] != row['sdk']['requests'] + row['fixtureRequests']):
                raise ValueError('Missing sandbox session evidence')
            if row['mode'] == 'business':
                journey(row, routes, True)
            else:
                dashboard(row, True)
        qol_verification.validate(qol, command[-1], result, OPERATIONS)
    except (AttributeError, KeyError, TypeError) as error:
        raise ValueError('Missing SDK completion evidence') from error
