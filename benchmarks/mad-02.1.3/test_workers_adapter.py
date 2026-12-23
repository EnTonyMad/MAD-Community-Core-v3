import os
import json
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
                "MAD213_BENCHMARK_TOKEN": "synthetic-test-token-only-value-000000000000",
                "MAD213_PRIMARY_RESOURCE_ID": "synthetic-primary-id"}, clear=False):
            adapter = harness.WorkersHttpAdapter("workers-d1", "test-series-001", 1, "a" * 64)
            adapter.request_count = adapter.MAX_WORKER_REQUESTS_PER_SERIES
            with self.assertRaisesRegex(RuntimeError, "next request blocked"):
                adapter.call("get", {"key": "synthetic"})
            self.assertEqual(adapter.request_count, adapter.MAX_WORKER_REQUESTS_PER_SERIES)

    def test_screen_adapter_uses_real_https_request_contract_and_checks_resource_binding(self):
        requests = []
        class Response:
            status = 200
            def __enter__(self): return self
            def __exit__(self, *_): return None
            def read(self, _limit):
                return json.dumps({"provider": "D1", "runtime": "WORKERS_D1",
                    "resource_id": "synthetic-primary-id", "result": {"id": "synthetic-row"},
                    "usage": {"statements": 1, "rows_read": 1, "rows_written": 0}}).encode()
        class Opener:
            def open(self, request, timeout):
                requests.append((request, timeout))
                return Response()
        values = {"MAD213_WORKER_URL": "https://worker.synthetic.invalid",
            "MAD213_BENCHMARK_TOKEN": "synthetic-test-token-only-value-000000000000",
            "MAD213_PRIMARY_RESOURCE_ID": "synthetic-primary-id",
            "MAD213_RESTORE_RESOURCE_ID": "synthetic-restore-id"}
        with patch.dict(os.environ, values, clear=False), patch.object(
                harness.urllib.request, "build_opener", return_value=Opener()):
            adapter = harness.WorkersHttpAdapter("workers-d1", "L-screen-load-001", 1, "a" * 64,
                scenario="load_l", scale="L", route="screen",
                expected_primary_resource_id="synthetic-primary-id")
            self.assertEqual(adapter.call("get", {"key": "matches/synthetic-row"}), {"id": "synthetic-row"})
        request, timeout = requests[0]
        self.assertEqual(request.full_url, "https://worker.synthetic.invalid/mad213/screen")
        payload = json.loads(request.data)
        self.assertEqual((payload["scenario"], payload["scale"], payload["repetition"]), ("load_l", "L", 1))
        self.assertEqual(payload["resource_id"], "synthetic-primary-id")
        self.assertEqual(timeout, 15)

        with patch.dict(os.environ, values, clear=False):
            with self.assertRaisesRegex(RuntimeError, "does not match verified profile binding"):
                harness.WorkersHttpAdapter("workers-d1", "L-screen-load-002", 1, "a" * 64,
                    scenario="load_l", scale="L", route="screen",
                    expected_primary_resource_id="different-verified-resource")

    def test_screen_adapter_stops_after_missing_provider_rows_telemetry(self):
        requests = []
        class Response:
            status = 200
            def __enter__(self): return self
            def __exit__(self, *_): return None
            def read(self, _limit):
                return json.dumps({"provider": "TURSO", "runtime": "WORKERS_TURSO",
                    "resource_id": "synthetic-primary-id", "result": True,
                    "usage": {"statements": 1, "rows_read": None, "rows_written": 1}}).encode()
        class Opener:
            def open(self, request, timeout): requests.append(request); return Response()
        values = {"MAD213_WORKER_URL": "https://worker.synthetic.invalid",
            "MAD213_BENCHMARK_TOKEN": "synthetic-test-token-only-value-000000000000",
            "MAD213_PRIMARY_RESOURCE_ID": "synthetic-primary-id"}
        with patch.dict(os.environ, values, clear=False), patch.object(
                harness.urllib.request, "build_opener", return_value=Opener()):
            adapter = harness.WorkersHttpAdapter("workers-turso", "L-screen-day-001", 1, "b" * 64,
                scenario="accelerated_day_replay", scale="L", route="screen",
                expected_primary_resource_id="synthetic-primary-id")
            with self.assertRaisesRegex(RuntimeError, "row telemetry unavailable"):
                adapter.call("claim_series", {"claimed_at_utc": "2026-12-09T00:00:00Z"})
            with self.assertRaisesRegex(RuntimeError, "series stopped before next request"):
                adapter.call("get", {"key": "matches/synthetic-row"})
        self.assertEqual(len(requests), 1)


if __name__ == "__main__":
    unittest.main()
