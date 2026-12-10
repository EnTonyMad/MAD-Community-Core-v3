#!/usr/bin/env python3
"""Read-only lower-bound arithmetic for L fixture preparation; never writes or connects."""
from __future__ import annotations

import argparse
import json
import math
import re
from pathlib import Path

import cloud_preflight
import harness


def calculate():
    records = sum(harness.SIZES["L"][:7])
    # D1/Turso load emits INSERT, record-count update, and canonical UPDATE per row.
    statements_per_row = 3
    max_statements = int(re.search(
        r"const MAX_STATEMENTS_PER_INVOCATION = (\d+)",
        (Path(__file__).parent / "workers" / "repositories.mjs").read_text()).group(1))
    batch_rows = max_statements // statements_per_row
    batches_per_copy = math.ceil(records / batch_rows)
    preliminary_profiles = 6
    separate_restore_copies = 1
    total_copies = preliminary_profiles + separate_restore_copies
    canonical_rows_all_copies = records * total_copies
    loader_row_touches_all_copies = canonical_rows_all_copies * statements_per_row
    worker_requests_all_copies = batches_per_copy * total_copies
    worker_request_cap_per_series = harness.WorkersHttpAdapter.MAX_WORKER_REQUESTS_PER_SERIES

    results = {}
    for provider in ("D1", "TURSO"):
        caps = cloud_preflight.PROVIDER_CAPS[provider]
        per_series = caps["per_series"]
        per_candidate = caps["per_candidate"]
        daily = caps["per_day_account"]
        write_cap_key = "d1_rows_written" if provider == "D1" else "turso_rows_written"
        daily_write_cap = daily.get(write_cap_key)
        series_cap = per_series[write_cap_key]
        d4_series_cap = 60_000 if provider == "D1" else series_cap
        candidate_cap = per_candidate[write_cap_key]
        results[provider] = {
            "canonical_rows_per_L_copy_lower_bound": records,
            "loader_row_touches_per_copy_lower_bound_excluding_indexes": records * statements_per_row,
            "D1_or_Turso_batch_rows": batch_rows,
            "batches_per_copy": batches_per_copy,
            "worker_request_cap_per_series": worker_request_cap_per_series,
            "one_L_seed_batches_exceed_per_series_request_cap": batches_per_copy > worker_request_cap_per_series,
            "batches_UTC_day_minimum_for_worker_request_cap": math.ceil(
                worker_requests_all_copies / daily["worker_requests"]),
            "copies_in_B_candidate_lower_bound": total_copies,
            "all_copies_canonical_rows_lower_bound": canonical_rows_all_copies,
            "all_copies_loader_row_touches_lower_bound_excluding_scenario_ops_and_indexes": loader_row_touches_all_copies,
            "all_copies_worker_requests_lower_bound": worker_requests_all_copies,
            "per_series_rows_written_cap": series_cap,
            "one_L_copy_exceeds_per_series_even_if_seed_is_outside_timed_window": records > series_cap,
            "loader_touch_lower_bound_exceeds_per_series": records * statements_per_row > series_cap,
            "D4_primary_plus_restore_canonical_rows_lower_bound": records * 2,
            "D4_primary_plus_restore_loader_touches_lower_bound_excluding_indexes": records * 2 * statements_per_row,
            "D4_per_series_rows_written_cap": d4_series_cap,
            "D4_loader_lower_bound_exceeds_per_series": records * 2 * statements_per_row > d4_series_cap,
            "per_candidate_rows_written_cap": candidate_cap,
            "all_copies_loader_lower_bound_exceeds_per_candidate": loader_row_touches_all_copies > candidate_cap,
            "daily_rows_written_cap": daily_write_cap,
            "UTC_days_lower_bound_for_all_copies_by_rows_written_only": (
                math.ceil(loader_row_touches_all_copies / daily_write_cap) if daily_write_cap else None),
            "separate_preparation_budget_defined_by_protocol": False,
            "indexes_metadata_retries_and_scenario_operations_included": False,
        }
    return {
        "mode": "DRY_RUN_READ_ONLY_NO_PROVIDER_OR_DATABASE_IO",
        "fixture_seed": harness.SEED,
        "L_canonical_rows": records,
        "statements_per_seed_row_for_D1_Turso_current_loader": statements_per_row,
        "profiles_per_candidate": preliminary_profiles,
        "additional_D4_restore_copy": separate_restore_copies,
        "providers": results,
        "interpretation": "off-window timing does not exempt writes from per-series or per-candidate caps; counts omit index, metadata, retry, and timed scenario writes",
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dry-run", action="store_true", required=True,
                        help="required; performs arithmetic only and never writes")
    args = parser.parse_args()
    if args.dry_run:
        print(json.dumps(calculate(), indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
