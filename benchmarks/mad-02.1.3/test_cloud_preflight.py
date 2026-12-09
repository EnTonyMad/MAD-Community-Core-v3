import json
import unittest
from datetime import datetime, timedelta, timezone

import cloud_preflight as gate


NOW = datetime(2026, 12, 9, 12, 0, tzinfo=timezone.utc)
FAKE_SHA = "a" * 64


def complete_claim(provider="D1"):
    caps = gate.PROVIDER_CAPS[provider]
    half = lambda values: {key: value / 2 for key, value in values.items()}
    return {
        "schema_version": 1,
        "provider": provider,
        "scenario": "D2",
        "scale": "S",
        "repetition": 1,
        "planned_start_utc": NOW.isoformat(),
        "session_evidence": {
            "expires_at_utc": (NOW + timedelta(days=3)).isoformat(),
            "source_type": "owner_declaration",
            "evidence_sha256": FAKE_SHA,
        },
        "quota_evidence": {
            "free_plan_confirmed": True,
            "paid_fallback_disabled": True,
            "observed_at_utc": NOW.isoformat(),
            "source_type": "owner_declaration",
            "evidence_sha256": FAKE_SHA,
            "remaining_per_day_account": dict(caps["per_day_account"]),
            "remaining_per_candidate": dict(caps["per_candidate"]),
        },
        "isolation_evidence": {
            "temporary_isolated_resources": True,
            "production_separated": True,
            "cleanup_access_confirmed": True,
            "resource_ids": ["synthetic-resource-claim"],
            "source_type": "owner_declaration",
            "evidence_sha256": FAKE_SHA,
        },
        "resource_bounds": {
            "source_type": "synthetic_estimate",
            "evidence_sha256": FAKE_SHA,
            "per_series": half(caps["per_series"]),
            "projected_per_day_account": half(caps["per_day_account"]),
            "projected_per_candidate": half(caps["per_candidate"]),
        },
    }


class CloudPreflightTests(unittest.TestCase):
    def test_empty_or_incomplete_input_is_blocked(self):
        result = gate.evaluate_preflight({}, now=NOW)
        self.assertFalse(result["launch_permitted"])
        self.assertEqual(result["status"], "BLOCKED")
        self.assertFalse(result["input_claims_within_internal_caps"])
        self.assertIn("session_deadline_missing_or_invalid", result["blockers"])
        self.assertIn("cloud_provider_adapters_not_implemented", result["blockers"])

    def test_owner_declaration_and_fake_hash_are_not_verified_evidence(self):
        result = gate.evaluate_preflight(complete_claim(), now=NOW)
        self.assertTrue(result["input_claims_within_internal_caps"])
        self.assertFalse(result["launch_permitted"])
        self.assertIn("provider_quota_evidence_unverifiable_without_account_access", result["blockers"])
        self.assertIn("isolation_evidence_unverifiable_without_account_access", result["blockers"])
        self.assertIn("trusted_evidence_verifier_not_implemented", result["blockers"])

    def test_over_series_budget_is_blocked(self):
        payload = complete_claim("D1")
        payload["resource_bounds"]["per_series"]["worker_requests"] = 12_001
        result = gate.evaluate_preflight(payload, now=NOW)
        self.assertFalse(result["launch_permitted"])
        self.assertFalse(result["input_claims_within_internal_caps"])
        self.assertIn("per_series_budget_exceeds_internal_cap:worker_requests", result["blockers"])

    def test_projected_usage_above_account_remaining_is_blocked(self):
        payload = complete_claim("TURSO")
        payload["quota_evidence"]["remaining_per_candidate"]["turso_network_gb"] = 0.1
        payload["resource_bounds"]["projected_per_candidate"]["turso_network_gb"] = 0.2
        result = gate.evaluate_preflight(payload, now=NOW)
        self.assertFalse(result["launch_permitted"])
        self.assertIn("remaining_candidate_quota_below_projected_use:turso_network_gb", result["blockers"])

    def test_session_ending_before_fixed_protocol_minimum_is_blocked(self):
        payload = complete_claim("NEON")
        required = gate.COMMON_WARMUP_SECONDS + gate.SCENARIO_WINDOWS_SECONDS["D2"]
        payload["session_evidence"]["expires_at_utc"] = (NOW + timedelta(seconds=required - 1)).isoformat()
        result = gate.evaluate_preflight(payload, now=NOW)
        self.assertFalse(result["launch_permitted"])
        self.assertEqual(result["required_protocol_seconds_lower_bound"], required)
        self.assertIn("session_too_short_for_fixed_protocol_window", result["blockers"])

    def test_missing_isolation_blocks_even_with_quota_claims(self):
        payload = complete_claim("D1")
        payload["isolation_evidence"]["temporary_isolated_resources"] = False
        payload["isolation_evidence"]["resource_ids"] = []
        result = gate.evaluate_preflight(payload, now=NOW)
        self.assertFalse(result["launch_permitted"])
        self.assertIn("isolation_not_proven_by_input", result["blockers"])

    def test_missing_usage_bound_dimensions_block(self):
        payload = complete_claim("NEON")
        del payload["resource_bounds"]["per_series"]["neon_cu_hours"]
        result = gate.evaluate_preflight(payload, now=NOW)
        self.assertFalse(result["launch_permitted"])
        self.assertFalse(result["input_claims_within_internal_caps"])
        self.assertIn("per_series_budget_incomplete", result["blockers"])

    def test_past_start_cannot_hide_expired_session(self):
        payload = complete_claim("D1")
        payload["planned_start_utc"] = (NOW - timedelta(hours=1)).isoformat()
        payload["session_evidence"]["expires_at_utc"] = (NOW - timedelta(seconds=1)).isoformat()
        result = gate.evaluate_preflight(payload, now=NOW)
        self.assertFalse(result["launch_permitted"])
        self.assertIn("session_too_short_for_fixed_protocol_window", result["blockers"])

    def test_missing_budget_map_is_not_reported_as_within_caps(self):
        payload = complete_claim("TURSO")
        del payload["resource_bounds"]["projected_per_day_account"]
        result = gate.evaluate_preflight(payload, now=NOW)
        self.assertFalse(result["launch_permitted"])
        self.assertFalse(result["input_claims_within_internal_caps"])
        self.assertIn("daily_account_budget_missing", result["blockers"])

    def test_no_provider_is_launchable_from_this_harness(self):
        for provider in gate.PROVIDERS:
            with self.subTest(provider=provider):
                result = gate.evaluate_preflight(complete_claim(provider), now=NOW)
                self.assertFalse(result["launch_permitted"])
                self.assertEqual(result["provider_requests"], 0)
                self.assertEqual(result["resources_created"], 0)
                self.assertEqual(result["measurement_started"], False)
                self.assertIn("cloud_provider_adapters_not_implemented", result["blockers"])
                self.assertIn("cloud_measurement_entrypoint_not_implemented", result["blockers"])

    def test_unknown_secret_like_fields_are_not_echoed(self):
        payload = complete_claim()
        payload["api_token"] = "test-secret-must-not-appear"
        result = gate.evaluate_preflight(payload, now=NOW)
        rendered = json.dumps(result)
        self.assertFalse(result["launch_permitted"])
        self.assertIn("input_has_unsupported_fields", result["blockers"])
        self.assertNotIn("test-secret-must-not-appear", rendered)


if __name__ == "__main__":
    unittest.main()
