#!/usr/bin/env python3
"""Offline, fail-closed diagnostic for a future provider measurement.

This module reads local JSON claims only. It has no provider SDK, network client,
provisioning, or launch operation. Claims in that JSON are never promoted to
verified account facts; it cannot clear the account/resource gate for the
separately implemented but undeployed P/S Worker adapters.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any


PROTOCOL_BASELINE = "ca8959c112b356a60b83f644268b470789654e09"
PROVIDERS = ("D1", "TURSO", "NEON")
SCENARIOS = ("N", "P", "D1", "D2", "D3", "D4")
SCALES = ("S", "M", "L")
REPETITIONS = (1, 2, 3)
COMMON_WARMUP_SECONDS = 600

# These are internal benchmark caps from MAD-02.1.3-BENCHMARK-PLAN.md §3,
# including its shared Workers limits. They are not vendor Free-tier quotas.
WORKER_SERIES = {"worker_requests": 12_000}
WORKER_DAILY = {"worker_requests": 60_000}
WORKER_CANDIDATE = {"worker_requests": 300_000, "candidate_walltime_seconds": 336 * 60 * 60}

PROVIDER_CAPS: dict[str, dict[str, dict[str, int | float]]] = {
    "D1": {
        "per_series": {**WORKER_SERIES, "d1_rows_read": 1_000_000,
                        "d1_rows_written": 15_000, "d1_requests_per_invocation": 30,
                        "d1_database_mb": 300},
        "per_day_account": {**WORKER_DAILY, "d1_rows_read": 3_000_000,
                             "d1_rows_written": 60_000},
        "per_candidate": {**WORKER_CANDIDATE, "d1_rows_read": 30_000_000,
                          "d1_rows_written": 1_200_000, "two_d1_databases_mb": 600,
                          "external_copies_gb": 1},
    },
    "TURSO": {
        "per_series": {**WORKER_SERIES, "turso_rows_read": 1_000_000,
                        "turso_rows_written": 100_000, "turso_network_mb": 100},
        "per_day_account": WORKER_DAILY.copy(),
        "per_candidate": {**WORKER_CANDIDATE, "turso_rows_read": 50_000_000,
                          "turso_rows_written": 3_000_000, "turso_active_storage_gb": 1,
                          "turso_network_gb": 2, "turso_embedded_sync_bytes": 0,
                          "external_copies_gb": 1},
    },
    "NEON": {
        "per_series": {**WORKER_SERIES, "neon_cu_hours": 6, "neon_network_mb": 100},
        "per_day_account": WORKER_DAILY.copy(),
        "per_candidate": {**WORKER_CANDIDATE, "neon_cu_hours": 50,
                          "neon_network_gb": 2, "neon_project_storage_mb": 500,
                          "external_copies_gb": 1},
    },
}

# Exact scenario measurement windows from the accepted plan §2. The fixed
# 10-minute common warm-up is added separately. Probe and teardown time is not
# specified as a duration in the plan, so this remains a lower bound only.
SCENARIO_WINDOWS_SECONDS = {
    "N": 24 * 60 * 60 + 30 * 60,
    "P": 5 * 60 + 30,
    "D1": 75 * 60,
    "D2": 20 * 60,
    "D3": 30 * 60,
    "D4": 240 * 60,
}

_ALLOWED_TOP = {
    "schema_version", "provider", "scenario", "scale", "repetition",
    "planned_start_utc", "session_evidence", "quota_evidence",
    "isolation_evidence", "resource_bounds",
}
_ALLOWED_SESSION = {"expires_at_utc", "source_type", "evidence_sha256"}
_ALLOWED_QUOTA = {
    "free_plan_confirmed", "paid_fallback_disabled", "observed_at_utc",
    "source_type", "evidence_sha256", "remaining_per_day_account",
    "remaining_per_candidate",
}
_ALLOWED_ISOLATION = {
    "temporary_isolated_resources", "production_separated", "cleanup_access_confirmed",
    "resource_ids", "source_type", "evidence_sha256",
}
_ALLOWED_BOUNDS = {
    "source_type", "evidence_sha256", "per_series", "projected_per_day_account",
    "projected_per_candidate",
}


def _parse_utc(value: Any) -> datetime | None:
    if not isinstance(value, str):
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None or parsed.utcoffset() is None:
        return None
    return parsed.astimezone(timezone.utc)


def _sha256_claim(value: Any) -> bool:
    return isinstance(value, str) and re.fullmatch(r"[0-9a-fA-F]{64}", value) is not None


def _safe_object(value: Any, allowed: set[str], label: str, blockers: set[str]) -> dict[str, Any]:
    if not isinstance(value, dict):
        blockers.add(f"{label}_missing_or_invalid")
        return {}
    if any(not isinstance(key, str) or key not in allowed for key in value):
        # Do not echo unknown keys/values; they may contain credentials.
        blockers.add(f"{label}_has_unsupported_fields")
    return {key: item for key, item in value.items() if isinstance(key, str) and key in allowed}


def _check_budget_map(values: Any, caps: dict[str, int | float], label: str,
                      blockers: set[str]) -> dict[str, float | int]:
    if not isinstance(values, dict):
        blockers.add(f"{label}_missing")
        return {}
    actual: dict[str, float | int] = {}
    if set(values) != set(caps):
        blockers.add(f"{label}_incomplete")
    for name, cap in caps.items():
        amount = values.get(name)
        if isinstance(amount, bool) or not isinstance(amount, (int, float)) or amount < 0:
            blockers.add(f"{label}_missing:{name}")
            continue
        actual[name] = amount
        if amount > cap:
            blockers.add(f"{label}_exceeds_internal_cap:{name}")
    return actual


def _check_remaining(remaining: Any, projection: dict[str, int | float], label: str,
                     blockers: set[str]) -> None:
    if not isinstance(remaining, dict):
        blockers.add(f"{label}_missing")
        return
    if set(remaining) != set(projection):
        blockers.add(f"{label}_incomplete")
    for name, needed in projection.items():
        amount = remaining.get(name)
        if isinstance(amount, bool) or not isinstance(amount, (int, float)) or amount < 0:
            blockers.add(f"{label}_missing:{name}")
        elif amount < needed:
            blockers.add(f"{label}_below_projected_use:{name}")


def evaluate_preflight(payload: Any, *, now: datetime | None = None) -> dict[str, Any]:
    """Return a diagnostic result; it can never authorize a cloud launch.

    `now` exists for deterministic unit tests and clock injection only. This is
    not a benchmark timer and does not alter a protocol measurement window.
    """
    blockers: set[str] = set()
    now = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
    if not isinstance(payload, dict):
        payload = {}
        blockers.add("input_missing_or_invalid")
    if any(not isinstance(key, str) or key not in _ALLOWED_TOP for key in payload):
        blockers.add("input_has_unsupported_fields")

    provider = payload.get("provider")
    scenario = payload.get("scenario")
    scale = payload.get("scale")
    repetition = payload.get("repetition")
    if provider not in PROVIDERS:
        blockers.add("provider_missing_or_unsupported")
    if scenario not in SCENARIOS:
        blockers.add("scenario_missing_or_unsupported")
    if scale not in SCALES:
        blockers.add("scale_missing_or_unsupported")
    if isinstance(repetition, bool) or repetition not in REPETITIONS:
        blockers.add("repetition_missing_or_unsupported")
    if payload.get("schema_version") != 1:
        blockers.add("schema_version_missing_or_unsupported")

    planned_start = _parse_utc(payload.get("planned_start_utc")) or now
    if payload.get("planned_start_utc") is not None and _parse_utc(payload.get("planned_start_utc")) is None:
        blockers.add("planned_start_invalid")

    session = _safe_object(payload.get("session_evidence"), _ALLOWED_SESSION, "session_evidence", blockers)
    quota = _safe_object(payload.get("quota_evidence"), _ALLOWED_QUOTA, "quota_evidence", blockers)
    isolation = _safe_object(payload.get("isolation_evidence"), _ALLOWED_ISOLATION, "isolation_evidence", blockers)
    bounds = _safe_object(payload.get("resource_bounds"), _ALLOWED_BOUNDS, "resource_bounds", blockers)

    window_seconds = SCENARIO_WINDOWS_SECONDS.get(scenario, 0)
    required_protocol_seconds = COMMON_WARMUP_SECONDS + window_seconds if window_seconds else 0
    session_expires = _parse_utc(session.get("expires_at_utc"))
    if session_expires is None:
        blockers.add("session_deadline_missing_or_invalid")
    elif required_protocol_seconds and session_expires < max(now, planned_start) + timedelta(seconds=required_protocol_seconds):
        blockers.add("session_too_short_for_fixed_protocol_window")
    # A session expiry supplied in JSON is a claim. Cloud Environment status in
    # this workspace exposes no authoritative session-expiry field.
    blockers.add("session_expiry_claim_unverified")
    blockers.add("probe_setup_and_cleanup_duration_not_bounded_by_plan")

    if not quota.get("free_plan_confirmed"):
        blockers.add("free_plan_not_confirmed_by_input")
    if not quota.get("paid_fallback_disabled"):
        blockers.add("paid_fallback_not_confirmed_disabled")
    if not _parse_utc(quota.get("observed_at_utc")):
        blockers.add("quota_observation_time_missing_or_invalid")
    if not _sha256_claim(quota.get("evidence_sha256")):
        blockers.add("quota_evidence_reference_missing_or_invalid")
    # A filename, hash, owner declaration, or `verified=true` field is not an
    # authenticated provider observation; this harness has no verifier.
    blockers.add("provider_quota_evidence_unverifiable_without_account_access")

    resource_ids = isolation.get("resource_ids")
    if (isolation.get("temporary_isolated_resources") is not True
            or isolation.get("production_separated") is not True
            or isolation.get("cleanup_access_confirmed") is not True
            or not isinstance(resource_ids, list) or not resource_ids
            or not all(isinstance(item, str) and item.strip() for item in resource_ids)):
        blockers.add("isolation_not_proven_by_input")
    if not _sha256_claim(isolation.get("evidence_sha256")):
        blockers.add("isolation_evidence_reference_missing_or_invalid")
    blockers.add("isolation_evidence_unverifiable_without_account_access")

    if provider in PROVIDERS:
        caps = PROVIDER_CAPS[provider]
        if scenario == "D4" and provider == "D1":
            caps = {**caps, "per_series": {**caps["per_series"], "d1_rows_written": 60_000}}
        per_series = _check_budget_map(bounds.get("per_series"), caps["per_series"], "per_series_budget", blockers)
        per_day = _check_budget_map(bounds.get("projected_per_day_account"), caps["per_day_account"], "daily_account_budget", blockers)
        per_candidate = _check_budget_map(bounds.get("projected_per_candidate"), caps["per_candidate"], "candidate_budget", blockers)
        _check_remaining(quota.get("remaining_per_day_account"), per_day, "remaining_daily_quota", blockers)
        _check_remaining(quota.get("remaining_per_candidate"), per_candidate, "remaining_candidate_quota", blockers)
        # Explicit bound values remain untrusted claims even if their arithmetic fits.
        blockers.add("provider_usage_bounds_unverified_and_uninstrumented")
        if provider == "D1":
            blockers.add("d1_worker_cpu_and_account_daily_usage_not_verified")
        elif provider == "TURSO":
            blockers.add("turso_live_row_and_network_metering_not_available_in_sdk_contract")
        elif provider == "NEON":
            blockers.add("neon_live_cu_and_network_metering_not_available_in_sdk_contract")
    else:
        per_series, per_day, per_candidate = {}, {}, {}

    # Adapters and a P/S entry point are being prepared. Input JSON alone cannot
    # verify quotas/isolation or clear the live gate, so it cannot enable a launch.
    blockers.add("cloud_measurement_gate_not_cleared_by_verified_evidence")
    blockers.add("trusted_evidence_verifier_not_implemented")

    budget_blocker_prefixes = (
        "per_series_budget_", "daily_account_budget_", "candidate_budget_",
        "remaining_daily_quota_", "remaining_candidate_quota_",
    )
    budget_inputs_complete_and_within_caps = (
        provider in PROVIDERS
        and scenario in SCENARIOS
        and not any(code.startswith(budget_blocker_prefixes) for code in blockers)
    )

    return {
        "status": "BLOCKED",
        "launch_permitted": False,
        "measurement_started": False,
        "provider_requests": 0,
        "resources_created": 0,
        "baseline": PROTOCOL_BASELINE,
        "provider": provider if provider in PROVIDERS else None,
        "scenario": scenario if scenario in SCENARIOS else None,
        "scale": scale if scale in SCALES else None,
        "repetition": repetition if repetition in REPETITIONS and not isinstance(repetition, bool) else None,
        "required_protocol_seconds_lower_bound": required_protocol_seconds,
        "input_claims_within_internal_caps": budget_inputs_complete_and_within_caps,
        "claimed_budget_values": {"per_series": per_series, "per_day_account": per_day,
                                  "per_candidate": per_candidate},
        "blockers": sorted(blockers),
        "blocker_classes": {
            "owner_evidence_required": ["provider_quota_evidence_unverifiable_without_account_access",
                                        "isolation_evidence_unverifiable_without_account_access",
                                        "session_expiry_claim_unverified"],
            "technical_runner_blockers": ["cloud_measurement_gate_not_cleared_by_verified_evidence",
                                           "trusted_evidence_verifier_not_implemented",
                                           "provider_usage_bounds_unverified_and_uninstrumented",
                                           "d1_worker_cpu_and_account_daily_usage_not_verified",
                                           "turso_live_row_and_network_metering_not_available_in_sdk_contract",
                                           "neon_live_cu_and_network_metering_not_available_in_sdk_contract",
                                           "probe_setup_and_cleanup_duration_not_bounded_by_plan"],
        },
        "note": "Diagnostic only. Input fields are claims, never verified quota, isolation, session lifetime, or provider measurements.",
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", help="Local JSON claims file; no provider connection is made")
    args = parser.parse_args()
    if args.input:
        try:
            raw = Path(args.input).read_bytes()
            if len(raw) > 128 * 1024:
                raise ValueError("input exceeds 128 KiB diagnostic limit")
            payload = json.loads(raw)
        except (OSError, json.JSONDecodeError, ValueError):
            payload = None
    else:
        payload = None
    result = evaluate_preflight(payload)
    print(json.dumps(result, indent=2, sort_keys=True))
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
