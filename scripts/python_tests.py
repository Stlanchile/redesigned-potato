"""Run unittest with evidence of discovery and completion for scripts.check."""
import json
import os
from pathlib import Path
import unittest


class Runner(unittest.TextTestRunner):
    def run(self, test):
        total = test.countTestCases()
        result = super().run(test)
        counts = dict(total=total, executed=result.testsRun, skipped=len(result.skipped),
                      failures=len(result.failures) + len(result.errors),
                      expected_failures=len(result.expectedFailures),
                      unexpected_successes=len(result.unexpectedSuccesses))
        (Path(os.environ['RW_CHECK_DIR']) / 'python.json').write_text(json.dumps(counts))
        return result


if __name__ == '__main__':
    unittest.main(module=None, testRunner=Runner)
