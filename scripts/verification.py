"""Offline evidence and checkout invariants. Frontend checks use only the standard library."""
import hashlib
from importlib.metadata import version
import json
import re
import subprocess

from .isolated_dev import ROOT

BASELINE = '16055fc8601707d653dee23b13e2fede3969e5fe191f58820fa8ccffb06110a6'
RECOVERY = {
    'V0.8.3': 'ff11901ef8ac2bf8c2902a43918d6bf2a7c2d003fea3062d75f2344ad9aef2cd',
    'V0.8.4': '4038227ac71f7fa5c5aa85db2c325533e796d931d5c7698a2d7cb744c0bba8a0',
    'V0.9.0': '15e12235b71bb0d71350d56f8ffa656430c8538dd9bc3f3391f690cc31a4e63a',
    'V0.9.1': '3dd1524d817412e44f3b003b8cee85402965052825a00a3b6b49bea2c97b8feb',
    'V0.9.2': '2b655d8800f5cb0465c3c4ad9287ed968d4dbefc5d00b9020ab025a88081a2eb',
    'V0.9.3': '1152ae127f82de785b3e94a97e0bb9ee8d4a8c75e898dcfd8b9db9e570e1fde9',
}


def git(*args):
    return subprocess.check_output(['git', *args], cwd=ROOT,
                                   stderr=subprocess.DEVNULL).decode(errors='surrogateescape')


def identity():
    return git('rev-parse', 'HEAD').strip(), bool(git('status', '--porcelain'))


def history(expected):
    if (git('rev-parse', '--show-object-format').strip() != 'sha256'
            or git('rev-parse', '--is-shallow-repository').strip() != 'false'
            or not re.fullmatch('[0-9a-f]{64}', expected)
            or git('rev-parse', 'HEAD').strip() != expected):
        raise ValueError('Expected a full SHA-256 checkout of the candidate')
    for commit in (BASELINE, *RECOVERY.values()):
        git('merge-base', '--is-ancestor', commit, expected)


def dependencies(root=ROOT):
    pins = (root / 'requirements-swarm.txt').read_text().splitlines()
    lock = (root / 'requirements-swarm-linux-cp311.txt').read_text().splitlines()
    wheels = [line for line in lock if line and not line.startswith(('#', '--'))]
    if (not pins or len(set(pins)) != len(pins)
            or not all(re.fullmatch(r'[\w.-]+==[^ ]+ --hash=sha256:[a-f0-9]{64}', w) for w in wheels)
            or sorted(pins) != sorted(w.split()[0] for w in wheels)):
        raise ValueError('Python pins and hashed wheels disagree')
    for pin in pins:
        package, required = pin.split('==')
        if version(package) != required:
            raise ValueError(f'Expected {pin}')


def build_digest(root):
    digest = hashlib.sha256()
    if root.is_symlink() or not (root / "swarm.html").is_file() or not (root / "swarm.html").stat().st_size:
        raise ValueError('Missing production entry point')
    for path in sorted(root.rglob('*')):
        if path.is_symlink():
            raise ValueError('Linked production output')
        if path.is_file():
            for data in (path.relative_to(root).as_posix().encode(), path.read_bytes()):
                digest.update(len(data).to_bytes(8, 'big'))
                digest.update(data)
    return digest.hexdigest()


def evaluation(output, suite, revision, dirty):
    from roadwatch_evaluation.common import dataset, dataset_hash
    from roadwatch_evaluation.report import summary

    manifest, = output.glob('*/run-manifest.json')
    run = json.loads(manifest.read_text())
    names = ('visual', 'retrieval', 'knowledge', 'tools', 'spatial', 'sensors', 'missions')
    datasets = {name: dataset(name) for name in (names if suite == 'all' else (suite,))}
    profile, = run['profiles']
    rows = profile['results']
    expected = sorted((name, case['case_id']) for name, data in datasets.items() for case in data['cases'])
    if (run['status'] != 'finished' or run['mode'] != 'Mock-validated'
            or run['revision'] != revision or run['dirty'] is not dirty
            or profile['provider'] != 'injected' or profile['embedding_provider'] != 'injected'
            or run['dataset_versions'] != {k: v['version'] for k, v in datasets.items()}
            or run['dataset_hashes'] != {k: dataset_hash(v) for k, v in datasets.items()}
            or sorted((r['suite'], r['case_id']) for r in rows) != expected
            or any(r['passed'] is not True or r['trial'] != 1
                   or r['status'] not in ('executed', 'needs_review', 'intake_rejected') for r in rows)):
        raise ValueError('Incomplete or mismatched offline evaluation')
    metrics = summary(rows)
    if 'knowledge' in datasets and (metrics['citations_checked'] < 79 or metrics['invalid_citations'] != 0):
        raise ValueError('Incomplete or invalid knowledge citations')
    print(f"Passed {metrics['passed']} cases, citations checked {metrics.get('citations_checked', 0)}, "
          f"invalid {metrics.get('invalid_citations', 0)}")
    return dict(cases=len(rows), citations=metrics.get('citations_checked', 0),
                invalid=metrics.get('invalid_citations', 0))


def test_count(counts, language, minimum):
    if language == 'python':
        total, passed = 'total', 'executed'
        rejected = ('skipped', 'failures', 'expected_failures', 'unexpected_successes')
    else:
        total, passed = 'tests', 'passed'
        rejected = ('skipped', 'failed', 'cancelled', 'todo')
    if (any(type(counts.get(key)) is not int for key in (total, passed, *rejected))
            or counts[total] < minimum or counts[passed] != counts[total]
            or any(counts[key] for key in rejected)):
        raise ValueError(f'Incomplete {language} test execution')
    return counts[passed]


if __name__ == '__main__':
    dependencies()
