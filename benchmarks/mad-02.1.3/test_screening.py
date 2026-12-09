import hashlib
import json
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path

import screening


class AcceleratedScreenTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def write_json_receipt(self, relative, value):
        path = self.root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        data = json.dumps(value, sort_keys=True, separators=(",", ":")).encode()
        path.write_bytes(data)
        return {"path": relative, "size_bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}

    def phase_a_gates(self, candidate_id="synthetic-D1", fail_gate=None):
        gates = {}
        for name in screening.MANDATORY_GATES:
            gates[name] = self.write_json_receipt(f"phase-a/{name}.json", {
                "schema_version": 1, "candidate_id": candidate_id, "gate": name,
                "status": "FAIL" if name == fail_gate else "PASS",
                "source_url": "https://provider.example/primary-evidence",
                "observed_at_utc": "2026-12-09T00:00:00Z",
                "fresh_until_utc": "2027-01-01T00:00:00Z", "resource_scope": "synthetic-fixture"})
        return gates

    def candidate_with_six_profiles(self, runtime_mode="cloud"):
        candidate_id = "synthetic-D1"
        plan_sha = screening.provider_screening_plan_sha()
        candidate = {"candidate_id": candidate_id, "provider": "D1", "adapter": "workers-d1",
            "runtime_mode": runtime_mode, "gates": self.phase_a_gates(candidate_id),
            "plan_version": screening.PROVIDER_PLAN_VERSION, "plan_sha256": plan_sha, "profiles": []}
        for scenario in screening.SCENARIOS:
            raw_rel = f"raw/{scenario}.csv"
            raw = ("scenario," + scenario + "\nstatus,synthetic\n").encode()
            raw_path = self.root / raw_rel
            raw_path.parent.mkdir(parents=True, exist_ok=True)
            raw_path.write_bytes(raw)
            raw_receipt = {"path": raw_rel, "size_bytes": len(raw), "sha256": hashlib.sha256(raw).hexdigest()}
            metrics = {"cpu_seconds": 1.2, "peak_ram_bytes": 1024, "latency_p95_ns": 1000,
                "read_write_amplification": 1.5, "quota_units": 3, "storage_bytes": 2048,
                "network_bytes": 4096}
            if scenario == "recovery":
                metrics["rto_seconds"] = 2.0
            series_id = f"synthetic-D1-{scenario}-r1"
            experiment_outcomes = {"workload_compatible": True}
            if scenario == "load_l":
                experiment_outcomes.update({"fixture_load_complete": True, "canonical_state_match": True})
            elif scenario in ("accelerated_day_replay", "peak_concurrency"):
                experiment_outcomes.update({"fixed_window_complete": True, "canonical_state_match": True})
            elif scenario == "dedupe_conflict":
                experiment_outcomes.update({"transaction_semantics": "PASS", "canonical_state_match": True})
            elif scenario == "recompute":
                experiment_outcomes.update({"recompute_complete": True, "canonical_state_match": True})
            else:
                experiment_outcomes.update({"restore_attempted": True, "restored_state_match": True})
            summary = {"schema_version": 1, "candidate_id": candidate_id, "provider": "D1",
                "adapter": "workers-d1", "runtime_mode": "cloud", "plan_version": screening.PROVIDER_PLAN_VERSION,
                "plan_sha256": plan_sha, "scenario": scenario, "scale": "L", "repetition": 1,
                "series_id": series_id,
                "runner_source_sha256": screening.expected_runner_source_sha256("workers-d1"),
                "status": "PASS", "error_count": 0, "canonical_state_match": True,
                "authority_revocation_match": True, "unsupported_metrics": [],
                "experiment_outcomes": experiment_outcomes,
                "metrics": metrics, "raw_evidence_receipt": raw_receipt}
            summary_receipt = self.write_json_receipt(f"summaries/{scenario}.json", summary)
            candidate["profiles"].append({"scenario": scenario, "scale": "L", "repetition": 1,
                "series_id": series_id,
                "plan_version": screening.PROVIDER_PLAN_VERSION, "plan_sha256": plan_sha,
                "summary_receipt": summary_receipt})
        return candidate

    def test_plan_is_deterministic_and_has_twelve_ordered_local_l_series(self):
        first = screening.screening_manifest()
        self.assertEqual(first, screening.screening_manifest())
        self.assertEqual(first["series_count"], 12)
        self.assertEqual(first["provider_series_count"], 0)
        self.assertEqual({item["scale"] for item in first["series"]}, {"L"})
        self.assertEqual({item["runtime"] for item in first["series"]}, set(screening.LOCAL_RUNTIMES))
        self.assertEqual(first["series"], [
            {"runtime": runtime, "scenario": scenario, "scale": "L", "repetition": 1}
            for runtime in screening.LOCAL_RUNTIMES for scenario in screening.SCENARIOS])

    def test_provider_plan_has_eighteen_potential_l_slots_but_admits_none(self):
        plan = screening.provider_screening_manifest()
        self.assertEqual(plan, screening.provider_screening_manifest())
        self.assertEqual(plan["plan_version"], screening.PROVIDER_PLAN_VERSION)
        self.assertEqual(len(plan["potential_provider_profile_slots"]), 18)
        self.assertEqual(plan["profiles_per_admitted_candidate"], 6)
        self.assertEqual(plan["potential_series_counts"], [6, 12, 18])
        self.assertEqual(plan["current_admitted_candidates"], 0)
        self.assertTrue(all(profile["scale"] == "L" for profile in plan["potential_provider_profile_slots"]))

    def test_phase_a_contains_only_safe_execution_admission_gates(self):
        self.assertEqual(set(screening.MANDATORY_GATES), {
            "zero_cost", "quotas", "isolation", "resource_bounds", "operational_telemetry",
            "runner_continuity", "evidence_readback"})
        self.assertNotIn("compatibility", screening.MANDATORY_GATES)
        self.assertNotIn("transactions", screening.MANDATORY_GATES)
        self.assertNotIn("independent_backup_restore", screening.MANDATORY_GATES)

    def test_cloud_profile_matrix_is_fail_closed_and_separates_budget_from_missing_runner(self):
        rows = screening.current_cloud_profile_matrix()
        self.assertEqual(len(rows), 18)
        self.assertTrue(all(row["provider_calls"] == 0 and row["measurement_series"] == 0 for row in rows))
        d1 = [row for row in rows if row["provider"] == "D1"]
        self.assertTrue(all(row["status"] == "FAIL" for row in d1))
        self.assertTrue(all("139300" in row["reason"] and "15000" in row["reason"] for row in d1))
        turso = [row for row in rows if row["provider"] == "TURSO"]
        self.assertTrue(all(row["status"] == "FAIL" for row in turso))
        self.assertTrue(all("100000" in row["reason"] for row in turso))
        neon = [row for row in rows if row["provider"] == "NEON"]
        self.assertTrue(all(row["status"] == "INCONCLUSIVE" for row in neon))
        self.assertTrue(any("code path exists" in row["reason"] for row in neon))

    def test_unverified_phase_a_statuses_are_inconclusive_but_proven_fail_is_fail(self):
        claimed = {name: "FAIL" if name == "zero_cost" else "PASS" for name in screening.MANDATORY_GATES}
        self.assertEqual(screening.evaluate_gate_vector(claimed, self.root, "synthetic-D1"), "INCONCLUSIVE")
        gates = self.phase_a_gates(fail_gate="zero_cost")
        self.assertEqual(screening.evaluate_gate_vector(gates, self.root, "synthetic-D1"), "FAIL")

        expired = self.phase_a_gates(fail_gate="zero_cost")
        old, _ = screening.verified_json_receipt(expired["zero_cost"], self.root)
        old["fresh_until_utc"] = "2026-01-01T00:00:00Z"
        expired["zero_cost"] = self.write_json_receipt("phase-a/expired.json", old)
        self.assertEqual(screening.evaluate_gate_vector(expired, self.root, "synthetic-D1"), "INCONCLUSIVE")

    def test_owner_review_requires_exact_six_named_profiles_and_verified_files(self):
        candidate = self.candidate_with_six_profiles()
        result = screening.deterministic_owner_recommendation([candidate], self.root)
        self.assertEqual(result["status"], "NO_RECOMMENDATION")
        self.assertEqual(result["shortlist"], [])
        self.assertEqual(result["candidate_evaluations"][0]["reason"],
                         "preflight_evidence_missing_or_scope_mismatch:load_l")
        for profile in candidate["profiles"]:
            self.assertEqual(screening.evaluate_screen_profile(candidate, profile, self.root)[0], "PASS")

        count_only = dict(candidate, profiles=[], completed_screen_series=6,
                          required_screen_series=6, required_metrics_complete=True)
        self.assertEqual(screening.evaluate_candidate_screen(count_only, self.root)["status"], "INCONCLUSIVE")

        duplicate = dict(candidate, profiles=candidate["profiles"][:-1] + [candidate["profiles"][0]])
        self.assertEqual(screening.evaluate_candidate_screen(duplicate, self.root)["reason"],
                         "profile_order_names_missing_or_duplicate")
        shuffled = dict(candidate, profiles=list(reversed(candidate["profiles"])))
        self.assertEqual(screening.evaluate_candidate_screen(shuffled, self.root)["reason"],
                         "profile_order_names_missing_or_duplicate")

        local = dict(candidate, runtime_mode="local")
        self.assertEqual(screening.evaluate_candidate_screen(local, self.root)["status"], "INCONCLUSIVE")

    def test_missing_metrics_and_bad_size_sha_cannot_select(self):
        missing = self.candidate_with_six_profiles()
        row = missing["profiles"][0]
        summary, _ = screening.verified_json_receipt(row["summary_receipt"], self.root)
        summary["metrics"].pop("network_bytes")
        row["summary_receipt"] = self.write_json_receipt("summaries/changed.json", summary)
        self.assertEqual(screening.evaluate_candidate_screen(missing, self.root)["status"], "INCONCLUSIVE")

        bad_hash = self.candidate_with_six_profiles()
        bad_hash["profiles"][0]["summary_receipt"]["sha256"] = "0" * 64
        self.assertEqual(screening.evaluate_candidate_screen(bad_hash, self.root)["status"], "INCONCLUSIVE")

        bad_source = self.candidate_with_six_profiles()
        row = bad_source["profiles"][0]
        summary, _ = screening.verified_json_receipt(row["summary_receipt"], self.root)
        summary["runner_source_sha256"] = "0" * 64
        row["summary_receipt"] = self.write_json_receipt("summaries/wrong-runner.json", summary)
        self.assertEqual(screening.evaluate_candidate_screen(bad_source, self.root)["status"], "INCONCLUSIVE")

    def test_cloud_route_reports_exact_missing_capability_without_launch(self):
        candidate = self.candidate_with_six_profiles()
        candidate["gates"] = self.phase_a_gates(fail_gate=None)
        route = screening.cloud_screen_route(candidate,
            {"scenario": "load_l", "scale": "L", "repetition": 1,
             "plan_version": screening.PROVIDER_PLAN_VERSION,
             "plan_sha256": screening.provider_screening_plan_sha(), "series_id": "synthetic-screen-load-r1"}, self.root)
        self.assertEqual(route["status"], "FAIL")
        self.assertIn("139300", route["reason"])
        self.assertIn("15000", route["reason"])
        self.assertEqual(route["provider_calls"], 0)

        candidate["provider"] = "NEON"
        candidate["adapter"] = "workers-neon"
        p_profile = {"scenario": "peak_concurrency", "scale": "L", "repetition": 1,
            "plan_version": screening.PROVIDER_PLAN_VERSION,
            "plan_sha256": screening.provider_screening_plan_sha(), "series_id": "synthetic-screen-peak-r1"}
        route = screening.cloud_screen_route(candidate, p_profile, self.root)
        self.assertEqual(route["status"], "READY")
        self.assertEqual(route["runner"], "screening.dispatch_cloud_screen_profile")
        self.assertEqual(route["provider_calls"], 0)

        d2_profile = dict(p_profile, scenario="dedupe_conflict")
        d2_profile["series_id"] = "synthetic-screen-d2-r1"
        route = screening.cloud_screen_route(candidate, d2_profile, self.root)
        self.assertEqual(route["status"], "READY")
        self.assertEqual(route["runner"], "screening.dispatch_cloud_screen_profile")
        self.assertEqual(route["provider_calls"], 0)

        for scenario in ("accelerated_day_replay", "recompute", "recovery", "load_l", "peak_concurrency"):
            route = screening.cloud_screen_route(candidate, dict(p_profile, scenario=scenario,
                series_id=f"synthetic-screen-{scenario}-r1"), self.root)
            self.assertEqual(route["status"], "READY")
            self.assertEqual(route["provider_adapter_available"], "workers-neon")
            self.assertEqual(route["provider_calls"], 0)

    def test_existing_p_s_dispatch_rechecks_preflight_and_never_calls_provider_on_block(self):
        import harness
        candidate = self.candidate_with_six_profiles()
        _, _, _, manifest_bytes = harness.verify_p_cloud_preflight_manifest(1)
        request = {"scenario": "P", "scale": "S", "repetition": 1,
            "series_id": "P-S-workers-d1-r1-screening-test",
            "manifest_sha256": screening.digest(manifest_bytes)}
        claims = {"schema_version": 1, "provider": "D1", "scenario": "P", "scale": "S", "repetition": 1}
        with patch.object(screening.subprocess, "run") as runner:
            result = screening.dispatch_existing_cloud_p_s(candidate, request, self.root, claims, self.root)
        self.assertFalse(result["launched"])
        self.assertEqual(result["status"], "INCONCLUSIVE")
        self.assertEqual(result["provider_calls"], 0)
        runner.assert_not_called()

    def test_cloud_screen_dispatch_fails_closed_before_network_without_gate_receipts(self):
        candidate = self.candidate_with_six_profiles()
        candidate["provider"] = "NEON"
        candidate["adapter"] = "workers-neon"
        candidate["gates"] = {}
        profile = {"scenario": "dedupe_conflict", "scale": "L", "repetition": 1,
            "plan_version": screening.PROVIDER_PLAN_VERSION,
            "plan_sha256": screening.provider_screening_plan_sha(), "series_id": "synthetic-screen-d2-r1"}
        result = screening.dispatch_cloud_screen_profile(candidate, profile, self.root, {}, self.root)
        self.assertEqual(result["status"], "INCONCLUSIVE")
        self.assertFalse(result["launched"])
        self.assertEqual(result["provider_calls"], 0)
        self.assertEqual(result["reason"], "phase_a_not_verified_pass")

    def test_d1_and_turso_l_screen_fail_on_fixed_budget_before_any_worker_call(self):
        candidate = self.candidate_with_six_profiles()
        profile = {"scenario": "load_l", "scale": "L", "repetition": 1,
            "plan_version": screening.PROVIDER_PLAN_VERSION,
            "plan_sha256": screening.provider_screening_plan_sha(), "series_id": "synthetic-screen-load-r1"}
        for provider, adapter in (("D1", "workers-d1"), ("TURSO", "workers-turso")):
            candidate.update({"provider": provider, "adapter": adapter})
            result = screening.dispatch_cloud_screen_profile(candidate, profile, self.root, {}, self.root)
            self.assertEqual(result["status"], "FAIL")
            self.assertFalse(result["launched"])
            self.assertEqual(result["provider_calls"], 0)
            self.assertIn("fixed_L_fixture", result["reason"])

    def test_candidate_fail_is_not_collapsed_into_inconclusive(self):
        candidate = self.candidate_with_six_profiles()
        candidate["gates"] = self.phase_a_gates(fail_gate="isolation")
        result = screening.evaluate_candidate_screen(candidate, self.root)
        self.assertEqual(result["phase_a"], "FAIL")
        self.assertEqual(result["status"], "FAIL")

        measured = self.candidate_with_six_profiles()
        row = measured["profiles"][0]
        summary, _ = screening.verified_json_receipt(row["summary_receipt"], self.root)
        summary["status"] = "FAIL"
        row["summary_receipt"] = self.write_json_receipt("summaries/fail.json", summary)
        result = screening.evaluate_candidate_screen(measured, self.root)
        self.assertEqual(result["status"], "FAIL")

    def test_transaction_and_recovery_results_are_outcomes_not_phase_a_gates(self):
        candidate = self.candidate_with_six_profiles()
        self.assertNotIn("transaction_semantics", screening.MANDATORY_GATES)
        self.assertNotIn("restore_attempted", screening.MANDATORY_GATES)
        d2 = next(profile for profile in candidate["profiles"] if profile["scenario"] == "dedupe_conflict")
        summary, _ = screening.verified_json_receipt(d2["summary_receipt"], self.root)
        summary["experiment_outcomes"]["transaction_semantics"] = "FAIL"
        d2["summary_receipt"] = self.write_json_receipt("summaries/d2-failed.json", summary)
        self.assertEqual(screening.evaluate_screen_profile(candidate, d2, self.root)[:2],
            ("FAIL", "experiment_outcome_failed:transaction_semantics"))

        recovery = next(profile for profile in candidate["profiles"] if profile["scenario"] == "recovery")
        summary, _ = screening.verified_json_receipt(recovery["summary_receipt"], self.root)
        del summary["experiment_outcomes"]["restore_attempted"]
        recovery["summary_receipt"] = self.write_json_receipt("summaries/recovery-incomplete.json", summary)
        self.assertEqual(screening.evaluate_screen_profile(candidate, recovery, self.root)[:2],
            ("INCONCLUSIVE", "experiment_outcome_missing_or_invalid:restore_attempted"))


if __name__ == "__main__":
    unittest.main()
