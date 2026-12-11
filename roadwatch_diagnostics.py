"""Opt-in probes with fixed synthetic inputs and a disposable knowledge index."""

import argparse
import json
import math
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
            hits = store.search('配电柜指示灯告警复核')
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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('service', choices=['model', 'embedding', 'all'])
    args = parser.parse_args()
    s = load()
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
