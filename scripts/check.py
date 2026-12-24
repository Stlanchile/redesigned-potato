"""Run focused or combined offline RoadWatch checks from the current worktree."""

import argparse
from hashlib import sha256
import json
import os
import re
import signal
import time
import uuid
from pathlib import Path
import shlex
import subprocess
import sys
from tempfile import TemporaryDirectory

from . import sdk_verification as sdk
from .verification import RECOVERY, build_digest, evaluation, git, history, identity, test_count
from .isolated_dev import ROOT, check_checkout, clean_env, local_path

MODULES = ('frontend', 'agent', 'evidence', 'spatial', 'knowledge', 'missions')
INTEGRATED_BROWSER_SUITES = [
    'tests/swarm_browser.cjs', 'tests/swarm_live_browser.cjs', 'tests/robot_camera_browser.cjs',
    'tests/missions_browser.cjs', 'tests/development_browser.cjs', 'tests/closed_loop_browser.cjs',
    'tests/external_dashboard_browser.cjs', 'tests/work_orders_browser.cjs', 'tests/telemetry_browser.cjs',
]
PYTHON_TESTS = {
    'agent': ('test_incident_agents', 'test_provider_evaluation', 'test_swarm_api',
              'test_swarm_branches', 'test_swarm_graph', 'test_swarm_model_provider',
              'test_swarm_recovery', 'test_swarm_runtime', 'test_swarm_tools', 'test_agent_team',
              'test_work_orders', 'test_work_orders_live'),
    'evidence': ('test_evidence', 'test_robot_gateway'),
    'spatial': ('test_sensor_runtime', 'test_sensors', 'test_spatial', 'test_spatial_runtime',
                'test_telemetry', 'test_telemetry_http', 'test_telemetry_isolation'),
    'knowledge': ('test_knowledge_governance', 'test_knowledge_runtime', 'test_knowledge_web',
                  'test_roadwatch_rag'),
    'missions': ('test_missions',),
}
OWNERS = {
    'frontend': ('frontend/src/components/liquid-glass/', 'frontend/src/swarm/styles/', 'frontend/src/swarm/swarm.css',
                 'frontend/src/swarm/components/map/tunnel-map.css'),
    'agent': ('agent_runtime/', 'incident_agents/', 'roadwatch_evaluation/tools.py',
              'roadwatch_evaluation/runner.py'),
    'evidence': ('evidence_store.py', 'evidence_schema.sql', 'robot_gateway.py'),
    'spatial': ('roadwatch_spatial/', 'roadwatch_sensors/', 'roadwatch_telemetry/', 'roadwatch_evaluation/spatial.py',
                'roadwatch_evaluation/sensors.py'),
    'knowledge': ('roadwatch_rag/', 'roadwatch_evaluation/knowledge.py',
                  'roadwatch_evaluation/knowledge_workflow.py'),
    'missions': ('roadwatch_missions/', 'roadwatch_evaluation/missions.py'),
}
DEPENDENTS = {
    'agent': {'frontend', 'knowledge', 'missions', 'spatial'},
    'evidence': {'agent', 'frontend', 'missions', 'spatial'},
    'spatial': {'agent', 'frontend', 'missions'},
    'knowledge': {'agent', 'frontend'},
    'missions': {'agent', 'frontend'},
}
EVALUATIONS = {
    'agent': ('visual', 'tools'),
    'spatial': ('spatial', 'sensors'),
    'knowledge': ('retrieval', 'knowledge'),
    'missions': ('missions',),
}


def owner(path):
    if path in INTEGRATED_BROWSER_SUITES or path == 'roadwatch_spatial/catalog.json':
        return None
    tests = Path(path)
    if path.startswith('tests/') and tests.parent == Path('tests'):
        for module, names in PYTHON_TESTS.items():
            if tests.suffix == '.py' and tests.stem in names:
                return module
    for module, rules in OWNERS.items():
        if any(path.startswith(rule) if rule.endswith('/') else path == rule for rule in rules):
            return module
    return None


def select_paths(paths):
    """None selects integration checks for shared, ambiguous or unknown paths."""
    selected = {owner(path) for path in paths}
    if None in selected:
        return None
    frontier = set(selected)
    while frontier:
        dependencies = DEPENDENTS.get(frontier.pop(), set()) - selected
        selected.update(dependencies)
        frontier.update(dependencies)
    return tuple(module for module in MODULES if module in selected)


def changed_paths(base):
    try:
        if git('rev-parse', '--is-shallow-repository').strip() != 'false':
            return None
        merge_base = git('merge-base', 'HEAD', base).strip()
        changes = (
            git('diff', '--no-renames', '--name-only', '-z', merge_base, 'HEAD', '--'),
            git('diff', '--cached', '--no-renames', '--name-only', '-z', 'HEAD', '--'),
            git('diff', '--no-renames', '--name-only', '-z', '--'),
            git('ls-files', '--others', '--exclude-standard', '-z'),
        )
    except subprocess.CalledProcessError:
        return None
    return {path for change in changes for path in change.split('\0') if path}


PYTHON = [sys.executable, '-m']
NPM = ['npm', '--prefix', 'frontend', 'run']
BUILD = NPM + ['build']
MOCK = NPM + ['test:mock']
RECOVER = [sys.executable, 'tests/spatial_recovery.py']
MOCK_CONTRACTS = NPM + ['test:mock-contracts']
CONTRACTS = NPM + ['test:contracts']
BROWSER = ['scripts/test-electron.sh']


def evaluate(suite):
    return PYTHON + ['roadwatch_evaluation', 'run', '--suite', suite]


GROUPS = {
    'backend': [
        PYTHON + ['scripts.verification'], PYTHON + ['pip', 'check'],
        PYTHON + ['roadwatch_config', 'check'],
        PYTHON + ['scripts.python_tests', 'discover', '-s', 'tests', '-v'],
        evaluate('all'), RECOVER,
    ],
    'frontend': [MOCK, BUILD, BROWSER + ['mock'], sdk.MOCK],
    'integration': [MOCK_CONTRACTS, CONTRACTS, BUILD, BROWSER, sdk.INTEGRATION],
}


def commands(selected, *, changed):
    if selected is None:
        return GROUPS['backend'] + [MOCK, CONTRACTS, BUILD, BROWSER, sdk.INTEGRATION]
    checks = []
    tests = [name for module in selected for name in PYTHON_TESTS.get(module, ())]
    if tests:
        checks.append(PYTHON + ['scripts.python_tests', '-v', 'test_architecture', *tests])
    for module in selected:
        checks.extend(evaluate(suite) for suite in EVALUATIONS.get(module, ()))
    if 'frontend' in selected:
        checks.extend([MOCK, BUILD, CONTRACTS, BROWSER, sdk.INTEGRATION] if changed and tests else GROUPS['frontend'])
    return checks


def label(command):
    return shlex.join(['python', *command[1:]] if command[0] == sys.executable else command)


def completion(command, folder):
    def read(name):
        return json.loads((folder / name).read_text())

    evidence = {}
    if command in sdk.COMMANDS:
        evidence['sdk'] = sdk.completion(folder)
        evidence['qol'] = sdk.qol_verification.completion(folder, command[-1])
    if command[1:3] == ['-m', 'scripts.python_tests']:
        evidence['python'] = read('python.json')
    if command == MOCK:
        evidence['node'] = read('node.json')
    if command in (MOCK, MOCK_CONTRACTS, CONTRACTS):
        key = 'proxy' if command == CONTRACTS else 'mock'
        evidence[key] = read(key + '.json')
        evidence['branches'] = read(key + '-branches.json')
    if command == RECOVER:
        evidence['recovery'] = (folder / 'recovery').read_text().splitlines()
    if command[0] == BROWSER[0]:
        evidence['browser'] = (folder / 'browser').read_text().splitlines()
    return evidence


# Independent of the OpenAPI generator and of the observed provider traces.
# Every dispatch operation must pass both its success cases and its own rejection cases.
DISPATCH_BRANCHES = {
    'listWorkOrders': {'200': ['OK'], '400': ['INVALID_REQUEST', 'INVALID_CURSOR'],
                       '403': ['AUTH_REQUIRED', 'ORIGIN_REJECTED'], '404': ['NOT_FOUND']},
    'createWorkOrder': {'201': ['OK'], '400': ['INVALID_REQUEST'], '403': ['AUTH_REQUIRED', 'ORIGIN_REJECTED'],
                        '409': ['ACTION_ID_CONFLICT']},
    'getWorkOrder': {'200': ['OK'], '400': ['INVALID_REQUEST'], '403': ['AUTH_REQUIRED'], '404': ['NOT_FOUND']},
    'getWorkOrderTimeline': {'200': ['OK'], '400': ['INVALID_CURSOR'], '403': ['AUTH_REQUIRED'], '404': ['NOT_FOUND']},
    'postWorkOrderAction': {'200': ['OK'], '202': ['OK'], '400': ['INVALID_REQUEST', 'INVALID_EVIDENCE'],
                            '403': ['AUTH_REQUIRED'], '404': ['NOT_FOUND'],
                            '409': ['REVISION_CONFLICT', 'STATE_CONFLICT', 'STALE_ACTION_CONTEXT', 'ACTION_ID_CONFLICT']},
    'listNotifications': {'200': ['OK'], '400': ['INVALID_REQUEST', 'INVALID_CURSOR'],
                          '403': ['AUTH_REQUIRED', 'ORIGIN_REJECTED']},
    'publishNotification': {'201': ['OK'], '400': ['INVALID_REQUEST'], '403': ['AUTH_REQUIRED', 'ORIGIN_REJECTED'],
                            '404': ['NOT_FOUND'], '409': ['ACTION_ID_CONFLICT']},
    'readNotifications': {'200': ['OK'], '400': ['INVALID_REQUEST'], '403': ['AUTH_REQUIRED'],
                          '404': ['NOT_FOUND'], '409': ['ACTION_ID_CONFLICT']},
    'getNotification': {'200': ['OK'], '400': ['INVALID_REQUEST'], '403': ['AUTH_REQUIRED'], '404': ['NOT_FOUND']},
    'lookupDispatchReceipt': {'200': ['OK'], '400': ['INVALID_REQUEST'], '403': ['AUTH_REQUIRED'], '404': ['NOT_FOUND']},
}


TELEMETRY_BRANCHES = {
    'getTelemetryLatest': {'200': ['OK'], '400': ['INVALID_REQUEST'], '403': ['AUTH_REQUIRED', 'ORIGIN_REJECTED']},
    'getTelemetryHistory': {'200': ['OK'], '400': ['INVALID_REQUEST', 'INVALID_CURSOR'],
                            '403': ['AUTH_REQUIRED', 'ORIGIN_REJECTED']},
    'listTelemetryAlerts': {'200': ['OK'], '400': ['INVALID_REQUEST', 'INVALID_CURSOR'],
                            '403': ['AUTH_REQUIRED', 'ORIGIN_REJECTED'], '404': ['NOT_FOUND']},
    'postTelemetryReview': {'200': ['OK'], '400': ['INVALID_REQUEST', 'INVALID_JSON'],
                            '403': ['AUTH_REQUIRED', 'ORIGIN_REJECTED'], '404': ['NOT_FOUND'],
                            '409': ['ACTION_ID_CONFLICT', 'REVISION_CONFLICT', 'STATE_CONFLICT', 'EVIDENCE_CONFLICT'],
                            '413': ['BODY_SIZE_INVALID'], '415': ['UNSUPPORTED_MEDIA_TYPE']},
}
EXTENSIONS = DISPATCH_BRANCHES | TELEMETRY_BRANCHES


def validate_http(evidence, key):
    if type(evidence.get(key)) is not int or evidence[key] != 76 or key not in ('mock', 'proxy'):
        raise ValueError('Incomplete HTTP contracts')
    spec = json.loads((ROOT / 'contracts/openapi.json').read_text())
    previous = sorted((op['operationId'], verb.upper(), path) for path, item in spec['paths'].items()
                      for verb, op in item.items() if op['operationId'] not in TELEMETRY_BRANCHES)
    baseline = sha256(json.dumps(previous, separators=(',', ':')).encode()).hexdigest()
    legacy = [row for row in previous if row[0] not in DISPATCH_BRANCHES]
    signature = sha256(json.dumps(legacy, separators=(',', ':')).encode()).hexdigest()
    if (spec['info']['version'] != '0.11.2' or len(legacy) != 62 or len(DISPATCH_BRANCHES) != 10 or
            len(previous) != 72 or len(TELEMETRY_BRANCHES) != 4 or
            baseline != 'c8a8b1b607580f2ff366005a793d01a191191da62947f08bacb1b5a28222a738' or
            signature != '930e98d2347bcaa4087a6ec75ea91343ebab70e22337d157d0b92fe9b9b68386'):
        raise ValueError('Incompatible HTTP inventory')
    catalog = spec['x-roadwatch-recovery']
    operations = {op['operationId']: op['responses']
                  for path in spec['paths'].values() for op in path.values()}
    branches = evidence.get('branches')
    if (not isinstance(branches, dict) or len(branches) != 76 or branches.keys() != operations.keys()
            or not EXTENSIONS.keys() <= branches.keys()):
        raise ValueError('Incomplete HTTP operation evidence')
    count = 0
    for name, replies in branches.items():
        declared = operations[name]
        if (not isinstance(replies, dict) or replies.keys() - declared.keys()
                or any(int(s) < 400 and s not in replies for s in declared)):
            raise ValueError('Missing success or undocumented HTTP status')
        for status, codes in replies.items():
            if int(status) < 400:
                if codes != ['OK']:
                    raise ValueError('Error on successful HTTP response')
            elif (not isinstance(codes, list) or not codes or
                  any(not isinstance(c, str) or c not in catalog or c == 'UNCLASSIFIED_ERROR' for c in codes)
                  or len(codes) != len(set(codes))):
                raise ValueError('Invalid HTTP error evidence')
            if name not in EXTENSIONS:
                count += 1
        for status, codes in EXTENSIONS.get(name, {}).items():
            if set(codes).difference(replies.get(status, [])):
                raise ValueError(f'Missing branch for {name} HTTP {status}')
    # The in-memory mock has no storage outages. Require the observed status
    # branches on each provider, including multiple reasons at a single status.
    if count < (305 if key == 'proxy' else 269):
        raise ValueError('Incomplete HTTP status coverage')
    required = [
        ('postLogin', '403', {'AUTH_REQUIRED', 'ORIGIN_REJECTED'}),
        ('postSwarmAction', '409', {'STALE_ACTION_CONTEXT', 'ACTION_ID_CONFLICT'}),
        ('getReadiness', '503', {'LIVE_DISABLED', 'SERVICE_UNAVAILABLE'}),
    ]
    if key == 'proxy':
        required += [('listDevices', '503', {'STORAGE_UNAVAILABLE'}),
                     ('actOnDeviceOperation', '503', {'WRITE_RESULT_UNKNOWN'})]
    if any(codes.difference(branches[name].get(status, [])) for name, status, codes in required):
        raise ValueError('Missing HTTP rejection reason')


def validate_completion(command, evidence):
    if command in sdk.COMMANDS:
        sdk.validate(command, evidence.get('sdk', {}), evidence.get('qol', {}))
    if command[1:3] == ['-m', 'scripts.python_tests']:
        test_count(evidence.get('python', {}), 'python', 380 if 'discover' in command else 1)
    if command == MOCK:
        test_count(evidence.get('node', {}), 'node', 88)
    if command in (MOCK, MOCK_CONTRACTS, CONTRACTS):
        validate_http(evidence, 'proxy' if command == CONTRACTS else 'mock')
    if command == RECOVER and evidence.get('recovery') != list(RECOVERY.values()):
        raise ValueError('Incomplete recovery')
    if command[0] == BROWSER[0]:
        suites = ['tests/development_browser.cjs'] if 'mock' in command else INTEGRATED_BROWSER_SUITES
        if evidence.get('browser') != suites:
            raise ValueError('Incomplete Electron suites')
    if command[1:3] == ['-m', 'roadwatch_evaluation']:
        minimum = 196 if command[-1] == 'all' else 1
        if (any(type(evidence.get(k)) is not int for k in ('cases', 'citations', 'invalid'))
                or evidence['cases'] < minimum or evidence['invalid'] != 0
                or (command[-1] in ('all', 'knowledge') and evidence['citations'] < 79)):
            raise ValueError('Incomplete evaluation evidence')


def validate(report, checks, revision, dirty):
    rows = report['checks']
    if (report['revision'] != revision or report['dirty'] is not dirty
            or report['status'] != 'passed' or not checks
            or [row['command'] for row in rows] != list(map(label, checks))
            or any(row["status"] != "passed" or not isinstance(row.get("completion"), dict)
                   or type(row['exit_code']) is not int
                   or row['exit_code'] != 0 or type(row['seconds']) not in (float, int)
                   or not 0 <= row['seconds'] < float('inf') for row in rows)):
        raise ValueError('Incomplete verification report')
    for command, row in zip(checks, rows):
        validate_completion(command, row.get('completion', {}))
    if BUILD in checks:
        if not re.fullmatch('[a-f0-9]{64}', report['build_digest']):
            raise ValueError('Missing build digest')


def build(env, row):
    # Vite must produce a complete new output before replacing the last build.
    dist = local_path(ROOT, 'frontend', 'dist')
    with TemporaryDirectory(dir=dist.parent) as staging:
        output = Path(staging) / 'dist'
        row['exit_code'] = subprocess.call(BUILD + ['--', '--outDir', str(output)], cwd=ROOT, env=env)
        if row['exit_code']:
            return None
        digest = build_digest(output)
        previous = Path(staging) / 'previous'
        if dist.exists():
            dist.rename(previous)
        try:
            output.rename(dist)
        except OSError:
            if previous.exists():
                previous.rename(dist)
            raise
        return digest


def run(checks, dry_run, path=None, expected=None):
    if dry_run and (path or expected is not None):
        if path:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps(dict(status='not_run', checks=[])) + '\n')
        raise ValueError('--dry-run cannot be combined with --report or --expected-revision')
    if dry_run:
        for check in checks:
            print(shlex.join(check))
        return 0
    rows = [dict(command=label(c), status='not_run', seconds=0, exit_code=None) for c in checks]
    report = dict(revision=None, dirty=None, checks=rows, status='failed', build_digest=None)
    try:
        if path:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps(report))
        check_checkout(ROOT)
        revision, dirty = identity()
        report.update(revision=revision, dirty=dirty)
        if not checks:
            report['status'] = 'not_run'
            print('No changed paths')
            return int(expected is not None)
        if expected is not None and dirty:
            raise ValueError('Expected a clean candidate')
        if expected is not None or RECOVER in checks:
            history(revision if expected is None else expected)
        with TemporaryDirectory(prefix='roadwatch-check-') as folder:
            env = clean_env(Path(folder))
            env.update(PYTHON=sys.executable, PYTHONPATH=os.pathsep.join((str(ROOT), str(ROOT / 'tests'))))
            if electron := os.environ.get('ELECTRON_ARCHIVE'):
                env['ELECTRON_ARCHIVE'] = str(Path(electron).resolve())
            for index, (row, command) in enumerate(zip(rows, checks)):
                start = time.monotonic()
                row['status'] = 'failed'
                try:
                    browser = command[0] == BROWSER[0] or command in sdk.COMMANDS
                    if browser and 'ELECTRON_ARCHIVE' not in env:
                        raise ValueError('Set ELECTRON_ARCHIVE to the pre-fetched Electron zip')
                    evidence = Path(folder) / str(index)
                    evidence.mkdir()
                    env['RW_CHECK_DIR'] = str(evidence)
                    invocation = command
                    is_evaluation = command[1:3] == ['-m', 'roadwatch_evaluation']
                    if is_evaluation:
                        suite = command[-1]
                        output = local_path(ROOT, 'artifacts', 'evaluations', uuid.uuid4().hex)
                        invocation = command + ['--output', str(output)]
                    print(f'\n$ {shlex.join(invocation)}', flush=True)
                    if command == BUILD:
                        report['build_digest'] = build(env, row)
                    else:
                        child_env = env
                        if browser and 'RW_ELECTRON_HELPER' in os.environ:
                            child_env = env | {'RW_ELECTRON_HELPER': os.environ['RW_ELECTRON_HELPER']}
                        row['exit_code'] = subprocess.call(invocation, cwd=ROOT, env=child_env)
                    code = row['exit_code']
                    if code in (-signal.SIGINT, -signal.SIGTERM, 130, 143):
                        raise KeyboardInterrupt
                    if code:
                        return 1
                    row['completion'] = (evaluation(output, suite, revision, dirty) if is_evaluation
                                         else completion(command, evidence))
                    validate_completion(command, row['completion'])
                    row['status'] = 'passed'
                except KeyboardInterrupt:
                    row['status'] = 'cancelled'
                    raise
                finally:
                    row['seconds'] = round(time.monotonic() - start, 3)
        report['status'] = 'passed'
        validate(report, checks, *identity())
        return 0
    except KeyboardInterrupt:
        report['status'] = 'cancelled'
        return 130
    except (OSError, ValueError, KeyError, TypeError, subprocess.CalledProcessError) as error:
        report['status'] = 'failed'
        print(error, file=sys.stderr)
        return 1
    finally:
        if path:
            path.write_text(json.dumps(report, indent=2) + '\n')


def cancel(signum, frame):
    raise KeyboardInterrupt


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    selection = parser.add_mutually_exclusive_group(required=True)
    selection.add_argument('--module', action='append', choices=MODULES)
    selection.add_argument('--changed', nargs='?', const='main', metavar='BASE')
    selection.add_argument('--all', action='store_true')
    selection.add_argument('--group', choices=GROUPS)
    parser.add_argument('--report', type=Path)
    parser.add_argument('--expected-revision')
    parser.add_argument('--dry-run', action='store_true')
    args = parser.parse_args()
    selected = None
    if args.module:
        selected = tuple(module for module in MODULES if module in args.module)
    if args.changed:
        paths = changed_paths(args.changed)
        if paths is not None:
            selected = select_paths(paths)
    checks = GROUPS[args.group] if args.group else commands(selected, changed=bool(args.changed))
    signal.signal(signal.SIGTERM, cancel)
    try:
        return run(checks, args.dry_run, args.report, args.expected_revision)
    except ValueError as error:
        parser.error(str(error))


if __name__ == '__main__':
    raise SystemExit(main())
