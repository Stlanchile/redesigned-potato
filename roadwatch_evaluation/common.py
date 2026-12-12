import hashlib
import json
import threading
from pathlib import Path

from agent_runtime.provider import ModelError
from roadwatch_config import ROOT, Settings
from roadwatch_rag import EmbeddingError

PACKAGE = Path(__file__).resolve().parent


def dataset_hash(data):
    return hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()


def dataset(name):
    data = json.loads((PACKAGE / 'datasets' / (name + '.json')).read_text())
    ids = [c['case_id'] for c in data['cases']]
    if data['version'] != 1 or not ids or len(set(ids)) != len(ids):
        raise ValueError('Invalid evaluation dataset')
    for case in data['cases']:
        if name == 'visual':
            fixture(case)
            if not set(case['expectations']['allowed']) <= {
                'evidence_request',
                'knowledge_request',
                'plan',
                'needs_review',
                'no_action',
            }:
                raise ValueError('Unknown decision label')
        elif name == 'retrieval' and set(case['relevant']) & set(case['excluded']):
            raise ValueError('Contradictory relevance labels')
    return data


def fixture(case):
    path = (ROOT / case['image']).resolve()
    if path.parent not in (PACKAGE / 'fixtures', ROOT / 'assets/demo-evidence'):
        raise ValueError('Unknown fixture directory')
    data = path.read_bytes()
    if (
        case['provenance'] not in ('demonstration', 'synthetic')
        or hashlib.sha256(data).hexdigest() != case['sha256']
    ):
        raise ValueError('Unrecognized fixture')
    return data


def synthetic_settings(settings, model=None):
    # Only used by the fixture-only CLIs with an isolated store and compiled-in datasets.
    if not settings['evaluation.allow_synthetic_requests']:
        raise ModelError('data_policy_denied')
    values = dict(settings.values)
    values.update(
        {
            'model.trusted_base_url': settings['model.base_url'],
            'rag.trusted_base_url': settings['rag.embedding_base_url'],
        }
    )
    if model:
        values['model.analysis_model'] = model
    return Settings(settings.profile, values, ())


class Budget:
    def __init__(self, limit):
        self.limit = limit
        self.used = 0
        self.lock = threading.Lock()

    def charge(self):
        with self.lock:
            if self.used >= self.limit:
                raise ModelError('execution_budget_exceeded')
            self.used += 1


class MeteredEmbedder:
    def __init__(self, embedder, budget):
        self.embedder, self.budget = embedder, budget
        self.profile = embedder.profile
        self.errors = []

    def embed(self, texts):
        self.budget.charge()
        try:
            return self.embedder.embed(texts)
        except EmbeddingError as exc:
            self.errors.append(str(exc))
            raise


class OfflineEmbedder:
    profile = 'offline-keywords-v1'
    topics = ('排水', '水痕', '指示灯', '配电', '衬砌', '裂缝', '工单', '授权', '验收', '记录')

    def embed(self, texts):
        return [[*(text.count(word) for word in self.topics), 0.1] for text in texts]
