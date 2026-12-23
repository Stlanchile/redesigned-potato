"""Public readiness and failure paths require only the Python standard library."""
from contextlib import ExitStack, redirect_stdout, redirect_stderr
import io
from pathlib import Path
import socket
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import Mock, patch

from scripts import isolated_dev as dev


class Launcher(unittest.TestCase):
    def test_external_still_probes_public_contract_auth_and_built_workspace(self):
        child = Mock()
        child.poll.return_value = None
        caps = {'profile': 'development', 'authentication': {'mode': 'session'}, 'swarm': {'live_enabled': False}}
        with patch.object(dev, 'public_get', side_effect=[{'status': 'ok'}, caps, None, None]) as get:
            dev.wait_http([child], 10101, 'session', dashboard_mode='external', swarm=True)
        self.assertEqual([call.args[1] for call in get.call_args_list],
                         ['/api/health', '/api/runtime/capabilities', '/auth/login', '/swarm.html?mode=replay'])
        with (patch.object(dev, 'public_get', side_effect=[{'status': 'ok'}, caps]),
              self.assertRaisesRegex(dev.LaunchError, '声明')):
            dev.wait_http([child], 10101, 'local_trusted', dashboard_mode='external')
        child.poll.return_value = 1
        with self.assertRaisesRegex(dev.LaunchError, '提前退出'):
            dev.wait_http([child], 10101, 'session', dashboard_mode='external')

    def test_only_public_gets_before_startup_and_no_early_announcement(self):
        calls = []
        child = Mock()
        child.poll.return_value = None

        def probe(port, path, deadline):
            self.assertEqual(port, 10101)
            calls.append(path)
            if len(calls) == 1:
                raise ConnectionRefusedError
            if path == '/api/health':
                return {'status':'ok'}
            if path == '/api/runtime/capabilities':
                return {'profile':'development', 'authentication':{'mode':'session'}, 'swarm':{'live_enabled':False}}

        with patch.object(dev, 'public_get', side_effect=probe), redirect_stdout(io.StringIO()) as printed:
            dev.wait_http([child], 10101, 'session')
        self.assertEqual(calls, ['/api/health', '/api/health', '/api/runtime/capabilities',
                                 '/index.html', '/auth/login'])
        self.assertEqual(printed.getvalue(), '')
        with patch.object(dev, 'public_get', side_effect=probe), self.assertRaisesRegex(dev.LaunchError, '声明'):
            dev.wait_http([child], 10101, 'local_trusted')

    def test_child_failure_before_and_during_probe_including_zero_exit(self):
        for code in (0, 1, -11):
            child = Mock()
            child.poll.return_value = code
            with self.assertRaisesRegex(dev.LaunchError, '提前退出'):
                dev.wait_http([child], 10101, 'session')
        child.poll.side_effect = [None, 2]
        caps = {'profile':'development', 'authentication':{'mode':'local_trusted'}, 'swarm':{'live_enabled':True}}
        with (patch.object(dev, 'public_get', side_effect=[{'status':'ok'}, caps, None, None]),
              self.assertRaisesRegex(dev.LaunchError, '提前退出')):
            dev.wait_http([child], 10101, 'local_trusted', mock=True, swarm=True)

    def test_actual_hung_process_with_misleading_banner_released_on_timeout(self):
        with tempfile.TemporaryDirectory() as temp, socket.socket() as reserved:
            reserved.bind((dev.HOST, 0))
            port = reserved.getsockname()[1]
            command = [sys.executable, '-c',
                       'import time; print("RoadWatch Demo: http://127.0.0.1:%d/"); '
                       'print("PRIVATE_MARKER"*100000, flush=True); time.sleep(10)' % port]
            with redirect_stdout(io.StringIO()) as printed:
                with ExitStack() as stack:
                    child = dev.start(stack, command, dev.clean_env(Path(temp)))
                    with self.assertRaisesRegex(dev.LaunchError, '超时'):
                        dev.wait_http([child], port, 'session', timeout=0.2)
            self.assertIsNotNone(child.poll())
            self.assertEqual(printed.getvalue(), '')

    def test_public_http_probe_honors_deadline_even_during_a_slow_response(self):
        def trickle():
            with server.accept()[0] as sock:
                sock.settimeout(2)
                sock.recv(4096)
                try:
                    sock.sendall(b'HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nX-Progress: ')
                    for _ in range(100):
                        sock.sendall(b'x')
                        time.sleep(0.025)
                except OSError:
                    pass

        with socket.socket() as server:
            server.settimeout(2)
            server.bind((dev.HOST, 0))
            server.listen()
            worker = threading.Thread(target=trickle)
            worker.start()
            start = time.monotonic()
            with self.assertRaises((OSError, dev.HTTPException, ValueError)):
                dev.public_get(server.getsockname()[1], '/api/health', start + 0.2)
            worker.join(2)
            self.assertFalse(worker.is_alive())
            self.assertLess(time.monotonic() - start, 2)

    def test_normal_browser_return_does_not_announce_an_unverified_server(self):
        with tempfile.TemporaryDirectory() as temp, patch.object(dev, 'ROOT', Path(temp)):
            root = Path(temp)
            browser = root / 'browser-command'
            browser.write_text(f'#!{sys.executable}\nprint("PRIVATE_MARKER")\n')
            browser.chmod(0o700)
            args = ['launcher', 'browser', '--executable', str(browser), '--port', '5199']
            with (patch.object(sys, 'argv', args), patch.object(dev.signal, 'signal'),
                  redirect_stdout(io.StringIO()) as printed):
                self.assertEqual(dev.main(), 0)
            self.assertIn('正常返回', printed.getvalue())
            self.assertNotIn('HTTP 可达', printed.getvalue())
            self.assertNotIn('PRIVATE_MARKER', printed.getvalue())

    def test_missing_python_and_private_session_errors_never_announce_success(self):
        with tempfile.TemporaryDirectory() as temp, patch.object(dev, 'ROOT', Path(temp)):
            root = Path(temp)
            with socket.socket() as probe:
                probe.bind((dev.HOST, 0))
                port = probe.getsockname()[1]
            with (patch.object(sys, 'argv', ['launcher', 'backend', '--port', str(port)]),
                  patch.object(dev.signal, 'signal'), redirect_stderr(io.StringIO()) as errors,
                  redirect_stdout(io.StringIO()) as output):
                self.assertEqual(dev.main(), 2)
                self.assertIn('.venv', errors.getvalue())
                (root / '.venv/bin').mkdir(parents=True)
                (root / '.venv/bin/python').symlink_to(sys.executable)
                (root / 'data/development/session').write_text('PRIVATE_MARKER\n')
                self.assertEqual(dev.main(), 2)
            self.assertNotIn('PRIVATE_MARKER', errors.getvalue() + output.getvalue())
            self.assertNotIn('HTTP 可达', output.getvalue())
            self.assertNotIn('RoadWatch Demo', output.getvalue())

    def test_public_probe_rejects_redirects_html_and_wrong_mime(self):
        for status, mime, content in [(303, 'application/json', b'{}'), (200, 'text/html', b'<html>'),
                                      (200, 'application/json', b'not JSON')]:
            with patch.object(dev, 'HTTPConnection') as create:
                connection = create.return_value
                response = connection.getresponse.return_value
                response.status = status
                response.headers.get_content_type.return_value = mime
                response.read.return_value = content
                with self.assertRaises(ValueError):
                    dev.public_get(1234, '/api/health', dev.time.monotonic() + 1)
                connection.request.assert_called_once_with('GET', '/api/health')
                connection.close.assert_called_once()


if __name__ == '__main__':
    unittest.main()
