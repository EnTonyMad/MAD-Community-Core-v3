import unittest

import screening


class AcceleratedScreenTests(unittest.TestCase):
    def test_plan_is_deterministic_and_has_twelve_local_l_series(self):
        first = screening.screening_manifest()
        second = screening.screening_manifest()
        self.assertEqual(first, second)
        self.assertEqual(first["series_count"], 12)
        self.assertEqual(first["provider_series_count"], 0)
        self.assertEqual({item["scale"] for item in first["series"]}, {"L"})
        self.assertEqual({item["runtime"] for item in first["series"]}, set(screening.LOCAL_RUNTIMES))
        self.assertEqual({item["scenario"] for item in first["series"]}, set(screening.SCENARIOS))
        self.assertEqual(first["series"], [
            {"runtime": runtime, "scenario": scenario, "scale": "L", "repetition": 1}
            for runtime in screening.LOCAL_RUNTIMES for scenario in screening.SCENARIOS])
        self.assertEqual(first["accelerated_day"]["wall_clock_seconds"], 60)
        self.assertIn("not long-duration operation", first["accelerated_day"]["interpretation"])

    def test_unknown_provider_gates_cannot_enter_stage_b(self):
        status = screening.current_provider_gate_status()
        self.assertEqual(set(status), set(screening.PROVIDER_CANDIDATES))
        for candidate in status.values():
            self.assertFalse(candidate["stage_b_authorized"])
            self.assertTrue(all(value == "INCONCLUSIVE" for value in candidate["gates"].values()))
        self.assertEqual(screening.evaluate_gate_vector(None), "INCONCLUSIVE")
        self.assertEqual(screening.deterministic_owner_recommendation([
            {"candidate_id": "D1", "gates": None, "completed_screen_series": 0,
             "required_screen_series": 6, "required_metrics_complete": False, "latency_p95_ns": None}
        ])["status"], "NO_RECOMMENDATION")

    def test_owner_review_order_is_deterministic_only_with_complete_synthetic_proof(self):
        passing = {gate: "PASS" for gate in screening.MANDATORY_GATES}
        fixture = [
            {"candidate_id": "synthetic-slow", "gates": passing, "completed_screen_series": 6,
             "required_screen_series": 6, "required_metrics_complete": True, "latency_p95_ns": 20},
            {"candidate_id": "synthetic-fast", "gates": passing, "completed_screen_series": 6,
             "required_screen_series": 6, "required_metrics_complete": True, "latency_p95_ns": 10},
        ]
        result = screening.deterministic_owner_recommendation(fixture)
        self.assertEqual(result["status"], "OWNER_REVIEW_ONLY")
        self.assertEqual(result["shortlist"], ["synthetic-fast"])
        fixture[1]["required_metrics_complete"] = False
        self.assertEqual(screening.deterministic_owner_recommendation(fixture)["shortlist"], ["synthetic-slow"])

    def test_resume_recognizes_legacy_complete_summary_only_with_raw_readback(self):
        legacy = {"status": "PASS_LOCAL_SCREEN", "operation_count": 1}
        self.assertTrue(screening.summary_is_completed(legacy, True))
        self.assertFalse(screening.summary_is_completed(legacy, False))
        self.assertFalse(screening.summary_is_completed(
            {"status": "INCONCLUSIVE", "measurement_series_completed": False}, True))


if __name__ == "__main__":
    unittest.main()
