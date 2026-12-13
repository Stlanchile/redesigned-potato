"""Run focused or combined offline RoadWatch checks from the current worktree."""

import argparse
import os
from pathlib import Path
import shlex
import subprocess
import sys
from tempfile import TemporaryDirectory

from .isolated_dev import ROOT, check_checkout, clean_env, local_path

MODULES = ('frontend', 'agent', 'evidence', 'spatial', 'knowledge', 'missions')
INTEGRATED_BROWSER_SUITES = {
    'tests/development_browser.cjs', 'tests/missions_browser.cjs', 'tests/robot_camera_browser.cjs',
    'tests/swarm_browser.cjs', 'tests/swarm_live_browser.cjs',
}
PYTHON_TESTS = {
    'agent': ('test_incident_agents', 'test_provider_evaluation', 'test_swarm_api',
              'test_swarm_branches', 'test_swarm_graph', 'test_swarm_model_provider',
              'test_swarm_recovery', 'test_swarm_runtime', 'test_swarm_tools'),
    'evidence': ('test_evidence', 'test_robot_gateway'),
    'spatial': ('test_sensor_runtime', 'test_sensors', 'test_spatial', 'test_spatial_runtime'),
    'knowledge': ('test_knowledge_governance', 'test_knowledge_runtime', 'test_knowledge_web',
                  'test_roadwatch_rag'),
    'missions': ('test_missions',),
}
OWNERS = {
    'frontend': ('frontend/', 'assets/', 'index.html', 'swarm.html'),
    'agent': ('agent_runtime/', 'incident_agents/', 'roadwatch_evaluation/tools.py',
              'roadwatch_evaluation/runner.py'),
    'evidence': ('evidence_store.py', 'evidence_schema.sql', 'robot_gateway.py'),
    'spatial': ('roadwatch_spatial/', 'roadwatch_sensors/', 'roadwatch_evaluation/spatial.py',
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
    if path in INTEGRATED_BROWSER_SUITES:
        return None
    tests = Path(path)
    if path.startswith('tests/') and tests.parent == Path('tests'):
        for module, names in PYTHON_TESTS.items():
            if tests.suffix == '.py' and tests.stem in names:
                return module
        if tests.name.endswith(('.mjs', '_browser.cjs')):
            return 'frontend'
    if path in {'frontend/dev/contracts.mjs', 'frontend/dev/fixture.mjs', 'frontend/dev/interactions.mjs'}:
        return None
    if path == 'assets/demo-evidence' or path.startswith('assets/demo-evidence/'):
        return None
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


def git(*args):
    return subprocess.check_output(['git', *args], cwd=ROOT,
                                   stderr=subprocess.DEVNULL).decode(errors='surrogateescape')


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


def commands(selected, *, changed):
    python = [sys.executable]
    npm = ['npm', '--prefix', 'frontend', 'run']
    if selected is None:
        return [
            python + ['-m', 'pip', 'check'],
            python + ['-m', 'roadwatch_config', 'check'],
            python + ['-m', 'unittest', 'discover', '-s', 'tests', '-v'],
            python + ['-m', 'roadwatch_evaluation', 'run', '--suite', 'all'],
            python + ['tests/spatial_recovery.py'],
            npm + ['test:mock'],
            npm + ['test:contracts'],
            npm + ['build'],
            ['scripts/test-electron.sh'],
        ]
    checks = []
    tests = [name for module in selected for name in PYTHON_TESTS.get(module, ())]
    if tests:
        checks.append(python + ['-m', 'unittest', '-v', 'test_architecture', *tests])
    for module in selected:
        for suite in EVALUATIONS.get(module, ()):
            checks.append(python + ['-m', 'roadwatch_evaluation', 'run', '--suite', suite])
    if 'frontend' in selected:
        checks.extend([npm + ['test:mock'], npm + ['build']])
        if changed and tests:
            checks.extend([npm + ['test:contracts'], ['scripts/test-electron.sh']])
        else:
            checks.append(['scripts/test-electron.sh', 'mock'])
    return checks


def run(checks, dry_run):
    evaluation = local_path(ROOT, 'artifacts', 'evaluations')
    checks = [check + ['--output', str(evaluation)]
              if check[1:3] == ['-m', 'roadwatch_evaluation'] else check
              for check in checks]
    if dry_run:
        for check in checks:
            print(shlex.join(check))
        return 0

    check_checkout(ROOT)
    with TemporaryDirectory(prefix='roadwatch-check-') as folder:
        env = clean_env(Path(folder))
        env.update(PYTHON=sys.executable, PYTHONPATH=os.pathsep.join((str(ROOT), str(ROOT / 'tests'))))
        if electron := os.environ.get('ELECTRON_ARCHIVE'):
            env['ELECTRON_ARCHIVE'] = str(Path(electron).resolve())
        failed = []
        for check in checks:
            print(f'\n$ {shlex.join(check)}', flush=True)
            try:
                status = subprocess.call(check, cwd=ROOT, env=env)
            except OSError as error:
                print(error, file=sys.stderr)
                status = 127
            if status:
                failed.append((check, status))
        for check, status in failed:
            print(f'Failed ({status}): {shlex.join(check)}', file=sys.stderr)
        return int(bool(failed))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    selection = parser.add_mutually_exclusive_group(required=True)
    selection.add_argument('--module', action='append', choices=MODULES)
    selection.add_argument('--changed', nargs='?', const='main', metavar='BASE')
    selection.add_argument('--all', action='store_true')
    parser.add_argument('--dry-run', action='store_true')
    args = parser.parse_args()
    selected = None
    if args.module:
        selected = tuple(module for module in MODULES if module in args.module)
    if args.changed:
        paths = changed_paths(args.changed)
        if paths is not None:
            selected = select_paths(paths)
    if selected == ():
        print('No changed paths')
        return 0
    print('Checks for ' + ('all modules and integration' if selected is None
                           else ', '.join(selected)), flush=True)
    try:
        return run(commands(selected, changed=bool(args.changed)), args.dry_run)
    except (OSError, ValueError) as error:
        parser.error(str(error))


if __name__ == '__main__':
    raise SystemExit(main())
