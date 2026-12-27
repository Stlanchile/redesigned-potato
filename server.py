#!/usr/bin/env python3
"""RoadWatch inspection dashboard and Live Swarm HTTP server."""
import argparse
import logging
import signal

from roadwatch_app.assembly import RoadWatchServer
from roadwatch_config import load
from robot_gateway import RobotConfig


def stop_on_sigterm(_signum, _frame):
    raise KeyboardInterrupt


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--host', default=None)
    parser.add_argument('--port', type=int, default=None)
    parser.add_argument('--simulate-devices', action='store_true')
    parser.add_argument('--backend-next', action='store_true')
    parser.add_argument('--allow-shared-closure', action='store_true')
    args = parser.parse_args()
    candidate = vars(args).pop('backend_next')
    closure = vars(args).pop('allow_shared_closure')
    simulate = vars(args).pop('simulate_devices')
    try:
        settings = load(overrides={'server.' + k: v for k,v in vars(args).items() if v is not None})
        args.host, args.port = settings['server.host'], settings['server.port']
        robot_config = RobotConfig.from_env(settings)
    except ValueError as exc:
        parser.error(str(exc))
    logging.basicConfig(level=settings["logging.level"], format='%(asctime)s %(levelname)s %(message)s')
    if settings["security.mode"] == "token" and args.host not in ('127.0.0.1', 'localhost'):
        print('WARNING: demo server has no authentication or TLS. Use an isolated trusted LAN only.')
    if settings.conflicts:
        logging.info('Configuration overrides: %s', ', '.join(settings.conflicts))
    server = RoadWatchServer((args.host, args.port), robot_config, settings=settings, simulate_devices=simulate,
                             backend_next=candidate, allow_shared_closure=closure)
    logging.info('profile=%s auth=%s live=%s', settings.profile, settings['security.mode'], server.live_error or 'enabled')
    signal.signal(signal.SIGTERM, stop_on_sigterm)
    if settings['server.dashboard_mode'] == 'external':
        print(f'RoadWatch API: http://{args.host}:{server.server_port}/api/health', flush=True)
    else:
        print(f'RoadWatch Demo: http://{args.host}:{server.server_port}/', flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
