"""Listener-local Live intake readiness, independent of business authorization."""
import sqlite3
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from importlib import import_module
from urllib.parse import urlsplit

from roadwatch_config.provider import allowed
from .probes import Storage

ERRORS = {
    'LIVE_DISABLED': 'Live Swarm 未启用',
    'DEPENDENCY_MISSING': 'Live Swarm 运行依赖尚未安装',
    'MODEL_CONFIG_INVALID': '模型服务未配置',
    'KNOWLEDGE_UNINITIALIZED': '维护知识库尚未初始化',
    'OK': '',
}

# Iteration order defines fault priority for both endpoints.
GUIDANCE = {
    'LIVE_DISABLED': '使用 Replay，按需启用 Live。',
    'DEPENDENCY_MISSING': '恢复锁定的运行依赖并重启。',
    'MODEL_CONFIG_INVALID': '核对推理服务及研判、总结模型配置。',
    'RUNTIME_CLOSED': '检查运行时关闭原因并受控重启。',
    'KNOWLEDGE_UNINITIALIZED': '按知识库维护流程初始化或升级结构。',
    'MODEL_POLICY_DENIED': '请由部署管理员核对推理端点的信任绑定及证据传输授权。',
    'STORAGE_UNAVAILABLE': '检查本地存储权限与完整性，从备份恢复缺失文件。',
    'CHECK_TIMEOUT': '检查数据库锁竞争并稍后重查。',
    'RUNTIME_NOT_CREATED': '排除启动故障后重启服务。',
}


def startup(s):
    if not s['swarm.enabled']:
        return 'LIVE_DISABLED'
    try:
        from agent_runtime.provider import Multimodal, ModelError
        import_module('agent_runtime.runtime')
    except ImportError:
        return 'DEPENDENCY_MISSING'
    try:
        if urlsplit(s['model.base_url']).hostname == 'api.openai.com' and not s['model.api_key']:
            return 'MODEL_CONFIG_INVALID'
        for agent in ('analysis', 'summarize'):
            Multimodal(agent, None, settings=s)
    except (ModelError, ValueError):
        return 'MODEL_CONFIG_INVALID'
    from roadwatch_rag.governance import inventory
    try:
        if inventory(s['rag.db_path'])['version'] != 2:
            return 'KNOWLEDGE_UNINITIALIZED'
    except (sqlite3.Error, OSError, ValueError):
        return 'KNOWLEDGE_UNINITIALIZED'
    return 'OK'


def live_problem(settings):
    return ERRORS[startup(settings)]


def component(code):
    if code in ('RUNTIME_ACTIVE', 'LOCAL_READ_OK', 'SCHEMA_READABLE', 'FRAME_FRESH', 'MOCK_FRAME_FRESH'):
        state = 'ok'
    elif code in ('LIVE_DISABLED', 'ROBOT_DISABLED'):
        state = 'disabled'
    elif code in ('NO_REVISIONS', 'ROBOT_NOT_READY', 'MOCK_NOT_READY'):
        state = 'degraded'
    elif code in GUIDANCE and code != 'CHECK_TIMEOUT':
        state = 'unavailable'
    else:
        state = 'unknown'
    return dict(state=state, reason_code=code)


def readiness(code):
    return dict(scope='live_intake', ready=code == 'OK', reason_code=code)


class Readiness:
    def __init__(self, server, initial):
        self.server = server
        self.initial = initial
        self.storage = Storage(server)
        self.pool = ThreadPoolExecutor(1, thread_name_prefix='readiness')
        self.lock = threading.Lock()
        self.pending = None

    def close(self):
        self.pool.shutdown()

    def read(self):
        deadline = time.monotonic() + .060
        timeout = ('CHECK_TIMEOUT', 'CHECK_TIMEOUT')
        if not self.lock.acquire(timeout=.005):
            return timeout
        try:
            if self.pending is None or self.pending.done():
                self.deadline = deadline
                self.pending = self.pool.submit(self.storage.check, deadline)
            future, limit = self.pending, self.deadline
        finally:
            self.lock.release()
        try:
            result = future.result(timeout=max(0, limit - time.monotonic()))
            return result if time.monotonic() <= limit else timeout
        except TimeoutError:
            return timeout

    def snapshot(self):
        app = self.server
        if self.initial in ('LIVE_DISABLED', 'DEPENDENCY_MISSING'):
            runtime, model = self.initial, 'NOT_CHECKED'
        else:
            runtime = 'RUNTIME_NOT_CREATED'
            if self.initial == 'MODEL_CONFIG_INVALID':
                model = self.initial
            elif app.swarm and app.swarm.models:
                model = 'MOCK_MODEL'
            else:
                model = 'NO_RECENT_RESULT' if allowed(app.settings, 'model') else 'MODEL_POLICY_DENIED'
        storage, knowledge = self.read()
        if app.swarm:
            runtime = 'RUNTIME_CLOSED' if app.swarm.closed else 'RUNTIME_ACTIVE'
        configured = None if model == 'NOT_CHECKED' else model != 'MODEL_CONFIG_INVALID'
        components = dict(runtime=component(runtime), storage=component(storage),
                          model=dict(state='unknown', configured=configured, reason_code=model),
                          knowledge=component(knowledge), robot=component(app.robot.cached_frame_state()))
        faults = [code for code in GUIDANCE if code in (runtime, model, storage, knowledge)]
        return dict(as_of=datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z'),
                    readiness=readiness(faults[0] if faults else 'OK'), components=components,
                    next_steps=[GUIDANCE[code] for code in faults])

    def response(self, brief):
        try:
            report = self.snapshot()
        except Exception:
            if brief:
                return 503, readiness('CHECK_FAILED')
            return 503, dict(error='运行状态暂不可用', code='CHECK_FAILED')
        if brief:
            result = report['readiness']
            return (200 if result['ready'] else 503), result
        return 200, report
