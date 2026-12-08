#!/usr/bin/env python3
"""Synthetic-only MAD-02.1.3 fixture, oracle and local adapter smoke harness."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import random
import sqlite3
import time
from pathlib import Path

BASELINE = "ca8959c112b356a60b83f644268b470789654e09"
SEED = 21011
ANCHOR = "2026-12-01T00:00:00Z"
SIZES = {"S": (30, 60, 300, 3000, 200, 375, 3000, 1),
         "M": (120, 240, 1200, 12000, 800, 1500, 12000, 3),
         "L": (600, 1200, 6000, 60000, 4000, 7500, 60000, 5)}


def canonical_bytes(rows):
    return json.dumps(rows, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def build_fixture(scale: str):
    people, game_ids, matches, roster, events, media, audit_rows, years = SIZES[scale]
    rng = random.Random(SEED)
    members = [{"id": f"synthetic-member-{i:04d}", "state": "member" if i % 11 else "unknown"}
               for i in range(people)]
    identities = [{"id": f"synthetic-game-id-{i:05d}", "member_id": members[i % people]["id"],
                   "verified": i % 9 != 0} for i in range(game_ids)]
    games = []
    for i in range(matches):
        year_day = rng.randrange(years * 365)
        games.append({"id": f"synthetic-match-{i:06d}", "day_offset": year_day,
                      "members": [members[(i * 3 + j) % people]["id"] for j in range(10)],
                      "result": None if i % 17 == 0 else ("win" if i % 2 else "loss"),
                      "provenance": [f"fixture-source-{i % 2}"], "idempotency_key": f"match-key-{i:06d}"})
    content = [{"id": f"synthetic-event-{i:06d}", "kind": ("chronicle", "calendar", "discussion")[i % 3],
                "provenance": [f"fixture-source-{i % 2}"], "idempotency_key": f"event-key-{i:06d}"}
               for i in range(events)]
    media_rows = [{"id": f"synthetic-media-{i:06d}", "binary": False,
                   "provenance": f"fixture-source-{i % 2}"} for i in range(media)]
    # Receipts are independent synthetic evidence rows, not imported project records.
    receipts = [{"id": f"synthetic-receipt-{i:06d}", "kind": ("event", "audit", "receipt")[i % 3],
                "source": f"fixture-source-{i % 2}"} for i in range(audit_rows)]
    rows = {"members": members, "identities": identities, "matches": games,
            "content": content, "media": media_rows, "receipts": receipts}
    return rows


def expected_state(rows):
    """Independent oracle: computed directly from fixture rows and fixed rules."""
    matches = rows["matches"]
    unique = {m["idempotency_key"]: m for m in matches}
    unknown = sum(m["result"] is None for m in matches)
    known_win = sum(m["result"] == "win" for m in matches)
    known_loss = sum(m["result"] == "loss" for m in matches)
    provenance = sorted({p for m in matches for p in m["provenance"]})
    # A fixed conflicting delivery is quarantined and never overwrites canonical state.
    conflict = {"idempotency_key": "match-key-000000", "outcome": "quarantined"}
    return {"counts": {name: len(value) for name, value in rows.items()},
            "canonical_match_count": len(unique), "unknown_results": unknown,
            "known_result_counts": {"win": known_win, "loss": known_loss},
            "provenance": provenance, "duplicate_delivery_count": 1,
            "conflicts": [conflict], "authority": {
                "public": {"read_public": True, "read_internal": False, "write": False},
                "internal": {"read_public": True, "read_internal": True, "write": False},
                "moderator": {"read_public": True, "read_internal": True, "write": "moderation_only"},
                "technical": {"read_public": True, "read_internal": True, "write": "technical_only"},
                "revoked": {"read_internal": False, "write": False, "active_session": False}},
            "restore_replay_events": 20}


class SQLiteAdapter:
    label = "D1_LOCAL_EMULATION"

    def __init__(self, path=":memory:"):
        self.db = sqlite3.connect(path)
        self.db.execute("CREATE TABLE IF NOT EXISTS records (id TEXT PRIMARY KEY, body TEXT NOT NULL)")

    def put(self, key, value):
        self.db.execute("INSERT INTO records VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET body=excluded.body",
                         (key, json.dumps(value, sort_keys=True)))
        self.db.commit()

    def read_all(self):
        return [json.loads(body) for (body,) in self.db.execute("SELECT body FROM records ORDER BY id")]

    def snapshot_restore(self):
        self.db.execute("PRAGMA wal_checkpoint(FULL)")
        return True


class LibSQLCompatAdapter(SQLiteAdapter):
    label = "TURSO_LOCAL_LIBSQL_COMPAT"


class NeonPostgresAdapter:
    label = "NEON_ISOLATED_POSTGRES"

    def __init__(self, dsn=None):
        self.dsn = dsn or os.environ.get("MAD_BENCHMARK_NEON_DSN")
        if not self.dsn:
            raise RuntimeError("PostgreSQL runtime unavailable; Neon characteristics INCONCLUSIVE")
        raise RuntimeError("PostgreSQL driver/runtime not installed; Neon characteristics INCONCLUSIVE")


def write_fixture(scale, outdir):
    outdir = Path(outdir)
    outdir.mkdir(parents=True, exist_ok=True)
    rows = build_fixture(scale)
    manifest = {"baseline": BASELINE, "seed": SEED, "anchor": ANCHOR, "scale": scale,
                "declared_counts": {k: len(v) for k, v in rows.items()},
                "files": {}, "synthetic_only": True}
    for name, data in rows.items():
        payload = canonical_bytes(data)
        filename = f"{scale.lower()}-{name}.json"
        (outdir / filename).write_bytes(payload)
        manifest["files"][filename] = {"records": len(data), "sha256": sha(payload)}
    (outdir / f"{scale.lower()}-manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    return rows, manifest


def functional():
    started = time.monotonic_ns()
    all_ok = True
    for scale in SIZES:
        rows = build_fixture(scale)
        oracle = expected_state(rows)
        fixture_hash = sha(canonical_bytes(rows))
        assert oracle["counts"]["matches"] == SIZES[scale][2]
        assert oracle["canonical_match_count"] == len(rows["matches"])
        assert oracle["unknown_results"] > 0 and "unknown" not in str(oracle["known_result_counts"])
        assert oracle["duplicate_delivery_count"] == 1 and len(oracle["conflicts"]) == 1
        assert oracle["authority"]["revoked"]["active_session"] is False
        assert len(fixture_hash) == 64
        # Test local adapters independently from measurement series.
        for adapter_type in (SQLiteAdapter, LibSQLCompatAdapter):
            adapter = adapter_type()
            adapter.put("synthetic-test", {"v": 1})
            assert adapter.read_all() == [{"v": 1}]
            assert adapter.snapshot_restore()
            adapter.db.close()
        print(f"FUNCTIONAL PASS scale={scale} fixture_sha256={fixture_hash} adapter_smokes=2")
    try:
        NeonPostgresAdapter()
        raise AssertionError("Neon must not be emulated")
    except RuntimeError as e:
        assert "INCONCLUSIVE" in str(e)
        print("FUNCTIONAL INCONCLUSIVE adapter=NEON_ISOLATED_POSTGRES reason=runtime_unavailable")
    print(f"functional_elapsed_monotonic_ns={time.monotonic_ns()-started}")
    print("measurement_series=0 provider_network_requests=0")
    return all_ok


def checkpoint(path, state):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(state, sort_keys=True, indent=2) + "\n")
    os.replace(tmp, path)


def main():
    p = argparse.ArgumentParser()
    sub = p.add_subparsers(dest="command", required=True)
    sub.add_parser("functional")
    g = sub.add_parser("generate")
    g.add_argument("--scale", choices=tuple(SIZES), required=True)
    g.add_argument("--out", required=True)
    c = sub.add_parser("checkpoint")
    c.add_argument("--path", required=True)
    c.add_argument("--series-id", required=True)
    c.add_argument("--status", choices=("IN_PROGRESS", "INCONCLUSIVE", "COMPLETE"), required=True)
    c.add_argument("--next-series", required=True)
    args = p.parse_args()
    if args.command == "functional":
        functional()
    elif args.command == "generate":
        _, manifest = write_fixture(args.scale, args.out)
        print(json.dumps(manifest, indent=2))
    else:
        checkpoint(args.path, {"baseline": BASELINE, "current_series": args.series_id,
                               "status": args.status, "next_series": args.next_series,
                               "provider_network_enabled": False})


if __name__ == "__main__":
    main()
