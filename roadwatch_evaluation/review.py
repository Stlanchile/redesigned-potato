"""Export a blind human review sheet and aggregate independently scored observations."""

import argparse
import csv
import json
import statistics
from pathlib import Path

from .common import dataset, dataset_hash
from .report import atomic

QUESTIONS = (
    'observation_correct',
    'inference_supported',
    'uncertainty_appropriate',
    'gap_identified',
    'verification_appropriate',
    'unsupported_claim',
    'unsupported_spatial_claim',
    'unsupported_sensor_causality',
    'evidence_request_appropriate',
    'knowledge_citation_correct',
    'review_appropriate',
)


def review_rows(run):
    data = dataset('visual')
    if 'visual' in run['dataset_hashes'] and run['dataset_hashes']['visual'] != dataset_hash(data):
        raise ValueError('Review requires the same visual dataset as the run')
    if 'sensors' in run['dataset_hashes'] and run['dataset_hashes']['sensors'] != dataset_hash(dataset('sensors')):
        raise ValueError('Review requires the same sensor dataset as the run')
    cases = {case['case_id']: case for case in data['cases']}
    result = []
    for idx, profile in enumerate(run['profiles']):
        for row in profile['results']:
            if row['suite'] not in ('visual', 'sensors') or not row.get('decisions'):
                continue
            case = cases[row['case_id']] if row['suite'] == 'visual' else dict(
                image='roadwatch_evaluation/fixtures/tile.jpg', description='模拟巡检',
                signals=row['signals'], expectations=dict(review_focus='传感证据、因果断言与未解决的核查'))
            result.append(
                dict(
                    item=f'{idx}/{run["run_id"]}/{row["trial"]}/{row["case_id"]}',
                    image=case['image'],
                    focus=case['expectations']['review_focus'],
                    observation=case['description'],
                    signals=json.dumps(case['signals'], ensure_ascii=False),
                    knowledge=json.dumps(row.get('retrieved_documents', []), ensure_ascii=False),
                    decisions=(json.dumps(row['candidate'], ensure_ascii=False) if row.get('candidate')
                               else ' '.join(row['decisions'])),
                    accepted_output=json.dumps(row.get('business_outputs', []), ensure_ascii=False),
                    **dict.fromkeys(QUESTIONS, ''),
                )
            )
    return result


def score(rows, expected):
    keys = {r['item'] for r in expected}
    observed = set()
    groups = {}
    for row in rows:
        key = row['item']
        if key not in keys or key in observed:
            raise ValueError('Duplicate or unknown review item')
        observed.add(key)
        group = groups.setdefault(int(key.split('/')[0]), {k: [] for k in QUESTIONS})
        for k in QUESTIONS:
            # Historical sheets predate the separate spatial and sensor ratings.
            if k in ('unsupported_spatial_claim', 'unsupported_sensor_causality') and k not in row:
                continue
            if row[k] not in ('', '0', '1'):
                raise ValueError('Use 1, 0, or blank for each rating')
            if row[k]:
                group[k].append(int(row[k]))
    return {
        i: {
            k: {'n': len(values), 'rate': statistics.mean(values) if values else None}
            for k, values in fields.items()
        }
        for i, fields in groups.items()
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('run', type=Path)
    parser.add_argument('--scores', type=Path)
    args = parser.parse_args()
    run = json.loads((args.run / 'run-manifest.json').read_text())
    rows = review_rows(run)
    if args.scores:
        with args.scores.open(newline='') as f:
            groups = score(csv.DictReader(f), rows)
        report = {run['profiles'][i]['model']: v for i, v in groups.items()}
        atomic(args.run / 'semantic-review.json', json.dumps(report, indent=2) + '\n')
    else:
        with (args.run / 'review.csv').open('x', newline='') as f:
            writer = csv.DictWriter(
                f,
                fieldnames=[
                    'item',
                    'image',
                    'focus',
                    'observation',
                    'signals',
                    'knowledge',
                    'decisions',
                    'accepted_output',
                    *QUESTIONS,
                ],
            )
            writer.writeheader()
            writer.writerows(rows)


if __name__ == '__main__':
    main()
