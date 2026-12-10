#!/usr/bin/env python3
"""Additive, local-only MAD-02.1.3 infrastructure screening v1.

This is a synthetic preselection harness. It never calls provider adapters and
cannot promote local emulators to cloud-provider evidence.
"""
from __future__ import annotations

import argparse
import csv
import fcntl
import hashlib
import json
import math
import os
import platform
import random
import re
import resource
import shutil
import statistics
import subprocess
import sys
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path

import harness as h
import continuity

BASELINE = h.BASELINE
SEED = h.SEED
PLAN_VERSION = "MAD-02.1.3-B-INFRA-SCREEN-v1"
PROVIDER_PLAN_VERSION = "MAD-02.1.3-B-INFRA-CLOUD-SCREEN-v1"
RUN_SECONDS_FOR_VIRTUAL_DAY = 60
LOCAL_RUNTIMES = ("d1-local-emulation", "libsql-local")
PROVIDER_CANDIDATES = ("D1", "TURSO", "NEON")
PROVIDER_ADAPTERS = {"D1": "workers-d1", "TURSO": "workers-turso", "NEON": "workers-neon"}
# Stage A is limited to evidence needed to run safely. Workload compatibility,
# transaction semantics, portability, autonomy and candidate backup/restore are
# experiment outcomes; requiring them here would make a candidate's result a
# precondition to measuring that result.
MANDATORY_GATES = ("zero_cost", "quotas", "isolation", "resource_bounds",
    "operational_telemetry", "runner_continuity", "evidence_readback")
SCENARIOS = ("load_l", "accelerated_day_replay", "peak_concurrency",
             "dedupe_conflict", "recompute", "recovery")
SCREENING_TO_PREFLIGHT = {"load_l": "D1", "accelerated_day_replay": "D1",
    "peak_concurrency": "P", "dedupe_conflict": "D2",
    "recompute": "D3", "recovery": "D4"}
SCREEN_REQUIRED_METRICS = ("cpu_seconds", "peak_ram_bytes", "latency_p95_ns",
    "read_write_amplification", "quota_units", "storage_bytes", "network_bytes")
L_FIXTURE_RECORDS = sum(h.SIZES["L"][:7])

EXPERIMENTAL_OUTCOMES = ("workload_compatibility", "transaction_semantics", "performance",
    "recovery_and_rto", "portability", "autonomous_operation")
PROFILE_OUTCOME_REQUIREMENTS = {
    "load_l": {"workload_compatible": True, "fixture_load_complete": True,
        "canonical_state_match": True},
    "accelerated_day_replay": {"workload_compatible": True, "fixed_window_complete": True,
        "canonical_state_match": True},
    "peak_concurrency": {"workload_compatible": True, "fixed_window_complete": True,
        "canonical_state_match": True},
    "dedupe_conflict": {"workload_compatible": True, "transaction_semantics": "PASS",
        "canonical_state_match": True},
    "recompute": {"workload_compatible": True, "recompute_complete": True,
        "canonical_state_match": True},
    "recovery": {"workload_compatible": True, "restore_attempted": True,
        "restored_state_match": True},
}


def utc():
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def bytes_for(value) -> bytes:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()


def screening_manifest():
    series = [{"runtime": runtime, "scenario": scenario, "scale": "L", "repetition": 1}
              for runtime in LOCAL_RUNTIMES for scenario in SCENARIOS]
    return {
        "plan": PLAN_VERSION, "baseline": BASELINE, "seed": SEED,
        "purpose": "local-emulator harness validation only; not cloud-candidate evidence",
        "series_count": len(series), "series": series,
        "provider_candidates": list(PROVIDER_CANDIDATES),
        "provider_series_count": 0,
        "series_metrics": ["process_cpu_seconds", "sampled_process_peak_rss_bytes", "latency_ns",
            "adapter_statement_amplification", "local_storage_bytes", "canonical_state_sha256",
            "recovery_rto_seconds", "replayed_event_count", "quota_units", "network_bytes",
            "physical_rows_read", "physical_rows_written"],
        "unavailable_local_metrics_are_null": True,
        "accelerated_day": {"simulated_seconds": 86400, "wall_clock_seconds": RUN_SECONDS_FOR_VIRTUAL_DAY,
            "speedup": 86400 / RUN_SECONDS_FOR_VIRTUAL_DAY,
            "interpretation": "synthetic accelerated replay; not long-duration operation"},
        "peak_concurrency": 50,
        "long_protocol_repeats_required_after_preselection": 3,
        "full_acceptance_criteria_unchanged": ["$0", "RPO<=24h", "RTO<=4h", "30-day autonomy",
            "recovery witness", "FG-01..FG-07"],
    }


def provider_screening_manifest():
    """Potential cloud screen only; no candidate is admitted by this manifest."""
    profiles = [{"provider": provider, "adapter": PROVIDER_ADAPTERS[provider],
        "scenario": scenario, "scale": "L", "repetition": 1,
        "order": provider_index * len(SCENARIOS) + scenario_index + 1}
        for provider_index, provider in enumerate(PROVIDER_CANDIDATES)
        for scenario_index, scenario in enumerate(SCENARIOS)]
    return {"plan_version": PROVIDER_PLAN_VERSION, "baseline": BASELINE, "seed": SEED,
        "purpose": "potential provider preselection schedule; admission requires independently verified Phase A",
        "profiles_per_admitted_candidate": len(SCENARIOS), "profile_names_in_order": list(SCENARIOS),
        "candidate_order": list(PROVIDER_CANDIDATES), "potential_provider_profile_slots": profiles,
        "potential_series_counts": [6, 12, 18], "current_admitted_candidates": 0,
        "current_provider_series": 0, "local_runtimes_eligible": False,
        "full_protocol_and_acceptance_criteria_unchanged": True}


def provider_screening_plan_sha():
    return digest(bytes_for(provider_screening_manifest()))


def expected_runner_source_sha256(adapter):
    if adapter not in PROVIDER_ADAPTERS.values():
        return None
    root = Path(__file__).parent
    sources = {name: digest((root / name).read_bytes())
               for name in ("harness.py", "workers/worker.mjs")}
    return digest(bytes_for(sources))


def current_provider_gate_status():
    return {candidate: {"status": "INCONCLUSIVE", "gates": {gate: "INCONCLUSIVE" for gate in MANDATORY_GATES},
        "blockers": [
            "account_quota_and_paid_fallback_not_verified",
            "exact_isolated_resource_binding_not_verified",
            "authoritative_stop_before_next_operation_telemetry_not_available",
            "trusted_runner_lifetime_and_session_independence_not_attested",
            "runner_accessible_private_sink_and_independent_byte_readback_not_available",
        ], "stage_b_authorized": False} for candidate in PROVIDER_CANDIDATES}


def current_cloud_profile_matrix():
    """Current technical disposition, without launch, provider call or result claim."""
    rows = []
    for provider in PROVIDER_CANDIDATES:
        for scenario in SCENARIOS:
            if provider == "D1":
                status = "FAIL"
                reason = (f"protocol budget cannot admit the mandatory L seed: {L_FIXTURE_RECORDS} logical records "
                    "exceed the unchanged D1 per-series rows_written cap of 15000 before scenario operations")
            elif provider == "TURSO":
                status = "FAIL"
                reason = (f"protocol budget cannot admit the mandatory L seed: {L_FIXTURE_RECORDS} canonical rows "
                    "exceed the unchanged Turso per-series rows_written cap of 100000 before scenario operations")
            else:
                status = "INCONCLUSIVE"
                reason = {
                    "load_l": "Workers L-load code path exists; safe account/quota/telemetry/continuity/read-back evidence is not admitted",
                    "accelerated_day_replay": "Workers 60-second replay code path exists; safe account/quota/telemetry/continuity/read-back evidence is not admitted",
                    "peak_concurrency": "Workers L peak orchestration code path exists; safe account/quota/telemetry/continuity/read-back evidence is not admitted",
                    "dedupe_conflict": "Workers D2 screen code path exists; transaction outcome and safe execution admission are not measured",
                    "recompute": "Workers D3 screen code path exists; safe execution admission is not verified",
                    "recovery": "Workers D4 path requires a separate owner-bound empty restore resource and safe execution admission; neither is currently proven",
                }[scenario]
            rows.append({"provider": provider, "adapter": PROVIDER_ADAPTERS[provider],
                "scenario": scenario, "scale": "L", "status": status, "reason": reason,
                "provider_calls": 0, "measurement_series": 0})
    return rows


def verified_receipt_file(receipt, evidence_root):
    """Stream-check a file's actual byte count and SHA without trusting the receipt."""
    if not isinstance(receipt, dict) or set(receipt) != {"path", "size_bytes", "sha256"}:
        return None, "receipt_missing_or_invalid"
    rel = receipt.get("path")
    if not isinstance(rel, str) or not rel or Path(rel).is_absolute() or ".." in Path(rel).parts:
        return None, "receipt_path_invalid"
    root = Path(evidence_root).resolve()
    candidate_path = root / rel
    current = root
    for component in Path(rel).parts:
        current = current / component
        if current.is_symlink():
            return None, "receipt_symlink_not_allowed"
    path = candidate_path.resolve()
    try:
        path.relative_to(root)
        if path.is_symlink() or not path.is_file():
            return None, "receipt_file_missing_or_invalid"
        stat_size = path.stat().st_size
        hasher = hashlib.sha256()
        counted = 0
        with path.open("rb") as stream:
            while True:
                chunk = stream.read(1024 * 1024)
                if not chunk:
                    break
                counted += len(chunk)
                hasher.update(chunk)
    except (OSError, ValueError):
        return None, "receipt_file_unreadable"
    if (stat_size != counted or not isinstance(receipt.get("size_bytes"), int) or receipt["size_bytes"] != counted
            or not isinstance(receipt.get("sha256"), str)
            or receipt["sha256"].lower() != hasher.hexdigest()):
        return None, "receipt_size_or_sha_mismatch"
    return path, None


def verified_receipt_bytes(receipt, evidence_root, max_bytes=1024 * 1024):
    path, error = verified_receipt_file(receipt, evidence_root)
    if error:
        return None, error
    try:
        if path.stat().st_size > max_bytes:
            return None, "receipt_document_oversize"
        return path.read_bytes(), None
    except OSError:
        return None, "receipt_file_unreadable"


def verified_json_receipt(receipt, evidence_root):
    data, error = verified_receipt_bytes(receipt, evidence_root)
    if error:
        return None, error
    try:
        value = json.loads(data)
    except (json.JSONDecodeError, UnicodeDecodeError):
        return None, "receipt_json_invalid"
    return (value, None) if isinstance(value, dict) else (None, "receipt_json_not_object")


def parse_utc_timestamp(value):
    if not isinstance(value, str):
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None or parsed.utcoffset() is None:
        return None
    return parsed.astimezone(timezone.utc)


def evaluate_gate_vector(gates, evidence_root=None, candidate_id=None):
    """Derive safe execution admission from evidence receipts; bare statuses never count."""
    if not isinstance(gates, dict) or set(gates) != set(MANDATORY_GATES) or evidence_root is None:
        return "INCONCLUSIVE"
    verdicts = []
    for gate_name in MANDATORY_GATES:
        receipt, error = verified_json_receipt(gates.get(gate_name), evidence_root)
        if error:
            verdicts.append("INCONCLUSIVE")
            continue
        if (receipt.get("schema_version") != 1 or receipt.get("candidate_id") != candidate_id
                or receipt.get("gate") != gate_name or receipt.get("status") not in ("PASS", "FAIL")
                or not isinstance(receipt.get("source_url"), str) or not receipt["source_url"].startswith("https://")
                or not isinstance(receipt.get("resource_scope"), str) or not receipt["resource_scope"]):
            verdicts.append("INCONCLUSIVE")
            continue
        observed_at = parse_utc_timestamp(receipt.get("observed_at_utc"))
        fresh_until = parse_utc_timestamp(receipt.get("fresh_until_utc"))
        now = datetime.now(timezone.utc)
        if observed_at is None or fresh_until is None or observed_at > now or fresh_until <= now:
            verdicts.append("INCONCLUSIVE")
            continue
        verdicts.append(receipt["status"])
    if "FAIL" in verdicts:
        return "FAIL"
    if len(verdicts) == len(MANDATORY_GATES) and all(x == "PASS" for x in verdicts):
        return "PASS"
    return "INCONCLUSIVE"


def _metric_number(metrics, key, *, integer=False, positive=False):
    value = metrics.get(key) if isinstance(metrics, dict) else None
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        return False
    if value < 0 or (positive and value <= 0):
        return False
    return not integer or isinstance(value, int)


def evaluate_screen_profile(candidate, profile, evidence_root):
    """Validate one named profile against immutable summary and raw file receipts."""
    expected_plan_sha = provider_screening_plan_sha()
    if (not isinstance(profile, dict) or profile.get("scenario") not in SCENARIOS
            or profile.get("scale") != "L" or profile.get("repetition") != 1
            or profile.get("plan_version") != PROVIDER_PLAN_VERSION or profile.get("plan_sha256") != expected_plan_sha):
        return "INCONCLUSIVE", "profile_identity_or_plan_mismatch", None
    summary, error = verified_json_receipt(profile.get("summary_receipt"), evidence_root)
    if error:
        return "INCONCLUSIVE", error, None
    expected_runtime = PROVIDER_ADAPTERS.get(candidate.get("provider"))
    if (candidate.get("runtime_mode") != "cloud" or candidate.get("adapter") != expected_runtime
            or summary.get("schema_version") != 1
            or summary.get("candidate_id") != candidate.get("candidate_id")
            or summary.get("provider") != candidate.get("provider")
            or summary.get("adapter") != expected_runtime or summary.get("runtime_mode") != "cloud"
            or summary.get("plan_version") != PROVIDER_PLAN_VERSION or summary.get("plan_sha256") != expected_plan_sha
            or summary.get("scenario") != profile["scenario"] or summary.get("scale") != "L"
            or summary.get("repetition") != 1 or not isinstance(profile.get("series_id"), str)
            or not profile["series_id"] or summary.get("series_id") != profile["series_id"]
            or summary.get("runner_source_sha256") != expected_runner_source_sha256(expected_runtime)):
        return "INCONCLUSIVE", "summary_candidate_runtime_or_profile_mismatch", summary
    raw_receipt = summary.get("raw_evidence_receipt")
    _, raw_error = verified_receipt_file(raw_receipt, evidence_root)
    if raw_error:
        return "INCONCLUSIVE", "raw_" + raw_error, summary
    status = summary.get("status")
    if status == "FAIL":
        return "FAIL", "evidence_summary_reports_fail", summary
    if status != "PASS":
        return "INCONCLUSIVE", "evidence_summary_not_pass", summary
    metrics = summary.get("metrics")
    error_count = summary.get("error_count")
    if isinstance(error_count, int) and not isinstance(error_count, bool) and error_count > 0:
        return "FAIL", "unexpected_errors_reported", summary
    if isinstance(error_count, bool) or error_count != 0:
        return "INCONCLUSIVE", "error_count_missing_or_invalid", summary
    if summary.get("canonical_state_match") is False or summary.get("authority_revocation_match") is False:
        return "FAIL", "oracle_or_authority_mismatch", summary
    if summary.get("canonical_state_match") is not True or summary.get("authority_revocation_match") is not True:
        return "INCONCLUSIVE", "oracle_or_authority_evidence_missing", summary
    experiment = summary.get("experiment_outcomes")
    if not isinstance(experiment, dict):
        return "INCONCLUSIVE", "experiment_outcomes_missing", summary
    for field, expected in PROFILE_OUTCOME_REQUIREMENTS[profile["scenario"]].items():
        value = experiment.get(field)
        if value is False or value == "FAIL":
            return "FAIL", f"experiment_outcome_failed:{field}", summary
        if type(value) is not type(expected) or value != expected:
            return "INCONCLUSIVE", f"experiment_outcome_missing_or_invalid:{field}", summary
    if summary.get("unsupported_metrics") != []:
        return "INCONCLUSIVE", "required_metrics_unsupported", summary
    for key in SCREEN_REQUIRED_METRICS:
        if not _metric_number(metrics, key, integer=key in ("peak_ram_bytes", "latency_p95_ns", "storage_bytes", "network_bytes"),
                              positive=key in ("peak_ram_bytes", "latency_p95_ns")):
            return "INCONCLUSIVE", "required_metric_missing_or_invalid:" + key, summary
    if profile["scenario"] == "recovery" and not _metric_number(metrics, "rto_seconds"):
        return "INCONCLUSIVE", "required_metric_missing_or_invalid:rto_seconds", summary
    return "PASS", "complete_verified_profile", summary


def evaluate_candidate_screen(candidate, evidence_root):
    candidate_id = candidate.get("candidate_id") if isinstance(candidate, dict) else None
    if not isinstance(candidate, dict) or candidate.get("provider") not in PROVIDER_CANDIDATES:
        return {"status": "INCONCLUSIVE", "reason": "candidate_identity_missing_or_invalid"}
    phase_a = evaluate_gate_vector(candidate.get("gates"), evidence_root, candidate_id)
    if phase_a == "FAIL":
        return {"candidate_id": candidate_id, "phase_a": phase_a, "status": "FAIL",
                "reason": "verified_mandatory_gate_failed"}
    if phase_a != "PASS":
        return {"candidate_id": candidate_id, "phase_a": phase_a, "status": "INCONCLUSIVE",
                "reason": "mandatory_phase_a_evidence_missing_or_invalid"}
    if (candidate.get("plan_version") != PROVIDER_PLAN_VERSION
            or candidate.get("plan_sha256") != provider_screening_plan_sha()
            or candidate.get("runtime_mode") != "cloud"
            or candidate.get("adapter") != PROVIDER_ADAPTERS[candidate["provider"]]):
        return {"candidate_id": candidate_id, "phase_a": phase_a, "status": "INCONCLUSIVE",
                "reason": "candidate_plan_adapter_or_local_mode_mismatch"}
    profiles = candidate.get("profiles")
    if not isinstance(profiles, list) or len(profiles) != len(SCENARIOS):
        return {"candidate_id": candidate_id, "phase_a": phase_a, "status": "INCONCLUSIVE",
                "reason": "requires_exactly_six_named_profiles"}
    names = [profile.get("scenario") if isinstance(profile, dict) else None for profile in profiles]
    if len(profiles) != len(SCENARIOS) or names != list(SCENARIOS):
        return {"candidate_id": candidate_id, "phase_a": phase_a, "status": "INCONCLUSIVE",
                "reason": "profile_order_names_missing_or_duplicate"}
    series_ids = [profile.get("series_id") if isinstance(profile, dict) else None for profile in profiles]
    if (any(not isinstance(series_id, str) or not series_id for series_id in series_ids)
            or len(set(series_ids)) != len(SCENARIOS)):
        return {"candidate_id": candidate_id, "phase_a": phase_a, "status": "INCONCLUSIVE",
                "reason": "profile_series_ids_missing_or_duplicate"}
    evaluated = []
    for profile in profiles:
        status, reason, summary = evaluate_screen_profile(candidate, profile, evidence_root)
        evaluated.append({"scenario": profile["scenario"], "status": status, "reason": reason,
                          "metrics": summary.get("metrics") if summary and status == "PASS" else None})
    if any(row["status"] == "FAIL" for row in evaluated):
        overall = "FAIL"
        return {"candidate_id": candidate_id, "phase_a": phase_a, "status": overall,
                "profiles": evaluated, "reason": "verified_profile_failure"}
    if not all(row["status"] == "PASS" for row in evaluated):
        overall = "INCONCLUSIVE"
        return {"candidate_id": candidate_id, "phase_a": phase_a, "status": overall,
                "profiles": evaluated, "reason": "six_profile_evidence_incomplete"}
    from cloud_preflight import evaluate_preflight
    for profile in profiles:
        preflight_scenario = SCREENING_TO_PREFLIGHT.get(profile["scenario"])
        if preflight_scenario is None:
            return {"candidate_id": candidate_id, "phase_a": phase_a, "status": "INCONCLUSIVE",
                "profiles": evaluated, "reason": f"no_existing_preflight_contract_for:{profile['scenario']}"}
        claims = profile.get("preflight_claims")
        if (not isinstance(claims, dict) or claims.get("provider") != candidate["provider"]
                or claims.get("scenario") != preflight_scenario or claims.get("scale") != "L"
                or claims.get("repetition") != 1):
            return {"candidate_id": candidate_id, "phase_a": phase_a, "status": "INCONCLUSIVE",
                "profiles": evaluated, "reason": f"preflight_evidence_missing_or_scope_mismatch:{profile['scenario']}"}
        gate = evaluate_preflight(claims)
        if gate.get("launch_permitted") is not True:
            return {"candidate_id": candidate_id, "phase_a": phase_a, "status": "INCONCLUSIVE",
                "profiles": evaluated, "reason": f"provider_preflight_blocked:{profile['scenario']}",
                "preflight_blockers": gate.get("blockers", [])}
    overall = "PASS"
    return {"candidate_id": candidate_id, "phase_a": phase_a, "status": overall,
            "profiles": evaluated, "reason": None if overall == "PASS" else "six-profile-evidence-incomplete_or_failed"}


def deterministic_owner_recommendation(candidate_results, evidence_root):
    """Shortlist only fully verified cloud candidates; do not infer ranking from supplied counts."""
    evaluated = [evaluate_candidate_screen(item, evidence_root) for item in candidate_results]
    eligible = sorted(x["candidate_id"] for x in evaluated if x.get("status") == "PASS")
    if not eligible:
        return {"status": "NO_RECOMMENDATION", "shortlist": [], "candidate_evaluations": evaluated,
                "reason": "no cloud candidate has seven verified safe-admission gates and six complete named profiles"}
    return {"status": "OWNER_REVIEW_ONLY", "shortlist": eligible, "candidate_evaluations": evaluated,
            "reason": "all listed candidates have complete verified screening evidence; no automatic ranking or architecture choice"}


def cloud_screen_route(candidate, profile, evidence_root):
    """Validate a named profile and identify its real Workers dispatch entry point."""
    if not isinstance(candidate, dict) or not isinstance(profile, dict):
        return {"status": "INCONCLUSIVE", "runner": None, "reason": "candidate_or_profile_missing"}
    phase_a = evaluate_gate_vector(candidate.get("gates"), evidence_root, candidate.get("candidate_id"))
    if phase_a == "FAIL":
        return {"status": "FAIL", "runner": None, "reason": "verified_phase_a_gate_failed"}
    if phase_a != "PASS":
        return {"status": "INCONCLUSIVE", "runner": None, "reason": "phase_a_not_verified_pass"}
    identity, error = _cloud_screen_identity(candidate, profile)
    if error:
        return {"status": "FAIL" if error.startswith("fixed_L_fixture") else "INCONCLUSIVE",
            "runner": None, "reason": error, "provider_calls": 0}
    scenario = identity["scenario"]
    return {"status": "READY", "runner": "screening.dispatch_cloud_screen_profile", "scenario": scenario,
            "provider_adapter_available": PROVIDER_ADAPTERS[candidate["provider"]],
            "reason": "dispatcher invokes the provider-specific Workers route only after safe-admission, exact resource binding, telemetry, continuity and evidence read-back checks",
            "provider_calls": 0}


def _cloud_screen_identity(candidate, profile):
    if not isinstance(candidate, dict) or not isinstance(profile, dict):
        return None, "candidate_or_profile_missing"
    provider = candidate.get("provider")
    scenario = profile.get("scenario")
    if (provider not in PROVIDER_ADAPTERS or candidate.get("runtime_mode") != "cloud"
            or candidate.get("adapter") != PROVIDER_ADAPTERS[provider]
            or candidate.get("plan_version") != PROVIDER_PLAN_VERSION
            or candidate.get("plan_sha256") != provider_screening_plan_sha()
            or profile.get("plan_version") != PROVIDER_PLAN_VERSION
            or profile.get("plan_sha256") != provider_screening_plan_sha()
            or scenario not in SCENARIOS or profile.get("scale") != "L"
            or profile.get("repetition") != 1 or not isinstance(profile.get("series_id"), str)
            or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{2,127}", profile["series_id"])):
        return None, "provider_runtime_or_profile_mismatch"
    if provider in ("D1", "TURSO"):
        cap = 15_000 if provider == "D1" else 100_000
        return None, f"fixed_L_fixture_has_{L_FIXTURE_RECORDS}_canonical_rows; {provider}_per_series_rows_written_cap_is_{cap}; every profile seeds L before scenario operations"
    return {"provider": provider, "adapter": PROVIDER_ADAPTERS[provider], "scenario": scenario,
            "scale": "L", "repetition": 1}, None


def dispatch_cloud_screen_profile(candidate, profile, evidence_root, preflight_payload,
                                  outdir, evidence_sink=None):
    """Run one existing cloud screen only after all safety evidence is independently verified.

    evidence_sink must implement verify_roundtrip(bytes) and
    persist_and_readback(path, size_bytes, sha256). It is deliberately injected:
    no public repository or implicit local directory is treated as private storage.
    """
    identity, error = _cloud_screen_identity(candidate, profile)
    if error:
        status = "FAIL" if error.startswith("fixed_L_fixture") else "INCONCLUSIVE"
        return {"status": status, "launched": False, "provider_calls": 0, "reason": error}
    phase_a = evaluate_gate_vector(candidate.get("gates"), evidence_root, candidate.get("candidate_id"))
    if phase_a == "FAIL":
        return {"status": "FAIL", "launched": False, "provider_calls": 0,
                "reason": "verified_phase_a_gate_failed"}
    if phase_a != "PASS":
        return {"status": "INCONCLUSIVE", "launched": False, "provider_calls": 0,
                "reason": "phase_a_not_verified_pass"}
    isolation, why = verified_json_receipt(candidate["gates"].get("isolation"), evidence_root)
    primary_id = isolation.get("primary_resource_id") if not why else None
    restore_id = isolation.get("restore_resource_id") if not why else None
    if not primary_id or not isinstance(primary_id, str) or (identity["scenario"] == "recovery"
            and (not isinstance(restore_id, str) or not restore_id or restore_id == primary_id)):
        return {"status": "INCONCLUSIVE", "launched": False, "provider_calls": 0,
                "reason": "isolation_receipt_must_bind_exact_primary_and_distinct_restore_resource_ids"}
    request = dict(preflight_payload) if isinstance(preflight_payload, dict) else {}
    preflight_scenario = SCREENING_TO_PREFLIGHT[identity["scenario"]]
    if (request.get("provider") != identity["provider"] or request.get("scenario") != preflight_scenario
            or request.get("scale") != "L" or request.get("repetition") != 1):
        return {"status": "INCONCLUSIVE", "launched": False, "provider_calls": 0,
                "reason": "provider_preflight_evidence_scope_mismatch"}
    from cloud_preflight import evaluate_preflight, SCENARIO_WINDOWS_SECONDS
    gate = evaluate_preflight(request)
    if gate.get("launch_permitted") is not True:
        return {"status": "INCONCLUSIVE", "launched": False, "provider_calls": 0,
                "reason": "provider_preflight_blocked", "blockers": gate.get("blockers", [])}
    # L-load and 60-second replay use the existing D1 preflight envelope (75m),
    # which is conservative for these preliminary profiles and does not change their workload.
    scenario_window = SCENARIO_WINDOWS_SECONDS[preflight_scenario]
    minimum = 600 + scenario_window
    try:
        continuity.require_authoritative_runtime_window(minimum_seconds=minimum)
    except continuity.ContinuityBlocked as exc:
        return {"status": "INCONCLUSIVE", "launched": False, "provider_calls": 0,
                "reason": f"continuity_gate_blocked:{exc}"}
    if evidence_sink is None or not callable(getattr(evidence_sink, "verify_roundtrip", None)):
        return {"status": "INCONCLUSIVE", "launched": False, "provider_calls": 0,
                "reason": "independent_private_evidence_sink_roundtrip_unavailable"}
    probe = b"MAD-02.1.3 synthetic evidence sink probe v1"
    try:
        receipt = evidence_sink.verify_roundtrip(probe)
    except Exception:
        receipt = None
    if not isinstance(receipt, dict) or receipt.get("size_bytes") != len(probe) or receipt.get("sha256") != digest(probe):
        return {"status": "INCONCLUSIVE", "launched": False, "provider_calls": 0,
                "reason": "independent_private_evidence_sink_readback_mismatch"}
    try:
        import harness as accepted_harness
        fixture = h.flattened_fixture(h.build_fixture("L"))
        fixture_sha = h.sha(h.canonical_bytes(fixture))
        series_id = profile["series_id"]
        adapter = accepted_harness.WorkersHttpAdapter(identity["adapter"], series_id, 1,
            profile["plan_sha256"], scenario=identity["scenario"], scale="L", route="screen",
            expected_primary_resource_id=primary_id,
            expected_restore_resource_id=restore_id if identity["scenario"] == "recovery" else None)
    except Exception as exc:
        return {"status": "INCONCLUSIVE", "launched": False, "provider_calls": 0,
                "reason": f"workers_adapter_not_configured:{type(exc).__name__}"}
    outdir = Path(outdir)
    if Path("/workspace") in outdir.resolve().parents or not outdir.is_absolute():
        adapter.close()
        return {"status": "INCONCLUSIVE", "launched": False, "provider_calls": 0,
                "reason": "cloud_raw_output_must_be_outside_repository_workspace"}
    run_id = uuid.uuid4().hex
    raw_path = outdir / "private" / f"{series_id}.csv"
    summary_path = outdir / "series" / f"{series_id}.json"
    if any(path.exists() for path in (raw_path, summary_path)):
        adapter.close()
        return {"status": "INCONCLUSIVE", "launched": False, "provider_calls": 0,
                "reason": "cloud_series_output_path_already_exists"}
    raw_path.parent.mkdir(parents=True, exist_ok=True)
    journal = RawJournal(raw_path, {"run_id": run_id, "series_id": series_id,
        "runtime": adapter.label, "scenario": identity["scenario"], "scale": "L"})
    try:
        adapter.call("claim_series", {"claimed_at_utc": utc()})
        if identity["scenario"] != "load_l":
            adapter.load(fixture)
        for role, grants in h.authority_rules().items():
            adapter.set_authority(role, grants)
        details = run_scenario(adapter, journal, identity["scenario"], fixture, fixture_sha)
        journal.close()
        raw_size = raw_path.stat().st_size
        raw_sha = digest(raw_path.read_bytes())
        persisted = evidence_sink.persist_and_readback(raw_path, raw_size, raw_sha)
        if not isinstance(persisted, dict) or persisted.get("size_bytes") != raw_size or persisted.get("sha256") != raw_sha:
            raise RuntimeError("private_evidence_sink_readback_mismatch")
        status = "PASS" if details.get("status") == "PASS_LOCAL_SCREEN" and not adapter.stop_reason else "INCONCLUSIVE"
        details.update({"status": status, "classification": "cloud Workers provider measurement",
            "provider": identity["provider"], "adapter": identity["adapter"], "resource_id": primary_id,
            "series_id": series_id, "run_id": run_id, "baseline": BASELINE, "seed": SEED,
            "manifest_sha256": profile["plan_sha256"], "fixture_sha256": fixture_sha,
            "raw_csv_bytes": raw_size, "raw_csv_sha256": raw_sha,
            "provider_rows_read": adapter.provider_rows_read if adapter.provider_rows_read_complete else None,
            "provider_rows_written": adapter.provider_rows_written if adapter.provider_rows_written_complete else None,
            "stop_reason": adapter.stop_reason, "experiment_outcomes": {
                "workload_compatible": details.get("oracle_match") is True,
                "fixture_load_complete": details.get("state_match") is True if identity["scenario"] == "load_l" else None,
                "canonical_state_match": details.get("oracle_match") is True,
                "fixed_window_complete": details.get("deadline_met") is True if identity["scenario"] == "accelerated_day_replay" else None,
                "transaction_semantics": None, "restore_attempted": identity["scenario"] == "recovery",
                "restored_state_match": details.get("oracle_match") is True if identity["scenario"] == "recovery" else None},
            "raw_storage": "private evidence sink; independently read back"})
        continuity.atomic_json(summary_path, details)
        summary_bytes = summary_path.read_bytes()
        summary_receipt = evidence_sink.persist_and_readback(summary_path, len(summary_bytes), digest(summary_bytes))
        if not isinstance(summary_receipt, dict) or summary_receipt.get("size_bytes") != len(summary_bytes) or summary_receipt.get("sha256") != digest(summary_bytes):
            raise RuntimeError("private_summary_sink_readback_mismatch")
        continuity.atomic_json(outdir / "checkpoints" / f"{series_id}.json", {
            "status": status, "series_id": series_id, "raw_sha256": raw_sha,
            "raw_bytes": raw_size, "updated_utc": utc(), "next_series_requires_new_id": True})
        return {"status": status, "launched": True, "provider_calls": adapter.request_count,
                "series_id": series_id, "raw_sha256": raw_sha, "raw_bytes": raw_size,
                "summary_sha256": digest(summary_bytes), "details": details}
    except Exception as exc:
        try:
            journal.close()
        except Exception:
            pass
        raw_bytes = raw_path.stat().st_size if raw_path.exists() else 0
        raw_sha = digest(raw_path.read_bytes()) if raw_path.exists() else None
        partial = {"status": "INCONCLUSIVE", "classification": "partial cloud attempt; not a completed measurement",
            "series_id": series_id, "run_id": run_id, "provider": identity["provider"],
            "adapter": identity["adapter"], "scenario": identity["scenario"], "scale": "L",
            "repetition": 1, "baseline": BASELINE, "seed": SEED, "fixture_sha256": fixture_sha,
            "provider_calls": adapter.request_count, "stop_reason": adapter.stop_reason,
            "failure_class": type(exc).__name__, "raw_csv_bytes": raw_bytes,
            "raw_csv_sha256": raw_sha, "measurement_series_completed": False,
            "resume_policy": "preserve this attempt; any retry requires a new allowlisted series ID"}
        if raw_path.exists():
            try:
                receipt = evidence_sink.persist_and_readback(raw_path, raw_bytes, raw_sha)
                partial["raw_private_readback"] = (isinstance(receipt, dict)
                    and receipt.get("size_bytes") == raw_bytes and receipt.get("sha256") == raw_sha)
            except Exception:
                partial["raw_private_readback"] = False
        try:
            continuity.atomic_json(summary_path, partial)
            continuity.atomic_json(outdir / "checkpoints" / f"{series_id}.json", {
                "status": "INCONCLUSIVE", "series_id": series_id, "raw_sha256": raw_sha,
                "raw_bytes": raw_bytes, "provider_calls": adapter.request_count,
                "updated_utc": utc(), "next_series_requires_new_id": True})
        except OSError:
            partial["checkpoint_write"] = "failed"
        return {**partial, "launched": True}
    finally:
        adapter.close()


def dispatch_existing_cloud_p_s(candidate, request, evidence_root, preflight_payload, outdir):
    """Narrow P/S route into the existing Workers runner; every gate is rechecked before invocation."""
    candidate_id = candidate.get("candidate_id") if isinstance(candidate, dict) else None
    phase_a = evaluate_gate_vector(candidate.get("gates") if isinstance(candidate, dict) else None,
                                   evidence_root, candidate_id)
    if phase_a == "FAIL":
        return {"status": "FAIL", "launched": False, "reason": "verified_phase_a_gate_failed"}
    if phase_a != "PASS":
        return {"status": "INCONCLUSIVE", "launched": False, "reason": "phase_a_not_verified_pass"}
    if not isinstance(request, dict):
        return {"status": "INCONCLUSIVE", "launched": False, "reason": "request_missing_or_invalid"}
    provider = candidate.get("provider")
    adapter = PROVIDER_ADAPTERS.get(provider)
    repetition = request.get("repetition")
    series_id = request.get("series_id")
    if (candidate.get("runtime_mode") != "cloud" or candidate.get("adapter") != adapter
            or request.get("scenario") != "P" or request.get("scale") != "S"
            or isinstance(repetition, bool) or repetition not in (1, 2, 3)
            or not isinstance(series_id, str)
            or len(series_id) > 128
            or not re.fullmatch(fr"P-S-{re.escape(adapter)}-r{repetition}-[A-Za-z0-9][A-Za-z0-9-]*", series_id)):
        return {"status": "INCONCLUSIVE", "launched": False,
                "reason": "only exact existing P/S cloud profile is routable"}
    try:
        import harness as accepted_harness
        _, _, _, p_manifest_bytes = accepted_harness.verify_p_cloud_preflight_manifest(repetition)
    except (OSError, ValueError, RuntimeError):
        return {"status": "INCONCLUSIVE", "launched": False,
                "reason": "existing_versioned_P_S_cloud_manifest_invalid"}
    if request.get("manifest_sha256") != digest(p_manifest_bytes):
        return {"status": "INCONCLUSIVE", "launched": False,
                "reason": "P_S_manifest_receipt_mismatch"}
    from cloud_preflight import evaluate_preflight
    gate_payload = dict(preflight_payload) if isinstance(preflight_payload, dict) else {}
    if (gate_payload.get("provider") != provider or gate_payload.get("scenario") != "P"
            or gate_payload.get("scale") != "S" or gate_payload.get("repetition") != repetition):
        return {"status": "INCONCLUSIVE", "launched": False,
                "reason": "preflight_evidence_scope_mismatch"}
    preflight = evaluate_preflight(gate_payload)
    if preflight.get("launch_permitted") is not True:
        return {"status": "INCONCLUSIVE", "launched": False,
                "reason": "existing_provider_preflight_blocked", "blockers": preflight.get("blockers", []),
                "provider_calls": 0}
    try:
        continuity.require_authoritative_runtime_window(minimum_seconds=600 + 300 + 30)
    except continuity.ContinuityBlocked as exc:
        return {"status": "INCONCLUSIVE", "launched": False,
                "reason": f"continuity_gate_blocked:{str(exc)}", "provider_calls": 0}
    command = [sys.executable, str(Path(__file__).with_name("harness.py")), "run-p",
        "--scale", "S", "--adapter", adapter, "--series-id", series_id,
        "--repetition", str(repetition), "--out", str(outdir)]
    # The existing run-p entry point repeats preflight, lease and resource checks.
    completed = subprocess.run(command, check=False, capture_output=True, text=True)
    return {"status": "RUNNER_EXITED", "launched": True, "exit_code": completed.returncode,
            "provider_calls": None, "runner": "harness.py run-p", "series_id": series_id}


def summary_is_completed(summary, raw_readback_ok):
    """Recognize complete series across the v1 flag addition without editing history."""
    if summary.get("measurement_series_completed") is True:
        return raw_readback_ok
    return (summary.get("status") == "PASS_LOCAL_SCREEN" and raw_readback_ok
            and isinstance(summary.get("operation_count"), int)
            and summary["operation_count"] > 0)


def process_rss_bytes():
    try:
        pages = int(Path("/proc/self/statm").read_text().split()[1])
        return pages * os.sysconf("SC_PAGE_SIZE")
    except (OSError, ValueError, IndexError):
        return None


class RssSampler:
    def __init__(self):
        self.stop_event = threading.Event()
        self.peak = process_rss_bytes()
        self.thread = threading.Thread(target=self._sample, daemon=True)

    def _sample(self):
        while not self.stop_event.wait(0.01):
            value = process_rss_bytes()
            if value is not None:
                self.peak = max(self.peak or value, value)

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, *_):
        self.stop_event.set()
        self.thread.join(timeout=1)
        value = process_rss_bytes()
        if value is not None:
            self.peak = max(self.peak or value, value)


class RawJournal:
    FIELDS = ("plan", "baseline", "seed", "run_id", "series_id", "runtime", "scenario", "scale",
        "sequence", "operation", "input_sha256", "planned_offset_s", "actual_offset_s", "start_utc",
        "end_utc", "start_monotonic_ns", "end_monotonic_ns", "latency_ns", "status",
        "adapter_statement_delta", "result_sha256")

    def __init__(self, path, info):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.file = self.path.open("x", newline="", encoding="utf-8")
        self.writer = csv.DictWriter(self.file, fieldnames=self.FIELDS)
        self.writer.writeheader()
        self.info = info
        self.count = 0
        self.latencies = []
        self.statement_count = 0
        self.errors = 0

    def row(self, row):
        self.writer.writerow({"plan": PLAN_VERSION, "baseline": BASELINE, "seed": SEED, **self.info, **row})
        self.count += 1
        self.latencies.append(row["latency_ns"])
        if row["status"] != "ok":
            self.errors += 1
        delta = row.get("adapter_statement_delta")
        if isinstance(delta, int):
            self.statement_count += delta
        if self.count % 250 == 0:
            self.file.flush()
            os.fsync(self.file.fileno())

    def close(self):
        self.file.flush()
        os.fsync(self.file.fileno())
        self.file.close()


def command_row(journal, adapter, sequence, operation, input_value, action, planned_offset_s=None, offset_origin=None):
    start_ns = time.monotonic_ns()
    start_utc = utc()
    before = adapter.statement_count
    status, result = "ok", None
    try:
        result = action()
    except Exception as exc:  # preserve synthetic failure count without exposing exception content
        status, result = f"error:{type(exc).__name__}", None
    end_ns = time.monotonic_ns()
    actual_offset = (end_ns - offset_origin) / 1e9 if offset_origin is not None else None
    journal.row({"sequence": sequence, "operation": operation, "input_sha256": digest(bytes_for(input_value)),
        "planned_offset_s": planned_offset_s, "actual_offset_s": actual_offset, "start_utc": start_utc,
        "end_utc": utc(), "start_monotonic_ns": start_ns, "end_monotonic_ns": end_ns,
        "latency_ns": end_ns-start_ns, "status": status,
        "adapter_statement_delta": adapter.statement_count-before,
        "result_sha256": digest(bytes_for(result)) if result is not None else ""})
    return result


def apply_interactive(adapter, command):
    op, key = command["op"], command.get("key", "")
    if op in ("R", "RA"):
        value = adapter.get(key)
        if op == "RA":
            adapter.aggregate()
        return value is not None
    if op == "W":
        return adapter.put(f"screen-writes/{command['command_id']}",
            {"id": command["command_id"], "_collection": "screen-writes", "kind": "synthetic-screen-write"})
    if op == "U":
        return adapter.put(key, {"id": key.rsplit("/", 1)[-1], "_collection": "benchmark-targets",
                                 "version": 1, "kind": "synthetic-screen-update"})
    if op == "A":
        return adapter.aggregate()
    if op == "BG":
        return adapter.aggregate()
    raise ValueError(f"unsupported synthetic screening operation: {op}")


def oracle_rows_after_commands(all_rows, commands):
    """Build the expected state from fixture plus trace rules, never adapter output."""
    rows = {f"{row['_collection']}/{row['id']}": dict(row) for row in all_rows}
    for command in commands:
        op = command["op"]
        if op == "W":
            row = {"id": command["command_id"], "_collection": "screen-writes",
                   "kind": "synthetic-screen-write"}
            rows[f"screen-writes/{row['id']}"] = row
        elif op == "U":
            key = command["key"]
            rows[key] = {"id": key.rsplit("/", 1)[-1], "_collection": "benchmark-targets",
                         "version": 1, "kind": "synthetic-screen-update"}
    return sorted(rows.values(), key=lambda row: f"{row['_collection']}/{row['id']}")


def day_replay_commands():
    commands = []
    reads = 7440
    aggregate_indexes = set(random.Random(SEED + 811).sample(range(reads), 2270))
    for i in range(reads):
        commands.append({"op": "RA" if i in aggregate_indexes else "R",
            "key": f"matches/synthetic-match-{i % 6000:06d}", "command_id": f"screen-day-read-{i:05d}"})
    for i in range(341):
        commands.append({"op": "W", "command_id": f"screen-day-write-{i:04d}"})
    for i in range(473):
        commands.append({"op": "U", "key": f"benchmark-targets/p-target-{i % 256:04d}",
                         "command_id": f"screen-day-update-{i:04d}"})
    # 854 local-only background attempts, counted separately from interactive R/W/U/A.
    for i in range(854):
        commands.append({"op": "BG", "command_id": f"screen-day-bg-{i:04d}"})
    random.Random(SEED + 812).shuffle(commands)
    return commands


def d2_delivery(adapter, key, body):
    if isinstance(adapter, h.WorkersHttpAdapter):
        return adapter.call("deliver", {"key": key, "value": body})
    existing = adapter.get(key)
    if existing is None:
        adapter.put(key, body)
        return "inserted"
    if existing == body:
        return "duplicate"
    adapter.record_conflict(key, {**body, "outcome": "quarantined"})
    return "conflict"


def run_scenario(adapter, journal, scenario, all_rows, fixture_sha):
    started_mono = time.monotonic_ns()
    started_cpu = time.process_time()
    details = {"scenario_started_utc": utc()}
    if scenario == "load_l":
        command_row(journal, adapter, 0, "BULK_LOAD_L", {"fixture_sha256": fixture_sha},
                    lambda: adapter.load(all_rows))
        details["expected_records"] = len(all_rows)
        details["state_match"] = h.canonical_bytes(adapter.canonical_state()) == h.canonical_bytes(all_rows)
    elif scenario == "accelerated_day_replay":
        commands = day_replay_commands()
        origin = time.monotonic_ns()
        for i, cmd in enumerate(commands):
            planned = i * RUN_SECONDS_FOR_VIRTUAL_DAY / len(commands)
            due = origin + int(planned * 1e9)
            while True:
                remaining_ns = due - time.monotonic_ns()
                if remaining_ns <= 0:
                    break
                time.sleep(min(0.005, remaining_ns / 1e9))
            command_row(journal, adapter, i, cmd["op"], cmd, lambda c=cmd: apply_interactive(adapter, c), planned, origin)
        elapsed = (time.monotonic_ns()-origin)/1e9
        details.update({"interactive_counts": {"R": 7440, "W": 341, "U": 473, "A_nested_in_R": 2270},
            "background_attempts": 854, "commands": len(commands), "virtual_day_seconds": 86400,
            "wall_seconds": elapsed, "target_wall_seconds": RUN_SECONDS_FOR_VIRTUAL_DAY,
            "deadline_met": elapsed <= RUN_SECONDS_FOR_VIRTUAL_DAY + 0.25,
            "interpretation": "accelerated synthetic replay; not a 24-hour operation test",
            "oracle_state_match": h.canonical_bytes(adapter.canonical_state()) ==
                h.canonical_bytes(oracle_rows_after_commands(all_rows, commands))})
    elif scenario == "peak_concurrency":
        phases, polls, manifest = h.build_p_trace(1)
        commands = [cmd for phase in phases.values() for cmd in phase]
        for i, poll in enumerate(polls):
            commands.append({"op": "BG", "key": "matches/synthetic-match-000001",
                             "command_id": f"screen-poll-{i}-{poll['provider']}"})
        started = time.monotonic_ns()
        def run_one(seq, cmd):
            start_ns = time.monotonic_ns()
            start_utc = utc()
            before = adapter.statement_count
            status, result = "ok", None
            try:
                result = apply_interactive(adapter, cmd)
            except Exception as exc:
                status, result = f"error:{type(exc).__name__}", None
            end_ns = time.monotonic_ns()
            return {"sequence": seq, "operation": cmd["op"], "input_sha256": digest(bytes_for(cmd)),
                "planned_offset_s": None, "actual_offset_s": (end_ns-started)/1e9,
                "start_utc": start_utc, "end_utc": utc(), "start_monotonic_ns": start_ns,
                "end_monotonic_ns": end_ns, "latency_ns": end_ns-start_ns, "status": status,
                "adapter_statement_delta": adapter.statement_count-before,
                "result_sha256": digest(bytes_for(result)) if result is not None else ""}
        with ThreadPoolExecutor(max_workers=50) as pool:
            futures = {pool.submit(run_one, i, command): i for i, command in enumerate(commands)}
            results = []
            for future in as_completed(futures):
                try:
                    results.append(future.result())
                except Exception as exc:
                    seq = futures[future]
                    cmd = commands[seq]
                    results.append({"sequence": seq, "operation": cmd["op"],
                        "input_sha256": digest(bytes_for(cmd)), "planned_offset_s": None,
                        "actual_offset_s": (time.monotonic_ns()-started)/1e9, "start_utc": utc(),
                        "end_utc": utc(), "start_monotonic_ns": None, "end_monotonic_ns": time.monotonic_ns(),
                        "latency_ns": None, "status": f"error:{type(exc).__name__}",
                        "adapter_statement_delta": 0, "result_sha256": ""})
            # Results are emitted by fixed input sequence, even though completion races.
            for row in sorted(results, key=lambda item: item["sequence"]):
                journal.row(row)
        details.update({"commands": len(commands), "concurrency": 50,
            "trace_sha256": manifest["commands_sha256"], "trace_profile": "uniform local preview only",
            "poll_attempts": 6, "completion_elapsed_seconds": (time.monotonic_ns()-started)/1e9,
            "results_ordered_by_input": True,
            "oracle_state_match": h.canonical_bytes(adapter.canonical_state()) ==
                h.canonical_bytes(oracle_rows_after_commands(all_rows, commands))})
    elif scenario == "dedupe_conflict":
        events, conflict_event, manifest = h.build_d2_trace(1)
        actions = []
        for i, event in enumerate(events):
            actions.append(("unique", event, i))
        for i in range(10):
            actions.append(("duplicate", events[i], len(actions)))
        actions.append(("conflict", conflict_event, len(actions)))
        for i in range(95, 100):
            actions.extend(("retry", events[i], len(actions)) for _ in (5, 30))
        outcomes = {"inserted": 0, "duplicate": 0, "conflict": 0}
        for sequence, (kind, event, _) in enumerate(actions):
            key = f"d2-events/{event['id']}"
            status = d2_delivery(adapter, key, event)
            outcomes[status] += 1
            command_row(journal, adapter, sequence, f"DELIVERY_{kind.upper()}", event,
                        lambda s=status: s)
        expected_rows = all_rows + events
        expected_rows.sort(key=lambda row: f"{row['_collection']}/{row['id']}")
        expected_conflict = (f"d2-events/{conflict_event['id']}",
            {**conflict_event, "outcome": "quarantined"})
        expected_metadata = {"conflicts": [expected_conflict],
            "authority": sorted(h.authority_rules().items())}
        details.update({"deliveries": len(actions), "outcomes": outcomes,
            "counts_match": len(actions) == 121 and outcomes == {"inserted": 100, "duplicate": 20, "conflict": 1},
            "planned_retries": 10, "retry_offsets_after_first_s": [5, 30],
            "retry_timing": "virtual schedule replayed without wall-clock delay",
            "transactional_atomicity": None, "metadata": adapter.metadata_state(),
            "oracle_state_match": h.canonical_bytes(adapter.canonical_state()) == h.canonical_bytes(expected_rows),
            "oracle_metadata_match": h.canonical_bytes(adapter.metadata_state()) == h.canonical_bytes(expected_metadata)})
    elif scenario == "recompute":
        for i in range(600):
            key = f"matches/synthetic-match-{i % 6000:06d}"
            command_row(journal, adapter, i, "ARCHIVE_R", {"key": key}, lambda k=key: adapter.get(k))
        for correction in range(10):
            for participant in range(10):
                for view in range(3):
                    sequence = correction*30 + participant*3 + view
                    key = f"screen-projections/c{correction:02d}-p{participant:02d}-v{view}"
                    body = {"id": key.rsplit("/", 1)[-1], "_collection": "screen-projections",
                            "correction": correction, "participant": participant, "view": view,
                            "revision": 1}
                    command_row(journal, adapter, 600+sequence, "RECALC", body,
                                lambda k=key, b=body: adapter.put(k, b))
        for i in range(30):
            command_row(journal, adapter, 900+i, "AGGREGATE_A", {"index": i}, adapter.aggregate)
        for i, role in enumerate(("public", "internal", "moderator", "technical", "revoked")*4):
            command_row(journal, adapter, 930+i, "PERMISSION_R", {"role": role}, lambda r=role: adapter.get_authority(r))
        expected_rows = all_rows + [{"id": f"c{correction:02d}-p{participant:02d}-v{view}",
            "_collection": "screen-projections", "correction": correction,
            "participant": participant, "view": view, "revision": 1}
            for correction in range(10) for participant in range(10) for view in range(3)]
        expected_rows.sort(key=lambda row: f"{row['_collection']}/{row['id']}")
        details.update({"corrections": 10, "participants_per_correction": 10,
            "representations_per_participant": 3, "recalculation_jobs": 300,
            "archive_reads": 600, "aggregates": 30, "permission_checks": 20,
            "counts_match": journal.count == 950,
            "oracle_state_match": h.canonical_bytes(adapter.canonical_state()) == h.canonical_bytes(expected_rows),
            "authority_vector_pass": h.check_authority_vector(adapter)})
    elif scenario == "recovery":
        for role, grants in h.authority_rules().items():
            adapter.set_authority(role, grants)
        before = h.canonical_bytes(adapter.canonical_state())
        expected_before_sha = h.sha(before)
        metadata_before = adapter.metadata_state()
        adapter_path = getattr(adapter, "path", None)
        backup_path = (Path(adapter_path).parent / "confirmed-independent-copy.db" if adapter_path
            else Path("/tmp") / f"mad213-screen-backup-{journal.info['series_id']}.receipt")
        # The Workers path copies to a separately bound empty restore resource;
        # local adapters retain their established file-copy smoke behavior.
        prepare_backup = getattr(adapter, "prepare_independent_backup", None)
        copied = prepare_backup() if callable(prepare_backup) else adapter.snapshot_restore(str(backup_path))
        if h.canonical_bytes(copied) != before:
            raise RuntimeError("screen recovery snapshot differs from pre-incident oracle")
        replay = [{"id": f"screen-replay-{i:02d}", "_collection": "screen-replay",
            "kind": "synthetic-recovery-event", "sequence": i, "provenance": ["screen-v1"]}
            for i in range(20)]
        for i, row in enumerate(replay):
            key = f"screen-replay/{row['id']}"
            command_row(journal, adapter, i, "POST_SNAPSHOT_EVENT", row,
                        lambda k=key, r=row: adapter.put(k, r))
        target_rows = h.flattened_fixture(h.build_fixture("L")) + replay
        target_rows.sort(key=lambda row: f"{row['_collection']}/{row['id']}")
        corrupt_target = adapter.canonical_state()[0]
        latest_corrupt = {**corrupt_target, "screen_corruption_marker": "synthetic-only"}
        corrupt_key = f"{corrupt_target['_collection']}/{corrupt_target['id']}"
        adapter.put(corrupt_key, latest_corrupt)
        recovery_started = time.monotonic_ns()
        restore_backup = getattr(adapter, "restore_from_independent_backup", None)
        if callable(restore_backup):
            restore_backup()
        else:
            adapter.restore_existing(str(backup_path))
        for row in replay:
            adapter.put(f"{row['_collection']}/{row['id']}", row)
        actual = h.canonical_bytes(adapter.canonical_state())
        metadata = adapter.metadata_state()
        state_match = actual == h.canonical_bytes(target_rows)
        metadata_match = h.canonical_bytes(metadata) == h.canonical_bytes(metadata_before)
        rto = (time.monotonic_ns()-recovery_started)/1e9
        details.update({"state_before_backup_sha256": expected_before_sha,
            "state_after_restore_sha256": h.sha(actual), "oracle_match": state_match,
            "metadata_match": metadata_match,
            "replayed_events": len(replay), "rpo_lost_synthetic_events": 0 if state_match else None,
            "rto_seconds_local_restore_only": rto,
            "independent_backup_gate": "INCONCLUSIVE" if adapter_path else "OWNER_BOUND_SEPARATE_RESOURCE",
            "backup_medium": "same local runtime filesystem; not independent" if adapter_path
                else "separate provider resource binding; account isolation still requires safe-admission evidence",
            "metadata_after_restore": metadata,
            "authority_vector_pass": h.check_authority_vector(adapter)})
    else:
        raise ValueError(f"unknown screen scenario {scenario}")
    elapsed = (time.monotonic_ns()-started_mono)/1e9
    cpu = time.process_time()-started_cpu
    storage = 0
    db_path = getattr(adapter, "path", None)
    if db_path and Path(db_path).exists():
        storage = sum(p.stat().st_size for p in Path(db_path).parent.glob(Path(db_path).name + "*") if p.is_file())
    lat = sorted(journal.latencies)
    pctl = lambda q: lat[min(len(lat)-1, int(q*len(lat)))] if len(lat) >= 100 else None
    # Recheck state, aggregate, metadata and rights against independent fixture rules for all profiles.
    observed_state = adapter.canonical_state()
    state_digest = h.sha(h.canonical_bytes(observed_state))
    oracle_fixture = h.canonical_bytes(all_rows)
    base_count = len(all_rows)
    expected_count = base_count
    if scenario in ("day_replay", "accelerated_day_replay"):
        expected_count = base_count + 341 + 256
    elif scenario == "peak_concurrency":
        expected_count = base_count + 184 + 256
    elif scenario == "dedupe_conflict":
        expected_count = base_count + 100
    elif scenario == "recompute":
        expected_count = base_count + 300
    elif scenario == "recovery":
        expected_count = base_count + 20
    actual_count = adapter.aggregate()
    oracle_match = actual_count == expected_count and journal.errors == 0
    if scenario == "load_l":
        oracle_match = oracle_match and h.canonical_bytes(observed_state) == oracle_fixture
    if scenario == "recovery":
        oracle_match = oracle_match and details["oracle_match"] and details["metadata_match"]
    if scenario in ("accelerated_day_replay", "peak_concurrency"):
        oracle_match = oracle_match and details["oracle_state_match"]
    if scenario == "accelerated_day_replay":
        oracle_match = oracle_match and details["deadline_met"]
    if scenario == "dedupe_conflict":
        oracle_match = oracle_match and details["counts_match"] and details["oracle_state_match"] and details["oracle_metadata_match"]
    if scenario == "recompute":
        oracle_match = oracle_match and details["counts_match"] and details["oracle_state_match"] and details["authority_vector_pass"]
    if scenario == "peak_concurrency":
        oracle_match = oracle_match and details["poll_attempts"] == 6
    authority_pass = h.check_authority_vector(adapter)
    oracle_match = oracle_match and authority_pass
    status = "PASS_LOCAL_SCREEN" if oracle_match and journal.errors == 0 else "INCONCLUSIVE"
    details.update({"series_id": journal.info["series_id"], "status": status,
        "runtime": adapter.label, "runtime_version": runtime_version(adapter),
        "scenario": scenario, "scale": "L", "measurement_series": True,
        "measurement_series_completed": True,
        "classification": "local technical screen only; never a cloud-provider result",
        "start_utc": details["scenario_started_utc"], "end_utc": utc(),
        "elapsed_seconds": elapsed, "process_cpu_seconds": cpu,
        "operation_count": journal.count, "error_count": journal.errors,
        "latency_ns": {"n": len(lat), "p50": int(statistics.median(lat)) if lat else None,
            "p95": pctl(.95), "p99": pctl(.99) if len(lat)>=100 else None},
        "adapter_statement_count": journal.statement_count,
        "adapter_statement_amplification": journal.statement_count/journal.count if journal.count else None,
        "physical_rows_read": None, "physical_rows_written": None,
        "quota_units": None, "network_bytes": None,
        "storage_bytes_local_files": storage, "canonical_state_sha256": state_digest,
        "canonical_record_count": actual_count,
        "fixture_sha256": fixture_sha,
        "integrity_check": "oracle count/state checks only; vendor constraints unmeasured",
        "authority_vector_pass": authority_pass,
        "source_receipts": "synthetic only", "rpo_product_claim": None,
        "rto_product_claim": None,
    })
    return details


def runtime_version(adapter):
    if adapter.label == "D1_LOCAL_EMULATION":
        return {"python": platform.python_version(), "sqlite": h.sqlite3.sqlite_version,
                "engine": "Python sqlite3; not Cloudflare D1/Workers"}
    package = Path("/tmp/mad213-libsql/node_modules/@libsql/client/package.json")
    try:
        version = json.loads(package.read_text()).get("version")
    except (OSError, json.JSONDecodeError):
        version = None
    return {"node": subprocess.check_output(["node", "--version"], text=True).strip(),
            "libsql_client": version, "engine": "embedded file runtime; not Turso Cloud"}


def run_series(runtime, scenario, run_id, outdir, plan_sha, attempt=1):
    base_id = f"{run_id}-{runtime.replace('-', '')}-{scenario}"
    series_id = base_id if attempt == 1 else f"{base_id}-attempt{attempt}"
    outdir = Path(outdir)
    if Path("/workspace") in outdir.resolve().parents:
        raise RuntimeError("screening raw files must remain outside repository workspace")
    raw_path = outdir / "private" / f"{series_id}.csv"
    summary_path = outdir / "series" / f"{series_id}.json"
    checkpoint_path = outdir / "checkpoints" / f"{series_id}.json"
    if any(path.exists() for path in (raw_path, summary_path, checkpoint_path)):
        raise RuntimeError("screening series ID already exists; use a new complete run ID")
    gate = h.resource_gate(outdir)
    gate_receipt = {**gate, "series_id": series_id, "captured_utc": utc(),
        "scope": "before complete local series"}
    continuity.atomic_json(outdir / "checkpoints" / f"{series_id}-resource-gate.json", gate_receipt)
    if not gate["pass"]:
        raise RuntimeError("live local resource gate failed before screen series")
    workdir = outdir / "work" / series_id
    fixture_rows = h.flattened_fixture(h.build_fixture("L"))
    fixture_sha = h.sha(h.canonical_bytes(fixture_rows))
    adapter = h.make_adapter(runtime, workdir)
    journal = RawJournal(raw_path, {"run_id": run_id, "series_id": series_id,
        "runtime": adapter.label, "scenario": scenario, "scale": "L"})
    rss_sampler = RssSampler()
    try:
        # Every screen series starts from the same fresh L fixture. Setup cost is separate.
        setup_start, setup_cpu = time.monotonic_ns(), time.process_time()
        if scenario != "load_l":
            adapter.load(fixture_rows)
        for role, grants in h.authority_rules().items():
            adapter.set_authority(role, grants)
        setup_seconds = (time.monotonic_ns()-setup_start)/1e9
        setup_cpu_seconds = time.process_time()-setup_cpu
        setup_statement_count = adapter.statement_count
        with rss_sampler:
            details = run_scenario(adapter, journal, scenario, fixture_rows, fixture_sha)
        rss_peak = rss_sampler.peak
        journal.close()
        raw_bytes = raw_path.stat().st_size
        raw_sha = digest(raw_path.read_bytes())
        details.update({"run_id": run_id, "series_id": series_id, "plan": PLAN_VERSION,
            "plan_sha256": plan_sha, "baseline": BASELINE, "seed": SEED,
            "attempt_number": attempt,
            "runtime": adapter.label, "runtime_version": runtime_version(adapter),
            "scenario": scenario, "scale": "L", "fixture_records": len(fixture_rows),
            "fixture_sha256": fixture_sha, "setup_elapsed_seconds": setup_seconds,
            "setup_cpu_seconds": setup_cpu_seconds, "setup_statement_count": setup_statement_count,
            "sampled_process_peak_rss_bytes": rss_peak,
            "raw_csv_bytes": raw_bytes, "raw_csv_sha256": raw_sha,
            "raw_storage": "private temporary directory; not a durable Library receipt"})
        summary_path.parent.mkdir(parents=True, exist_ok=True)
        continuity.atomic_json(summary_path, details)
        continuity.atomic_json(checkpoint_path, {"status": details["status"],
            "series_id": series_id, "raw_sha256": raw_sha, "raw_bytes": raw_bytes,
            "updated_utc": utc(), "next_series_requires_new_run_id": True})
        return details
    except BaseException as exc:
        try:
            journal.close()
        except Exception:
            pass
        raw_sha = digest(raw_path.read_bytes()) if raw_path.exists() else None
        raw_bytes = raw_path.stat().st_size if raw_path.exists() else 0
        failure = {"status": "INCONCLUSIVE", "series_id": series_id, "run_id": run_id,
            "plan": PLAN_VERSION, "baseline": BASELINE, "seed": SEED, "runtime": adapter.label,
            "scenario": scenario, "scale": "L", "attempt_number": attempt,
            "reason_code": type(exc).__name__, "raw_csv_sha256": raw_sha, "raw_csv_bytes": raw_bytes,
            "measurement_series_completed": False,
            "resume_policy": "preserve this failed attempt; only a new unique attempt ID may run the unfinished profile",
            "raw_storage": "private temporary directory; not a durable Library receipt", "updated_utc": utc()}
        continuity.atomic_json(summary_path, failure)
        continuity.atomic_json(checkpoint_path, {**failure, "status": "INCONCLUSIVE"})
        raise
    finally:
        adapter.close()
        if summary_path.exists():
            shutil.rmtree(workdir, ignore_errors=True)


def ensure_no_active_candidate_runner():
    for proc in Path("/proc").glob("[0-9]*/cmdline"):
        try:
            pid = int(proc.parent.name)
            if pid == os.getpid():
                continue
            args = proc.read_bytes().decode(errors="ignore").split("\x00")
            python_process = Path(args[0]).name.startswith("python") if args and args[0] else False
            active = False
            if python_process:
                for index, argument in enumerate(args):
                    if argument.endswith("harness.py") and args[index+1:index+2] == ["run-p"]:
                        active = True
                    if argument.endswith("d2_runner.py") and args[index+1:index+2] == ["run"]:
                        active = True
                    if argument.endswith("screening.py") and args[index+1:index+2] == ["run-local"]:
                        active = True
            if active:
                raise RuntimeError("another local benchmark runner is active; do not overlap candidate work")
        except (OSError, ValueError):
            continue


def run_all(run_id, outdir, safe_summary_path=None):
    if not run_id or not all(ch.isalnum() or ch in "-_" for ch in run_id):
        raise ValueError("run_id must contain only letters, digits, dash and underscore")
    outdir = Path(outdir).resolve()
    if Path("/workspace") in outdir.parents:
        raise RuntimeError("screening output must stay outside repository workspace")
    outdir.mkdir(parents=True, exist_ok=True)
    ensure_no_active_candidate_runner()
    lock_path = outdir / ".screening-v1.lock"
    with lock_path.open("a+") as lock:
        try:
            fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as exc:
            raise RuntimeError("another screening sequence holds the candidate lock") from exc
        plan = screening_manifest()
        plan_bytes = bytes_for(plan)
        plan_sha = digest(plan_bytes)
        continuity.atomic_json(outdir / "screening-v1-plan.json", plan)
        live_gate = h.resource_gate(outdir)
        continuity.atomic_json(outdir / "checkpoints" / "run-resource-gate.json",
            {**live_gate, "captured_utc": utc(), "scope": "before screening sequence"})
        if not live_gate["pass"]:
            raise RuntimeError("live resource gate failed before screening sequence")
        try:
            resource.setrlimit(resource.RLIMIT_AS, (8*1024**3, 8*1024**3))
        except (OSError, ValueError):
            raise RuntimeError("could not enforce local 8 GiB memory limit")
        results = []
        for entry in plan["series"]:
            base_id = f"{run_id}-{entry['runtime'].replace('-', '')}-{entry['scenario']}"
            attempt = 1
            had_complete_attempt = False
            while attempt <= 3:
                series_id = base_id if attempt == 1 else f"{base_id}-attempt{attempt}"
                summary_path = outdir / "series" / f"{series_id}.json"
                checkpoint_path = outdir / "checkpoints" / f"{series_id}.json"
                raw_path = outdir / "private" / f"{series_id}.csv"
                if summary_path.exists():
                    result = json.loads(summary_path.read_text())
                    raw_ok = (raw_path.is_file() and raw_path.stat().st_size == result.get("raw_csv_bytes")
                              and digest(raw_path.read_bytes()) == result.get("raw_csv_sha256"))
                    if result.get("status") != "INCONCLUSIVE" and not raw_ok:
                        result["status"] = "INCONCLUSIVE"
                        result["reason_code"] = "raw_size_or_sha_readback_mismatch"
                    result["raw_integrity_verified"] = raw_ok
                    # Older successful v1 checkpoints predate the explicit flag.
                    # A complete operation count plus private raw read-back is sufficient
                    # to recognize them; never rewrite their historical artifact.
                    completed = summary_is_completed(result, raw_ok)
                    had_complete_attempt = had_complete_attempt or completed
                    results.append(result)
                    attempt += 1
                    continue
                if had_complete_attempt:
                    break
                if checkpoint_path.exists():
                    # A checkpoint without a final summary is never resumed in place.
                    state = json.loads(checkpoint_path.read_text())
                    if raw_path.is_file():
                        raw_sha, raw_bytes = digest(raw_path.read_bytes()), raw_path.stat().st_size
                    else:
                        raw_sha, raw_bytes = None, 0
                    failure = {"status": "INCONCLUSIVE", "series_id": series_id, "run_id": run_id,
                        "plan": PLAN_VERSION, "baseline": BASELINE, "seed": SEED,
                        "runtime": entry["runtime"], "scenario": entry["scenario"], "scale": "L",
                        "attempt_number": attempt, "reason_code": state.get("reason_code", "checkpoint_without_summary"),
                        "raw_csv_sha256": raw_sha, "raw_csv_bytes": raw_bytes,
                        "measurement_series_completed": False,
                        "resume_policy": "preserve this failed attempt; use a new unique attempt ID",
                        "raw_storage": "private temporary directory; not a durable Library receipt"}
                    continuity.atomic_json(summary_path, failure)
                    continuity.atomic_json(checkpoint_path, failure)
                    results.append(failure)
                    attempt += 1
                    continue
                results.append(run_series(entry["runtime"], entry["scenario"], run_id,
                    outdir, plan_sha, attempt=attempt))
                break
            else:
                raise RuntimeError(f"screen profile exhausted three attempts: {entry['runtime']} {entry['scenario']}")
        provider_gates = current_provider_gate_status()
        decision = deterministic_owner_recommendation([
            {"candidate_id": name, "provider": name, "adapter": PROVIDER_ADAPTERS[name],
             "runtime_mode": "cloud", "gates": {gate: "INCONCLUSIVE" for gate in MANDATORY_GATES},
             "plan_version": PLAN_VERSION, "plan_sha256": plan_sha, "profiles": []}
            for name in PROVIDER_CANDIDATES], evidence_root=outdir / "verified-screen-evidence")
        latest = {}
        for result in results:
            runtime_key = result["runtime"]
            if runtime_key in LOCAL_RUNTIMES:
                runtime_key = ("D1_LOCAL_EMULATION" if runtime_key == "d1-local-emulation"
                               else "LIBSQL_LOCAL_EMBEDDED_NOT_TURSO")
            key = (runtime_key, result["scenario"])
            if key not in latest or result.get("attempt_number", 1) >= latest[key].get("attempt_number", 1):
                latest[key] = result
        completed_profiles = sum(
            x.get("raw_integrity_verified") is True and (
                x.get("measurement_series_completed") is True or x.get("status") == "PASS_LOCAL_SCREEN")
            for x in latest.values())
        passed_profiles = sum(x.get("status") == "PASS_LOCAL_SCREEN"
                              and x.get("raw_integrity_verified") is True for x in latest.values())
        summary = {"plan": PLAN_VERSION, "plan_sha256": plan_sha, "baseline": BASELINE, "seed": SEED,
            "run_id": run_id, "run_started_utc": results[0]["start_utc"],
            "run_finished_utc": utc(), "series": results,
            "series_count_completed": completed_profiles, "series_count_expected": len(plan["series"]),
            "series_count_passed_local_screen": passed_profiles,
            "series_count_inconclusive_attempts": sum(x.get("status") == "INCONCLUSIVE" for x in results),
            "duplicate_completed_attempts_preserved": max(0,
                sum(x.get("status") == "PASS_LOCAL_SCREEN" for x in results)
                - sum(x.get("status") == "PASS_LOCAL_SCREEN" for x in latest.values())),
            "execution_attempt_count": len(results), "series_attempts": results,
            "provider_measurement_series": 0, "cloud_calls": 0, "cloud_resources_created": 0,
            "provider_candidates": provider_gates, "recommendation": decision,
            "local_measurements_are_provider_evidence": False,
            "full_protocol_status": "NOT_RUN",
            "full_acceptance_criteria": {"RPO<=24h": "NOT_TESTED", "RTO<=4h": "NOT_TESTED",
                "30_day_autonomy": "NOT_TESTED", "recovery_witness": "NOT_PROVIDED",
                "FG-01..FG-07": "NOT_ACCEPTED"},
            "notes": ["local emulator technical screen only", "accelerated replay is not long-duration operation",
                "quota/network/physical row counters are null", "raw CSVs remain in ephemeral private output"]}
        if safe_summary_path:
            continuity.atomic_json(safe_summary_path, summary)
        return summary


def read_bounded_json(path, max_bytes=1024 * 1024):
    data = Path(path).read_bytes()
    if len(data) > max_bytes:
        raise ValueError("selection input exceeds size limit")
    value = json.loads(data)
    if not isinstance(value, dict):
        raise ValueError("selection input must be a JSON object")
    return value


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    plan = sub.add_parser("plan")
    provider_plan = sub.add_parser("provider-plan")
    cloud_status = sub.add_parser("cloud-status")
    run = sub.add_parser("run-local")
    run.add_argument("--run-id", required=True)
    run.add_argument("--out", default="/tmp/mad213-screening-v1")
    run.add_argument("--summary-out")
    gates = sub.add_parser("gates")
    evaluate = sub.add_parser("evaluate-candidates")
    evaluate.add_argument("--input", required=True)
    evaluate.add_argument("--evidence-root", required=True)
    dispatch = sub.add_parser("dispatch-p-s")
    dispatch.add_argument("--input", required=True,
        help="JSON object with candidate, request and preflight_claims; claims are revalidated and do not prove access")
    dispatch.add_argument("--evidence-root", required=True)
    dispatch.add_argument("--out", default="/tmp/mad213-cloud-private")
    route = sub.add_parser("route-profile")
    route.add_argument("--input", required=True, help="JSON object with candidate and one named L profile")
    route.add_argument("--evidence-root", required=True)
    args = parser.parse_args()
    if args.command == "plan":
        print(json.dumps(screening_manifest(), indent=2, sort_keys=True))
    elif args.command == "provider-plan":
        print(json.dumps(provider_screening_manifest(), indent=2, sort_keys=True))
    elif args.command == "cloud-status":
        print(json.dumps(current_cloud_profile_matrix(), indent=2, sort_keys=True))
    elif args.command == "gates":
        print(json.dumps(current_provider_gate_status(), indent=2, sort_keys=True))
    elif args.command == "run-local":
        result = run_all(args.run_id, args.out, args.summary_out)
        print(json.dumps(result, indent=2, sort_keys=True))
    elif args.command == "evaluate-candidates":
        value = read_bounded_json(args.input)
        candidates = value.get("candidates")
        if not isinstance(candidates, list):
            raise ValueError("input must contain a candidates list")
        result = deterministic_owner_recommendation(candidates, args.evidence_root)
        print(json.dumps(result, indent=2, sort_keys=True))
        if result["status"] == "NO_RECOMMENDATION":
            raise SystemExit(2)
    elif args.command == "dispatch-p-s":
        value = read_bounded_json(args.input)
        result = dispatch_existing_cloud_p_s(value.get("candidate"), value.get("request"),
            args.evidence_root, value.get("preflight_claims"), args.out)
        print(json.dumps(result, indent=2, sort_keys=True))
        if not result.get("launched"):
            raise SystemExit(2)
    elif args.command == "route-profile":
        value = read_bounded_json(args.input)
        result = cloud_screen_route(value.get("candidate"), value.get("profile"), args.evidence_root)
        print(json.dumps(result, indent=2, sort_keys=True))
        if result.get("status") != "READY":
            raise SystemExit(2)


if __name__ == "__main__":
    main()
