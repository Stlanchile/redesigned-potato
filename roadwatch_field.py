"""Read-only field checks. Output contains selected measurements, never response bodies."""
import http.client
import ipaddress
import json
import os
import platform
import shutil
import socket
import subprocess
import time
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request, build_opener, getproxies, proxy_bypass

from roadwatch_config.provider import NoRedirect
from robot_gateway import RobotConfig, RobotGateway, read_status, utc_now

PUBLIC_HOST = 'github.com'


def result(status, reason=None, **fields):
    return dict(status=status, **({'reason': reason} if reason else {}), **fields)


def failure(exc):
    if isinstance(exc, HTTPError):
        return http_result(exc.code)
    if isinstance(exc, URLError):
        exc = exc.reason
    if isinstance(exc, socket.gaierror):
        return result('failed', 'dns_failure')
    if isinstance(exc, TimeoutError):
        return result('failed', 'timeout')
    if isinstance(exc, (http.client.HTTPException, ValueError, RecursionError, OverflowError)):
        return result('failed', 'http_protocol_failure')
    return result('failed', 'tcp_connection_failure')


def http_result(code):
    if 200 <= code < 300:
        return result('passed', http_status=code)
    reason = {401: 'authentication_failure', 403: 'access_denied', 407: 'proxy_interference',
              503: 'service_unavailable'}.get(code, 'http_protocol_failure')
    return result('failed', reason, http_status=code)


def internet():
    try:
        with build_opener(NoRedirect()).open(Request('https://' + PUBLIC_HOST, method='HEAD'), timeout=4) as r:
            return http_result(r.status)
    except (URLError, OSError, ValueError, http.client.HTTPException) as exc:
        return failure(exc)


def robot(config):
    if not config.enabled:
        return result('not_configured', 'robot_disabled')
    endpoint = urlsplit(config.base_url)
    gateway = RobotGateway(config)
    checks = {'tcp': result('not_tested'), 'http': result('not_tested'), 'camera': result('not_tested')}
    try:
        with socket.create_connection((endpoint.hostname, endpoint.port or 80), config.connect_timeout):
            checks['tcp'] = result('passed')
    except OSError as exc:
        checks['tcp'] = failure(exc)
        return result('failed', checks=checks)
    try:
        with gateway._request('/api/status', 'application/json') as r:
            checks['http'] = http_result(r.status)
            if r.status != 200:
                return result('failed', checks=checks)
            data = read_status(r, config.read_timeout)
            fresh = data['fresh'] and data['age_s'] is not None and data['age_s'] <= config.max_frame_age
            checks['camera'] = result('passed' if fresh else 'degraded', **{
                key: data[key] for key in ('fresh', 'age_s', 'fps', 'frame_bytes', 'topic', 'ros_version')})
        return result(checks['camera']['status'], checks=checks, source=config.source,
                      stream=result('not_tested'), capture=result('not_tested'))
    except (ValueError, OverflowError, RecursionError, OSError, http.client.HTTPException) as exc:
        checks['http'] = failure(exc)
        return result('failed', checks=checks)


def command(*args):
    try:
        return subprocess.check_output(args, timeout=6, text=True, stderr=subprocess.DEVNULL).strip()
    except (OSError, subprocess.SubprocessError):
        return None


def ip_rows(*args, fields):
    raw = command('ip', '-j', *args)
    if raw is None:
        return result('unsupported')
    try:
        return result('passed', rows=[{key: row[key] for key in fields if key in row} for row in json.loads(raw)])
    except (ValueError, TypeError):
        return result('degraded', 'unreadable_route_information')


def destination(host):
    try:
        addresses = socket.getaddrinfo(host, None, type=socket.SOCK_STREAM)
        address = addresses[0][4][0]
        route = ip_rows('route', 'get', address, fields=('dev', 'gateway', 'dst', 'metric'))
        return dict(dns=result('passed'), route=route, loopback=ipaddress.ip_address(address).is_loopback)
    except OSError as exc:
        return dict(dns=failure(exc), route=result('not_tested'))


def network(config):
    wsl = 'microsoft' in platform.release().lower()
    mode = command('wslinfo', '--networking-mode') if wsl else None
    endpoint = urlsplit(config.base_url)
    public = destination(PUBLIC_HOST)
    target = destination(endpoint.hostname) if config.enabled else {'route': result('not_configured')}
    prox = getproxies()
    adapters = ip_rows('address', 'show', fields=('ifname', 'operstate', 'addr_info'))
    if adapters['status'] == 'passed':
        for row in adapters['rows']:
            row['families'] = sorted({a['family'] for a in row.pop('addr_info', [])})
    split = result('not_tested', 'verify_windows_route_selection')
    if mode == 'mirrored' and not target.get('loopback'):
        a, b = (entry['route'].get('rows') for entry in (target, public))
        if a and b and a[0].get('dev') and b[0].get('dev'):
            split = (result('degraded', 'routing_conflict') if a[0]['dev'] == b[0]['dev']
                     else result('passed'))
    https = internet()
    status = ('failed' if https['status'] != 'passed' else
              'passed' if split['status'] == 'passed' and public['dns']['status'] == 'passed' else 'degraded')
    return result(status, os=platform.system(), wsl=wsl, networking_mode=mode or 'unknown',
                  windows_helper=result('not_tested' if shutil.which('powershell.exe') else 'unsupported'),
                  interfaces=adapters, defaults={family: ip_rows(flag, 'route', 'show', 'default',
                  fields=('dev','gateway','metric')) for family,flag in (('ipv4','-4'),('ipv6','-6'))},
                  robot=target, public=public, https=https, route_separation=split,
                  proxy=dict(configured=any(k in prox for k in ('http','https','all')),
                             bypass_list_present=bool(prox.get('no')),
                             endpoint_bypassed_by_environment=proxy_bypass(endpoint.hostname),
                             robot_transport='direct_no_redirect'),
                  local_forward=result('not_tested' if target.get('loopback') else 'not_configured'))


def sample_gateway(settings):
    # Sample the existing process through its same-host HTTP API. Never open another upstream stream.
    port = settings['server.port']
    robot_id = RobotConfig.from_env(settings).robot_id
    conn = http.client.HTTPConnection('127.0.0.1', port, timeout=4)
    try:
        conn.request('GET', '/api/robots/' + robot_id + '/status')
        with conn.getresponse() as response:
            if response.status != 200:
                return http_result(response.status)
            data = json.loads(response.read(65537))
            if not isinstance(data, dict) or data.get('id') != robot_id:
                return result('failed', 'unexpected_gateway')
            return result('passed' if data.get('state') == 'live' else 'degraded', **{
                k: data.get(k) for k in ('state','http_reachable','camera_fresh','age_s','fps','frames',
                                         'reconnects','rejected','frame_bytes','stream_state','source')})
    except (ValueError, OSError, http.client.HTTPException) as exc:
        return failure(exc)
    finally:
        conn.close()


def resources(pid):
    if not pid:
        return result('not_tested')
    try:
        root = Path('/proc') / str(pid)
        usage = (root / 'stat').read_text().rsplit(')', 1)[1].split()
        rss = int((root / 'statm').read_text().split()[1]) * os.sysconf('SC_PAGE_SIZE')
        return result('passed', cpu_seconds=(int(usage[11]) + int(usage[12])) / os.sysconf('SC_CLK_TCK'),
                      rss_bytes=rss)
    except (OSError, ValueError, IndexError):
        return result('unsupported')


def stability(settings, duration, interval, pid):
    start = time.monotonic()
    healthy = True
    while True:
        gateway = sample_gateway(settings)
        https = internet()
        healthy &= gateway['status'] == https['status'] == 'passed'
        print(json.dumps(dict(at=utc_now(), elapsed_s=round(time.monotonic()-start, 2),
                              gateway=gateway, https=https, gateway_process=resources(pid),
                              browser=result('not_tested'), swarm_session=result('not_tested'))), flush=True)
        remaining = duration - (time.monotonic() - start)
        if remaining <= 0:
            return int(not healthy)
        time.sleep(min(interval, remaining))
