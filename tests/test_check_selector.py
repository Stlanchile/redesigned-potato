import os
from pathlib import Path
import sys
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from scripts import check
from scripts import isolated_dev


class CheckSelectorTests(unittest.TestCase):
    def test_collects_unstaged_staged_committed_and_untracked_paths(self):
        responses = ('false\n', 'merge-base\n', 'frontend/old\0frontend/new\0', 'index.html\0',
                     'roadwatch_sensors/store.py\0', 'notes 说明.txt\0')
        with patch.object(check, 'git', side_effect=responses) as git:
            self.assertEqual(check.changed_paths('main'), {
                'frontend/old', 'frontend/new', 'index.html', 'roadwatch_sensors/store.py',
                'notes 说明.txt',
            })
        self.assertEqual(git.call_args_list[2].args[-3:], ('merge-base', 'HEAD', '--'))
        self.assertIn('--no-renames', git.call_args_list[2].args)

    def test_shallow_checkout_or_missing_base_selects_integration(self):
        with patch.object(check, 'git', return_value='true\n') as git:
            self.assertIsNone(check.changed_paths('main'))
            git.assert_called_once_with('rev-parse', '--is-shallow-repository')
        missing = subprocess.CalledProcessError(128, ['git', 'merge-base'])
        with patch.object(check, 'git', side_effect=('false\n', missing)):
            self.assertIsNone(check.changed_paths('main'))

    def test_multiple_modules_and_transitive_dependents(self):
        paths = ['frontend/src/swarm/swarm.css', 'robot_gateway.py', 'roadwatch_rag/store.py']
        self.assertEqual(check.select_paths(paths), check.MODULES)
        self.assertEqual(check.select_paths(['roadwatch_missions/service.py']),
                         ('frontend', 'agent', 'spatial', 'knowledge', 'missions'))
        self.assertEqual(check.select_paths(['tests/test_spatial_runtime.py', 'frontend/src/swarm/swarm.css']),
                         ('frontend', 'agent', 'spatial', 'knowledge', 'missions'))

    def test_shared_or_unknown_paths_select_combined_checks(self):
        for path in ('contracts/openapi.json', 'frontend/dev/contracts.mjs', 'tests/development_browser.cjs', 'server.py', 'roadwatch_app/transport.py',
                     'roadwatch_config/auth.py', 'requirements-swarm.txt', 'assets/demo-evidence/tile.jpg',
                     'tests/browser_support.cjs', 'scripts/check.py', 'new-package/sample.py'):
            with self.subTest(path=path):
                self.assertIsNone(check.select_paths(['frontend/src/swarm/swarm.css', path]))

    def test_empty_and_frontend_only_changes(self):
        self.assertEqual(check.select_paths([]), ())
        modules = check.select_paths(['frontend/src/swarm/swarm.css', 'frontend/src/components/liquid-glass/engine.ts'])
        self.assertEqual(modules, ('frontend',))
        checks = check.commands(modules, changed=True)
        self.assertTrue(all(command[0] in ('npm', 'node', 'scripts/test-electron.sh') for command in checks))
        self.assertIn(['npm', '--prefix', 'frontend', 'run', 'test:mock'], checks)
        self.assertIn(['scripts/test-electron.sh', 'mock'], checks)

    def test_backend_module_checks_have_no_node_dependency(self):
        checks = check.commands(('knowledge',), changed=False)
        self.assertEqual(len(checks), 3)
        self.assertTrue(all(command[0] == sys.executable for command in checks))
        self.assertIn('test_knowledge_web', checks[0])
        self.assertIn('test_architecture', checks[0])

    def test_each_integrated_browser_suite_selects_integrated_browser_checks(self):
        suites = ('development', 'missions', 'robot_camera', 'swarm', 'swarm_live', 'closed_loop', 'external_dashboard')
        for suite in suites:
            with self.subTest(suite=suite):
                modules = check.select_paths([f'tests/{suite}_browser.cjs'])
                checks = check.commands(modules, changed=True)
                self.assertIn(['scripts/test-electron.sh'], checks)

    def test_backend_change_and_integration_include_shared_contracts(self):
        modules = check.select_paths(['agent_runtime/runtime.py'])
        module_checks = check.commands(modules, changed=True)
        self.assertIn('test_architecture', module_checks[0])
        for checks in (module_checks, check.commands(None, changed=False)):
            self.assertIn(['npm', '--prefix', 'frontend', 'run', 'test:contracts'], checks)
            self.assertIn(['scripts/test-electron.sh'], checks)


class IsolationTests(unittest.TestCase):
    def test_worktree_state_and_session_credentials_are_distinct(self):
        with TemporaryDirectory() as folder, patch.dict(os.environ, {
            'OPENAI_API_KEY': 'should-never-be-forwarded',
            'ROADWATCH_PRIVACY_ALLOW_OPERATIONAL_HISTORY': 'true',
            'ROADWATCH_EVIDENCE_DATA_DIR': '/not-the-development-store',
        }):
            first, second = (Path(folder) / name / 'data' / 'development' for name in ('first', 'second'))
            settings = [isolated_dev.backend_env(state.parents[1], state,
                        isolated_dev.clean_env(state / 'home'), 'session') for state in (first, second)]
            for name in ('ROADWATCH_EVIDENCE_DATA_DIR', 'ROADWATCH_RAG_DB_PATH',
                         'ROADWATCH_STORAGE_SWARM_DIR', 'ROADWATCH_SECURITY_SESSION_SECRET',
                         'ROADWATCH_SECURITY_LOGIN_PASSWORD', 'HOME'):
                self.assertNotEqual(settings[0][name], settings[1][name])
            self.assertNotIn('OPENAI_API_KEY', settings[0])
            self.assertEqual(settings[0]['ROADWATCH_PRIVACY_ALLOW_OPERATIONAL_HISTORY'], 'false')
            self.assertEqual((first / 'session').stat().st_mode & 0o777, 0o600)

    def test_rejects_linked_mutable_paths_and_local_env_files(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            (root / 'frontend').mkdir()
            (root / 'shared').mkdir()
            (root / 'frontend/node_modules').symlink_to(root / 'shared')
            with self.assertRaisesRegex(ValueError, 'worktree-local path'):
                isolated_dev.check_checkout(root)
            (root / 'frontend/node_modules').unlink()
            (root / '.env.example').touch()
            isolated_dev.check_checkout(root)
            (root / 'frontend/.env.development.local').touch()
            with self.assertRaisesRegex(ValueError, 'without frontend/.env.development.local'):
                isolated_dev.check_checkout(root)

    def test_rejects_listening_and_duplicate_ports(self):
        with patch.object(isolated_dev.socket, 'socket') as socket:
            probe = socket.return_value.__enter__.return_value
            probe.bind.side_effect = OSError('address in use')
            with self.assertRaisesRegex(isolated_dev.LaunchError, '已占用.*空闲端口'):
                isolated_dev.assert_available([8765])
            probe.bind.assert_called_once_with((isolated_dev.HOST, 8765))
            with self.assertRaisesRegex(isolated_dev.LaunchError, '端口必须不同.*--backend-port'):
                isolated_dev.assert_available([8765, 8765])
