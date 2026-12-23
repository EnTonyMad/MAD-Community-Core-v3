#!/usr/bin/env python3
"""Fail-closed validator for read-only provider telemetry snapshots.

This module performs no network I/O. The caller must obtain snapshots through
an approved read-only provider API and pass the exact identity/window here.
It never treats a snapshot as fresh unless its source contract supports a
bounded lag shorter than the remaining budget horizon.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any


@dataclass(frozen=True)
class MeterContract:
    metrics: tuple[str, ...]
    freshness_bound_seconds: int | None
    online_stop_eligible: bool
    limitation: str


CONTRACTS = {
    "cloudflare_workers": MeterContract(
        ("requests", "cpu_time"), None, False,
        "Workers analytics is historical/quantile data; recent interval may lag and GraphQL is not billing usage.",
    ),
    "cloudflare_d1": MeterContract(
        ("rows_read", "rows_written"), 0, False,
        "D1 result metadata is per-operation; this harness has no authenticated account/day feed or next-operation reserve proof.",
    ),
    "turso": MeterContract(
        ("rows_read", "rows_written", "bytes_synced"), None, False,
        "Platform usage endpoint returns range totals but documents no freshness bound or observation timestamp.",
    ),
    "neon": MeterContract(
        ("compute_unit_seconds", "public_network_transfer_bytes"), 900, False,
        "Consumption API updates approximately every 15 minutes and is unavailable on Free plans.",
    ),
}


def _time(value: Any) -> datetime | None:
    if not isinstance(value, str):
        return None
    try:
        result = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if result.tzinfo is None:
        return None
    return result.astimezone(timezone.utc)


def validate_snapshot(snapshot: Any, *, provider: str, account_id: str,
                      resource_ids: set[str], window_start_utc: str,
                      window_end_utc: str, now_utc: str,
                      max_age_seconds: int, required_reserve: dict[str, float],
                      remaining: dict[str, float]) -> dict[str, Any]:
    """Validate identity, complete time coverage, freshness, counters and reserve.

    The snapshot shape is deliberately provider-neutral and transport-agnostic.
    `source_authoritative` must be supplied by a provider-specific adapter from
    documented API provenance, not caller assertion. Even valid observations
    cannot open provider gates where the contract says the feed cannot timely-stop.
    """
    blockers: list[str] = []
    contract = CONTRACTS.get(provider)
    if contract is None:
        return {"status": "BLOCKED", "can_continue": False, "blockers": ["unknown_provider"]}
    if not isinstance(snapshot, dict):
        snapshot = {}
    start, end, observed, now = map(_time, (window_start_utc, window_end_utc,
        snapshot.get("observed_at_utc"), now_utc))
    if not account_id or snapshot.get("account_id") != account_id:
        blockers.append("account_identity_mismatch")
    actual_ids = snapshot.get("resource_ids")
    if not isinstance(actual_ids, list) or set(actual_ids) != resource_ids:
        blockers.append("resource_identity_mismatch")
    if start is None or end is None or end <= start:
        blockers.append("requested_window_invalid")
    if snapshot.get("window_start_utc") != window_start_utc or snapshot.get("window_end_utc") != window_end_utc:
        blockers.append("window_coverage_mismatch")
    if not snapshot.get("complete") is True:
        blockers.append("observation_incomplete")
    if snapshot.get("source_authoritative") is not True:
        blockers.append("source_authority_unverified")
    if observed is None or now is None or observed > now:
        blockers.append("observation_time_invalid")
    elif (now - observed).total_seconds() > max_age_seconds:
        blockers.append("observation_stale")
    values = snapshot.get("counters")
    if not isinstance(values, dict) or set(values) != set(contract.metrics):
        blockers.append("counter_set_incomplete")
        values = values if isinstance(values, dict) else {}
    for metric in contract.metrics:
        value = values.get(metric)
        if isinstance(value, bool) or not isinstance(value, (int, float)) or value < 0:
            blockers.append(f"counter_invalid:{metric}")
    for metric, reserve in required_reserve.items():
        value = remaining.get(metric) if isinstance(remaining, dict) else None
        if isinstance(value, bool) or not isinstance(value, (int, float)) or value < reserve:
            blockers.append(f"reserve_unconfirmed_or_insufficient:{metric}")
    if not contract.online_stop_eligible:
        blockers.append("feed_not_proven_timely_for_online_stop")
    return {"status": "PASS" if not blockers else "BLOCKED", "can_continue": not blockers,
            "provider": provider, "metrics": list(contract.metrics),
            "freshness_bound_seconds": contract.freshness_bound_seconds,
            "blockers": sorted(set(blockers)), "provider_requests": 0,
            "measurement_started": False}
