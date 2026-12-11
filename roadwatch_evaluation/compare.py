"""Compare completed evaluations from separately configured endpoints without API requests."""

import argparse
import csv
import json
import sys
from pathlib import Path

from .report import summary


def comparison(runs):
    baseline = None
    models = []
    for run in runs:
        if run['status'] != 'finished':
            raise ValueError('Comparison requires finished runs')
        for profile in run['profiles']:
            rows = profile['results']
            signature = (
                run['mode'],
                run['dataset_hashes'],
                run['corpus_version'],
                run['corpus_hash'],
                [(r['suite'], r['case_id'], r['trial']) for r in rows],
            )
            if baseline is not None and baseline != signature:
                raise ValueError('Evaluation mode, datasets, cases and trials must match')
            baseline = signature
            models.append(
                dict(
                    model=profile['model'],
                    profile=profile['deployment_profile'],
                    model_endpoint=profile.get('endpoint_hash'),
                    embedding=profile['embedding_model'],
                    revision=run['revision'],
                    **summary(rows),
                )
            )
    return models


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('runs', type=Path, nargs='+')
    args = parser.parse_args()
    try:
        rows = comparison(json.loads((p / 'run-manifest.json').read_text()) for p in args.runs)
    except ValueError as exc:
        parser.error(str(exc))
    writer = csv.DictWriter(sys.stdout, fieldnames=list(rows[0]))
    writer.writeheader()
    writer.writerows(rows)


if __name__ == '__main__':
    main()
