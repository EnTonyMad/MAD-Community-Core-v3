import hashlib
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import telemetry_gate as telemetry
import continuity
import harness
import d2_runner


class TelemetryGateTests(unittest.TestCase):
    def test_versioned_cloud_preflight_manifests_cover_uniform_and_skew(self):
        evidence = Path(harness.__file__).parent / "evidence"
        historical = {name: (evidence / name).read_bytes() for name in (
            "p-s-trace-manifest.json", "p-s-trace-manifest-r3-skew.json")}
        for repetition, expected_profile in ((1, "uniform"), (2, "uniform"), (3, "skew-80pct-20pct-objects")):
            phases, polls, trace, raw = harness.verify_p_cloud_preflight_manifest(repetition)
            self.assertTrue(phases["10x"] and phases["30x"] and len(polls) == 6)
            wrapper = json.loads(raw)
            self.assertEqual(wrapper["manifest_version"], 1)
            self.assertEqual(wrapper["repetition"], repetition)
            self.assertEqual(wrapper["trace_manifest"], trace)
            self.assertEqual(trace["read_profile"]["profile"], expected_profile)
            self.assertEqual(wrapper["source_historical_manifest_sha256"],
                hashlib.sha256((evidence / wrapper["source_historical_manifest"]).read_bytes()).hexdigest())
        self.assertEqual(historical, {name: (evidence / name).read_bytes() for name in historical})

    def test_versioned_cloud_preflight_rejects_wrong_repetition_or_profile(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "wrong.json"
            original = json.loads(harness.verify_p_cloud_preflight_manifest(1)[3])
            original["repetition"] = 2
            path.write_text(json.dumps(original))
            with self.assertRaisesRegex(RuntimeError, "manifest mismatch"):
                harness.verify_p_cloud_preflight_manifest(1, path)
            original = json.loads(harness.verify_p_cloud_preflight_manifest(2)[3])
            del original["trace_manifest"]["read_profile"]
            path.write_text(json.dumps(original))
            with self.assertRaisesRegex(RuntimeError, "manifest mismatch"):
                harness.verify_p_cloud_preflight_manifest(2, path)
            original = json.loads(harness.verify_p_cloud_preflight_manifest(3)[3])
            original["trace_manifest"]["read_profile"]["profile"] = "uniform"
            path.write_text(json.dumps(original))
            with self.assertRaisesRegex(RuntimeError, "manifest mismatch"):
                harness.verify_p_cloud_preflight_manifest(3, path)

    def test_account_resource_window_must_match_and_be_complete(self):
        snap = {"account_id": "acct-synthetic", "resource_ids": ["db-primary", "db-restore"],
                "window_start_utc": "2026-12-09T10:00:00Z", "window_end_utc": "2026-12-09T10:01:00Z",
                "observed_at_utc": "2026-12-09T10:01:01Z", "complete": True,
                "source_authoritative": True,
                "counters": {"rows_read": 1, "rows_written": 2}}
        result = telemetry.validate_snapshot(snap, provider="cloudflare_d1", account_id="acct-synthetic",
            resource_ids={"db-primary", "db-restore"}, window_start_utc=snap["window_start_utc"],
            window_end_utc=snap["window_end_utc"], now_utc="2026-12-09T10:01:02Z", max_age_seconds=10,
            required_reserve={"rows_read": 10}, remaining={"rows_read": 10})
        self.assertFalse(result["can_continue"])
        self.assertIn("feed_not_proven_timely_for_online_stop", result["blockers"])
        snap["resource_ids"] = ["other"]
        result = telemetry.validate_snapshot(snap, provider="cloudflare_d1", account_id="acct-synthetic",
            resource_ids={"db-primary", "db-restore"}, window_start_utc=snap["window_start_utc"],
            window_end_utc=snap["window_end_utc"], now_utc="2026-12-09T10:01:02Z", max_age_seconds=10,
            required_reserve={"rows_read": 10}, remaining={"rows_read": 10})
        self.assertIn("resource_identity_mismatch", result["blockers"])

    def test_delayed_or_unbounded_provider_feeds_never_open_online_stop(self):
        for provider in ("cloudflare_workers", "turso", "neon"):
            with self.subTest(provider=provider):
                contract = telemetry.CONTRACTS[provider]
                self.assertFalse(contract.online_stop_eligible)
                self.assertTrue(contract.limitation)

    def test_stale_incomplete_or_missing_reserve_blocks(self):
        snap = {"account_id": "a", "resource_ids": ["r"],
                "window_start_utc": "2026-12-09T10:00:00Z", "window_end_utc": "2026-12-09T10:01:00Z",
                "observed_at_utc": "2026-12-09T09:00:00Z", "complete": False,
                "source_authoritative": False, "counters": {"compute_unit_seconds": 1,
                "public_network_transfer_bytes": 2}}
        result = telemetry.validate_snapshot(snap, provider="neon", account_id="a", resource_ids={"r"},
            window_start_utc=snap["window_start_utc"], window_end_utc=snap["window_end_utc"],
            now_utc="2026-12-09T10:01:00Z", max_age_seconds=60,
            required_reserve={"cu_hours": 1}, remaining={})
        self.assertFalse(result["can_continue"])
        self.assertIn("observation_stale", result["blockers"])
        self.assertIn("observation_incomplete", result["blockers"])
        self.assertTrue(any(x.startswith("reserve_unconfirmed") for x in result["blockers"]))


class ContinuityTests(unittest.TestCase):
    def test_runtime_window_fails_closed_with_exact_missing_authority(self):
        with patch.dict(os.environ, {"MAD213_RUNTIME_ATTESTATION_FILE": "/tmp/claimed.json",
                "MAD213_RUNTIME_ATTESTATION_PUBLIC_KEY": "/tmp/claimed-key.pem"}):
            with self.assertRaisesRegex(continuity.ContinuityBlocked,
                    "authoritative_runner_window_unavailable: Codex Cloud environment status exposes no session expiry"):
                continuity.require_authoritative_runtime_window(minimum_seconds=1)

    def test_atomic_result_readback_verifies_bytes_and_sha(self):
        with tempfile.TemporaryDirectory() as tmp:
            data = b"synthetic-only-summary\n"
            receipt = continuity.atomic_bytes(Path(tmp) / "summary.json", data)
            self.assertEqual(receipt["bytes"], len(data))
            self.assertEqual(receipt["sha256"], hashlib.sha256(data).hexdigest())
            self.assertEqual(receipt["durability_scope"], "local filesystem only; external persistence unverified")

    def test_interrupted_checkpoint_is_inconclusive_and_consumed(self):
        with tempfile.TemporaryDirectory() as tmp:
            cp, summary = Path(tmp) / "checkpoints" / "s.json", Path(tmp) / "summaries" / "s.json"
            continuity.atomic_json(cp, {"series_id": "s", "status": "IN_PROGRESS", "raw_sha256_so_far": "abc"})
            result = continuity.reconcile_interrupted(cp, summary)
            self.assertEqual(result["status"], "INCONCLUSIVE")
            self.assertFalse(result["completed_window_reusable"])
            self.assertEqual(json.loads(cp.read_text())["status"], "INCONCLUSIVE")
            self.assertEqual(json.loads(summary.read_text())["resume_policy"], "new complete series ID only")

    def test_existing_runners_stop_before_live_resource_gate_without_lease(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaisesRegex(RuntimeError, "continuity gate blocked before resource gate"):
                harness.run_p("S", "d1-local-emulation", "P-S-local-continuity-test", tmp, 1)
            with self.assertRaisesRegex(RuntimeError, "continuity gate blocked before resource gate"):
                d2_runner.run("D2-S-D1local-r2-continuity-test", 2, tmp)
            self.assertFalse((Path(tmp) / "private").exists())


if __name__ == "__main__":
    unittest.main()
