"""Explicit real-provider smoke tests. Run this module with unittest, outside default discovery."""

import tempfile
import unittest
from pathlib import Path

from roadwatch_config import load
from roadwatch_diagnostics import embedding_probe, model_probe
from roadwatch_rag import ApiEmbedder, RagStore

from .common import Budget, MeteredEmbedder, dataset, synthetic_settings
from .runner import workflow


class RealProviders(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.settings = load()
        if not cls.settings['evaluation.allow_synthetic_requests']:
            raise unittest.SkipTest(
                'Synthetic provider requests require explicit deployment authorization'
            )
        cls.budget = Budget(cls.settings['evaluation.max_calls'])

    def test_model(self):
        report = model_probe(self.settings, self.budget)
        for check in (
            'structured_output',
            'multimodal_structured_output',
            'image_input',
            'text_generation',
        ):
            self.assertEqual(report['checks'][check], 'passed', report)

    def test_embedding(self):
        report = embedding_probe(self.settings, self.budget)
        for check in ('batch_order', 'index', 'retrieval'):
            self.assertEqual(report['checks'][check], 'passed', report)

    def test_graph(self):
        cfg = synthetic_settings(self.settings)
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            store = RagStore(root / 'rag.db', MeteredEmbedder(ApiEmbedder.from_env(cfg), self.budget))
            store.seed()
            store.build_index()
            self.assertTrue(store.search('配电柜指示灯复核'))
            result = workflow(dataset('visual')['cases'][0], root, store, cfg, True, self.budget)
        self.assertTrue(result['passed'], result['status'])
        self.assertGreater(result['model_calls'], 0)
        self.assertTrue(result['interrupted'])


if __name__ == '__main__':
    unittest.main()
