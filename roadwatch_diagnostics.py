"""Opt-in probes with fixed synthetic inputs and a disposable knowledge index."""

import argparse
import json
import math
import sqlite3
from contextlib import closing
import tempfile
import time
from dataclasses import replace
from pathlib import Path

from agent_runtime.provider import ModelError, Multimodal
from incident_agents.contracts import Image, choices, object_schema
from roadwatch_config import load
from roadwatch_evaluation.common import (
    Budget,
    MeteredEmbedder,
    dataset,
    fixture,
    synthetic_settings,
)
from roadwatch_rag import ApiEmbedder, RagError, RagStore
from roadwatch_rag.embeddings import OPENAI_URL, unit_vectors


def model_probe(settings, budget):
    checks = dict.fromkeys(
        (
            'connectivity',
            'authentication',
            'model_availability',
            'text_generation',
            'structured_output',
            'image_input',
            'multimodal_structured_output',
        ),
        'not_tested',
    )
    attempts = []
    result = {
        'provider': settings['model.provider'],
        'model': settings['model.analysis_model'],
        'checks': checks,
        'attempts': attempts,
    }

    def audit(event, data):
        if event == 'started':
            budget.charge()
        else:
            attempts.append(dict(status=event, **data))

    try:
        model = Multimodal('analysis', audit, settings=settings)
    except (ModelError, ValueError):
        checks['configuration'] = 'not_configured'
        return result
    checks['configuration'] = 'passed'
    if not settings['evaluation.allow_synthetic_requests']:
        result['reason'] = 'data_policy_denied'
        return result
    model = Multimodal('analysis', audit, settings=synthetic_settings(settings))
    case = next(c for c in dataset('visual')['cases'] if c['image'].endswith('/tile.jpg'))
    for visual in (False, True):
        label = 'multimodal_structured_output' if visual else 'structured_output'
        try:
            options = ('yellow', 'blue', 'red') if visual else ('ok',)
            value = model(
                'Return JSON. ' + ('Identify the tile color.' if visual else 'Acknowledge.'),
                {},
                object_schema(answer=choices(*options)),
                {'tile': Image('image/jpeg', fixture(case))} if visual else {},
            )
            checks[label] = 'passed'
            checks['image_input' if visual else 'text_generation'] = (
                'passed' if value['answer'] == options[0] else 'failed'
            )
            checks['model_availability'] = checks['connectivity'] = 'passed'
            if settings['model.api_key']:
                checks['authentication'] = 'passed'
        except ModelError as exc:
            checks[label] = 'unsupported' if exc.category == 'unsupported_capability' else 'failed'
            result['reason'] = exc.category
            if exc.category == 'authentication_error':
                checks.update(authentication='failed', connectivity='passed')
            if exc.category == 'model_not_found':
                checks.update(model_availability='failed', connectivity='passed')
            if exc.category == 'connection_error':
                checks['connectivity'] = 'failed'
            break
    return result


def embedding_probe(settings, budget):
    checks = dict.fromkeys(
        (
            'connectivity',
            'authentication',
            'generation',
            'numeric_validity',
            'model_identity',
            'dimensions',
            'batch_order',
            'index',
            'retrieval',
        ),
        'not_tested',
    )
    result = {'provider': 'openai_compatible', 'checks': checks}
    try:
        adapter = ApiEmbedder.from_env(settings)
    except ValueError:
        checks['configuration'] = 'not_configured'
        return result
    result['model'] = adapter.model
    if adapter.base_url == OPENAI_URL and not adapter.api_key:
        checks['configuration'] = 'not_configured'
        return result
    checks['configuration'] = 'passed'
    if not settings['evaluation.allow_synthetic_requests']:
        result['reason'] = 'data_policy_denied'
        return result

    def identity(reported):
        checks['model_identity'] = 'passed' if reported else 'not_tested'

    adapter = replace(ApiEmbedder.from_env(synthetic_settings(settings)), on_identity=identity)
    provider = MeteredEmbedder(adapter, budget)
    start = time.monotonic()
    stage = 'generation'
    try:
        texts = ['指示灯', '衬砌']
        vectors = unit_vectors(provider, texts)
        result['dimension'] = len(vectors[0])
        checks.update(
            connectivity='passed', generation='passed', dimensions='passed', numeric_validity='passed'
        )
        if adapter.api_key:
            checks['authentication'] = 'passed'
        stage = 'batch_order'
        singles = [unit_vectors(provider, [text])[0] for text in texts]
        checks[stage] = (
            'passed'
            if all(len(a) == len(b) and math.dist(a, b) < 1e-4 for a, b in zip(vectors, singles))
            else 'failed'
        )
        with tempfile.TemporaryDirectory() as root:
            store = RagStore(Path(root) / 'probe.db', provider)
            store.seed()
            stage = 'index'
            store.build_index()
            checks['index'] = 'passed'
            stage = 'retrieval'
            hits = store.search_vector('配电柜指示灯告警复核')
            checks['retrieval'] = (
                'passed' if any(h['document_id'] in ('KB-003', 'KB-006') for h in hits) else 'failed'
            )
    except (RagError, ModelError) as exc:
        checks[stage] = 'failed'
        result['reason'] = str(exc)
        if str(exc) == 'authentication_error':
            checks.update(authentication='failed', connectivity='passed')
        if str(exc) == 'embedding_model_mismatch':
            checks['model_identity'] = 'failed'
        if str(exc) == 'connection_error':
            checks['connectivity'] = 'failed'
    result['duration_ms'] = round((time.monotonic() - start) * 1000)
    return result


def sensor_probe(settings):
    from roadwatch_evaluation.sensors import run_case
    from roadwatch_sensors.store import verify
    from evidence_store import SELECT

    case = next(c for c in dataset('sensors')['cases'] if c['case_id'] == 'sensor-current')
    with tempfile.TemporaryDirectory() as temp:
        test = run_case(case, temp)
    report = dict(mode='offline', hardware='not_tested', enabled=settings['sensors.enabled'],
                  fixture='passed' if test['passed'] else 'failed', store='disabled', validated_batches=0)
    path = Path(settings['evidence.data_dir']) / 'evidence.sqlite3'
    if report['enabled']:
        report['store'] = 'empty'
        if path.is_file():
            try:
                with closing(sqlite3.connect(path.as_uri() + '?mode=ro', uri=True)) as db:
                    db.row_factory = sqlite3.Row
                    if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sensor_batches_v1'").fetchone():
                        for row in db.execute('SELECT * FROM sensor_batches_v1'):
                            record = db.execute(SELECT + ' WHERE evidence_events.id=?', (row['event_id'],)).fetchone()
                            verify(db, row, record)
                            report['validated_batches'] += 1
                            report['store'] = 'validated'
            except (sqlite3.Error, ValueError, TypeError, OSError):
                report['store'] = 'unavailable'
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('service', choices=['knowledge', 'model', 'embedding', 'all', 'spatial', 'sensors', 'network', 'robot', 'field', 'stability'])
    parser.add_argument('--duration', type=int, default=600, help='Stability observation in seconds')
    parser.add_argument('--interval', type=int, default=30, help='Seconds between stability samples')
    parser.add_argument('--gateway-pid', type=int, help='Local gateway PID for optional CPU and RSS measurements')
    args = parser.parse_args()
    s = load()
    if args.service == 'knowledge':
        from roadwatch_rag.retrieval import readiness
        from roadwatch_rag.store import trusted_endpoints
        try:
            profile = ApiEmbedder.from_env(s), trusted_endpoints(s)
        except ValueError:
            profile = None
        try:
            info = readiness(s['rag.db_path'], profile)
        except (sqlite3.Error, ValueError, OSError):
            info = dict(ready=False, reason='unavailable')
        print(json.dumps(info, indent=2))
        return int(not info['ready'])
    if args.service == 'sensors':
        report = sensor_probe(s)
        print(json.dumps(report, indent=2))
        return int(report['fixture'] != 'passed' or report['store'] == 'unavailable')
    if args.service == 'spatial':
        from roadwatch_spatial import OPTIONAL_ERRORS
        from roadwatch_spatial.dataset import recording, replay_dataset
        from roadwatch_spatial.fixture import PHOTO_TIME
        from roadwatch_spatial.geometry import Pose

        demo = replay_dataset()
        grid = demo.grid
        sample = demo.association(PHOTO_TIME)
        point = Pose(sample['x'], sample['y'])
        local = grid.origin.inverse().apply(point)
        back = grid.origin.apply(local)
        error = math.hypot(point.x-back.x, point.y-back.y)
        cell = grid.cell(point)
        report = dict(mode='offline', fixture_cell=cell, round_trip_m=error,
                      fixture_samples=len(demo.samples), recording='not_configured', hardware='not_tested')
        failed = cell != (72, 36) or error > 1e-6
        if s['spatial.dataset_path']:
            try:
                data = recording(s['spatial.dataset_path'])
                report.update(recording='validated', source=data.source, samples=len(data.samples),
                              localization=data.locate(data.end, s['spatial.freshness_seconds'])['status'])
            except OPTIONAL_ERRORS:
                report['recording'] = 'unavailable'
                failed = True
        print(json.dumps(report, indent=2))
        return int(failed)
    if args.service in ('network', 'robot', 'field', 'stability'):
        import roadwatch_field as field
        if args.service == 'stability':
            if args.duration < 1 or args.interval < 5:
                parser.error('duration must be positive and interval at least five seconds')
            return field.stability(s, args.duration, args.interval, args.gateway_pid)
        config = field.RobotConfig.from_env(s)
        reports = {name: probe(config) for name, probe in [('network', field.network), ('robot', field.robot)]
                   if args.service in (name, 'field')}
        print(json.dumps(reports, indent=2))
        return int(any(r['status'] != 'passed' for r in reports.values()))
    budget = Budget(s['evaluation.max_calls'])
    results = {
        name: probe(s, budget)
        for name, probe in [('model', model_probe), ('embedding', embedding_probe)]
        if args.service in ('all', name)
    }
    print(json.dumps(results, indent=2))
    return int(
        any(
            'failed' in r['checks'].values()
            or 'unsupported' in r['checks'].values()
            or r['checks']['configuration'] != 'passed'
            or 'reason' in r
            for r in results.values()
        )
    )


if __name__ == '__main__':
    raise SystemExit(main())
