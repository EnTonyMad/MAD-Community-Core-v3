#!/usr/bin/env python3
"""Synthetic-only MAD-02.1.3 fixture, oracle and local adapter smoke harness."""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import os
import platform
import random
import shutil
import sqlite3
import statistics
import subprocess
import sys
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import wait, FIRST_COMPLETED
from datetime import datetime, timezone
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


def flattened_fixture(rows):
    return sorted([{**record, "_collection": collection}
                   for collection, records in rows.items() for record in records],
                  key=lambda record: f'{record["_collection"]}/{record["id"]}')


def authority_rules():
    return {
        "public": {"read_public": True, "read_internal": False, "write": False},
        "internal": {"read_public": True, "read_internal": True, "write": False},
        "moderator": {"read_public": True, "read_internal": True, "write": "moderation_only"},
        "technical": {"read_public": True, "read_internal": True, "write": "technical_only"},
        "revoked": {"read_internal": False, "write": False, "active_session": False},
    }


class SQLiteAdapter:
    label = "D1_LOCAL_EMULATION"

    def __init__(self, path=":memory:"):
        self.path = path
        self.db = sqlite3.connect(path, check_same_thread=False)
        self.lock = threading.RLock()
        self.db.execute("CREATE TABLE IF NOT EXISTS records (id TEXT PRIMARY KEY, body TEXT NOT NULL)")
        self.db.execute("CREATE TABLE IF NOT EXISTS conflicts (id TEXT PRIMARY KEY, body TEXT NOT NULL)")
        self.db.execute("CREATE TABLE IF NOT EXISTS access_state (id TEXT PRIMARY KEY, body TEXT NOT NULL)")

    def put(self, key, value):
        with self.lock:
            self.db.execute("INSERT INTO records VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET body=excluded.body",
                             (key, json.dumps(value, sort_keys=True)))
            self.db.commit()

    def read_all(self):
        with self.lock:
            return [json.loads(body) for (body,) in self.db.execute("SELECT body FROM records ORDER BY id")]

    def load(self, records):
        with self.lock:
            self.db.executemany("INSERT INTO records VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET body=excluded.body",
                                [(f'{x["_collection"]}/{x["id"]}', json.dumps(x, sort_keys=True)) for x in records])
            self.db.commit()

    def canonical_state(self):
        return self.read_all()

    def get(self, key):
        with self.lock:
            row = self.db.execute("SELECT body FROM records WHERE id=?", (key,)).fetchone()
        return json.loads(row[0]) if row else None

    def aggregate(self):
        with self.lock:
            return self.db.execute("SELECT COUNT(*) FROM records").fetchone()[0]

    def snapshot_restore(self, backup_path):
        Path(backup_path).parent.mkdir(parents=True, exist_ok=True)
        self.db.commit()
        backup = sqlite3.connect(backup_path)
        self.db.backup(backup)
        backup.close()
        self.db.close()
        self.db = sqlite3.connect(backup_path, check_same_thread=False)
        state = self.read_all()
        self.db.close()
        restored = backup_path + ".restored"
        shutil.copy2(backup_path, restored)
        self.path = restored
        self.db = sqlite3.connect(restored, check_same_thread=False)
        self.lock = threading.RLock()
        return state

    def restore_existing(self, backup_path):
        restored = backup_path + ".replayed"
        self.db.close()
        shutil.copy2(backup_path, restored)
        self.path = restored
        self.db = sqlite3.connect(restored, check_same_thread=False)
        self.lock = threading.RLock()
        return self.read_all()

    def record_conflict(self, key, body):
        with self.lock:
            self.db.execute("INSERT INTO conflicts VALUES (?, ?)", (key, json.dumps(body, sort_keys=True)))
            self.db.commit()

    def set_authority(self, role, grants):
        with self.lock:
            self.db.execute("INSERT INTO access_state VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET body=excluded.body",
                            (role, json.dumps(grants, sort_keys=True)))
            self.db.commit()

    def metadata_state(self):
        with self.lock:
            conflicts = self.db.execute("SELECT id, body FROM conflicts ORDER BY id").fetchall()
            auth = self.db.execute("SELECT id, body FROM access_state ORDER BY id").fetchall()
        return {"conflicts": [(key, json.loads(body)) for key, body in conflicts],
                "authority": [(key, json.loads(body)) for key, body in auth]}

    def close(self):
        self.db.close()


class LibSQLLocalAdapter:
    """Real local libSQL engine through @libsql/client's file: runtime."""
    label = "LIBSQL_LOCAL_EMBEDDED_NOT_TURSO"

    def __init__(self, path):
        self.path = str(Path(path).resolve())
        self.driver = Path(__file__).with_name("libsql_driver.cjs")
        module = Path("/tmp/mad213-libsql/node_modules/@libsql/client")
        if not module.exists():
            raise RuntimeError("local libSQL package unavailable; no SQLite substitution allowed")
        self.proc = subprocess.Popen(["node", str(self.driver), self.path, str(module)],
                                     stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                     stderr=subprocess.PIPE, text=True, bufsize=1)
        self.lock = threading.Lock()
        self.call("init", None)

    def call(self, op, payload):
        with self.lock:
            self.proc.stdin.write(json.dumps({"op": op, "payload": payload}) + "\n")
            self.proc.stdin.flush()
            line = self.proc.stdout.readline()
            if not line:
                err = self.proc.stderr.read()
                raise RuntimeError(f"local libSQL driver terminated: {err[-1000:]}")
            reply = json.loads(line)
            if not reply["ok"]:
                raise RuntimeError(reply["error"])
            return reply.get("result")

    def put(self, key, value):
        self.call("put", {"id": key, "body": value})

    def load(self, records):
        self.call("load", records)

    def read_all(self):
        return self.call("read", None)

    def canonical_state(self):
        return self.read_all()

    def get(self, key):
        return self.call("get", key)

    def aggregate(self):
        return self.call("aggregate", None)

    def record_conflict(self, key, body):
        self.call("conflict", {"id": key, "body": body})

    def set_authority(self, role, grants):
        self.call("authority", {"id": role, "body": grants})

    def metadata_state(self):
        return self.call("metadata", None)

    def snapshot_restore(self, backup_path):
        Path(backup_path).parent.mkdir(parents=True, exist_ok=True)
        self.call("close", None)
        shutil.copy2(self.path, backup_path)
        shutil.copy2(backup_path, self.path + ".restored")
        self.path = self.path + ".restored"
        self.proc = subprocess.Popen(["node", str(self.driver), self.path, str(Path("/tmp/mad213-libsql/node_modules/@libsql/client"))],
                                     stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                     text=True, bufsize=1)
        self.lock = threading.Lock()
        self.call("init", None)
        return self.read_all()

    def restore_existing(self, backup_path):
        self.call("close", None)
        restored = self.path + ".replayed"
        shutil.copy2(backup_path, restored)
        self.path = restored
        self.proc = subprocess.Popen(["node", str(self.driver), self.path, str(Path("/tmp/mad213-libsql/node_modules/@libsql/client"))],
                                     stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                     text=True, bufsize=1)
        self.lock = threading.Lock()
        self.call("init", None)
        return self.read_all()

    def close(self):
        if self.proc.poll() is None:
            self.call("close", None)
            self.proc.wait(timeout=5)


class LocalPostgresAdapter:
    label = "LOCAL_POSTGRES_17_NOT_NEON"

    def __init__(self, dsn=None):
        # Explicitly accept only the task-owned local PostgreSQL service, never a provider DSN.
        self.dsn = dsn or os.environ.get("MAD_LOCAL_POSTGRES_DSN")
        if not self.dsn:
            raise RuntimeError("local PostgreSQL runtime unavailable; Neon characteristics INCONCLUSIVE")
        if not self.dsn.startswith(("postgresql://postgres:", "postgres://postgres:")) or "127.0.0.1" not in self.dsn:
            raise RuntimeError("only explicit loopback local PostgreSQL is permitted")
        sys.path.insert(0, "/tmp/mad213-python-deps")
        import psycopg
        self.psycopg = psycopg
        self.db = psycopg.connect(self.dsn, autocommit=True)
        self.schema = "bench_" + uuid.uuid4().hex[:12]
        self.db.execute(f'CREATE SCHEMA "{self.schema}"')
        self.db.execute(f'SET search_path TO "{self.schema}"')
        self.db.execute("CREATE TABLE records (id TEXT PRIMARY KEY, body JSONB NOT NULL)")
        self.db.execute("CREATE TABLE conflicts (id TEXT PRIMARY KEY, body JSONB NOT NULL)")
        self.db.execute("CREATE TABLE access_state (id TEXT PRIMARY KEY, body JSONB NOT NULL)")

    def put(self, key, value):
        self.db.execute("INSERT INTO records VALUES (%s,%s) ON CONFLICT(id) DO UPDATE SET body=excluded.body",
                        (key, json.dumps(value)))

    def load(self, records):
        with self.db.cursor() as cur:
            cur.executemany("INSERT INTO records VALUES (%s,%s) ON CONFLICT(id) DO UPDATE SET body=excluded.body",
                            [(f'{x["_collection"]}/{x["id"]}', json.dumps(x)) for x in records])

    def read_all(self):
        return [row[0] for row in self.db.execute("SELECT body FROM records ORDER BY id").fetchall()]

    def canonical_state(self):
        return self.read_all()

    def get(self, key):
        row = self.db.execute("SELECT body FROM records WHERE id=%s", (key,)).fetchone()
        return row[0] if row else None

    def aggregate(self):
        return self.db.execute("SELECT COUNT(*) FROM records").fetchone()[0]

    def record_conflict(self, key, body):
        self.db.execute("INSERT INTO conflicts VALUES (%s,%s) ON CONFLICT(id) DO UPDATE SET body=excluded.body",
                        (key, json.dumps(body)))

    def set_authority(self, role, grants):
        self.db.execute("INSERT INTO access_state VALUES (%s,%s) ON CONFLICT(id) DO UPDATE SET body=excluded.body",
                        (role, json.dumps(grants)))

    def metadata_state(self):
        conflicts = self.db.execute("SELECT id, body FROM conflicts ORDER BY id").fetchall()
        auth = self.db.execute("SELECT id, body FROM access_state ORDER BY id").fetchall()
        return {"conflicts": [(key, body) for key, body in conflicts], "authority": [(key, body) for key, body in auth]}

    def snapshot_restore(self, backup_path):
        # A real isolated logical copy, then restore into a second isolated schema.
        Path(backup_path).parent.mkdir(parents=True, exist_ok=True)
        backup_schema = "bench_backup_" + uuid.uuid4().hex[:12]
        restore_schema = "bench_restore_" + uuid.uuid4().hex[:12]
        self.db.execute(f'CREATE SCHEMA "{backup_schema}"')
        for table in ("records", "conflicts", "access_state"):
            self.db.execute(f'CREATE TABLE "{backup_schema}"."{table}" (LIKE "{self.schema}"."{table}" INCLUDING ALL)')
            self.db.execute(f'INSERT INTO "{backup_schema}"."{table}" SELECT * FROM "{self.schema}"."{table}"')
        self.db.execute(f'CREATE SCHEMA "{restore_schema}"')
        for table in ("records", "conflicts", "access_state"):
            self.db.execute(f'CREATE TABLE "{restore_schema}"."{table}" (LIKE "{backup_schema}"."{table}" INCLUDING ALL)')
            self.db.execute(f'INSERT INTO "{restore_schema}"."{table}" SELECT * FROM "{backup_schema}"."{table}"')
        self.restore_schema = restore_schema
        state = [row[0] for row in self.db.execute(f'SELECT body FROM "{restore_schema}"."records" ORDER BY id').fetchall()]
        self.schema = restore_schema
        self.db.execute(f'SET search_path TO "{restore_schema}"')
        Path(backup_path).write_text(json.dumps({"backup_schema": backup_schema, "restore_schema": restore_schema}))
        return state

    def restore_existing(self, backup_path):
        backup_schema = json.loads(Path(backup_path).read_text())["backup_schema"]
        restore_schema = "bench_replay_" + uuid.uuid4().hex[:12]
        self.db.execute(f'CREATE SCHEMA "{restore_schema}"')
        for table in ("records", "conflicts", "access_state"):
            self.db.execute(f'CREATE TABLE "{restore_schema}"."{table}" (LIKE "{backup_schema}"."{table}" INCLUDING ALL)')
            self.db.execute(f'INSERT INTO "{restore_schema}"."{table}" SELECT * FROM "{backup_schema}"."{table}"')
        self.schema = restore_schema
        self.db.execute(f'SET search_path TO "{restore_schema}"')
        return self.read_all()

    def close(self):
        self.db.close()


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


def functional(outdir="/tmp/mad213-functional"):
    started = time.monotonic_ns()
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
        print(f"FUNCTIONAL PASS scale={scale} fixture_sha256={fixture_hash} generator_oracle=PASS")
    for name in ("d1-local-emulation", "libsql-local", "postgres-local"):
        work = Path(outdir) / name
        rows = build_fixture("S")
        try:
            adapter = make_adapter(name, work)
        except (RuntimeError, OSError) as e:
            print(f"FUNCTIONAL INCONCLUSIVE adapter={name} reason={type(e).__name__}:{e}")
            continue
        try:
            evidence = populate_and_recover(adapter, rows, work / "confirmed-copy")
            print(f"FUNCTIONAL PASS adapter={adapter.label} records={evidence['records']} "
                  f"state_sha256={evidence['restored_sha256']} metadata_sha256={evidence['metadata_sha256']} "
                  f"authority=PASS recovery={evidence['recovery']}")
        finally:
            adapter.close()
    print(f"functional_elapsed_monotonic_ns={time.monotonic_ns()-started}")
    print("measurement_series=0 provider_network_requests=0")


def checkpoint(path, state):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(state, sort_keys=True, indent=2) + "\n")
    os.replace(tmp, path)


def make_adapter(name, workdir):
    workdir = Path(workdir)
    workdir.mkdir(parents=True, exist_ok=True)
    if name == "d1-local-emulation":
        return SQLiteAdapter(str(workdir / "database.sqlite"))
    if name == "libsql-local":
        return LibSQLLocalAdapter(workdir / "database.db")
    if name == "postgres-local":
        return LocalPostgresAdapter()
    raise ValueError(f"unsupported adapter {name}")


def metadata_for_oracle():
    return {"conflicts": [("conflict-match-000", {"event": "conflicting-synthetic-delivery", "outcome": "quarantined"})],
            "authority": sorted(authority_rules().items())}


def check_authority_vector(adapter):
    stored = dict(adapter.metadata_state()["authority"])
    decisions = {
        "public": stored["public"]["read_public"] and not stored["public"]["read_internal"] and not stored["public"]["write"],
        "internal": stored["internal"]["read_internal"] and not stored["internal"]["write"],
        "moderator": stored["moderator"]["write"] == "moderation_only",
        "technical": stored["technical"]["write"] == "technical_only",
        "revoked": not stored["revoked"]["read_internal"] and not stored["revoked"]["write"] and not stored["revoked"]["active_session"],
    }
    assert all(decisions.values()), decisions
    return decisions


def populate_and_recover(adapter, rows, backup_path):
    oracle_rows = flattened_fixture(rows)
    smoke_row = {"id": "functional-write-check", "_collection": "smoke", "value": "synthetic"}
    adapter.load(oracle_rows + [smoke_row])
    adapter.load([oracle_rows[0]])  # exact duplicate delivery must remain one canonical row
    assert adapter.get(f'{oracle_rows[0]["_collection"]}/{oracle_rows[0]["id"]}') == oracle_rows[0]
    assert adapter.aggregate() == len(oracle_rows) + 1
    adapter.record_conflict("conflict-match-000", {"event": "conflicting-synthetic-delivery", "outcome": "quarantined"})
    for role, grants in authority_rules().items():
        adapter.set_authority(role, grants)
    oracle_rows = sorted(oracle_rows + [smoke_row], key=lambda record: f'{record["_collection"]}/{record["id"]}')
    expected_records = canonical_bytes(oracle_rows)
    expected_metadata = canonical_bytes(metadata_for_oracle())
    assert canonical_bytes(adapter.canonical_state()) == expected_records, "loaded records diverge from independent fixture oracle"
    assert canonical_bytes(adapter.metadata_state()) == expected_metadata, "metadata differs from independent oracle"
    decisions_before = check_authority_vector(adapter)
    restored_records = adapter.snapshot_restore(str(backup_path))
    final_records = canonical_bytes(adapter.canonical_state())
    final_metadata = canonical_bytes(adapter.metadata_state())
    assert canonical_bytes(restored_records) == expected_records, "isolated copy differs from oracle"
    assert final_records == expected_records, "restored state differs from oracle"
    assert final_metadata == expected_metadata, "restored metadata/rights differ from oracle"
    decisions_after = check_authority_vector(adapter)
    assert decisions_before == decisions_after, "restore changed authorization/revocation decisions"
    adapter.put("corrupt-only/sentinel", {"id": "sentinel", "kind": "intentional-latest-copy-corruption"})
    assert canonical_bytes(adapter.canonical_state()) != expected_records, "corruption control did not alter state"
    adapter.restore_existing(str(backup_path))
    assert canonical_bytes(adapter.canonical_state()) == expected_records, "restore from confirmed copy failed"
    replay = [{"id": f"replay-{i:02d}", "_collection": "restore-replay", "kind": "synthetic-replay",
               "idempotency_key": f"restore-replay-{i:02d}", "provenance": ["fixture-replay"]} for i in range(20)]
    adapter.load(replay)
    replay_expected = sorted(oracle_rows + replay, key=lambda record: f'{record["_collection"]}/{record["id"]}')
    replay_hash = sha(canonical_bytes(replay_expected))
    assert sha(canonical_bytes(adapter.canonical_state())) == replay_hash, "replay after restore diverges from event oracle"
    assert canonical_bytes(adapter.metadata_state()) == expected_metadata, "replay changed conflict/authority state"
    return {"expected_sha256": sha(expected_records), "restored_sha256": sha(final_records),
            "records": len(oracle_rows), "metadata_sha256": sha(final_metadata),
            "authority_decisions": decisions_after, "corrupt_copy_detected": True,
            "restore_replay_events": 20, "replay_state_sha256": replay_hash, "recovery": "PASS"}


class SeriesJournal:
    def __init__(self, series_id, runtime, raw_path, checkpoint_path, checkpoint_data):
        self.series_id, self.runtime = series_id, runtime
        self.raw_path, self.checkpoint_path = Path(raw_path), Path(checkpoint_path)
        self.raw_path.parent.mkdir(parents=True, exist_ok=True)
        self.raw = self.raw_path.open("w", newline="", encoding="utf-8")
        self.writer = csv.DictWriter(self.raw, fieldnames=["baseline", "seed", "scale", "scenario", "series_id", "runtime", "phase", "sequence", "virtual_session",
            "operation", "input_key", "start_utc", "end_utc", "start_monotonic_ns", "end_monotonic_ns",
            "latency_ns", "status", "result_digest", "physical_statement_count", "provider_requests"])
        self.writer.writeheader()
        self.lock = threading.Lock()
        self.counts = {"R": 0, "W": 0, "U": 0, "A": 0, "errors": 0, "completed": 0}
        self.resource_exceeded = False
        self.counts_by_phase = {}
        self.checkpoint_data = checkpoint_data
        self.start_utc = datetime.now(timezone.utc).isoformat()
        self.start_mono = time.monotonic_ns()

    def row(self, row):
        with self.lock:
            row.setdefault("baseline", self.checkpoint_data["baseline"])
            row.setdefault("seed", self.checkpoint_data["seed"])
            row.setdefault("scale", self.checkpoint_data["scale"])
            row.setdefault("scenario", self.checkpoint_data["scenario"])
            self.writer.writerow(row)
            self.raw.flush()
            op = row["operation"]
            if op == "RA": self.counts["R"] += 1; self.counts["A"] += 1
            else: self.counts[op] += 1
            phase_counts = self.counts_by_phase.setdefault(row["phase"], {"R": 0, "W": 0, "U": 0, "A": 0, "completed": 0})
            if op == "RA": phase_counts["R"] += 1; phase_counts["A"] += 1
            else: phase_counts[op] += 1
            phase_counts["completed"] += 1
            self.counts["completed"] += 1
            self.counts["errors"] += row["status"] != "ok"
            if self.counts["completed"] % 100 == 0:
                os.fsync(self.raw.fileno())
                self.save("IN_PROGRESS")
                usage = shutil.disk_usage(self.raw_path.parent)
                scratch_root = self.raw_path.parent.parent
                scratch = sum(p.stat().st_size for p in scratch_root.rglob("*") if p.is_file())
                if usage.free < 256 * 1024**2 or scratch > 10 * 1024**3:
                    self.resource_exceeded = True

    def save(self, status):
        checkpoint(self.checkpoint_path, {**self.checkpoint_data, "series_id": self.series_id,
            "runtime": self.runtime, "status": status, "counts": self.counts,
            "updated_utc": datetime.now(timezone.utc).isoformat(),
            "updated_monotonic_ns": time.monotonic_ns(), "raw_sha256_so_far": sha(self.raw_path.read_bytes())})

    def finish(self, status):
        self.save(status)
        self.raw.close()


def measured_call(adapter, journal, phase, sequence, operation, input_key, virtual_session):
    start_utc = datetime.now(timezone.utc).isoformat()
    start_ns = time.monotonic_ns()
    status, result_digest = "ok", ""
    try:
        if operation == "R":
            if input_key.startswith("AUTH:"):
                role = input_key.split(":", 1)[1]
                result = dict(adapter.metadata_state()["authority"])[role]
                result_digest = sha(canonical_bytes(result))
            else:
                result = adapter.get(input_key)
                if result is None:
                    raise AssertionError(f"missing fixture input {input_key}")
                result_digest = sha(canonical_bytes(result))
        elif operation == "RA":
            result = adapter.get(input_key)
            if result is None: raise AssertionError(f"missing fixture input {input_key}")
            aggregate = adapter.aggregate()
            result_digest = sha(canonical_bytes([result, aggregate]))
        elif operation == "A":
            result = adapter.aggregate()
            result_digest = str(result)
        elif operation == "W":
            adapter.put(input_key, {"id": input_key, "kind": "synthetic-p-write", "version": 1})
            result_digest = input_key
        elif operation == "U":
            previous = adapter.get(input_key)
            if previous is None:
                raise AssertionError(f"missing synthetic update target {input_key}")
            previous["version"] += 1
            adapter.put(input_key, previous)
            result_digest = str(previous["version"])
        else:
            raise ValueError(operation)
    except BaseException as exc:
        status, result_digest = "error:" + type(exc).__name__, str(exc)[:200]
    end_ns = time.monotonic_ns()
    journal.row({"series_id": journal.series_id, "runtime": journal.runtime, "phase": phase,
        "sequence": sequence, "virtual_session": virtual_session, "operation": operation,
        "input_key": input_key, "start_utc": start_utc, "end_utc": datetime.now(timezone.utc).isoformat(),
        "start_monotonic_ns": start_ns, "end_monotonic_ns": end_ns, "latency_ns": end_ns-start_ns,
        "status": status, "result_digest": result_digest, "physical_statement_count": 2 if operation == "RA" else 1,
        "provider_requests": 0})
    return status == "ok"


def timed_phase(adapter, journal, phase, commands, duration_s, workers, seed):
    rng = random.Random(seed)
    rng.shuffle(commands)
    phase_start = time.monotonic()
    start_utc = datetime.now(timezone.utc).isoformat()
    start_ns = time.monotonic_ns()
    end = phase_start + duration_s
    pending = set()
    failures = 0
    submitted = 0
    with ThreadPoolExecutor(max_workers=workers, thread_name_prefix="mad213-session") as pool:
        while submitted < len(commands) and time.monotonic() < end:
            elapsed = time.monotonic() - phase_start
            due = min(len(commands)-1, int(elapsed / duration_s * len(commands)))
            while submitted <= due and submitted < len(commands):
                op, key = commands[submitted]
                pending.add(pool.submit(measured_call, adapter, journal, phase, submitted, op, key, submitted % workers))
                submitted += 1
            done, pending = wait(pending, timeout=0.05, return_when=FIRST_COMPLETED)
            for f in done:
                failures += not f.result()
            if time.monotonic() >= end and submitted < len(commands):
                break
        while submitted == len(commands) and time.monotonic() < end:
            if pending:
                done, pending = wait(pending, timeout=min(0.05, max(0, end-time.monotonic())), return_when=FIRST_COMPLETED)
                for f in done: failures += not f.result()
            else:
                time.sleep(min(0.05, end-time.monotonic()))
        # Drain issued tasks for an auditable outcome; if they overrun, do not append another phase.
        for f in list(pending):
            failures += not f.result()
    actual_s = time.monotonic() - phase_start
    if submitted == len(commands):
        # The measured window is a real elapsed interval, not shortened to the last input.
        end = phase_start + duration_s
        while time.monotonic() < end:
            time.sleep(min(0.05, end-time.monotonic()))
    actual_s = time.monotonic() - phase_start
    return {"planned": len(commands), "submitted": submitted, "failures": failures,
            "window_s": duration_s, "actual_s": actual_s, "start_utc": start_utc,
            "start_monotonic_ns": start_ns, "end_utc": datetime.now(timezone.utc).isoformat(),
            "end_monotonic_ns": time.monotonic_ns(), "complete": submitted == len(commands) and failures == 0}


def percentile_rows(raw_path):
    groups = {}
    with Path(raw_path).open(newline="", encoding="utf-8") as f:
        for row in csv.DictReader(f):
            if row["phase"] not in ("P-10x", "P-30x"): continue
            groups.setdefault((row["phase"], row["operation"]), []).append(int(row["latency_ns"]))
    result = {}
    for (phase, op), values in sorted(groups.items()):
        values.sort()
        item = {"n": len(values), "p50_ns": int(statistics.median(values))}
        for p in (95, 99):
            item[f"p{p}_ns"] = values[min(len(values)-1, int((p/100)*len(values)))] if len(values) >= 100 else None
        if len(values) < 100: item["tail_note"] = "n<100; p95/p99 insufficient by protocol"
        result[f"{phase}:{op}"] = item
    return result


def resource_gate(outdir):
    affinity = len(os.sched_getaffinity(0)) if hasattr(os, "sched_getaffinity") else (os.cpu_count() or 1)
    cpus = min(affinity, 4)
    mem_limit = None
    for f in ("/sys/fs/cgroup/memory.max", "/sys/fs/cgroup/memory/memory.limit_in_bytes"):
        try:
            value = Path(f).read_text().strip()
            if value.isdigit() and int(value) < (1 << 60):
                mem_limit = int(value); break
        except OSError:
            pass
    free = shutil.disk_usage(outdir).free
    gate = {"effective_cpus": cpus, "memory_limit_bytes": mem_limit,
            "disk_free_bytes": free, "minimum_free_reserve_bytes": 256 * 1024**2,
            "scratch_limit_bytes": 10 * 1024**3, "estimated_scratch_bytes_for_P_S": 256 * 1024**2,
            "memory_gate_bytes": 8 * 1024**3,
            "pass": cpus <= 4 and free >= 256 * 1024**2 and (mem_limit is None or mem_limit <= 8*1024**3)}
    return gate


def run_p(scale, adapter_name, series_id, outdir):
    if scale != "S":
        raise RuntimeError("this first runner entry point is deliberately limited to requested P/S")
    outdir = Path(outdir).resolve()
    outdir.mkdir(parents=True, exist_ok=True)
    gate = resource_gate(outdir)
    print("RESOURCE_GATE " + json.dumps(gate, sort_keys=True), flush=True)
    if not gate["pass"]:
        raise RuntimeError("local resource gate not satisfied; no series started")
    if hasattr(os, "sched_setaffinity"):
        os.sched_setaffinity(0, set(sorted(os.sched_getaffinity(0))[:4]))
    try:
        import resource
        resource.setrlimit(resource.RLIMIT_AS, (8*1024**3, 8*1024**3))
    except (ImportError, OSError, ValueError):
        raise RuntimeError("could not enforce 8 GiB address-space ceiling; no series started")
    workdir = outdir / f"runtime-{adapter_name}-{series_id}"
    rows = build_fixture(scale)
    oracle = flattened_fixture(rows)
    workload_targets = [{"id": f"p-target-{i:04d}", "kind": "synthetic-p-update-target", "version": 0,
                         "_collection": "benchmark-targets"} for i in range(256)]
    adapter = make_adapter(adapter_name, workdir)
    raw_path, checkpoint_path = outdir / "private" / f"{series_id}.csv", outdir / "checkpoints" / f"{series_id}.json"
    if raw_path.exists() or checkpoint_path.exists():
        adapter.close()
        raise RuntimeError(f"series id already exists: {series_id}; assign a new series ID")
    info = {"baseline": BASELINE, "seed": SEED, "scale": scale, "scenario": "P", "repetition": 1,
            "provider_requests": 0, "fixture_sha256": sha(canonical_bytes(oracle)),
            "runtime_identity": adapter.label, "resource_gate": gate,
            "protocol": {"cold_probe_reads": 10, "warmup_seconds": 600, "warmup_classifications": 120,
                         "warm_probe_reads": 10, "p10x_seconds": 300, "p30x_seconds": 30,
                         "P_counts": {"R": 4030, "W": 184, "U": 256, "A": 1229}, "virtual_sessions": 50}}
    journal = SeriesJournal(series_id, adapter.label, raw_path, checkpoint_path, info)
    journal.save("PREPARED")
    process_cpu_start = time.process_time()
    process_rusage_start = resource.getrusage(resource.RUSAGE_SELF)
    pg_resource = None
    if adapter_name == "postgres-local":
        pg_resource = subprocess.check_output(["docker", "inspect", "--format", "{{.HostConfig.NanoCpus}} {{.HostConfig.Memory}} {{.HostConfig.MemorySwap}} {{.HostConfig.PidsLimit}} {{.NetworkSettings.Ports}}", "mad213-postgres-gate"], text=True).strip()
        if not pg_resource.startswith("1000000000 1073741824 1073741824 128") or "127.0.0.1" not in pg_resource:
            adapter.close(); journal.finish("INCONCLUSIVE")
            raise RuntimeError("local PostgreSQL is not constrained to 1 CPU/1 GiB/loopback; no series started")
    complete = False
    try:
        adapter.load(oracle + workload_targets)
        adapter.record_conflict("conflict-match-000", {"event": "conflicting-synthetic-delivery", "outcome": "quarantined"})
        for role, grants in authority_rules().items(): adapter.set_authority(role, grants)
        # Protocol probes are separate from measured P operations but included in counts/raw data.
        probe_commands = [("R", f'matches/synthetic-match-{i:06d}') for i in range(6)] + [
            ("R", "AUTH:public"), ("R", "AUTH:revoked"), ("A", ""), ("A", "")]
        for seq, (op, key) in enumerate(probe_commands): measured_call(adapter, journal, "cold-probe", seq, op, key, seq)
        warm_commands = [("R", f'matches/synthetic-match-{i%300:06d}') for i in range(60)] + [
            ("RA", f'matches/synthetic-match-{i%300:06d}') for i in range(30)]
        warm_result = timed_phase(adapter, journal, "warmup-10m", warm_commands, 600, 50, SEED)
        for seq, (op, key) in enumerate(probe_commands): measured_call(adapter, journal, "warm-probe", seq, op, key, seq)
        if not warm_result["complete"]:
            journal.finish("INCONCLUSIVE"); return {"status": "INCONCLUSIVE", "reason": "warmup_commands_not_completed", "warmup": warm_result}
        counts = {"R": 4030, "W": 184, "U": 256, "A": 1229}
        phases = []
        for op, total in counts.items():
            split = (total * 3100) // 4030
            phases.extend([("10x", op, split), ("30x", op, total-split)])
        p10 = []
        p30 = []
        wi = ui = 0
        for phase, op, n in phases:
            for _ in range(n):
                if op == "R": key = f'matches/synthetic-match-{rng_index(series_id, len(p10)+len(p30))%300:06d}'
                elif op == "W": key = f'p-write-{wi:04d}'; wi += 1
                elif op == "U": key = f'benchmark-targets/p-target-{ui:04d}'; ui += 1
                else: key = ""
                (p10 if phase == "10x" else p30).append((op, key))
        phase10 = timed_phase(adapter, journal, "P-10x", p10, 300, 50, SEED+1)
        if journal.resource_exceeded:
            journal.finish("INCONCLUSIVE")
            return {"status": "INCONCLUSIVE", "reason": "scratch_resource_stop", "phase": phase10}
        phase30 = timed_phase(adapter, journal, "P-30x", p30, 30, 50, SEED+2)
        expected = oracle + [{**x} for x in workload_targets]
        expected = [dict(x) for x in expected]
        for x in expected:
            if x["_collection"] == "benchmark-targets": x["version"] = 1
        expected.extend([{"id": f"p-write-{i:04d}", "kind": "synthetic-p-write", "version": 1}
                         for i in range(184)])
        expected.sort(key=lambda x: f'{x["_collection"]}/{x["id"]}' if "_collection" in x else x["id"])
        expected_hash = sha(canonical_bytes(expected))
        actual = adapter.canonical_state()
        actual_hash = sha(canonical_bytes(actual))
        recovery = adapter.snapshot_restore(str(outdir / "backups" / f"{series_id}.copy"))
        restored_hash = sha(canonical_bytes(adapter.canonical_state()))
        p_counts = {key: journal.counts_by_phase.get("P-10x", {}).get(key, 0) + journal.counts_by_phase.get("P-30x", {}).get(key, 0)
                    for key in ("R", "W", "U", "A")}
        counts_ok = phase10["complete"] and phase30["complete"] and journal.counts["errors"] == 0 and p_counts == counts
        metadata_ok = canonical_bytes(adapter.metadata_state()) == canonical_bytes(metadata_for_oracle()) and all(check_authority_vector(adapter).values())
        state_ok = actual_hash == expected_hash and sha(canonical_bytes(recovery)) == expected_hash and restored_hash == expected_hash and metadata_ok
        outcome = "SERIES_COMPLETE" if counts_ok and state_ok else "INCONCLUSIVE"
        result = {"status": outcome, "series_id": series_id, "runtime": adapter.label,
            "baseline": BASELINE, "seed": SEED, "scale": scale, "scenario": "P", "repetition": 1,
            "window_utc_start": phase10["start_utc"], "window_monotonic_start_ns": phase10["start_monotonic_ns"],
            "window_utc_end": phase30["end_utc"], "window_monotonic_end_ns": phase30["end_monotonic_ns"],
            "warmup": warm_result, "P_10x": phase10, "P_30x": phase30,
            "P_class_counters": p_counts, "P_counts_match_protocol": p_counts == counts,
            "latency_percentiles": percentile_rows(raw_path),
            "expected_state_sha256": expected_hash, "actual_state_sha256": actual_hash,
            "restored_state_sha256": restored_hash, "logical_counters": journal.counts,
            "raw_evidence_id": raw_path.name, "provider_requests": 0, "postgres_container_resource_limits": pg_resource,
            "limitations": ["local runtime only", "cold Worker/provider behavior INCONCLUSIVE", "p99 for classes n<100 unsupported", "network bytes and rows scanned unavailable for local adapters"],
            "runner_process_cpu_seconds": time.process_time() - process_cpu_start,
            "runner_process_peak_rss_bytes": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * 1024,
            "runner_peak_rss_at_start_bytes": process_rusage_start.ru_maxrss * 1024,
            "python": platform.python_version(), "platform": platform.platform(),
            "scenario_verdict": "INCONCLUSIVE until all 3 repeats and plan acceptance conditions are met"}
        complete = outcome == "SERIES_COMPLETE"
        journal.finish("COMPLETE" if complete else "INCONCLUSIVE")
        (outdir / "summaries").mkdir(exist_ok=True)
        summary_path = outdir / "summaries" / f"{series_id}.json"
        summary_path.write_text(json.dumps(result, indent=2, sort_keys=True) + "\n")
        print(json.dumps(result, indent=2, sort_keys=True), flush=True)
        return result
    except KeyboardInterrupt:
        journal.finish("INCONCLUSIVE")
        raise
    finally:
        if not journal.raw.closed:
            journal.finish("INCONCLUSIVE")
        adapter.close()


def rng_index(series_id, index):
    return (SEED + sum(ord(c) for c in series_id) + index) % 300


def main():
    p = argparse.ArgumentParser()
    sub = p.add_subparsers(dest="command", required=True)
    f = sub.add_parser("functional")
    f.add_argument("--out", default="/tmp/mad213-functional")
    g = sub.add_parser("generate")
    g.add_argument("--scale", choices=tuple(SIZES), required=True)
    g.add_argument("--out", required=True)
    c = sub.add_parser("checkpoint")
    c.add_argument("--path", required=True)
    c.add_argument("--series-id", required=True)
    c.add_argument("--status", choices=("IN_PROGRESS", "INCONCLUSIVE", "COMPLETE"), required=True)
    c.add_argument("--next-series", required=True)
    r = sub.add_parser("run-p")
    r.add_argument("--scale", choices=("S",), default="S")
    r.add_argument("--adapter", choices=("d1-local-emulation", "libsql-local", "postgres-local"), required=True)
    r.add_argument("--series-id", required=True)
    r.add_argument("--out", default="/tmp/mad213-private")
    resume = sub.add_parser("resume")
    resume.add_argument("--checkpoint", required=True)
    resume.add_argument("--next-series-id", required=True)
    gate = sub.add_parser("resource-gate")
    gate.add_argument("--out", default="/tmp/mad213-private")
    args = p.parse_args()
    if args.command == "functional":
        functional(args.out)
    elif args.command == "generate":
        _, manifest = write_fixture(args.scale, args.out)
        print(json.dumps(manifest, indent=2))
    elif args.command == "checkpoint":
        checkpoint(args.path, {"baseline": BASELINE, "current_series": args.series_id,
                               "status": args.status, "next_series": args.next_series,
                               "provider_network_enabled": False})
    elif args.command == "run-p":
        run_p(args.scale, args.adapter, args.series_id, args.out)
    elif args.command == "resource-gate":
        result = resource_gate(args.out)
        print(json.dumps(result, indent=2, sort_keys=True))
        if not result["pass"]: raise SystemExit(2)
    else:
        path = Path(args.checkpoint)
        old = json.loads(path.read_text())
        if old.get("baseline") != BASELINE:
            raise RuntimeError("checkpoint baseline mismatch")
        if old.get("status") not in ("COMPLETE", "INCONCLUSIVE", "IN_PROGRESS"):
            raise RuntimeError("unknown previous series status")
        old["status"] = "INCONCLUSIVE" if old["status"] == "IN_PROGRESS" else old["status"]
        old["superseded_by_new_series"] = args.next_series_id
        old["resume_utc"] = datetime.now(timezone.utc).isoformat()
        checkpoint(path, old)
        print(json.dumps({"previous_series": old.get("series_id"), "previous_status": old["status"],
            "next_whole_series_id": args.next_series_id, "baseline": BASELINE,
            "instruction": "start a fresh complete scenario; never append to the previous window"}, indent=2))


if __name__ == "__main__":
    main()
