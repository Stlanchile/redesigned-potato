"""Launch a synthetic RoadWatch development environment in the current worktree."""

import argparse
from contextlib import ExitStack
import fcntl
import os
from pathlib import Path
import secrets
from selectors import DefaultSelector, EVENT_READ
import signal
import socket
import subprocess
import time

ROOT = Path(__file__).resolve().parents[1]
HOST = '127.0.0.1'


def local_path(root, *parts):
    """Keep worktree-owned paths from following links into another environment."""
    path = root.joinpath(*parts)
    if path.resolve() != path:
        raise ValueError(f'Use a worktree-local path for {path.relative_to(root)}')
    return path


def check_checkout(root):
    for directory in (root, root / 'frontend'):
        for path in directory.glob('.env*'):
            if not path.name.endswith('.example'):
                raise ValueError(f'Use a clean task worktree without {path.relative_to(root)}')
    for parts in (('.venv',), ('frontend', 'node_modules'), ('frontend', 'dist'),
                  ('packages', 'roadwatch-sdk', 'node_modules'), ('packages', 'roadwatch-sdk', 'dist')):
        local_path(root, *parts)


def clean_env(home):
    home.mkdir(parents=True, exist_ok=True, mode=0o700)
    return {
        'PATH': os.environ.get('PATH', os.defpath),
        'HOME': str(home),
        'LANG': 'C.UTF-8',
        'PYTHONDONTWRITEBYTECODE': '1',
        'PIP_DISABLE_PIP_VERSION_CHECK': '1',
        'npm_config_offline': 'true',
        'npm_config_update_notifier': 'false',
    }


def backend_env(root, state, env, mode):
    paths = {
        'ROADWATCH_EVIDENCE_DATA_DIR': str(local_path(state, 'evidence')),
        'ROADWATCH_RAG_DB_PATH': str(local_path(state, 'knowledge', 'knowledge.sqlite3')),
        'ROADWATCH_STORAGE_SWARM_DIR': str(local_path(state, 'swarm')),
        'ROADWATCH_SPATIAL_DATASET_PATH': '',
    }
    dataset = local_path(state, 'spatial', 'recording.json')
    if dataset.is_file():
        paths['ROADWATCH_SPATIAL_DATASET_PATH'] = str(dataset)
    settings = {
        'ROADWATCH_PROFILE': 'development',
        'ROADWATCH_SERVER_HOST': HOST,
        'ROADWATCH_SECURITY_MODE': mode,
        'ROADWATCH_SECURITY_OPERATOR_TOKEN': '',
        'ROADWATCH_ROBOT_ENABLED': 'false',
        'ROADWATCH_SENSORS_ENABLED': 'false',
        'ROADWATCH_SWARM_ENABLED': 'false',
        'ROADWATCH_MODEL_BASE_URL': '',
        'ROADWATCH_MODEL_API_KEY': '',
        'ROADWATCH_RAG_EMBEDDING_API_KEY': '',
        'ROADWATCH_RAG_OPENAI_KEY': '',
        'ROADWATCH_PRIVACY_ALLOW_EXTERNAL_EVIDENCE_UPLOAD': 'false',
        'ROADWATCH_PRIVACY_ALLOW_EXTERNAL_EMBEDDING_UPLOAD': 'false',
        'ROADWATCH_PRIVACY_ALLOW_OPERATIONAL_HISTORY': 'false',
        'ROADWATCH_EVALUATION_ALLOW_SYNTHETIC_REQUESTS': 'false',
    }
    if mode == 'session':
        credentials = local_path(state, 'session')
        if not credentials.exists():
            with open(credentials, 'x', encoding='utf-8', opener=owner_only) as file:
                file.write(secrets.token_urlsafe(32) + '\n' + secrets.token_urlsafe(24) + '\n')
        secret, password = credentials.read_text().splitlines()
        settings.update(
            ROADWATCH_SECURITY_SESSION_SECRET=secret,
            ROADWATCH_SECURITY_LOGIN_PASSWORD=password,
            ROADWATCH_SECURITY_SECURE_COOKIE='false',
        )
        print(f'Development login password is on line 2 of {credentials.relative_to(root)}.', flush=True)
    return env | settings | paths


def owner_only(path, flags):
    return os.open(path, flags, 0o600)


def assert_available(ports):
    if len(ports) != len(set(ports)):
        raise ValueError('The frontend and backend need distinct ports')
    for port in ports:
        with socket.socket() as probe:
            probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                probe.bind((HOST, port))
            except OSError as error:
                raise ValueError(f'{HOST}:{port} is already in use or unavailable') from error


def port_number(value):
    port = int(value)
    if not 1 <= port <= 65535:
        raise argparse.ArgumentTypeError('select a port between 1 and 65535')
    return port


def stop(child):
    # npm starts Vite through a shell, so the process group owns all descendants.
    try:
        os.killpg(child.pid, signal.SIGTERM)
    except ProcessLookupError:
        return
    try:
        child.wait(timeout=5)
    except subprocess.TimeoutExpired:
        os.killpg(child.pid, signal.SIGKILL)
        child.wait()


def start(stack, command, env, *, stdout=None):
    child = subprocess.Popen(command, cwd=ROOT, env=env, stdout=stdout, start_new_session=True)
    stack.callback(stop, child)
    return child


def wait_for_backend(child, port):
    expected = f'http://{HOST}:{port}/'.encode()
    with DefaultSelector() as ready, child.stdout:
        ready.register(child.stdout, EVENT_READ)
        if ready.select(timeout=10):
            output = child.stdout.readline()
            if expected in output and child.poll() is None:
                print(output.decode().strip(), flush=True)
                return
    raise ValueError(f'Backend did not start on {HOST}:{port}')


def run(args, state):
    env = clean_env(local_path(state, 'home'))
    if args.command == 'browser':
        browser = [args.executable, '--user-data-dir=' + str(local_path(state, 'browser')),
                   '--no-first-run', f'http://{HOST}:{args.port}/']
        for name in ('DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR', 'XAUTHORITY'):
            if value := os.environ.get(name):
                env[name] = value
        return subprocess.call(browser, cwd=ROOT, env=env)

    ports = [args.port]
    if args.command == 'dev':
        ports.append(args.backend_port)
    with ExitStack() as stack:
        lock = stack.enter_context(local_path(state, 'launch.lock').open('a'))
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise ValueError('A development launcher is already running in this worktree') from None
        assert_available(ports)
        children = []
        if args.command in ('dev', 'backend'):
            python = ROOT / '.venv/bin/python'
            if not python.is_file():
                raise ValueError('Create this worktree’s .venv and install the locked Python dependencies')
            port = args.backend_port if args.command == 'dev' else args.port
            mode = args.auth if args.command == 'backend' else 'session'
            command = [str(python), 'server.py', '--port', str(port)]
            settings = backend_env(ROOT, state, env, mode)
            if args.simulate_devices:
                command.append('--simulate-devices')
                settings['ROADWATCH_EVIDENCE_DATA_DIR'] = str(local_path(state, 'device-exercise'))
            backend = start(stack, command, settings,
                            stdout=subprocess.PIPE if args.command == 'dev' else None)
            children.append(backend)
            if args.command == 'dev':
                wait_for_backend(backend, port)
                env['ROADWATCH_SERVER_URL'] = f'http://{HOST}:{port}'
        if args.command in ('mock', 'dev'):
            script = 'dev:mock' if args.command == 'mock' else 'dev'
            command = ['npm', '--prefix', 'frontend', 'run', script, '--',
                       '--host', HOST, '--port', str(args.port), '--strictPort']
            children.append(start(stack, command, env))
        while True:
            for child in children:
                if (status := child.poll()) is not None:
                    return status if status >= 0 else 128 - status
            time.sleep(0.2)


def terminate(signum, _frame):
    raise SystemExit(128 + signum)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    for command in ('mock', 'dev', 'backend', 'browser'):
        scope = commands.add_parser(command)
        scope.add_argument('--port', type=port_number, required=True)
        if command in ('dev', 'backend'):
            scope.add_argument('--simulate-devices', action='store_true')
        if command == 'dev':
            scope.add_argument('--backend-port', type=port_number, required=True)
        if command == 'backend':
            scope.add_argument('--auth', choices=('session', 'local_trusted'), default='session')
        if command == 'browser':
            scope.add_argument('--executable', default='chromium')
    args = parser.parse_args()
    signal.signal(signal.SIGTERM, terminate)
    try:
        check_checkout(ROOT)
        state = local_path(ROOT, 'data', 'development')
        return run(args, state)
    except (OSError, ValueError) as error:
        parser.error(str(error))
    except KeyboardInterrupt:
        return 130


if __name__ == '__main__':
    raise SystemExit(main())
