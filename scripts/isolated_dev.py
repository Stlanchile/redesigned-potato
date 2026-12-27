"""Launch a synthetic RoadWatch development environment in the current worktree."""

import argparse
from contextlib import ExitStack
import fcntl
from http.client import HTTPConnection, HTTPException
import json
import os
from pathlib import Path
import secrets
import shutil
import signal
import socket
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Timer
import time

ROOT = Path(__file__).resolve().parents[1]
HOST = '127.0.0.1'


class LaunchError(ValueError):
    """Only fixed local guidance and validated port numbers may be displayed."""


class Arguments(argparse.ArgumentParser):
    def error(self, message):
        # argparse can echo an untrusted argument (including a misplaced secret).
        self.print_usage(sys.stderr)
        self.exit(2, '参数错误。请查看 --help，核对模式、认证和 1 至 65535 的端口。\n')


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


def backend_env(root, state, env, mode, dashboard_mode='bundled'):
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
        'ROADWATCH_SERVER_DASHBOARD_MODE': dashboard_mode,
        'ROADWATCH_SECURITY_MODE': mode,
        'ROADWATCH_SECURITY_OPERATOR_TOKEN': '',
        'ROADWATCH_ROBOT_ENABLED': 'false',
        'ROADWATCH_SENSORS_ENABLED': 'false',
        'ROADWATCH_TELEMETRY_ENABLED': 'false',
        'ROADWATCH_TELEMETRY_SOURCE_ID': '',
        'ROADWATCH_TELEMETRY_GENERATION': '',
        'ROADWATCH_TELEMETRY_ROBOT_ID': '',
        'ROADWATCH_TELEMETRY_MISSION_ID': '',
        'ROADWATCH_TELEMETRY_TARGET_ID': '',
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
    return env | settings | paths


def owner_only(path, flags):
    return os.open(path, flags, 0o600)


def assert_available(ports):
    if len(ports) != len(set(ports)):
        raise LaunchError('前后端端口必须不同，请修改 --backend-port。')
    for port in ports:
        with socket.socket() as probe:
            probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                probe.bind((HOST, port))
            except OSError as error:
                raise LaunchError(f'{HOST}:{port} 已占用或不可用，请选择空闲端口。') from error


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


def start(stack, command, env):
    # The launcher owns the public summary. Do not leave unconsumed pipes or
    # relay child banners, request logs and arbitrary dependency errors.
    child = subprocess.Popen(command, cwd=ROOT, env=env, stdout=subprocess.DEVNULL,
                             stderr=subprocess.DEVNULL, start_new_session=True)
    stack.callback(stop, child)
    return child


def public_get(port, path, deadline):
    """Use a fixed loopback connection without proxies, credentials or redirects."""
    left = deadline - time.monotonic()
    if left <= 0:
        raise TimeoutError
    # Socket timeouts only bound individual reads. A broken proxy can send
    # partial headers forever, so also enforce the overall startup deadline.
    def expire(sock):
        try:
            sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass  # The response may have just closed the socket.

    connection = HTTPConnection(HOST, port, timeout=min(1, left))
    timer = None
    try:
        connection.request('GET', path)
        timer = Timer(max(0, deadline - time.monotonic()), expire, (connection.sock,))
        timer.daemon = True
        timer.start()
        response = connection.getresponse()
        mime = response.headers.get_content_type()
        if response.status != 200:
            raise ValueError
        if path.startswith('/api/'):
            if mime != 'application/json':
                raise ValueError
            body = response.read(65537)
            if len(body) > 65536 or time.monotonic() >= deadline:
                raise ValueError
            return json.loads(body)
        if (mime != 'text/html' or b'<html' not in response.read(4 * 1024 * 1024).lower()
                or time.monotonic() >= deadline):
            raise ValueError
    finally:
        if timer is not None:
            timer.cancel()
        connection.close()


def alive(children):
    for child in children:
        status = child.poll()
        if status is not None:
            raise LaunchError(f'子进程提前退出（{status}）。请核对锁定依赖、端口和本工作树的开发配置。')


def wait_http(children, port, auth, *, mock=False, swarm=False, dashboard_mode='bundled', timeout=15):
    deadline = time.monotonic() + timeout
    pages = [] if dashboard_mode == 'external' else ['/index.html']
    if auth == 'session':
        pages.append('/auth/login')
    if swarm:
        pages.append('/swarm.html?mode=replay')
    while time.monotonic() < deadline:
        alive(children)
        try:
            if public_get(port, '/api/health', deadline) != {'status': 'ok'}:
                raise ValueError
            caps = public_get(port, '/api/runtime/capabilities', deadline)
            if (caps['profile'] != 'development' or caps['authentication']['mode'] != auth
                    or caps['swarm']['live_enabled'] is not mock):
                raise LaunchError('服务声明与启动模式不符，请检查端口和代理目标。')
            for path in pages:
                public_get(port, path, deadline)
        except LaunchError:
            raise
        except (OSError, HTTPException, ValueError, TypeError, KeyError):
            time.sleep(0.05)
            continue
        alive(children)
        return pages
    alive(children)
    raise LaunchError(f'{HOST}:{port} 启动超时。请核对依赖、服务监听和公开 HTTP 入口。')


def browser(args, state, env):
    if not shutil.which(args.executable, path=env['PATH']):
        raise LaunchError('未找到浏览器。请用 --executable 指定本机可执行的 Chromium 浏览器。')
    url = f'http://{HOST}:{args.port}/'
    profile = local_path(state, 'browser')
    command = [args.executable, '--user-data-dir=' + str(profile), '--no-first-run', url]
    for name in ('DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR', 'XAUTHORITY'):
        if value := os.environ.get(name):
            env[name] = value
    print(f'正在启动浏览器，目标 {url}，独立配置 {profile.relative_to(ROOT)}。', flush=True)
    with ExitStack() as stack:
        child = start(stack, command, env)
        try:
            status = child.wait(timeout=0.3)
        except subprocess.TimeoutExpired:
            try:
                reachable = public_get(args.port, '/api/health', time.monotonic() + 1) == {'status': 'ok'}
            except (OSError, HTTPException, ValueError):
                reachable = False
            if child.poll() is None:
                http = '目标 HTTP 可达' if reachable else '目标 HTTP 未确认，请另行启动服务'
                print(f'浏览器进程已启动。{http}。请在窗口核对页面，关闭窗口或按 Ctrl+C 退出。', flush=True)
            status = child.wait()
        if status:
            raise LaunchError(f'浏览器退出（{status}）。请检查图形环境、独立配置及可执行文件。')
        print('浏览器命令已正常返回。未启动或授权任何后端服务。', flush=True)
        return 0


def start_tron(stack, args, env):
    from fusion01.bridge import picture, read, snapshot

    python = local_path(ROOT, '.venv-fusion01') / 'bin/python'
    if not python.is_file():
        raise LaunchError('缺少 .venv-fusion01，请按 fusion01/README.md 单独安装模拟器依赖。')
    source = start(stack, [str(python), '-B', 'fusion01/simulator/run.py',
                           '--port', str(args.sim_port), '--live-port', str(args.live_port)], env)
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        alive([source])
        try:
            snapshot(read(args.sim_port, '/sim'))
            picture(args.sim_port)
            return source
        except (OSError, HTTPException, ValueError, TypeError, KeyError):
            time.sleep(0.1)
    raise LaunchError('TRON1 模拟器未能提供有效快照与 RGB1，请核对独立依赖和端口。')


def run(args, state):
    env = clean_env(local_path(state, 'home'))
    if args.command == 'browser':
        return browser(args, state, env)

    dev = args.command == 'dev'
    mock = args.command == 'mock'
    dashboard = args.command == 'fusion01'
    dashboard_mode = args.dashboard_mode if args.command == 'backend' or dashboard else 'bundled'
    ports = [args.port, args.backend_port] if dev or dashboard else [args.port]
    managed = dashboard and args.with_sim
    fusion = args.sim_port if managed else getattr(args, 'fusion_sim', None)
    simulation = getattr(args, 'simulate_telemetry', None)
    if fusion and (args.auth != 'session' or simulation or args.telemetry_provider != 'tunnel' or fusion in ports):
        raise LaunchError('V2.1 演练需要 session 和独立模拟器端口，不能同时启用合成快照或其他传感源。')
    if managed:
        if args.live_port in [*ports, fusion]:
            raise LaunchError('V2.1 模拟器控制、订阅、前端与后端必须使用不同端口。')
        ports.extend((fusion, args.live_port))
    if simulation:
        if simulation == args.port:
            raise LaunchError('合成快照和中台不能共用端口，请修改 --simulate-telemetry。')
        ports.append(simulation)
    with ExitStack() as stack:
        lock = stack.enter_context(local_path(state, 'launch.lock').open('a'))
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise LaunchError('本工作树已有启动器。请先在原终端按 Ctrl+C，勿删除锁文件。') from None
        assert_available(ports)
        if (mock or dev) and (not shutil.which('npm', path=env['PATH'])
                              or not (ROOT / 'frontend/node_modules/.bin/vite').is_file()):
            raise LaunchError('缺少 npm 或 Vite。请核对 Node 版本并运行 npm --prefix frontend ci --ignore-scripts。')
        print(f'正在启动 {args.command}，检查子进程与公开入口…', flush=True)
        children = []
        sim_process = start_tron(stack, args, env) if managed else None
        auth = 'local_trusted' if mock else 'session' if dev else args.auth
        if not mock:
            python = ROOT / '.venv/bin/python'
            if not python.is_file():
                raise LaunchError('缺少 Python 依赖。请按开发指南创建本工作树的 .venv 并安装锁定依赖。')
            port = args.backend_port if dev or dashboard else args.port
            command = [str(python), 'server.py', '--port', str(port)]
            settings = backend_env(ROOT, state, env, auth, dashboard_mode)
            if simulation:
                # Keep simulated samples, mission data and receipts out of
                # both regular development and device exercise databases.
                scratch = Path(stack.enter_context(TemporaryDirectory(dir=state, prefix='telemetry-')))
                children.append(start(stack, [str(python), '-m', 'scripts.telemetry_fixture', '--source',
                                              args.telemetry_provider, '--port', str(simulation)], env))
                settings.update(ROADWATCH_TELEMETRY_ENABLED='true', ROADWATCH_TELEMETRY_ORIGIN='synthetic',
                                ROADWATCH_TELEMETRY_PURPOSE='exercise',
                                ROADWATCH_EVIDENCE_DATA_DIR=str(scratch / 'evidence'),
                                ROADWATCH_STORAGE_SWARM_DIR=str(scratch / 'swarm'),
                                ROADWATCH_RAG_DB_PATH=str(scratch / 'knowledge.sqlite3'),
                                ROADWATCH_TELEMETRY_SOURCE_ID='loopback-fixture',
                                ROADWATCH_TELEMETRY_LOCAL_PORT=str(simulation),
                                ROADWATCH_TELEMETRY_PROVIDER=args.telemetry_provider)
            if fusion:
                from fusion01.bridge import simulator
                settings.update(stack.enter_context(simulator(fusion)))
                print('TRON1-SIM · 只读模拟源。请在页面分别核对画面与传感状态。', flush=True)
            if args.simulate_devices:
                command.append('--simulate-devices')
                if not simulation:
                    settings['ROADWATCH_EVIDENCE_DATA_DIR'] = str(local_path(state, 'device-exercise'))
            children.append(start(stack, command, settings))
            built = (ROOT / 'frontend/dist/swarm.html').is_file()
            pages = wait_http(children, port, auth, swarm=built and not dev, dashboard_mode=dashboard_mode)
            env['ROADWATCH_SERVER_URL'] = f'http://{HOST}:{port}'
        if dashboard:
            if not shutil.which('node', path=env['PATH']):
                raise LaunchError('缺少 Node.js，请按开发指南准备环境。')
            children.append(start(stack, ['node', 'fusion01/proxy.mjs', '--port', str(args.port),
                                          '--backend', env['ROADWATCH_SERVER_URL']], env))
            pages = wait_http(children, args.port, auth, swarm=built)
        if mock or dev:
            script = 'dev:mock' if mock else 'dev'
            command = ['npm', '--prefix', 'frontend', 'run', script, '--',
                       '--host', HOST, '--port', str(args.port), '--strictPort']
            children.append(start(stack, command, env))
            pages = wait_http(children, args.port, auth, mock=mock, swarm=True)

        entry = f'http://{HOST}:{args.port}'
        alive(children)
        if simulation:
            print(f'合成传感服务 · {args.telemetry_provider} · 临时数据库，退出后清理。请在传感复核页核对读数和链路。')
        if dashboard:
            print(f'巡联智枢 AI · 同源操作席 {entry}/auth/login?next=missions')
            print(f'Python 外置看板后端 · 127.0.0.1:{port} · session')
            if managed:
                print(f'TRON1 模拟器 http://{HOST}:{fusion}/ · 已读取模拟快照与 RGB1，请登录核对相机。')
            else:
                print('未接入相机，可登记文字观察。需要模拟器时请加 --with-sim。')
        elif dashboard_mode == 'external':
            print(f'Python 后端 · HTTP 可达 · 认证 {auth} · 外置看板')
            print('后端端口不托管看板首页。')
            if auth == 'session':
                print('浏览器入口使用独立前端地址，请从该同源入口访问 /auth/login?next=missions。')
            else:
                print('local_trusted 仅限本机直连，前端代理请改用 --auth session。')
            if built:
                print('工作台已验证 /swarm.html?mode=replay')
        else:
            if not mock:
                print(f'RoadWatch Demo: http://{HOST}:{port}/')
            source = 'Node Mock · 模拟身份' if mock else 'Vite 前端代理至同工作树 Python' if dev else 'Python 直连'
            print(f'{source} · HTTP 可达 · 认证 {auth}')
            print('页面', ' '.join(entry + path for path in pages))
        label = '后端 API' if dashboard_mode == 'external' else '公开 API'
        print(f'{label} {entry}/api/health 和 {entry}/api/runtime/capabilities')
        if auth == 'session':
            login = '请在同源 /auth/login 登录，' if dashboard_mode == 'bundled' else ''
            print(f'{login}开发密码请读取 {(state / "session").relative_to(ROOT)} 第二行。')
        if (args.command == 'backend' or dashboard) and not built:
            print('未检测到前端构建。需要 React 工作台时先运行 npm --prefix frontend run build。')
        devices = '模拟设备' if mock or args.simulate_devices else '设备模拟关闭'
        live = '模拟 Live，接单条件请由操作席核对 /api/ready' if mock else 'Live 关闭，使用回放'
        print(f'{devices} · {live} · 未探测外部模型与实机。按 Ctrl+C 停止本次服务。', flush=True)
        while True:
            alive(children)
            if sim_process is not None and sim_process.poll() is not None:
                print('模拟器已退出。操作席和任务服务保持运行，可在原端口恢复模拟器。', flush=True)
                sim_process = None
            time.sleep(0.2)


def terminate(signum, _frame):
    raise SystemExit(128 + signum)


def main(*, state=None):
    parser = Arguments(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    for command in ('mock', 'dev', 'backend', 'browser', 'fusion01'):
        scope = commands.add_parser(command)
        scope.add_argument('--port', type=port_number, required=True)
        if command in ('dev', 'backend', 'fusion01'):
            scope.add_argument('--simulate-devices', action='store_true')
        if command in ('dev', 'fusion01'):
            scope.add_argument('--backend-port', type=port_number, required=True)
        if command == 'fusion01':
            scope.set_defaults(auth='session', dashboard_mode='external', telemetry_provider='tunnel')
            scope.add_argument('--with-sim', action='store_true', help='同时启动本机 TRON1 V2.1 演练模拟器')
            scope.add_argument('--sim-port', type=port_number, default=18796)
            scope.add_argument('--live-port', type=port_number, default=18797)
        if command == 'backend':
            scope.add_argument('--fusion-sim', type=port_number, metavar='PORT',
                               help='只读接入回环 TRON1 V2.1 模拟器，使用演练相机和合成传感')
            scope.add_argument('--simulate-telemetry', type=port_number, metavar='PORT',
                               help='启动仅回环的合成快照并启用采集')
            scope.add_argument('--telemetry-provider', choices=('tunnel', 'go2'), default='tunnel')
            scope.add_argument('--auth', choices=('session', 'local_trusted'), default='session')
            scope.add_argument('--dashboard-mode', choices=('bundled', 'external'), default='bundled',
                               help='是否由 Python 托管旧看板（默认 bundled，独立前端选 external）')
        if command == 'browser':
            scope.add_argument('--executable', default='chromium')
    args = parser.parse_args()
    signal.signal(signal.SIGTERM, terminate)
    try:
        check_checkout(ROOT)
        return run(args, state or local_path(ROOT, 'data', 'development'))
    except LaunchError as error:
        print(error, file=sys.stderr)
        return 2
    except (OSError, ValueError):
        print('启动失败。请检查工作树隔离、文件权限、开发凭据格式与依赖。', file=sys.stderr)
        return 2
    except KeyboardInterrupt:
        print('已取消，已停止本次启动的进程。', flush=True)
        return 130


if __name__ == '__main__':
    raise SystemExit(main())
