import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(Path(__file__).parent))
import harness


class WorkersAdapterGateTests(unittest.TestCase):
    def test_missing_endpoint_and_token_fail_before_any_request(self):
        for name, variables in (
            ("workers-d1", {}),
            ("workers-turso", {"MAD213_WORKER_URL": "https://synthetic.invalid"}),
            ("workers-neon", {"MAD213_BENCHMARK_TOKEN": "synthetic-test-token-only"}),
        ):
            with self.subTest(adapter=name), patch.dict(os.environ, variables, clear=False):
                if "MAD213_WORKER_URL" not in variables:
                    os.environ.pop("MAD213_WORKER_URL", None)
                if "MAD213_BENCHMARK_TOKEN" not in variables:
                    os.environ.pop("MAD213_BENCHMARK_TOKEN", None)
                with self.assertRaisesRegex(RuntimeError, "no request attempted"):
                    harness.WorkersHttpAdapter(name, "test-series-001", 1, "a" * 64)

    def test_cloud_entrypoint_refuses_before_creating_output_or_sending_requests(self):
        for adapter in ("workers-d1", "workers-turso", "workers-neon"):
            with self.subTest(adapter=adapter), tempfile.TemporaryDirectory(prefix="mad213-cloud-gate-") as tmp:
                out = Path(tmp) / "must-not-be-created"
                result = subprocess.run([sys.executable, str(Path(__file__).with_name("harness.py")),
                    "run-p", "--scale", "S", "--adapter", adapter, "--series-id", f"P-S-{adapter}-r1-gate-test",
                    "--repetition", "1", "--out", str(out)], capture_output=True, text=True, env={**os.environ,
                        "MAD213_WORKER_URL": "https://synthetic.invalid", "MAD213_BENCHMARK_TOKEN": "synthetic-test-token-only"})
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("verified-account/resource gate", result.stderr)
                self.assertIn("no cloud or provider request attempted", result.stderr)
                self.assertFalse(out.exists())

    def test_request_limit_fails_before_opening_the_https_connection(self):
        with patch.dict(os.environ, {"MAD213_WORKER_URL": "https://synthetic.invalid",
                "MAD213_BENCHMARK_TOKEN": "synthetic-test-token-only-value-000000000000"}, clear=False):
            adapter = harness.WorkersHttpAdapter("workers-d1", "test-series-001", 1, "a" * 64)
            adapter.request_count = adapter.MAX_WORKER_REQUESTS_PER_SERIES
            with self.assertRaisesRegex(RuntimeError, "next request blocked"):
                adapter.call("get", {"key": "synthetic"})
            self.assertEqual(adapter.request_count, adapter.MAX_WORKER_REQUESTS_PER_SERIES)


if __name__ == "__main__":
    unittest.main()
