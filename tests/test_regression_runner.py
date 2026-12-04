"""Check that failed, missing and incomplete verification cannot be reported as passed."""
import contextlib
import io
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

from run_regression import main, overall_status, run_step


class RegressionRunnerTests(unittest.TestCase):
    def test_failure_keeps_output_and_stops_overall_pass(self):
        with tempfile.TemporaryDirectory() as folder, contextlib.redirect_stdout(io.StringIO()):
            root = Path(folder)
            step = run_step(root, 'child', [sys.executable, '-c',
                            "import sys; print('partial evidence'); print('failure reason', file=sys.stderr); sys.exit(1)"])
            self.assertEqual(step['status'], 'failed')
            self.assertIn('partial evidence', (root / 'child.stdout.log').read_text())
            self.assertIn('failure reason', (root / 'child.stderr.log').read_text())
            self.assertEqual(overall_status([step], True), 'failed')

    def test_unavailable_or_unrun_browser_cannot_make_complete_pass(self):
        with tempfile.TemporaryDirectory() as folder, contextlib.redirect_stdout(io.StringIO()):
            step = run_step(Path(folder), 'browser', [sys.executable, '-c', 'raise SystemExit(2)'], blocked_exit=2)
            self.assertEqual(overall_status([step], True), 'blocked')
        self.assertEqual(overall_status([dict(status='passed'), dict(status='not_run')], True), 'partial')
        self.assertEqual(overall_status([dict(status='passed')], False), 'failed')

    def test_existing_output_is_never_overwritten(self):
        with tempfile.TemporaryDirectory() as folder, contextlib.redirect_stderr(io.StringIO()):
            sentinel = Path(folder) / 'RESULT.json'
            sentinel.write_text('preserve previous evidence', encoding='utf-8')
            self.assertEqual(main(['--output', folder]), 2)
            self.assertEqual(sentinel.read_text('utf-8'), 'preserve previous evidence')

    def test_timeout_keeps_partial_evidence(self):
        with tempfile.TemporaryDirectory() as folder, contextlib.redirect_stdout(io.StringIO()):
            root = Path(folder)
            step = run_step(root, 'slow', [sys.executable, '-u', '-c',
                            "import time; print('before timeout'); time.sleep(10)"], timeout=1)
            self.assertEqual(step['status'], 'failed')
            self.assertEqual(step['error'], 'timeout')
            self.assertIn('before timeout', (root / 'slow.stdout.log').read_text())

    def test_missing_provenance_produces_blocked_receipt(self):
        import json
        with tempfile.TemporaryDirectory() as folder, contextlib.redirect_stdout(io.StringIO()), \
                patch('run_regression.source_snapshot', side_effect=FileNotFoundError('git unavailable')):
            output = Path(folder) / 'new-check'
            self.assertEqual(main(['--output', str(output)]), 2)
            receipt = json.loads((output / 'RESULT.json').read_bytes())
            self.assertEqual(receipt['status'], 'blocked')
            self.assertFalse(receipt['complete'])
            self.assertIn('git unavailable', (output / 'provenance.stderr.log').read_text())


if __name__ == '__main__':
    unittest.main()
