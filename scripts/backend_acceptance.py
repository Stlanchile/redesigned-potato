"""One isolated backend acceptance run. The original fusion01 journeys stay separate."""

import argparse
import json
import subprocess
import sys
import unittest
from contextlib import redirect_stderr
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CASES = {
    'B01': ('test_B01', 'test_calendar_and_pause'),
    'B02': ('test_B02', 'test_review_at_dynamically_bound_target'),
    'B03': (
        'test_B03',
        'test_competition',
        'test_conflict_retracts_confirmation_but_keeps_the_audit',
        'test_restarted_without_observed_rising_edge',
    ),
    'B04': ('test_B04', 'test_competition'),
    'B05': ('test_B05', 'test_competition'),
    'B06': ('test_B06', 'test_B03', 'test_competition', 'test_mp4_packet_and_stream_validation'),
    'B07': (
        'test_B07',
        'test_missing_cross_mission_and_conflicting_input',
        'test_paired_offline_evaluation_and_explicit_model_failure',
    ),
    'B08': ('test_competition',),
    'B09': ('test_competition',),
    'B10': ('test_B10', 'test_recover_device_receipt_without_new_delivery'),
    'B11': ('test_B11', 'test_competition'),
    'B12': (
        'test_B12',
        'test_candidate_development_boundary',
        'test_B12_pinned_binary_rollback',
        'test_unchanged_legacy_contract_when_disabled_or_enabled',
        'test_all_candidate_operations_reject_invalid_or_anonymous_requests',
        'test_inventory_and_examples',
    ),
}


class Log:
    """Suppress only the listener's high-frequency request trace, not failures."""

    def write(self, msg):
        if msg.strip() and not msg.startswith('{"request_id":'):
            return sys.__stderr__.write(msg if msg.endswith('\n') else msg + '\n')
        return len(msg)

    def flush(self):
        sys.__stderr__.flush()


class Result(unittest.TextTestResult):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.passed = set()

    def addSuccess(self, test):
        super().addSuccess(test)
        self.passed.add(test.id().rsplit('.', 1)[-1])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--v21', action='store_true', help='只在融合验收树启动原始 V2.1 和代理，单独验证')
    options = parser.parse_args()
    if not __debug__:
        raise SystemExit('Acceptance requires normal Python assertions')
    sys.path.insert(0, str(ROOT / 'tests'))
    if options.v21:
        from backend_next_v21 import run

        run()
        return
    from backend_next_support import TRACE, WIRES

    tests = unittest.defaultTestLoader.discover(str(ROOT / 'tests'), pattern='test_backend_*.py')
    tests.addTests(unittest.defaultTestLoader.loadTestsFromNames(['backend_next_migration', 'backend_next_media']))
    total = tests.countTestCases()
    runner = unittest.TextTestRunner(verbosity=2, resultclass=Result)
    with redirect_stderr(Log()):
        result = runner.run(tests)
    if (
        not result.wasSuccessful()
        or result.testsRun != total
        or result.skipped
        or result.expectedFailures
        or any(set(names) - result.passed for names in CASES.values())
    ):
        raise SystemExit('Incomplete backend exercise. Check errors, missing cases or skips above.')
    subprocess.run(
        ['node', 'contracts/backend-next/validate.cjs', '--http'],
        cwd=ROOT,
        check=True,
        input=json.dumps(WIRES).encode(),
    )
    assert len(TRACE['channel_alerts']) == 5 and len(TRACE['buzzers']) == 2
    assert all(
        TRACE[k]
        for k in (
            'order',
            'verification',
            'experience',
            'report',
            'mission',
            'observation',
            'evidence',
            'detection',
            'assessment',
            'event',
            'workflow',
            'run',
            'checkpoint',
        )
    )
    provider = 'fusion01.bridge' if (ROOT / 'fusion01/bridge.py').is_file() else 'loopback fixture'
    print(f'{total}/{total} passed, 0 skipped, {provider}')
    print(' '.join(CASES), 'PASS')


if __name__ == '__main__':
    main()
