"""Exercise the actual launcher with worktree-local disposable state. Standard library only."""
from contextlib import contextmanager, ExitStack
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import signal
import socket
import subprocess
import sys
from tempfile import TemporaryDirectory
import threading
import time

ROOT = Path(__file__).resolve().parents[1]
HOST = '127.0.0.1'
ENTRY = ('from pathlib import Path; import sys; from scripts.isolated_dev import main; '
         'raise SystemExit(main(state=Path(sys.argv.pop(1))))')


def get(port, path):
    conn = HTTPConnection(HOST, port, timeout=3)
    try:
        conn.request('GET', path)
        response = conn.getresponse()
        assert response.status == 200
        value = response.read()
        assert value
        return value
    finally:
        conn.close()


def ports(count):
    with ExitStack() as stack:
        listeners = [stack.enter_context(socket.socket()) for _ in range(count)]
        for listener in listeners:
            listener.bind((HOST, 0))
        return [listener.getsockname()[1] for listener in listeners]


def released(*numbers):
    for port in numbers:
        with socket.socket() as listener:
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            listener.bind((HOST, port))
            listener.listen()


def launch(state, *args):
    return [sys.executable, '-c', ENTRY, str(state), *map(str, args)]


def fail(state, args, hint, env=None):
    result = subprocess.run(launch(state, *args), capture_output=True, text=True, timeout=10, env=env)
    assert result.returncode == 2
    assert hint in result.stderr and 'HTTP 可达' not in result.stdout
    assert 'PRIVATE_MARKER' not in result.stdout + result.stderr


@contextmanager
def running(state, mode, port, *args):
    log = state / (mode + '.log')
    with log.open('w') as output:
        child = subprocess.Popen(launch(state, mode, '--port', port, *args), stdout=output,
                                 stderr=subprocess.STDOUT, start_new_session=True)
        try:
            until = time.monotonic() + 35
            while time.monotonic() < until:
                text = log.read_text()
                if child.poll() is not None:
                    raise AssertionError(mode + ' exited before readiness')
                if 'Ctrl+C' in text:
                    break
                time.sleep(0.025)
            else:
                raise AssertionError(mode + ' readiness timeout')
            assert '正在启动' in text and 'HTTP 可达' in text and str(port) in text
            if (state / 'session').exists():
                for secret in (state / 'session').read_text().splitlines():
                    assert secret and secret not in text
            yield child, text
        finally:
            if child.poll() is None:
                child.send_signal(signal.SIGINT)
                assert child.wait(timeout=12) == 130


def browser(state, executable):
    displayed = threading.Event()

    class Page(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def do_GET(self):
            if self.path == '/displayed' and 'Electron/45.7.0' in self.headers.get('User-Agent', ''):
                displayed.set()
            self.send_response(200)
            health = self.path == '/api/health'
            self.send_header('Content-Type', 'application/json' if health else 'text/html')
            self.end_headers()
            self.wfile.write(b'{"status":"ok"}' if health else b'<html><script>fetch("/displayed")</script></html>')

    with ThreadingHTTPServer((HOST, 0), Page) as server:
        thread = threading.Thread(target=server.serve_forever, kwargs={'poll_interval':0.05})
        thread.start()
        try:
            with running(state, 'browser', server.server_port, '--executable', executable) as (_, text):
                assert displayed.wait(10) and any((state / 'browser').iterdir())
                assert '独立配置' in text and '浏览器进程已启动' in text
            assert json.loads(get(server.server_port, '/api/health')) == {'status':'ok'}
            fail(state, ['mock', '--port', server.server_port], '已占用')
            assert json.loads(get(server.server_port, '/api/health')) == {'status':'ok'}
        finally:
            server.shutdown()
            thread.join(5)
    return {'engine':'Electron 45.7.0', 'displayed':True, 'profile':True, 'existingService':True}


def verify(state, executable, mode, selected=None):
    mock, dev, python, backend = selected or ports(4)
    result = {'browser':browser(state, executable)}
    fail(state, ['mock', '--port', 'PRIVATE_MARKER'], '参数错误')
    fail(state, ['dev', '--port', dev, '--backend-port', dev], '端口必须不同')
    fail(state, ['browser', '--port', mock, '--executable', 'PRIVATE_MARKER'], '未找到浏览器')
    fail(state, ['mock', '--port', mock], '缺少 npm', env={'PATH':str(state)})
    for _ in range(2):
        with running(state, 'mock', mock) as (_, text):
            assert '模拟身份' in text and '模拟 Live' in text and 'local_trusted' in text
            assert b'rw-simulation' in get(mock, '/index.html')
            assert json.loads(get(mock, '/api/runtime/capabilities'))['authentication']['mode'] == 'local_trusted'
            fail(state, ['mock', '--port', dev], '本工作树已有启动器')
            assert json.loads(get(mock, '/api/health')) == {'status':'ok'}
        released(mock)
    result['mock'] = {'port':mock, 'starts':2, 'auth':'local_trusted', 'exit':130}
    if mode == '--integration':
        with running(state, 'backend', backend, '--auth', 'local_trusted') as (_, text):
            assert 'Python 直连' in text and 'Live 关闭' in text and '/auth/login' not in text
            assert json.loads(get(backend, '/api/runtime/capabilities'))['authentication']['mode'] == 'local_trusted'
            assert b'<html' in get(backend, '/index.html')
            built = (ROOT / 'frontend/dist/swarm.html').is_file()
            assert ('/swarm.html?mode=replay' in text) is built
        released(backend)
        result['backend'] = {'port':backend, 'auth':'local_trusted', 'exit':130, 'built':built}
        with running(state, 'dev', dev, '--backend-port', python, '--simulate-devices') as (child, text):
            assert '模拟设备' in text and 'Live 关闭' in text and '第二行' in text and str(python) in text
            for port in [dev, python]:
                assert json.loads(get(port, '/api/runtime/capabilities'))['authentication']['mode'] == 'session'
                assert b'<form' in get(port, '/auth/login')
            assert (state / 'session').stat().st_mode & 0o777 == 0o600
            # Terminate only the direct backend child of this test launcher.
            children = Path(f'/proc/{child.pid}/task/{child.pid}/children').read_text().split()
            owned = [pid for pid in children if b'server.py' in Path(f'/proc/{pid}/cmdline').read_bytes().split(b'\0')]
            assert len(owned) == 1
            os.kill(int(owned[0]), signal.SIGTERM)
            assert child.wait(timeout=12) == 2
            assert '提前退出' in (state / 'dev.log').read_text()
        released(dev, python)
        result['dev'] = {'port':dev, 'backend':python, 'auth':'session', 'earlyExit':2, 'login':True}
    result['failures'] = ['invalid', 'duplicate', 'missing-browser', 'missing-npm', 'conflict', 'lock']
    return result


if __name__ == '__main__':
    executable, mode = sys.argv[1:]
    assert mode in ('--mock', '--integration')
    parent = ROOT / 'data/development'
    assert parent.resolve() == parent
    parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=parent) as temp:
        evidence = verify(Path(temp), executable, mode)
    with (Path(os.environ['RW_CHECK_DIR']) / 'launcher.json').open('x') as output:
        json.dump(evidence, output)
    print('独立启动与清理验证通过', mode)
