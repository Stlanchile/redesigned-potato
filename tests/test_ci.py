"""Offline integration infrastructure regression checks."""
from copy import deepcopy
import json
import os
from pathlib import Path
import subprocess
import tempfile
import textwrap
import unittest
from unittest.mock import patch

from scripts import check, ci_report, verification


def sample_branches():
    """Synthetic completion records for gate unit tests, never used by the runner."""
    spec = json.loads((check.ROOT / 'contracts/openapi.json').read_text())
    result = {op['operationId']: {s: ['OK' if int(s) < 400 else 'INVALID_REQUEST'] for s in op['responses']}
              for path in spec['paths'].values() for op in path.values()}
    result['postLogin']['403'] = ['AUTH_REQUIRED', 'ORIGIN_REJECTED']
    result['postSwarmAction']['409'] = ['STALE_ACTION_CONTEXT', 'ACTION_ID_CONFLICT']
    result['getReadiness']['503'] = ['LIVE_DISABLED', 'SERVICE_UNAVAILABLE']
    result['listDevices']['503'] = ['STORAGE_UNAVAILABLE']
    result['actOnDeviceOperation']['503'] = ['WRITE_RESULT_UNKNOWN']
    result.update(deepcopy(check.EXTENSIONS))
    return result


def sample_sdk():
    """Positive control for the frontend gate. Provider runs produce their own records."""
    routes = {r['operationId']: r['method'] + ' ' + r['path']
              for r in json.loads((check.ROOT / 'contracts/coverage.json').read_text())
              if r['operationId'] in check.sdk.OPERATIONS}
    ops = {name: {'200': 1} for name in routes}
    ops['postSwarmAction'] = {'202': 4, '202 WRITE_RESULT_UNKNOWN': 2}
    ops['createSwarmSession'] = {'201': 2}
    ops['getSwarmReport']['404 NOT_FOUND'] = 1
    def business_requests(streams):
        actual = deepcopy(ops)
        actual['getSwarmStream']['200'] = streams
        if streams == 4:
            actual['getAgentTeamStatus']['403 AUTH_REQUIRED'] = 1
        paths = {routes[k]: sum(values.values()) for k, values in actual.items()}
        return dict(operations=actual, paths=paths, requests=sum(paths.values()))

    injected = {name: {s: codes[0] for s, codes in replies.items() if int(s) >= 400}
                for name, replies in sample_branches().items() if name in routes}
    business = dict(assistant=1, actionPosts=6, citations=1,
                    receipts=['supply_photo', 'approve', 'acknowledge', 'feedback', 'accept'],
                    reconciliation=dict(proofId='00000000-0000-0000-0000-000000000001',
                                        replayId='00000000-0000-0000-0000-000000000002',
                                        checked='registered', unproven='check_result',
                                        replay='registered', stale='stale'),
                    subscription=dict(updates=2, states=['open'], last='completed'))
    common = dict(provider='mock', business=business, sameBytes=True, fixtureRequests=5)
    node, browser = [], []
    session = dict(auth='session', sandbox=True, httpOnly=True, electron='45.7.0', chrome='156', fixtureLogins=1)
    for mode in ('empty', 'disabled', 'outage'):
        ops_case = dict.fromkeys(['getHealth', 'getCapabilities', 'listAgents'], {'200': 1})
        code = {'empty': '200', 'disabled': '503 LIVE_DISABLED', 'outage': '503 SERVICE_UNAVAILABLE'}[mode]
        ops_case['getReadiness'] = {code: 1}
        ops_case['getRuntimeStatus'] = {code if mode == 'outage' else '200': 1}
        if mode != 'outage':
            ops_case['getAgentTeamStatus'] = {code: 1}
        case = dict(provider='mock', mode=mode, sdk=dict(requests=len(ops_case), operations=ops_case),
                    fixtureRequests=0, **{mode: True})
        node.append(dict(case, auth='local_trusted'))
        browser.append(dict(case, **session, apiRequests=len(ops_case)))
    node.append(deepcopy(dict(common, mode='token', sdk=business_requests(4), auth='token',
                              truncated202=['a'*32, 'b'*32], resume=dict(after='1', consumed='2', reconnected='2'))))
    node[-1]['business']['subscription']['states'].extend(['interrupted', 'recovered'])
    sdk = business_requests(3)
    browser.append(dict(common, **session, mode='business', sdk=sdk, apiRequests=sdk['requests']+5))
    return dict(mode='--mock', injected=injected, sha256='a'*64, files=30, fresh=True, installed=True, types='5.9.3',
                sample=dict(entries=3, registered=5, fixtureRequests=5),
                tests=dict(tests=50, passed=50, failed=0, skipped=0, cancelled=0, todo=0),
                size=dict(vite='8.4.2', raw=50000, packageBytes=25000, gzip=20000,
                          chunks=[dict(bytes=50000, gzip=20000)]), firstReadMs=500,
                node=node, browser=browser, suites=['tests/sdk_browser.cjs']*4)


def sample_qol():
    """Small independent positive control, with exact observations for every required section."""
    def doctor(auth):
        checks = ['platform', 'sdk', 'identity', 'runtime.health', 'runtime.capabilities', 'runtime.ready',
                  'runtime.status', 'agents.list', 'agents.status']
        reads = ['getHealth', 'getCapabilities', 'getReadiness', 'getRuntimeStatus', 'listAgents', 'getAgentTeamStatus']
        return dict(exitCode=0, changed=False, deployment=dict(auth=auth, live=True, replay=True), roles=roles, team=empty, hardware='untested',
                    sdkVersion=None if auth == 'session' else '0.10.8', components=dict(model={'state':'unknown'}),
                    checks=[dict(name=name, state='passed', reason='OK' if i in (5, 6) else None)
                            for i, name in enumerate(checks)],
                    requests=[dict(operationId=op, attempt=1, status=200, requestId=f'{number:032x}', kind=None,
                                   durationMs=1, code=None, recovery=None) for number, op in enumerate(reads)])

    def lost(pending):
        attempts = [dict(operationId=op, attempt=1, requestId=f'{i:032x}', status=200,
                         kind=None, code=None, recovery=None)
                    for i, op in enumerate(['getSwarmOverview', 'getSwarmSession', 'getSwarmStream'])]
        reads = ['overview', 'session', 'stream']
        if pending:
            reads.insert(0, 'overview')
            attempts.insert(0, dict(attempts[0], requestId='a'*32, status=503, kind='http',
                                    code='STORAGE_BUSY', recovery='RETRY_LATER'))
            attempts[1]['attempt'] = 2
        return dict(lost=202, requestId=('c' if pending else 'd')*32, originalPosts=1, replayPosts=int(pending),
                    reads=reads, attempts=attempts, checked='check_result' if pending else 'registered',
                    sameBytes=True if pending else None, receipts=1)

    sdk = sample_sdk()
    roles = ['sense', 'analysis', 'handle', 'summarize']
    empty = dict(sessions=0, pending=0)
    data = dict(mode='--mock', sha256=sdk['sha256'], files=19,
                completed=['documents', 'ide', 'diagnostics', 'manual', 'mock', 'mock-session',
                           'launch', 'delivery', 'guards'])
    data['documents'] = dict(guides=8, mapped=sorted(check.sdk.OPERATIONS), original=62)
    data['ide'] = dict(typescript='5.9.3', negatives=24, browserEntry='浏览器同源', nodeEntry='Node 服务端',
                       browser=dict(method='overview', completions=['overview'], hover='会话概览'),
                       node=dict(method='ready', completions=['ready'], hover='接单'))
    data['diagnostics'] = dict(normal=dict(code=0, reads=6), changed=dict(code=2, reads=6),
        unavailable=dict(code=1, reads=6), denied=dict(code=3, reads=3), session=dict(code=3, reads=2),
        active=dict(sessions=1, pending=1), business=dict(examples=3, requestsPerFailure=1, requestIds=[c*32 for c in 'abc']),
        stop=dict(timeout=1, cancelled=130, closed=2), local=['missing-sdk', 'identity', 'exception'], knownCodes=29,
        **{name:dict(code=1, reads=1) for name in ('html', 'invalid', 'missing', 'malformed')})
    data['manual'] = dict(codes=[0, 2, 1, 3]*2, scenarios=['S05', 'S06', 'S06-race', 'S07', 'S07-pending', 'S07-quit'],
                          states=['registered', 'stale', 'rejected', 'check_result'], refreshFailure='registered',
                          handoffAfter='9223372036854775807', reopened='no-handle')
    data['mock'] = dict(
        S01=dict(code=0, statuses=[200]*6, roles=roles, team=empty, hardware='untested', model='unknown'),
        S02=dict(code=2, statuses=[200, 200, 503, 200, 200, 503], reason='LIVE_DISABLED', team=None, replay=True),
        S03=dict(code=1, statuses=[200, 200, 503, 503, 200, 503], reason='CHECK_FAILED', offline=[None], team=None),
        S04=dict(denied=dict(code=3, last='AUTH_REQUIRED', statuses=[200, 200, 403]),
                 origin=dict(code=3, last='ORIGIN_REJECTED', statuses=[200, 200, 403])),
        S05=dict(connects=['21', '22'], sequences=['22', '23'], last='23', pageAfter='2', receipts=['request_review'],
                 states=['loading', 'connecting', 'open', 'interrupted', 'connecting', 'recovered']),
        S06=dict(stale='stale', stalePosts=0, racePosts=1, status=409, code='STALE_ACTION_CONTEXT', approvals=1),
        S07=dict(proof=lost(False), pending=lost(True)))
    data['mock-session'] = doctor('session')
    data['launch'] = dict(browser=dict(engine='Electron 45.7.0', displayed=True, profile=True, existingService=True),
                          mock=dict(port=5198, starts=2, auth='local_trusted', exit=130),
                          failures=['invalid', 'duplicate', 'missing-browser', 'missing-npm', 'conflict', 'lock'])
    data['delivery'] = dict(build='a'*16, sha256='b'*64, archiveBytes=50000, sample=sdk['sample'], sharedSession=True,
                            packageSha256=sdk['sha256'], doctor=doctor('local_trusted'), firstTeamMs=500,
                            phases=dict(receive=10, extract=20, verify=30, install=350, doctor=90))
    data['guards'] = ['tamper', 'missing', 'extra', 'symlink', 'inside', 'traversal', 'existing', 'cleanup']
    return data


class Infrastructure(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.report = self.root / 'report.json'

    def test_python_runner_records_real_skips_and_empty_discovery(self):
        skipped = """import unittest
class Sample(unittest.TestCase):
    @unittest.skip("skip")
    def test_skip(self): pass
"""
        for content, expected in (('', 0), (skipped, 1)):
            (self.root / 'test_sample.py').write_text(content)
            subprocess.run(check.PYTHON + ['scripts.python_tests', 'discover', '-s', str(self.root)],
                           env=dict(RW_CHECK_DIR=str(self.root)), check=True, capture_output=True)
            counts = json.loads((self.root / 'python.json').read_text())
            self.assertEqual(counts['skipped'], expected)
            with self.assertRaises(ValueError):
                verification.test_count(counts, 'python', 1)

    def test_shared_and_renamed_inputs(self):
        for path in ('frontend/vite.config.js', 'tests/live_session.test.mjs',
                     'frontend/src/swarm/hooks/useLiveSession.js', 'frontend/src/swarm/hooks/useRobotCamera.js',
                     'frontend/src/swarm/LiveWorkspace.jsx', 'frontend/src/swarm/components/CameraViewport.jsx',
                     'frontend/src/swarm/components/Citations.jsx', 'frontend/src/swarm/adapters/metric.js',
                     'frontend/src/swarm/components/MissionControl.jsx', 'assets/app.js', 'index.html', 'swarm.html', 'roadwatch_spatial/catalog.json',
                     'frontend/dev/site.mjs', 'frontend/package.json', 'frontend/package-lock.json',
                     'tests/mock-api.test.mjs', 'tests/contracts.test.mjs', 'tests/unknown.test.mjs',
                     'roadwatch_evaluation/fixtures/grate.jpg', 'frontend/unknown'):
            with self.subTest(path=path):
                self.assertIsNone(check.select_paths([path, 'frontend/src/swarm/swarm.css']))

    def test_group_independence_and_complete_union(self):
        combined = check.commands(None, changed=False)
        self.assertEqual(combined.count(check.BUILD), 1)
        self.assertEqual(combined.count(check.MOCK), 1)
        self.assertIn(check.BROWSER, combined)  # development suite includes the mock journey
        self.assertIn(check.CONTRACTS, combined)
        self.assertTrue(all(c[0] == check.sys.executable for c in check.GROUPS['backend']))
        self.assertIn(check.BROWSER + ['mock'], check.GROUPS['frontend'])
        self.assertNotIn(check.CONTRACTS, check.GROUPS['frontend'])

    def test_failed_cancelled_missing_and_incomplete(self):
        for code, status in ((-11, 'failed'), (-9, 'failed'), (139, 'failed'), (1, 'failed'), (-15, 'cancelled'), (130, 'cancelled')):
            with patch.object(check.subprocess, 'call', return_value=code):
                self.assertNotEqual(check.run(check.GROUPS['frontend'], False, self.report), 0)
            result = json.loads(self.report.read_text())
            self.assertEqual(result['status'], status)
            self.assertEqual([c['status'] for c in result['checks']], [status, 'not_run', 'not_run', 'not_run'])
        self.assertNotEqual(check.run([['/nonexistent/roadwatch']], False, self.report), 0)
        with patch.object(check, 'check_checkout', side_effect=ValueError('setup')):
            self.assertNotEqual(check.run([check.MOCK], False, self.report), 0)
        self.assertEqual(json.loads(self.report.read_text())['checks'][0]['status'], 'not_run')

    def test_malformed_reports_fail_closed(self):
        checks = check.GROUPS['frontend']
        valid = dict(revision='a'*64, dirty=False, status='passed', build_digest='b'*64,
                     checks=[dict(command=check.label(c), status='passed', seconds=1, exit_code=0)
                             for c in checks])
        valid['checks'][0]['completion'] = dict(mock=76, branches=sample_branches(), node=dict(
            tests=88, passed=88, skipped=0, cancelled=0, todo=0, failed=0))
        valid['checks'][1]['completion'] = {}
        valid['checks'][2]['completion'] = dict(browser=['tests/development_browser.cjs'])
        valid['checks'][3]['completion'] = dict(sdk=sample_sdk(), qol=sample_qol())
        check.validate(valid, checks, 'a'*64, False)
        self.report.write_text(json.dumps(valid))
        with patch.dict(os.environ, GITHUB_SHA='a'*64, GITHUB_OUTPUT=str(self.root / 'output'),
                        GITHUB_STEP_SUMMARY=str(self.root / 'summary')):
            ci_report.publish('frontend', self.report)
        summary = (self.root / 'summary').read_text()
        self.assertIn('QoL 9 checks', summary)
        self.assertIn('first protected team read 500 ms', summary)
        self.assertNotIn('requestId', summary)
        for changes in (dict(revision='c'*64), dict(dirty=True), dict(status='cancelled'),
                        dict(build_digest='b'*64+'\nother=value'), dict(checks=valid['checks'][:-1])):
            with self.assertRaises(ValueError):
                check.validate(valid | changes, checks, 'a'*64, False)
        for changes in (dict(completion={}), dict(status='not_run'), dict(exit_code=1), dict(seconds=-1)):
            bad = deepcopy(valid)
            bad['checks'][0].update(changes)
            with self.assertRaises(ValueError):
                check.validate(bad, checks, 'a'*64, False)

    def test_history_requires_full_reachable_candidate(self):
        self.assertEqual(len(verification.RECOVERY), 6)
        for answers in (['sha1'], ['sha256', 'true'], ['sha256', 'false', 'b'*64],
                        ['sha256', 'false', 'a'*64, '', subprocess.CalledProcessError(1, 'git')]):
            with patch.object(verification, 'git', side_effect=answers):
                with self.assertRaises((ValueError, subprocess.CalledProcessError)):
                    verification.history('a'*64)

    def test_lock_integrity(self):
        (self.root / 'requirements-swarm.txt').write_text('test==1\n')
        lock = self.root / 'requirements-swarm-linux-cp311.txt'
        for wheel in ('test==1', 'test==1 --hash=sha256:abcd', 'test==2 --hash=sha256:'+'a'*64):
            lock.write_text(wheel)
            with self.assertRaises(ValueError):
                verification.dependencies(self.root)

    def test_digest_covers_names_and_bytes(self):
        entry = self.root / 'swarm.html'
        entry.write_bytes(b'html')
        asset = self.root / 'asset'
        asset.write_bytes(b'one')
        digest = verification.build_digest(self.root)
        asset.write_bytes(b'two')
        self.assertNotEqual(digest, verification.build_digest(self.root))
        asset.write_bytes(b'one')
        asset.rename(self.root / 'renamed')
        self.assertNotEqual(digest, verification.build_digest(self.root))

    def test_actual_aggregate_script(self):
        workflow = (check.ROOT / '.github/workflows/roadwatch.yml').read_text()
        script = textwrap.dedent(workflow.rsplit('run: |\n', 1)[1])
        env = dict(BACKEND='success', FRONTEND='success', INTEGRATION='success',
                   GITHUB_SHA='c'*64, BACKEND_REV='c'*64, FRONTEND_REV='c'*64, INTEGRATION_REV='c'*64,
                   FIRST='a'*64, SECOND='a'*64, GITHUB_STEP_SUMMARY=str(self.root / 'summary'))
        for change in ({}, dict(BACKEND_REV=''), dict(FRONTEND_REV='a'*64), dict(INTEGRATION_REV=''),
                       dict(GITHUB_SHA=''), dict(BACKEND='failure'), dict(FRONTEND='cancelled'), dict(INTEGRATION='skipped'),
                       dict(FIRST=''), dict(SECOND='b'*64), dict(FIRST='bad', SECOND='bad')):
            result = subprocess.run(['bash', '-ec', script], env=env | change)
            self.assertEqual(result.returncode == 0, not change)

    def test_evaluation_requires_complete_current_offline_cases_and_citations(self):
        from roadwatch_evaluation.common import dataset, dataset_hash

        data = dataset('knowledge')
        rows = [dict(suite='knowledge', case_id=c['case_id'], passed=True, status='executed', trial=1)
                for c in data['cases']]
        rows[0].update(citations_checked=79, invalid_citations=0)
        profile = dict(provider='injected', embedding_provider='injected', results=rows)
        run = dict(profiles=[profile], status='finished', mode='Mock-validated', revision='a'*64,
                   dirty=True, dataset_hashes={'knowledge': dataset_hash(data)},
                   dataset_versions={'knowledge': data['version']})
        folder = self.root / 'evaluation'
        folder.mkdir()

        def verify():
            (folder / 'run-manifest.json').write_text(json.dumps(run))
            verification.evaluation(self.root, 'knowledge', 'a'*64, True)

        verify()
        for change in (dict(dirty=False), dict(revision='b'*64), dict(status='interrupted'),
                       dict(dataset_hashes={})):
            with patch.dict(run, change), self.assertRaises(ValueError):
                verify()
        for change in (dict(citations_checked=78), dict(invalid_citations=1), dict(passed=False),
                       dict(case_id=rows[1]['case_id']), dict(status='not_tested')):
            with patch.dict(rows[0], change), self.assertRaises(ValueError):
                verify()
        rows.pop()
        with self.assertRaises(ValueError):
            verify()

    def test_dry_and_empty_selections_cannot_reuse_success(self):
        self.report.write_text('{"status":"passed"}')
        with self.assertRaises(ValueError):
            check.run([check.MOCK], True, self.report)
        with self.assertRaises(ValueError):
            check.run([check.MOCK], True, expected='a'*64)
        self.assertEqual(json.loads(self.report.read_text())['status'], 'not_run')
        for expected in (None, 'b'*64):
            self.report.write_text('{"status":"passed"}')
            self.assertEqual(check.run([], False, self.report, expected), int(expected is not None))
            self.assertEqual(json.loads(self.report.read_text())['status'], 'not_run')

    def test_mandatory_counts(self):
        for command, language, counts in (
            (check.GROUPS['backend'][3], 'python', dict(total=380, executed=380, skipped=0, failures=0,
                                                        expected_failures=0, unexpected_successes=0)),
            (check.MOCK, 'node', dict(tests=88, passed=88, skipped=0, cancelled=0, failed=0, todo=0)),
        ):
            evidence = {language: counts, 'mock': 76, 'branches': sample_branches()}
            check.validate_completion(command, evidence)
            previous = dict(total=374, executed=374) if language == 'python' else dict(tests=83, passed=83)
            with patch.dict(counts, previous), self.assertRaises(ValueError):
                check.validate_completion(command, evidence)
            for key in counts:
                with patch.dict(counts, {key: 1}), self.assertRaises(ValueError):
                    check.validate_completion(command, evidence)
            with self.assertRaises(ValueError):
                check.validate_completion(command, {language: dict.fromkeys(counts, 0), 'mock': 76})

    def test_sdk_gate_rejects_skips_missing_build_and_unverified_consumers(self):
        valid = sample_sdk()
        check.validate_completion(check.sdk.MOCK, {'sdk': valid, 'qol': sample_qol()})
        for change in (
            lambda s: s.pop('tests'), lambda s: s.pop('sample'), lambda s: s.update(types=None), lambda s: s.update(fresh=False),
            lambda s: s['tests'].update(skipped=1), lambda s: s['tests'].update(tests=0, passed=0),
            lambda s: s.update(sha256='bad'), lambda s: s.update(files=29), lambda s: s.update(installed=False),
            lambda s: s['size'].update(gzip=30721, chunks=[dict(bytes=50000, gzip=30721)]),
            lambda s: s['size'].update(chunks=[]), lambda s: s.update(firstReadMs=0),
            lambda s: s['node'].pop(), lambda s: s['node'][-1].pop('resume'), lambda s: s['node'][-1].update(sameBytes=False),
            lambda s: s['node'][-1]['business'].update(actionPosts=7),
            lambda s: s.update(suites=[]), lambda s: s.update(browser=[]),
            lambda s: s['browser'][0].update(sandbox=False),
            lambda s: s['browser'][-1]['sdk']['operations'].pop('getSwarmStream'),
            lambda s: s['browser'][-1]['business']['reconciliation'].pop('unproven'),
            lambda s: s['browser'][2]['sdk']['operations'].pop('getReadiness'),
            lambda s: s['injected']['createSwarmSession'].pop('409'),
        ):
            bad = deepcopy(valid)
            change(bad)
            with self.assertRaises(ValueError):
                check.validate_completion(check.sdk.MOCK, {'sdk': bad, 'qol': sample_qol()})
        with self.assertRaises(ValueError):
            check.validate_completion(check.sdk.INTEGRATION, {'sdk': valid, 'qol': sample_qol()})
        self.assertIn(check.sdk.MOCK, check.GROUPS['frontend'])
        self.assertIn(check.sdk.INTEGRATION, check.GROUPS['integration'])
        self.assertIn(check.sdk.INTEGRATION, check.commands(None, changed=False))

    def test_sdk_missing_artifacts_fail_even_with_a_completed_summary(self):
        valid = sample_sdk()
        (self.root / 'sdk.json').write_text(json.dumps(valid))
        with self.assertRaises(FileNotFoundError):
            check.completion(check.sdk.MOCK, self.root)
        with patch.object(check.subprocess, 'call', return_value=0), patch.dict(
                os.environ, ELECTRON_ARCHIVE='fixture'):
            self.assertNotEqual(check.run([check.sdk.MOCK], False, self.report), 0)
        self.assertEqual(json.loads(self.report.read_text())['checks'][0]['status'], 'failed')

    def test_receipt_check_requires_proof_for_every_overview_retry(self):
        row = sample_qol()['mock']['S07']['pending']
        verify = check.sdk.qol_verification.receipt_reads
        verify(row, busy=False)
        for change in (
            lambda r: r['reads'].pop(0),
            lambda r: r.update(reads=['session', 'overview', 'session', 'stream']),
            lambda r: r['attempts'].pop(0),
            lambda r: r['attempts'][0].update(status=200, code=None, recovery=None, kind=None),
            lambda r: r['attempts'][0].update(code='SERVICE_UNAVAILABLE'),
            lambda r: r['attempts'][0].update(recovery='MANUAL_REVIEW'),
            lambda r: r['attempts'][0].update(kind='protocol'),
            lambda r: r['attempts'][0].update(requestId='invalid'),
            lambda r: r['attempts'][0].update(requestId=r['requestId']),
            lambda r: r['attempts'][1].update(requestId=r['attempts'][0]['requestId']),
            lambda r: r['attempts'][1].update(attempt=1),
            lambda r: r['attempts'][2].update(operationId='postSwarmAction'),
            lambda r: r['attempts'][-1].update(status=503),
        ):
            bad = deepcopy(row)
            change(bad)
            with self.assertRaises(ValueError):
                verify(bad, busy=False)
        def add_timeout(attempt):
            row['reads'].insert(attempt - 1, 'overview')
            row['attempts'].insert(attempt - 1, dict(row['attempts'][0], code='CHECK_TIMEOUT',
                                                     requestId=f'{attempt + 10:032x}', attempt=attempt))
            row['attempts'][attempt]['attempt'] = attempt + 1

        add_timeout(2)
        verify(row, busy=False)
        add_timeout(3)
        with self.assertRaises(ValueError):
            verify(row, busy=False)

    def test_qol_gate_rejects_missing_skipped_inconsistent_or_fabricated_evidence(self):
        valid = sample_qol()
        sdk = sample_sdk()
        check.validate_completion(check.sdk.MOCK, dict(sdk=sdk, qol=valid))
        for section in valid['completed']:
            bad = deepcopy(valid)
            bad.pop(section)
            with self.subTest(section=section), self.assertRaises(ValueError):
                check.validate_completion(check.sdk.MOCK, dict(sdk=sdk, qol=bad))
        for change in (
            lambda q: q['completed'].pop(),
            lambda q: q.update(status='passed', skipped=1),
            lambda q: q['ide'].update(skipped=1),
            lambda q: q['launch']['mock'].update(status='cancelled'),
            lambda q: q['mock']['S05'].update(cancelled=True),
            lambda q: q['delivery']['doctor'].update(changed=True),
            lambda q: q['mock-session']['checks'][6].update(reason='CHECK_FAILED'),
            lambda q: q.update(sha256='e'*64),
            lambda q: q['documents']['mapped'].pop(),
            lambda q: q['mock'].pop('S06'),
            lambda q: q['mock']['S04']['origin']['statuses'].append(200),
            lambda q: q['mock']['S05'].update(sequences=['22', '24']),
            lambda q: q['mock']['S06'].update(stalePosts=1),
            lambda q: q['mock']['S07']['proof'].update(receipts=2),
            lambda q: q['mock']['S07']['pending'].update(sameBytes=False),
            lambda q: q['mock']['S07']['proof'].pop('attempts'),
            lambda q: q['mock']['S07']['pending']['attempts'][0].update(code='CHECK_TIMEOUT'),
            lambda q: q['mock-session']['checks'][5].update(state='skipped'),
            lambda q: q['mock-session']['requests'].pop(),
            lambda q: q['ide']['browser'].update(completions=[]),
            lambda q: q['ide']['node'].update(hover='unverified'),
            lambda q: q['diagnostics']['business'].update(requestsPerFailure=2),
            lambda q: q['diagnostics']['business'].update(requestIds=['a'*32]*3),
            lambda q: q['diagnostics']['stop'].update(cancelled=0),
            lambda q: q['manual'].update(reopened='restored'),
            lambda q: q['launch']['browser'].update(displayed=False),
            lambda q: q['delivery'].update(packageSha256='b'*64),
            lambda q: q['delivery'].update(sharedSession=False),
            lambda q: q['delivery'].update(firstTeamMs=900000),
            lambda q: q['delivery']['phases'].pop('install'),
            lambda q: q['delivery']['doctor'].update(exitCode=False),
            lambda q: q['delivery']['doctor']['requests'][-1].update(status=503),
            lambda q: q['guards'].pop(),
        ):
            bad = deepcopy(valid)
            change(bad)
            with self.assertRaises(ValueError):
                check.validate_completion(check.sdk.MOCK, dict(sdk=sdk, qol=bad))
        for bad in ({}, {'status':'passed'}, valid | {'mode':'--integration'}):
            with self.assertRaises(ValueError):
                check.validate_completion(check.sdk.MOCK, dict(sdk=sdk, qol=bad))

    def test_qol_gate_reopens_each_file_and_archive(self):
        record = sample_qol()
        read = check.sdk.qol_verification.completion
        (self.root / 'qol.json').write_text(json.dumps(record))
        (self.root / 'qol').mkdir()
        with self.assertRaises(FileNotFoundError):
            read(self.root, '--mock')
        for key in record['completed']:
            (self.root / 'qol' / (key + '.json')).write_text(json.dumps(record[key]))
        (self.root / 'qol/launcher.json').write_text(json.dumps(record['launch']))
        (self.root / 'browser').mkdir()
        (self.root / 'browser/mock-doctor.json').write_text(json.dumps(record['mock-session']))
        (self.root / 'delivery').mkdir(mode=0o700)
        with self.assertRaises(FileNotFoundError):
            read(self.root, '--mock')
        (self.root / 'qol/diagnostics.json').write_text('{"status":"passed"}')
        with self.assertRaisesRegex(ValueError, 'diagnostics'):
            read(self.root, '--mock')

    def test_exact_http_counts(self):
        for command, key in ((check.MOCK_CONTRACTS, 'mock'), (check.CONTRACTS, 'proxy')):
            check.validate_completion(command, {key: 76, 'branches': sample_branches()})
            with self.assertRaises(ValueError):
                check.validate_completion(command, {})
            for count in (55, 58, 61, 62, 63, 71, 72, 73, 75, 77, '76', 76.0, True, None):
                with self.assertRaises(ValueError):
                    check.validate_completion(command, {key: count, 'branches': sample_branches()})

    def test_http_branch_gate(self):
        for command, key in ((check.MOCK_CONTRACTS, 'mock'), (check.CONTRACTS, 'proxy')):
            for change in [lambda b: b.pop('getLogin'), lambda b: b['postLogin'].pop('303'),
                           lambda b: b['postLogin'].update({'404': ['NOT_FOUND']}),
                           lambda b: b['postLogin'].update({'303': ['AUTH_REQUIRED']}),
                           lambda b: b['postSwarmAction'].update({'409': ['ACTION_ID_CONFLICT']}),
                           lambda b: b['getReadiness'].update({'503': ['LIVE_DISABLED']}),
                           lambda b: b['getReadiness'].update({'400': ['UNKNOWN_CODE']}),
                           lambda b: b['postLogin'].update({'400': []}),
                           lambda b: b['postLogin'].update({'400': [None]}),
                           lambda b: b['postLogin'].update({'400': ['INVALID_JSON', 'INVALID_JSON']}),
                           lambda b: [data.pop('400', None) for data in b.values()]]:
                branches = sample_branches()
                change(branches)
                with self.assertRaises(ValueError):
                    check.validate_completion(command, {key: 76, 'branches': branches})
            with self.assertRaises(ValueError):
                check.validate_completion(command, {key: 76})

    def test_dispatch_and_telemetry_dual_provider_gate(self):
        for command, key in ((check.MOCK_CONTRACTS, 'mock'), (check.CONTRACTS, 'proxy')):
            complete = sample_branches()
            for name, expected in check.EXTENSIONS.items():
                missing = deepcopy(complete)
                missing.pop(name)
                with self.subTest(key=key, missing=name), self.assertRaises(ValueError):
                    check.validate_completion(command, {key: 76, 'branches': missing})
                for status, reasons in expected.items():
                    for reason in reasons:
                        missing = deepcopy(complete)
                        missing[name][status].remove(reason)
                        if not missing[name][status]:
                            del missing[name][status]
                        with self.subTest(key=key, name=name, status=status, reason=reason), self.assertRaises(ValueError):
                            check.validate_completion(command, {key: 76, 'branches': missing})
            # Keep all new rows and enough overall statuses. Remove just one
            # required legacy status below the original provider-specific floor.
            legacy = {k:v for k,v in complete.items() if k not in check.EXTENSIONS}
            floor = 305 if key == 'proxy' else 269
            for op, statuses in legacy.items():
                if op in ('postLogin','postSwarmAction','getReadiness','listDevices','actOnDeviceOperation'):
                    continue
                for status in list(statuses):
                    if int(status) >= 400 and sum(map(len, legacy.values())) >= floor:
                        statuses.pop(status)
            self.assertEqual(sum(map(len, legacy.values())), floor-1)
            self.assertGreater(sum(map(len, complete.values())), floor)
            with self.assertRaisesRegex(ValueError, 'Incomplete HTTP status coverage'):
                check.validate_completion(command, {key: 76, 'branches': complete})

    def test_absent_completion_despite_zero_exit(self):
        with patch.object(check.subprocess, 'call', return_value=0):
            for command in (check.MOCK, check.CONTRACTS, check.GROUPS['backend'][3],
                            check.sdk.MOCK, check.sdk.INTEGRATION):
                self.assertEqual(check.run([command], False, self.report), 1)
        for command, partial in ((check.BROWSER, dict(browser=['tests/development_browser.cjs'])),
                                 (check.GROUPS['backend'][-1], dict(recovery=list(verification.RECOVERY.values())[:-1])),
                                 (check.MOCK_CONTRACTS, dict(mock=61)), (check.CONTRACTS, dict(proxy=61)),
                                 (check.evaluate('all'), dict(cases=195, citations=79, invalid=0))):
            with self.assertRaises(ValueError):
                check.validate_completion(command, partial)

    def test_joint_browser_completion(self):
        names = ['swarm', 'swarm_live', 'robot_camera', 'missions', 'development', 'closed_loop', 'external_dashboard', 'work_orders', 'telemetry']
        suites = [f'tests/{name}_browser.cjs' for name in names]
        check.validate_completion(check.BROWSER, dict(browser=suites))
        for missing in suites:
            with self.subTest(missing=missing), self.assertRaises(ValueError):
                check.validate_completion(check.BROWSER, dict(browser=[s for s in suites if s != missing]))
        with self.assertRaises(ValueError):
            check.validate_completion(check.BROWSER, dict(browser=suites[:-1] + [suites[0]]))

    def test_nonwriting_build_cannot_reuse_dist(self):
        dist = self.root / 'frontend/dist'
        dist.mkdir(parents=True)
        (dist / 'swarm.html').write_text('old')
        with patch.object(check, 'ROOT', self.root), patch.object(check.subprocess, 'call', return_value=0):
            self.assertEqual(check.run([check.BUILD], False, self.report), 1)
        result = json.loads(self.report.read_text())
        self.assertIsNone(result['build_digest'])
        self.assertEqual(result['checks'][0]['exit_code'], 0)
        self.assertEqual((dist / 'swarm.html').read_text(), 'old')

    def test_backend_exports_only_validated_revision(self):
        revision = 'a'*64
        rows = [dict(command=check.label(c), status='passed', seconds=1, exit_code=0, completion={})
                for c in check.GROUPS['backend']]
        rows[3]['completion'] = dict(python=dict(total=380, executed=380, skipped=0, failures=0,
                                                 expected_failures=0, unexpected_successes=0))
        rows[4]['completion'] = dict(cases=196, citations=79, invalid=0)
        rows[5]['completion'] = dict(recovery=list(verification.RECOVERY.values()))
        output = self.root / 'out'
        with patch.dict(os.environ, GITHUB_SHA=revision, GITHUB_OUTPUT=str(output),
                        GITHUB_STEP_SUMMARY=str(self.root / 'summary')):
            for dirty in (True, False):
                self.report.write_text(json.dumps(dict(revision=revision, dirty=dirty, checks=rows, status='passed')))
                if dirty:
                    with self.assertRaises(ValueError):
                        ci_report.publish('backend', self.report)
                    self.assertFalse(output.exists())
                else:
                    ci_report.publish('backend', self.report)
        self.assertEqual(output.read_text(), f'revision={revision}\n')

    def test_reproduction_collects_independent_failures(self):
        result = subprocess.run(['bash', 'scripts/reproduce.sh'], cwd=check.ROOT, capture_output=True,
                                text=True, env=dict(SOURCE=str(self.root / 'absent'), REV='a'*64, TMPDIR=str(self.root)))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('Failed groups: backend frontend integration', result.stderr)
        self.assertEqual(len(list(self.root.glob('*/*.log'))), 3)

    def test_sandbox_setup_rejects_wrong_runner_and_tampered_helper(self):
        # No elevated commands in this test. Simulate the runner with a private directory.
        setup = r'''
            sudo() {
                [[ $1 == -n ]] || return 1
                shift
                echo "$@" >> "$TRACE"
                case "$1" in
                    mktemp) mktemp -d "$TMPDIR/helper.XXXXXXXXXX" ;;
                    tee|rm|rmdir) command "$@" ;;
                    chmod) [[ $2 != 4755 ]] ;;
                    *) return 1 ;;
                esac
            }
            unzip() { printf 'wrong helper'; }
            source scripts/ci-electron.sh
        '''
        trace = self.root / 'commands'
        env = dict(GITHUB_ACTIONS='true', RUNNER_ENVIRONMENT='github-hosted', GROUP='frontend',
                   ELECTRON_ARCHIVE=__file__, TMPDIR=str(self.root), TRACE=str(trace))
        for override in (dict(GITHUB_ACTIONS='false'), dict(RUNNER_ENVIRONMENT='self-hosted'),
                         dict(GROUP='backend'), {}):
            result = subprocess.run(['bash', '-c', setup], cwd=check.ROOT, env=env | override,
                                    capture_output=True, text=True)
            self.assertNotEqual(result.returncode, 0)
            if override or os.geteuid() == 0:
                self.assertFalse(trace.exists())
            else:
                self.assertIn('FAILED', result.stdout)
                self.assertNotIn('chmod 4755', trace.read_text())
                self.assertFalse(list(self.root.glob('helper.*')))

    def test_sandbox_helper_is_forwarded_only_to_browser(self):
        helper = '/usr/lib/roadwatch-0123456789/chrome-sandbox'
        with patch.dict(os.environ, RW_ELECTRON_HELPER=helper, ELECTRON_ARCHIVE='fixture.zip'), \
                patch.object(check.subprocess, 'call', side_effect=[0, 1]) as call:
            self.assertEqual(check.run([['true'], check.BROWSER], False, self.report), 1)
        first, second = call.call_args_list
        self.assertNotIn('RW_ELECTRON_HELPER', first.kwargs['env'])
        self.assertEqual(second.kwargs['env']['RW_ELECTRON_HELPER'], helper)
        self.assertEqual(json.loads(self.report.read_text())['checks'][1]['status'], 'failed')
