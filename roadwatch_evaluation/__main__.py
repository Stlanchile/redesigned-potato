import argparse
import hashlib
import json
import subprocess
import tempfile
from pathlib import Path
from uuid import uuid4

from agent_runtime.provider import ModelError, Multimodal
from roadwatch_config import ROOT, load
from roadwatch_rag import ApiEmbedder, RagError, RagStore
from roadwatch_rag.bundled import BUNDLED_ENTRIES, BUNDLED_VERSION
from roadwatch_rag.embeddings import OPENAI_URL
from roadwatch_time import utc_now

from .common import (
    Budget,
    MeteredEmbedder,
    OfflineEmbedder,
    dataset,
    dataset_hash,
    synthetic_settings,
)
from .tools import run_case
from .spatial import run_case as spatial_case
from .sensors import run_case as sensor_case
from .missions import run_case as mission_case
from .report import save
from .runner import retrieve, workflow

from .knowledge import Benchmark

OFFLINE_SUITES = {'knowledge': Benchmark, 'tools': run_case, 'spatial': spatial_case, 'sensors': sensor_case,
                  'missions': mission_case}


def git(*args):
    return subprocess.check_output(['git', *args], cwd=ROOT, text=True).strip()


def selected_suites(args):
    if args.suite in OFFLINE_SUITES and args.real:
        raise ValueError('Knowledge, tool, spatial, sensor and mission cases require offline mode')
    if args.suite == 'all':
        return ('visual', 'retrieval') if args.real else ('visual', 'retrieval', *OFFLINE_SUITES)
    return (args.suite,)


def run(args):
    s = load()
    suites = selected_suites(args)
    datasets = {suite: dataset(suite) for suite in suites}
    if 'retrieval' in datasets and datasets['retrieval']['corpus_version'] != BUNDLED_VERSION:
        raise ValueError('Retrieval labels do not match corpus')
    output = args.output / uuid4().hex
    output.mkdir(parents=True)
    manifest = {
        'run_id': output.name,
        'dataset_versions': {k: v['version'] for k, v in datasets.items()},
        'dataset_hashes': {k: dataset_hash(v) for k, v in datasets.items()},
        'corpus_version': BUNDLED_VERSION,
        'corpus_hash': hashlib.sha256(json.dumps(BUNDLED_ENTRIES).encode()).hexdigest(),
        'revision': git('rev-parse', 'HEAD'),
        'dirty': bool(git('status', '--porcelain')),
        'started': utc_now(),
        'mode': 'Real-provider evaluation' if args.real else 'Mock-validated',
        'field_hardware': 'not_tested',
        'status': 'running',
        'profiles': [],
    }
    save(output, manifest)
    print(output, flush=True)
    try:
        for model in args.model or [s['model.analysis_model'] if args.real else 'offline-review-v1']:
            budget = Budget(s['evaluation.max_calls'])
            profile = {
                'model': model,
                'provider': s['model.provider'] if args.real else 'injected',
                'deployment_profile': s.profile,
                'endpoint_hash': hashlib.sha256(s['model.base_url'].encode()).hexdigest()
                if args.real
                else None,
                'budget': budget.limit,
                'trials': args.trials,
                'calls': 0,
                'embedding_model': None,
                'results': [],
                'configuration': {
                    k: s[k]
                    for k in (
                        'model.structured_output',
                        'model.max_output_tokens',
                        'model.max_retries',
                        'model.max_image_bytes',
                        'model.timeout_seconds',
                        'model.output_token_parameter',
                        'langgraph.max_active_seconds',
                        'langgraph.max_evidence_rounds',
                        'langgraph.max_knowledge_rounds',
                        'langgraph.max_model_calls',
                        'rag.min_similarity',
                        'rag.limit',
                    )
                },
            }
            manifest['profiles'].append(profile)
            with tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                problem = None
                try:
                    cfg = synthetic_settings(s, model) if args.real else s
                    if (
                        args.real
                        and (not model or not cfg['model.base_url'] or not cfg['model.summarize_model'])
                        and 'visual' in suites
                    ):
                        raise ModelError('configuration_error')
                    if args.real and 'visual' in suites:
                        for agent in ('analysis', 'summarize'):
                            Multimodal(agent, None, settings=cfg)
                    adapter = ApiEmbedder.from_env(cfg) if args.real else OfflineEmbedder()
                    profile['embedding_model'] = adapter.model if args.real else adapter.profile
                    profile['embedding_provider'] = 'openai_compatible' if args.real else 'injected'
                    if args.real and adapter.base_url == OPENAI_URL and not adapter.api_key:
                        raise ModelError('configuration_error')
                    if args.real:
                        profile['embedding_profile_hash'] = hashlib.sha256(
                            adapter.profile.encode()
                        ).hexdigest()
                    store = RagStore(
                        root / 'eval.db',
                        MeteredEmbedder(adapter, budget) if args.real else adapter,
                        cfg['rag.min_similarity'],
                    )
                    store.limit = cfg['rag.limit']
                    store.seed()
                    store.build_index()
                except (ModelError, RagError, ValueError) as exc:
                    problem = exc.category if isinstance(exc, ModelError) else str(exc)
                    profile['setup_error'] = problem
                benchmark = Benchmark(root, datasets['knowledge']) if 'knowledge' in datasets else None
                if benchmark:
                    profile['knowledge'] = benchmark.config
                for trial in range(1, args.trials + 1):
                    for suite, data in datasets.items():
                        for case in data['cases']:
                            if args.case and case['case_id'] not in args.case:
                                continue
                            row = {
                                'suite': suite,
                                'case_id': case['case_id'],
                                'trial': trial,
                                'provenance': case.get('provenance', data.get('provenance')),
                            }
                            if problem or budget.used >= budget.limit:
                                row.update(
                                    status='not_tested', reason=problem or 'execution_budget_exceeded'
                                )
                            else:
                                try:
                                    if suite in OFFLINE_SUITES:
                                        with tempfile.TemporaryDirectory(dir=root) as folder:
                                            run_case = benchmark.run if suite == 'knowledge' else OFFLINE_SUITES[suite]
                                            row.update(run_case(case, folder))
                                    elif suite == 'visual':
                                        with tempfile.TemporaryDirectory(dir=root) as folder:
                                            row.update(
                                                workflow(case, folder, store, cfg, args.real, budget)
                                            )
                                    else:
                                        row.update(status='executed', **retrieve(case, store))
                                except (ValueError, AssertionError, TimeoutError) as exc:
                                    if suite != 'knowledge':
                                        raise
                                    row.update(status='failed', passed=False, reason=type(exc).__name__)
                                except (ModelError, RagError) as exc:
                                    row.update(status='failed', passed=False, reason=str(exc))
                            profile['results'].append(row)
                            profile['calls'] = budget.used
                            save(output, manifest)
        manifest['status'] = 'finished'
    except KeyboardInterrupt:
        manifest['status'] = 'cancelled'
    finally:
        if manifest['profiles']:
            manifest['profiles'][-1]['calls'] = budget.used
        manifest['ended'] = utc_now()
        if manifest['status'] == 'running':
            manifest['status'] = 'interrupted'
        save(output, manifest)
    return int(
        manifest['status'] != 'finished'
        or any(
            not p['results'] or any(not r.get('passed') for r in p['results'])
            for p in manifest['profiles']
        )
    )


def main():
    parser = argparse.ArgumentParser(description='Evaluate fixed RoadWatch inspection fixtures')
    parser.add_argument('command', choices=['run'])
    parser.add_argument('--suite', choices=['all', 'visual', 'retrieval', *OFFLINE_SUITES], default='all')
    parser.add_argument('--real', action='store_true')
    parser.add_argument(
        '--model', action='append', help='Explicit analysis model on the configured endpoint'
    )
    parser.add_argument('--case', action='append', help='Limit to a versioned case ID')
    parser.add_argument('--trials', type=int, default=1)
    parser.add_argument('--output', type=Path, default=ROOT / 'artifacts/evaluations')
    args = parser.parse_args()
    if args.real and args.suite in OFFLINE_SUITES:
        parser.error('Knowledge, tool, spatial, sensor and mission cases require offline mode')
    if (args.model and not args.real) or not 1 <= args.trials <= 100:
        parser.error('Model selection requires --real; trials must be 1 to 100')
    if args.model:
        args.model = [model.strip() for model in args.model]
        if not all(args.model) or len(set(args.model)) != len(args.model):
            parser.error('Provide distinct nonempty model identifiers; use --trials to repeat a model')
    if args.case:
        suites = selected_suites(args)
        if set(args.case) - {c['case_id'] for suite in suites for c in dataset(suite)['cases']}:
            parser.error('Unknown case in selected suite')
    return run(args)


if __name__ == '__main__':
    raise SystemExit(main())
