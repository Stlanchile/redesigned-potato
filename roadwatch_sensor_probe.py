"""Two status reads through a previously authorized local forward. Python 3.10+, stdlib."""
import argparse
from datetime import datetime, timezone
import json
import math
import time

from roadwatch_telemetry.client import Client, Failed, ROUTES
from roadwatch_telemetry.snapshot import current, normalize

WINDOWS = {'telemetry.gas_ttl': 15, 'telemetry.thermal_ttl': 5, 'telemetry.rgb_ttl': 2}


def read(client):
    payload = client.fetch()
    received = datetime.now(timezone.utc)
    snap = normalize(payload, received, WINDOWS)
    return {k: current(v, received) for k, v in snap['channels'].items()}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', choices=ROUTES, required=True)
    parser.add_argument('--port', type=int, required=True)
    parser.add_argument('--interval', type=float, default=6.5, help='两次读取间隔秒数，默认 6.5')
    args = parser.parse_args(argv)
    if not 1 <= args.port <= 65535 or not math.isfinite(args.interval) or not 0 < args.interval <= 3600:
        parser.error('端口应在 1–65535 之间，两次读取间隔应大于零且不超过 3600 秒')
    client = Client({'telemetry.local_port': args.port, 'telemetry.provider': args.source,
                     'telemetry.timeout_seconds': 3})
    try:
        first = read(client)
        time.sleep(args.interval)
        last = read(client)
    except Failed as exc:
        print(json.dumps(dict(result='transport_or_contract_error', reason=str(exc))))
        return 1
    finally:
        client.stop()
    report = {}
    for key, row in last.items():
        prior = first[key]
        ok = bool(prior['available'] and row['available'] and prior['sampled_at'] < row['sampled_at'])
        report[key] = dict(progressed=ok, first=prior['sampled_at'], last=row['sampled_at'],
                           quality=row['quality'], freshness=row['freshness'], unit=row['unit'])
    good = all(item['progressed'] for item in report.values())
    print(json.dumps(dict(result='advanced' if good else 'check_data_or_clock', channels=report),
                     ensure_ascii=False, indent=2))
    return 0 if good else 2


if __name__ == '__main__':
    raise SystemExit(main())
