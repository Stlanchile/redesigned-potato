"""Export a validated revision, digest and fixed-format summary to the hosted runner."""
import json
import os
from pathlib import Path
import re
import sys

from .check import GROUPS, validate


def publish(group, path):
    report = json.loads(path.read_text())
    validate(report, GROUPS[group], os.environ['GITHUB_SHA'], False)
    revision = report['revision']
    if not re.fullmatch('[a-f0-9]{64}', revision):
        raise ValueError('Invalid revision')
    with open(os.environ['GITHUB_OUTPUT'], 'a') as output:
        print(f'revision={revision}', file=output)
        if group != 'backend':
            print(f"digest={report['build_digest']}", file=output)
    with open(os.environ['GITHUB_STEP_SUMMARY'], 'a') as summary:
        print(f"Verified `{revision}`", file=summary)
        for row in report['checks']:
            print(f"- `{row['command']}` passed in {row['seconds']:.2f}s", file=summary)
            proof = row['completion']
            if 'sdk' in proof:
                sdk = proof['sdk']
                print(f"  - SDK {sdk['tests']['passed']} tests, {sdk['size']['gzip']} bytes gzip, "
                      f"{len(sdk['browser'])} sandbox sessions, SHA-256 `{sdk['sha256']}`", file=summary)
                delivery = proof['qol']['delivery']
                print(f"  - QoL {len(proof['qol']['completed'])} checks, build `{delivery['build']}`, "
                      f"first protected team read {delivery['firstTeamMs']} ms, "
                      f"archive SHA-256 `{delivery['sha256']}`", file=summary)
            for key in ('python', 'node', 'mock', 'proxy', 'cases', 'citations', 'invalid', 'recovery', 'browser'):
                if key in proof:
                    count = proof[key]
                    if key in ('python', 'node'):
                        count = count['executed' if key == 'python' else 'passed']
                    elif key in ('recovery', 'browser'):
                        count = len(count)
                    if type(count) is int:
                        print(f"  - {key} {count}", file=summary)
        if group != 'backend':
            digest = report['build_digest']
            print(f"\nBuild SHA-256 `{digest}`", file=summary)


if __name__ == '__main__':
    publish(sys.argv[1], Path(sys.argv[2]))
