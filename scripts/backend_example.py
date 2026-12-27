"""Run a text-only exercise over loopback using two session cookies.

Creates one plan, a mission with a road observation and a reviewed road check.
Ends the mission with six explicitly missing checks. Never dispatches commands.
"""

import argparse
import json
from contextlib import closing
from datetime import datetime, timezone
from http.client import HTTPConnection
from pathlib import Path
from urllib.parse import urlencode
from uuid import uuid4

HOST = '127.0.0.1'
BASE = '/api/backend-next/'


def now():
    return datetime.now(timezone.utc).isoformat(timespec='milliseconds')


def new_action():
    return uuid4().hex


class Operator:
    def __init__(self, port, password):
        self.port = port
        self.headers = {'Origin': f'http://{HOST}:{port}'}
        with closing(HTTPConnection(HOST, port, timeout=10)) as client:
            client.request(
                'POST',
                '/auth/login',
                urlencode({'password': password}),
                self.headers | {'Content-Type': 'application/x-www-form-urlencoded'},
            )
            response = client.getresponse()
            if response.status != 303 or not response.getheader('Set-Cookie'):
                raise RuntimeError('登录失败，请核对本工作树的端口及会话配置')
            self.headers['Cookie'] = response.getheader('Set-Cookie').split(';', 1)[0]

    def call(self, path, body=None, expected=200):
        headers = self.headers | {'Content-Type': 'application/json'}
        with closing(HTTPConnection(HOST, self.port, timeout=10)) as client:
            if body is None:
                client.request('GET', path, headers=headers)
            else:
                client.request('POST', path, json.dumps(body).encode('utf-8'), headers)
            reply = client.getresponse()
            if reply.status != expected:
                raise RuntimeError(
                    reply.status,
                    reply.getheader('X-RoadWatch-Error-Code'),
                    reply.getheader('X-RoadWatch-Recovery'),
                    reply.getheader('X-Request-ID'),
                    (body or {}).get('action_id'),
                )
            return json.load(reply)


def run(port, password):
    a, b = Operator(port, password), Operator(port, password)
    caps = b.call(BASE + 'capabilities')
    if (
        a.headers['Cookie'] == b.headers['Cookie']
        or caps['mode'] != 'exercise'
        or caps['live']
        or caps['real_control']
    ):
        raise RuntimeError('请使用本机独立会话演练')
    create = dict(
        action='create',
        action_id=new_action(),
        expected_version=0,
        title='文字巡检示例',
        template='exercise-five-v1',
        terminal_id='TRON1-SIM',
        frequency='once',
        start=now(),
    )
    plan = a.call(BASE + 'plans', create)
    if b.call(BASE + 'receipts?action_id=' + create['action_id']) != plan:
        raise RuntimeError('请核对计划回执')
    scheduled = b.call(
        BASE + 'schedule', dict(action_id=new_action(), expected_version=plan['version'], id=plan['id'])
    )
    mid = scheduled['instances'][0]['mission_id']
    path = '/api/missions/' + mid
    opened = a.call(
        path + '/actions',
        dict(action_id=new_action(), expected_revision=b.call(path)['revision'], action='activate'),
    )
    observed = b.call(
        path + '/observations',
        dict(
            action_id=new_action(),
            expected_revision=opened['revision'],
            observed_at=now(),
            target_id='EX-ROAD',
            result='normal',
            note='演练入口绕行通过',
            evidence_ids=[],
        ),
        201,
    )
    a.call(
        BASE + 'checks',
        dict(
            action_id=new_action(),
            expected_version=0,
            mission_id=mid,
            code='road',
            observation_id=observed['observation_id'],
            conclusion='通行已复核',
            facts=dict(obstacle='入口测试锥桶', response='detour', result='已绕行通过'),
        ),
    )
    closed = b.call(
        path + '/actions',
        dict(
            action='close',
            action_id=new_action(),
            expected_revision=observed['revision'],
            reason='文字示例，仅核对道路，其他六项转复检',
        ),
    )
    checks = a.call(BASE + 'checks?mission_id=' + mid)
    report = a.call(path + '/report')
    if checks['completed'] != 1 or len(checks['follow_ups']) != 6 or report['sha256'] != closed['report_sha256']:
        raise RuntimeError('请核对复检清单及原归档摘要')
    return dict(
        plan_id=plan['id'],
        mission_id=mid,
        report_sha256=report['sha256'],
        missing=checks['missing'],
        revision=b.call(path)['revision'],
        follow_ups=checks['follow_ups'],
    )


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=8897)
    args = parser.parse_args()
    if not 1 <= args.port <= 65535:
        parser.error('无效端口')
    session = Path(__file__).resolve().parents[1] / 'data/development/session'
    if session.resolve() != session or not session.is_file() or session.stat().st_mode & 0o077:
        parser.error('请先在同一工作树启动隔离服务，并检查本机凭据文件权限')
    print(json.dumps(run(args.port, session.read_text().splitlines()[1]), ensure_ascii=False, indent=2))
