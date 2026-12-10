#!/usr/bin/env python3
"""Synthetic-only MAD-02.1.3 fixture, oracle and local adapter smoke harness."""
from __future__ import annotations

import argparse
import csv
import collections
import hashlib
import json
import os
import platform
import random
import resource
import shutil
import sqlite3
import statistics
import subprocess
import sys
import threading
import time
import uuid
import urllib.error
import urllib.request
from urllib.parse import urlsplit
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


def runner_commit():
    root = Path(__file__).resolve().parents[2]
    try:
        return subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=root, text=True).strip()
    except (OSError, subprocess.CalledProcessError):
        return None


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


def build_p_trace(repetition=1):
    """Deterministic P trace; repetition 3 uses the plan's 80/20 object skew."""
    if repetition not in (1, 2, 3): raise ValueError("P repetition must be 1, 2, or 3")
    rng = random.Random(SEED)
    nested_indexes = set(rng.sample(range(4030), 1229))
    p95_indexes = set(sorted(range(4030), key=lambda i: hashlib.sha256(f"{SEED}:p95:{i}".encode()).digest())[:202])
    hot_objects = []
    if repetition == 3:
        hot_objects = sorted(range(300), key=lambda i: hashlib.sha256(f"{SEED}:r3-hot-object:{i}".encode()).digest())[:60]
        cold_objects = sorted(set(range(300)) - set(hot_objects))
        read_object_indexes = [hot_objects[i % len(hot_objects)] for i in range(3224)]
        read_object_indexes += [cold_objects[i % len(cold_objects)] for i in range(806)]
        random.Random(SEED + 303).shuffle(read_object_indexes)
    else:
        read_object_indexes = [i % 300 for i in range(4030)]
    phases = {"10x": [], "30x": []}
    for i in range(4030):
        phase = "10x" if i < 3100 else "30x"
        op = "RA" if i in nested_indexes else "R"
        phases[phase].append({"op": op, "key": f"matches/synthetic-match-{read_object_indexes[i]:06d}",
                              "command_id": f"trace-r-{i:05d}", "payload_multiplier": 2 if i in p95_indexes else 1,
                              "input_kind": "match-read", "p95_packet": i in p95_indexes})
    w10 = (184 * 3100) // 4030
    u10 = (256 * 3100) // 4030
    for i in range(184):
        phase = "10x" if i < w10 else "30x"
        phases[phase].append({"op": "W", "key": f"p-write-{i:04d}", "command_id": f"trace-w-{i:04d}",
                              "payload_multiplier": 1, "input_kind": "write", "p95_packet": False})
    for i in range(256):
        phase = "10x" if i < u10 else "30x"
        phases[phase].append({"op": "U", "key": f"benchmark-targets/p-target-{i:04d}", "command_id": f"trace-u-{i:04d}",
                              "payload_multiplier": 1, "input_kind": "update", "p95_packet": False})
    # Six deterministic synthetic poll attempts; no network/source calls.
    polls = [{"at_s": 0, "provider": "F08"}, {"at_s": 0, "provider": "F12"},
             {"at_s": 60, "provider": "F18"}, {"at_s": 120, "provider": "F08"},
             {"at_s": 150, "provider": "F12"}, {"at_s": 180, "provider": "F18"}]
    for phase, salt in (("10x", 1), ("30x", 2)):
        random.Random(SEED + salt).shuffle(phases[phase])
    expected = {"R": 4030, "W": 184, "U": 256, "A": 1229}
    counts = {"R": sum(x["op"] in ("R", "RA") for phase in phases.values() for x in phase),
              "W": sum(x["op"] == "W" for phase in phases.values() for x in phase),
              "U": sum(x["op"] == "U" for phase in phases.values() for x in phase),
              "A": sum(x["op"] == "RA" for phase in phases.values() for x in phase)}
    unique = {phase: len(commands) for phase, commands in phases.items()}
    read_counts = collections.Counter(x["key"] for group in phases.values() for x in group if x["op"] in ("R", "RA"))
    hot_keys = {f"matches/synthetic-match-{i:06d}" for i in hot_objects}
    if repetition == 3:
        hot_reads = sum(read_counts[k] for k in hot_keys)
        read_profile = {"profile": "skew-80pct-20pct-objects", "read_commands": 4030,
            "hot_object_count": len(hot_keys), "hot_object_share": 0.20,
            "hot_read_commands": hot_reads, "hot_read_share": hot_reads / 4030,
            "cold_object_count": 240, "cold_read_commands": 806,
            "hot_object_indices": sorted(hot_objects),
            "hot_object_counts_min": min(read_counts[k] for k in hot_keys),
            "hot_object_counts_max": max(read_counts[k] for k in hot_keys),
            "cold_object_counts_min": min(v for k, v in read_counts.items() if k not in hot_keys),
            "cold_object_counts_max": max(v for k, v in read_counts.items() if k not in hot_keys)}
        if len(read_counts) != 300 or hot_reads != 3224 or len(hot_keys & set(read_counts)) != 60:
            raise AssertionError("P/S repetition-3 skew distribution mismatch")
    else:
        read_profile = {"profile": "uniform", "read_commands": 4030, "object_count": 300,
            "min_reads_per_object": min(read_counts.values()), "max_reads_per_object": max(read_counts.values()),
            "hot_read_share": None}
        if len(read_counts) != 300 or max(read_counts.values()) - min(read_counts.values()) > 1:
            raise AssertionError("P/S uniform distribution mismatch")
    trace_repetition = 3 if repetition == 3 else 1
    manifest = {"baseline": BASELINE, "seed": SEED, "scenario": "P", "scale": "S", "repetition": trace_repetition,
                "trace_version": 1, "classifications": expected, "actual_classifications": counts,
                "unique_interactive_commands": sum(unique.values()), "unique_by_speed_phase": unique,
                "read_profile": read_profile,
                "nested_aggregations": 1229, "polls": polls, "p95_packet_count": len(p95_indexes),
                "p95_payload_multiplier": 2, "p95_selection_rule": "lowest SHA-256 ranks of seed:index; ceil(5% of 4030 R commands)=202",
                "runtime_adapter_independent": True,
                "series_id_independent": True, "protocol_window_seconds": {"10x": 300, "30x": 30},
                "commands_sha256": sha(canonical_bytes({"phases": phases, "polls": polls}))}
    if counts != expected or unique["10x"] != 3100 + w10 + u10 or unique["30x"] != 930 + (184-w10) + (256-u10):
        raise AssertionError("P trace failed fixed protocol counts")
    return phases, polls, manifest


P_CLOUD_PREFLIGHT_MANIFEST_VERSION = 1


def expected_p_cloud_preflight_manifest(repetition):
    """Build versioned future-cloud metadata without rewriting historical traces."""
    if repetition not in (1, 2, 3):
        raise ValueError("P cloud preflight manifest requires repetition 1, 2, or 3")
    source_name = "p-s-trace-manifest-r3-skew.json" if repetition == 3 else "p-s-trace-manifest.json"
    source_bytes = (Path(__file__).parent / "evidence" / source_name).read_bytes()
    _, _, trace_manifest = build_p_trace(repetition)
    return {
        "format": "MAD-02.1.3-P-S-cloud-preflight-manifest",
        "manifest_version": P_CLOUD_PREFLIGHT_MANIFEST_VERSION,
        "baseline": BASELINE,
        "scenario": "P",
        "scale": "S",
        "repetition": repetition,
        "source_historical_manifest": source_name,
        "source_historical_manifest_sha256": sha(source_bytes),
        "trace_manifest": trace_manifest,
    }


def verify_p_cloud_preflight_manifest(repetition, path=None):
    """Strictly compare the dedicated cloud manifest to deterministic rules."""
    path = Path(path) if path else (Path(__file__).parent / "evidence" /
        f"p-s-cloud-preflight-manifest-v{P_CLOUD_PREFLIGHT_MANIFEST_VERSION}-r{repetition}.json")
    raw = path.read_bytes()
    actual = json.loads(raw)
    expected = expected_p_cloud_preflight_manifest(repetition)
    if actual != expected:
        raise RuntimeError("versioned P/S cloud preflight manifest mismatch; no series started")
    phases, polls, trace_manifest = build_p_trace(repetition)
    return phases, polls, trace_manifest, raw


def build_d2_trace(repetition=1):
    """Deterministic D2 deliveries; repetitions share protocol inputs and differ only by index."""
    if repetition not in (1, 2, 3):
        raise ValueError("protocol D2 requires repetition 1, 2, or 3")
    events = [{"id": f"d2-event-{i:03d}", "_collection": "d2-events", "kind": "synthetic-d2-event",
        "sequence": i, "payload": f"d2-payload-{SEED}-{i:03d}", "idempotency_key": f"d2-key-{i:03d}",
        "provenance": ["synthetic-d2-fixture"]} for i in range(100)]
    unique = [{"kind": "delivery", "category": "unique", "target": i, "offset_s": 3*i,
        "command_id": f"d2-delivery-unique-{i:03d}"} for i in range(100)]
    duplicates = [{"kind": "delivery", "category": "duplicate", "target": i, "offset_s": 120+3*i,
        "command_id": f"d2-delivery-duplicate-{i:03d}"} for i in range(10)]
    conflict = [{"kind": "delivery", "category": "conflict", "target": 0, "offset_s": 240,
        "command_id": "d2-delivery-conflict-000"}]
    reads = [{"kind": "read", "target": i, "offset_s": 360+3*i,
        "command_id": f"d2-result-read-{i:03d}"} for i in range(100)]
    roles = ("public", "internal", "moderator", "technical", "revoked")
    permissions = [{"kind": "permission", "role": roles[i % len(roles)], "offset_s": 900+5*i,
        "command_id": f"d2-permission-check-{i:03d}"} for i in range(20)]
    retries = [{"target": i, "offsets_after_first_s": [5, 30],
        "command_ids": [f"d2-delivery-retry-{i:03d}-5s", f"d2-delivery-retry-{i:03d}-30s"]}
        for i in range(95, 100)]
    conflict_event = dict(events[0], payload=f"conflicting-payload-{SEED}-d2-event-000", conflict_version=2)
    manifest = {"baseline": BASELINE, "seed": SEED, "scenario": "D2", "scale": "S", "repetition": repetition,
        "duration_s": 1200, "events_sha256": sha(canonical_bytes(events)),
        "deliveries": {"unique": 100, "duplicates": 10, "conflicts": 1, "additional_retries": 10, "total": 121},
        "fault_window_s": {"start_inclusive": 300, "end_exclusive": 360, "mode": "local SQLite operation fault injector"},
        "retry_policy": {"selected_event_indexes": list(range(95, 100)), "offsets_after_first_actual_attempt_s": [5, 30]},
        "conflict_input_sha256": sha(canonical_bytes(conflict_event)),
        "result_reads": {"count": 100, "first_offset_s": 360, "step_s": 3},
        "permission_checks": {"count": 20, "first_offset_s": 900, "step_s": 5, "role_cycle": list(roles)},
        "initial_delivery_schedule": {"first_offset_s": 0, "step_s": 3, "last_offset_s": 297},
        "duplicate_schedule": {"first_offset_s": 120, "step_s": 3}, "conflict_offset_s": 240,
        "unique_actions": unique, "duplicate_actions": duplicates, "conflict_actions": conflict,
        "read_actions": reads, "permission_actions": permissions,
        "commands_sha256": sha(canonical_bytes({"events": events, "unique": unique, "duplicates": duplicates,
            "conflict": conflict, "conflict_event": conflict_event, "retries": retries, "reads": reads,
            "permissions": permissions, "fault_window_s": [300, 360], "duration_s": 1200}))}
    if len(unique)+len(duplicates)+len(conflict)+sum(len(x["command_ids"]) for x in retries) != 121 or len(reads) != 100 or len(permissions) != 20:
        raise AssertionError("D2 fixed protocol counts mismatch")
    return events, conflict_event, manifest


class SQLiteAdapter:
    label = "D1_LOCAL_EMULATION"

    def __init__(self, path=":memory:"):
        self.path = path
        self.db = sqlite3.connect(path, check_same_thread=False)
        self.lock = threading.RLock()
        self.operation_lock = self.lock
        self.statement_count = 0
        self.db.execute("CREATE TABLE IF NOT EXISTS records (id TEXT PRIMARY KEY, body TEXT NOT NULL)")
        self.db.execute("CREATE TABLE IF NOT EXISTS conflicts (id TEXT PRIMARY KEY, body TEXT NOT NULL)")
        self.db.execute("CREATE TABLE IF NOT EXISTS access_state (id TEXT PRIMARY KEY, body TEXT NOT NULL)")

    def put(self, key, value):
        with self.lock:
            self.statement_count += 1
            self.db.execute("INSERT INTO records VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET body=excluded.body",
                             (key, json.dumps(value, sort_keys=True)))
            self.db.commit()

    def read_all(self):
        with self.lock:
            return [json.loads(body) for (body,) in self.db.execute("SELECT body FROM records ORDER BY id")]

    def load(self, records):
        with self.lock:
            self.statement_count += len(records)
            self.db.executemany("INSERT INTO records VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET body=excluded.body",
                                [(f'{x["_collection"]}/{x["id"]}', json.dumps(x, sort_keys=True)) for x in records])
            self.db.commit()

    def canonical_state(self):
        return self.read_all()

    def get(self, key):
        with self.lock:
            self.statement_count += 1
            row = self.db.execute("SELECT body FROM records WHERE id=?", (key,)).fetchone()
        return json.loads(row[0]) if row else None

    def aggregate(self):
        with self.lock:
            self.statement_count += 1
            return self.db.execute("SELECT COUNT(*) FROM records").fetchone()[0]

    def list_collection(self, collection):
        with self.lock:
            self.statement_count += 1
            prefix = collection + "/%"
            return [json.loads(body) for (body,) in self.db.execute("SELECT body FROM records WHERE id LIKE ? ORDER BY id", (prefix,))]

    def get_authority(self, role):
        with self.lock:
            self.statement_count += 1
            row = self.db.execute("SELECT body FROM access_state WHERE id=?", (role,)).fetchone()
            return json.loads(row[0]) if row else None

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
            self.statement_count += 1
            self.db.execute("INSERT INTO conflicts VALUES (?, ?)", (key, json.dumps(body, sort_keys=True)))
            self.db.commit()

    def set_authority(self, role, grants):
        with self.lock:
            self.statement_count += 1
            self.db.execute("INSERT INTO access_state VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET body=excluded.body",
                            (role, json.dumps(grants, sort_keys=True)))
            self.db.commit()

    def metadata_state(self):
        with self.lock:
            self.statement_count += 2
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
        self.lock = threading.RLock()
        self.operation_lock = threading.RLock()
        self.statement_count = 0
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
        self.statement_count += 1

    def load(self, records):
        self.call("load", records)
        self.statement_count += len(records) + 2

    def read_all(self):
        return self.call("read", None)

    def canonical_state(self):
        return self.read_all()

    def get(self, key):
        result = self.call("get", key); self.statement_count += 1; return result

    def aggregate(self):
        result = self.call("aggregate", None); self.statement_count += 1; return result

    def list_collection(self, collection):
        result = self.call("list", collection); self.statement_count += 1; return result

    def get_authority(self, role):
        result = self.call("get_authority", role); self.statement_count += 1; return result

    def record_conflict(self, key, body):
        self.call("conflict", {"id": key, "body": body})
        self.statement_count += 1

    def set_authority(self, role, grants):
        self.call("authority", {"id": role, "body": grants})
        self.statement_count += 1

    def metadata_state(self):
        result = self.call("metadata", None); self.statement_count += 2; return result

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
        self.operation_lock = threading.RLock()
        self.statement_count = 0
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
        self.operation_lock = threading.RLock()
        self.call("init", None)
        return self.read_all()

    def close(self):
        if self.proc.poll() is None:
            self.call("close", None)
            self.proc.wait(timeout=5)


class LocalPostgresAdapter:
    label = "LOCAL_POSTGRES_17_NOT_NEON"

    def __init__(self, dsn=None):
        # Verify test-owned container and strict DSN allowlist before loading driver or connecting.
        self.dsn = dsn or os.environ.get("MAD_LOCAL_POSTGRES_DSN")
        self._verify_owned_loopback_target(self.dsn)
        sys.path.insert(0, "/tmp/mad213-python-deps")
        import psycopg
        self.psycopg = psycopg
        parsed = urlsplit(self.dsn)
        pg_env = {k: v for k, v in os.environ.items() if k.startswith("PG")}
        try:
            for key in pg_env: os.environ.pop(key, None)
            self.db = psycopg.connect(host="127.0.0.1", port=55433, dbname="benchmark", user="postgres",
                password=parsed.password, sslmode="disable", connect_timeout=5,
                application_name="MAD-02.1.3-synthetic-local", autocommit=True)
        finally:
            os.environ.update(pg_env)
        self.statement_count = 0
        self.operation_lock = threading.RLock()
        self.schema = "bench_" + uuid.uuid4().hex[:12]
        self.db.execute(f'CREATE SCHEMA "{self.schema}"')
        self.db.execute(f'SET search_path TO "{self.schema}"')
        self.db.execute("CREATE TABLE records (id TEXT PRIMARY KEY, body JSONB NOT NULL)")
        self.db.execute("CREATE TABLE conflicts (id TEXT PRIMARY KEY, body JSONB NOT NULL)")
        self.db.execute("CREATE TABLE access_state (id TEXT PRIMARY KEY, body JSONB NOT NULL)")

    def put(self, key, value):
        self.statement_count += 1
        self.db.execute("INSERT INTO records VALUES (%s,%s) ON CONFLICT(id) DO UPDATE SET body=excluded.body",
                        (key, json.dumps(value)))

    def load(self, records):
        self.statement_count += len(records)
        with self.db.cursor() as cur:
            cur.executemany("INSERT INTO records VALUES (%s,%s) ON CONFLICT(id) DO UPDATE SET body=excluded.body",
                            [(f'{x["_collection"]}/{x["id"]}', json.dumps(x)) for x in records])

    def read_all(self):
        return [row[0] for row in self.db.execute("SELECT body FROM records ORDER BY id").fetchall()]

    def canonical_state(self):
        return self.read_all()

    def get(self, key):
        self.statement_count += 1
        row = self.db.execute("SELECT body FROM records WHERE id=%s", (key,)).fetchone()
        return row[0] if row else None

    def aggregate(self):
        self.statement_count += 1
        return self.db.execute("SELECT COUNT(*) FROM records").fetchone()[0]

    def list_collection(self, collection):
        self.statement_count += 1
        return [row[0] for row in self.db.execute("SELECT body FROM records WHERE id LIKE %s ORDER BY id", (collection+"/%",)).fetchall()]

    def get_authority(self, role):
        self.statement_count += 1
        row = self.db.execute("SELECT body FROM access_state WHERE id=%s", (role,)).fetchone()
        return row[0] if row else None

    def record_conflict(self, key, body):
        self.statement_count += 1
        self.db.execute("INSERT INTO conflicts VALUES (%s,%s) ON CONFLICT(id) DO UPDATE SET body=excluded.body",
                        (key, json.dumps(body)))

    def set_authority(self, role, grants):
        self.statement_count += 1
        self.db.execute("INSERT INTO access_state VALUES (%s,%s) ON CONFLICT(id) DO UPDATE SET body=excluded.body",
                        (role, json.dumps(grants)))

    def metadata_state(self):
        self.statement_count += 2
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

    @staticmethod
    def _verify_owned_loopback_target(dsn):
        if not dsn:
            raise RuntimeError("MAD_LOCAL_POSTGRES_DSN missing; no connection attempted")
        try:
            parsed = urlsplit(dsn)
            port = parsed.port
            host = parsed.hostname
            username = parsed.username
            password = parsed.password
        except ValueError:
            raise RuntimeError("invalid local PostgreSQL DSN; no connection attempted") from None
        if (parsed.scheme != "postgresql" or username != "postgres" or not password or host != "127.0.0.1"
                or port != 55433 or parsed.path != "/benchmark" or parsed.query or parsed.fragment
                or parsed.netloc.count("@") != 1 or "," in parsed.netloc or "%" in parsed.netloc or "hostaddr" in dsn.lower()
                or "service=" in dsn.lower() or "ssl" in dsn.lower() or ";" in dsn or "\\" in dsn):
            raise RuntimeError("DSN rejected by strict local allowlist; no connection attempted")
        try:
            target = subprocess.check_output(["docker", "inspect", "--format",
                "{{.Id}}|{{.Image}}|{{index .Config.Labels \"mad.benchmark.scope\"}}|{{.State.Status}}|{{json .HostConfig.PortBindings}}|{{json .NetworkSettings.Ports}}|{{.HostConfig.NanoCpus}}|{{.HostConfig.Memory}}|{{.HostConfig.MemorySwap}}|{{.HostConfig.PidsLimit}}",
                "mad213-postgres-owned"], text=True, stderr=subprocess.DEVNULL).strip()
            image_id = subprocess.check_output(["docker", "image", "inspect", "postgres:17-alpine", "--format", "{{.Id}}"], text=True, stderr=subprocess.DEVNULL).strip()
        except (OSError, subprocess.CalledProcessError):
            raise RuntimeError("owned PostgreSQL test container unavailable; no connection attempted") from None
        fields = target.split("|", 9)
        if len(fields) != 10:
            raise RuntimeError("owned PostgreSQL container inspection incomplete; no connection attempted")
        cid, image, label, state, configured, actual, cpus, memory, swap, pids = fields
        cid_file = Path("/tmp/mad213-owned-postgres.cid")
        try:
            owned_cid = cid_file.read_text().strip()
        except OSError:
            raise RuntimeError("owned-container identity proof missing; no connection attempted") from None
        try:
            configured_bindings = json.loads(configured)
            actual_bindings = json.loads(actual)
        except (json.JSONDecodeError, TypeError):
            raise RuntimeError("container port binding proof invalid; no connection attempted") from None
        expected_binding = {"5432/tcp": [{"HostIp": "127.0.0.1", "HostPort": "55433"}]}
        if (not owned_cid or cid != owned_cid
                or label != "MAD-02.1.3-local-only" or image != image_id or state != "running"
                or configured_bindings != expected_binding or actual_bindings != expected_binding
                or cpus != "1000000000" or memory != "1073741824" or swap != "1073741824" or pids != "128"):
            raise RuntimeError("local PostgreSQL target failed container ownership/binding/resource proof; no connection attempted")


class WorkersHttpAdapter:
    """Bounded Workers adapter for P/S or one fixed L screening profile."""
    PROVIDER_ENV = {"workers-d1": "D1", "workers-turso": "TURSO", "workers-neon": "NEON"}
    label = ""
    MAX_WORKER_REQUESTS_PER_SERIES = 12_000

    SCREEN_SCENARIOS = {"load_l", "accelerated_day_replay", "peak_concurrency",
        "dedupe_conflict", "recompute", "recovery"}

    def __init__(self, name, series_id, repetition, manifest_sha256, *,
                 scenario="P", scale="S", route="p", expected_primary_resource_id=None,
                 expected_restore_resource_id=None):
        provider = self.PROVIDER_ENV.get(name)
        if not provider: raise RuntimeError("unsupported Workers provider adapter")
        if route not in ("p", "screen"):
            raise RuntimeError("unsupported Workers route")
        if route == "p" and (scenario != "P" or scale != "S" or repetition not in (1, 2, 3)):
            raise RuntimeError("P/S Workers route accepts only the fixed P/S identity")
        if route == "screen" and (scenario not in self.SCREEN_SCENARIOS or scale != "L" or repetition != 1):
            raise RuntimeError("Workers screen route accepts only a fixed L profile")
        endpoint = os.environ.get("MAD213_WORKER_URL", "")
        token = os.environ.get("MAD213_BENCHMARK_TOKEN", "")
        if not endpoint or not token:
            raise RuntimeError("MAD213_WORKER_URL and MAD213_BENCHMARK_TOKEN are required; no request attempted")
        parsed = urlsplit(endpoint)
        if (parsed.scheme != "https" or not parsed.hostname or parsed.path not in ("", "/") or parsed.username or parsed.password
                or parsed.query or parsed.fragment):
            raise RuntimeError("Worker endpoint must be an HTTPS URL without credentials/query/fragment; no request attempted")
        if len(token) < 32:
            raise RuntimeError("benchmark bearer token is below the minimum length; no request attempted")
        self._urllib_request = urllib.request
        self._url_error = urllib.error.URLError
        self.endpoint = endpoint.rstrip("/") + f"/mad213/{route}"
        self._token = token
        self.provider = provider
        self.route = route
        self.scenario = scenario
        self.scale = scale
        self.primary_resource_id = os.environ.get("MAD213_PRIMARY_RESOURCE_ID", "")
        self.restore_resource_id = os.environ.get("MAD213_RESTORE_RESOURCE_ID", "")
        if not self.primary_resource_id:
            raise RuntimeError("MAD213_PRIMARY_RESOURCE_ID is required; no request attempted")
        if route == "screen" and (not expected_primary_resource_id
                or self.primary_resource_id != expected_primary_resource_id):
            raise RuntimeError("primary Worker resource does not match verified profile binding; no request attempted")
        if route == "screen" and expected_restore_resource_id is not None and (
                self.restore_resource_id != expected_restore_resource_id):
            raise RuntimeError("restore Worker resource does not match verified profile binding; no request attempted")
        if route == "screen" and scenario == "recovery" and (not expected_restore_resource_id
                or not self.restore_resource_id or self.restore_resource_id == self.primary_resource_id):
            raise RuntimeError("recovery requires a distinct verified restore resource; no request attempted")
        if scenario == "recovery" and (not self.restore_resource_id
                or self.restore_resource_id == self.primary_resource_id):
            raise RuntimeError("recovery requires a distinct MAD213_RESTORE_RESOURCE_ID; no request attempted")
        self.label = f"WORKERS_{provider}"
        self.series_id = series_id
        self.repetition = repetition
        self.manifest_sha256 = manifest_sha256
        self.target = "primary"
        self.statement_count = 0
        self.request_count = 0
        self.provider_rows_read = 0
        self.provider_rows_written = 0
        self.provider_rows_read_complete = True
        self.provider_rows_written_complete = True
        self.stop_reason = None
        self.operation_lock = threading.RLock()
        self._counter_lock = threading.Lock()
        self._opener = urllib.request.build_opener(_NoRedirectHandler())

    def call(self, operation, payload=None, *, target=None):
        selected_target = target or self.target
        if selected_target not in ("primary", "restore"):
            raise RuntimeError("invalid Worker resource target; no request attempted")
        resource_id = self.primary_resource_id if selected_target == "primary" else self.restore_resource_id
        if not resource_id:
            raise RuntimeError("Worker resource binding is unconfigured; no request attempted")
        body = json.dumps({"baseline": BASELINE, "scenario": self.scenario, "scale": self.scale,
            "repetition": self.repetition, "series_id": self.series_id,
            "manifest_sha256": self.manifest_sha256, "operation": operation,
            "claimed_at_utc": payload.get("claimed_at_utc") if operation == "claim_series" else None,
            "target": selected_target, "resource_id": resource_id, "payload": payload or {}}, separators=(",", ":")).encode()
        request = self._urllib_request.Request(self.endpoint, body,
            {"content-type": "application/json", "authorization": f"Bearer {self._token}"}, method="POST")
        with self._counter_lock:
            if self.stop_reason:
                raise RuntimeError(f"Workers series stopped before next request: {self.stop_reason}")
            if self.request_count >= self.MAX_WORKER_REQUESTS_PER_SERIES:
                self.stop_reason = "per_series_worker_request_cap"
                raise RuntimeError("Workers per-series request cap reached; next request blocked")
            self.request_count += 1
        try:
            with self._opener.open(request, timeout=15) as response:
                if response.status != 200:
                    self.stop_reason = "worker_rejected_request"
                    raise RuntimeError(f"Worker adapter HTTP {response.status}")
                result = json.loads(response.read(1024 * 1024))
        except self._url_error as exc:
            self.stop_reason = "transport_failure"
            status = getattr(getattr(exc, "fp", None), "status", None)
            if status is not None: raise RuntimeError(f"Worker adapter HTTP {status}") from None
            raise RuntimeError("Worker adapter request failed; endpoint details redacted") from None
        except (OSError, ValueError, json.JSONDecodeError) as exc:
            self.stop_reason = "invalid_transport_response"
            raise RuntimeError("Worker adapter returned an invalid response; series stopped") from None
        if result.get("provider") != self.provider or result.get("runtime") != self.label:
            with self._counter_lock: self.stop_reason = "provider_identity_mismatch"
            raise RuntimeError("Worker response provider identity mismatch")
        if result.get("resource_id") != resource_id:
            with self._counter_lock: self.stop_reason = "resource_identity_mismatch"
            raise RuntimeError("Worker response resource identity mismatch; stop before next request")
        usage = result.get("usage")
        if not isinstance(usage, dict) or not isinstance(usage.get("statements"), int):
            with self._counter_lock: self.stop_reason = "statement_telemetry_missing"
            raise RuntimeError("Worker statement telemetry missing; no measurement is valid")
        with self._counter_lock:
            self.statement_count += usage["statements"]
        for key, attribute, completeness in (
            ("rows_read", "provider_rows_read", "provider_rows_read_complete"),
            ("rows_written", "provider_rows_written", "provider_rows_written_complete"),
        ):
            value = usage.get(key)
            if value is None:
                with self._counter_lock: setattr(self, completeness, False)
            elif isinstance(value, int) and value >= 0:
                with self._counter_lock: setattr(self, attribute, getattr(self, attribute) + value)
            else:
                with self._counter_lock: self.stop_reason = f"invalid_{key}_telemetry"
                raise RuntimeError(f"invalid Worker {key} telemetry")
        if self.route == "screen" and (not self.provider_rows_read_complete
                or not self.provider_rows_written_complete):
            with self._counter_lock: self.stop_reason = "provider_row_telemetry_missing"
            raise RuntimeError("provider row telemetry unavailable; stop before next request")
        return result.get("result")

    def load(self, records):
        batch_size = 10 if self.provider != "NEON" else 30
        for offset in range(0, len(records), batch_size):
            self.call("load", {"records": records[offset:offset + batch_size]})

    def claim_series(self):
        claimed = self.call("claim_series", {"claimed_at_utc": datetime.now(timezone.utc).isoformat()})
        if not claimed: raise RuntimeError("series ID already claimed; choose a new complete-series ID")
        return claimed

    def put(self, key, value): self.call("put", {"key": key, "value": value})
    def get(self, key): return self.call("get", {"key": key})
    def aggregate(self): return self.call("aggregate")
    def list_collection(self, collection): return self.call("list", {"collection": collection})
    def get_authority(self, role): return self.call("get_authority", {"role": role})
    def record_conflict(self, key, body): self.call("record_conflict", {"key": key, "value": body})
    def set_authority(self, role, grants): self.call("set_authority", {"role": role, "grants": grants})
    def metadata_state(self): return self.call("metadata")

    def canonical_state(self):
        rows, cursor = [], ""
        while True:
            page = self.call("export_page", {"after_id": cursor, "limit": 30})
            rows.extend(item["body"] for item in page)
            if len(page) < 30: break
            cursor = page[-1]["id"]
        return sorted(rows, key=lambda row: f'{row["_collection"]}/{row["id"]}')

    def snapshot_restore(self, _backup_path):
        # Legacy P/S smoke helper uses only an owner-created isolated restore DB.
        cursor = ""
        while True:
            page = self.call("export_page", {"after_id": cursor, "limit": 30}, target="primary")
            if page: self.call("restore_records", {"records": page}, target="restore")
            if len(page) < 30: break
            cursor = page[-1]["id"]
        metadata = self.call("export_metadata", target="primary")
        self.call("restore_metadata", metadata, target="restore")
        self.target = "restore"
        return self.canonical_state()

    def restore_existing(self, _backup_path): return self.canonical_state()

    def prepare_independent_backup(self):
        """Copy the measured primary namespace to the owner-bound restore resource, keeping primary active."""
        if not self.restore_resource_id or self.restore_resource_id == self.primary_resource_id:
            raise RuntimeError("recovery requires a distinct isolated restore resource")
        cursor = ""
        restore_batch_size = 30 if self.provider == "NEON" else 10
        while True:
            page = self.call("export_page", {"after_id": cursor, "limit": 30}, target="primary")
            for offset in range(0, len(page), restore_batch_size):
                self.call("restore_records", {"records": page[offset:offset + restore_batch_size]}, target="restore")
            if len(page) < 30:
                break
            cursor = page[-1]["id"]
        metadata = self.call("export_metadata", target="primary")
        self.call("restore_metadata", metadata, target="restore")
        self.target = "primary"
        primary_state = self.canonical_state()
        self.target = "restore"
        copied_state = self.canonical_state()
        if canonical_bytes(primary_state) != canonical_bytes(copied_state):
            raise RuntimeError("independent restore resource differs from primary oracle state")
        self._independent_backup_state_sha256 = sha(canonical_bytes(copied_state))
        primary_metadata = self.call("export_metadata", target="primary")
        restore_metadata = self.call("export_metadata", target="restore")
        if canonical_bytes(primary_metadata) != canonical_bytes(restore_metadata):
            raise RuntimeError("independent restore resource metadata differs from primary")
        self._independent_backup_metadata_sha256 = sha(canonical_bytes(restore_metadata))
        self.target = "primary"
        return copied_state

    def restore_from_independent_backup(self):
        """Select and verify the isolated, pre-copied restore resource; never mutate the primary."""
        if not self.restore_resource_id or self.restore_resource_id == self.primary_resource_id:
            raise RuntimeError("recovery requires a distinct isolated restore resource")
        self.target = "restore"
        restored = self.canonical_state()
        expected = getattr(self, "_independent_backup_state_sha256", None)
        if expected and sha(canonical_bytes(restored)) != expected:
            raise RuntimeError("independent restore read-back hash mismatch")
        metadata = self.metadata_state()
        expected_metadata = getattr(self, "_independent_backup_metadata_sha256", None)
        if expected_metadata and sha(canonical_bytes(metadata)) != expected_metadata:
            raise RuntimeError("independent restore metadata read-back hash mismatch")
        return restored
    def close(self): pass


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise RuntimeError("Worker endpoint redirected; request blocked")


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
    from continuity import atomic_json
    atomic_json(path, state)


def sync_provider_checkpoint(journal, adapter, status="IN_PROGRESS"):
    if not isinstance(adapter, WorkersHttpAdapter): return
    journal.checkpoint_data["provider_requests_total"] = adapter.request_count
    journal.checkpoint_data["provider_rows_read_total"] = adapter.provider_rows_read if adapter.provider_rows_read_complete else None
    journal.checkpoint_data["provider_rows_written_total"] = adapter.provider_rows_written if adapter.provider_rows_written_complete else None
    journal.save(status)


def make_adapter(name, workdir, series_id=None, repetition=None, manifest_sha256=None):
    workdir = Path(workdir)
    workdir.mkdir(parents=True, exist_ok=True)
    if name == "d1-local-emulation":
        return SQLiteAdapter(str(workdir / "database.sqlite"))
    if name == "libsql-local":
        return LibSQLLocalAdapter(workdir / "database.db")
    if name == "postgres-local":
        return LocalPostgresAdapter()
    if name in WorkersHttpAdapter.PROVIDER_ENV:
        if not series_id or repetition not in (1, 2, 3) or not manifest_sha256:
            raise RuntimeError("Workers adapter needs the fixed P/S series identity")
        return WorkersHttpAdapter(name, series_id, repetition, manifest_sha256)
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
        self.raw = self.raw_path.open("x", newline="", encoding="utf-8")
        self.writer = csv.DictWriter(self.raw, fieldnames=["baseline", "seed", "scale", "scenario", "series_id", "runtime", "phase", "sequence", "command_id", "segment", "virtual_session",
            "operation", "probe_category", "input_kind", "input_key", "unique_command", "payload_multiplier", "p95_packet", "payload_bytes",
            "start_utc", "end_utc", "start_monotonic_ns", "end_monotonic_ns", "latency_ns", "status", "result_digest",
            "instrumented_adapter_statement_count", "provider_requests", "provider_rows_read", "provider_rows_written"])
        self.writer.writeheader()
        self.lock = threading.RLock()
        self.counts = {"R": 0, "W": 0, "U": 0, "A": 0, "errors": 0, "completed": 0}
        self.resource_exceeded = False
        self.counts_by_phase = {}
        self.probe_counts = {}
        self.poll_counts = {}
        self.unique_commands = 0
        self.raw_rows = 0
        self.uninstrumented_count = 0
        self.provider_requests = 0
        self.provider_rows_read = 0
        self.provider_rows_written = 0
        self.provider_rows_read_complete = True
        self.provider_rows_written_complete = True
        self.checkpoint_data = checkpoint_data
        self.resource_observations = []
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
            if op in self.counts: self.counts[op] += 1
            phase_counts = self.counts_by_phase.setdefault(row["phase"], {"R": 0, "W": 0, "U": 0, "A": 0, "unique_commands": 0, "errors": 0})
            if op in phase_counts: phase_counts[op] += 1
            if row["unique_command"]: self.unique_commands += 1; phase_counts["unique_commands"] += 1
            if row["probe_category"]:
                bucket = self.probe_counts.setdefault(row["phase"], {})
                bucket[row["probe_category"]] = bucket.get(row["probe_category"], 0) + 1
            if row["phase"].startswith("P-") and op == "POLL":
                self.poll_counts[row["input_key"]] = self.poll_counts.get(row["input_key"], 0) + 1
            self.counts["completed"] += 1
            self.counts["errors"] += row["status"] != "ok"
            if isinstance(row.get("provider_requests"), int):
                self.provider_requests += row["provider_requests"]
                self.checkpoint_data["provider_requests_total"] = self.checkpoint_data.get("provider_requests_total", 0) + row["provider_requests"]
            for key, attr, complete in (("provider_rows_read", "provider_rows_read", "provider_rows_read_complete"),
                                        ("provider_rows_written", "provider_rows_written", "provider_rows_written_complete")):
                value = row.get(key)
                if value is None:
                    setattr(self, complete, False)
                else:
                    setattr(self, attr, getattr(self, attr) + value)
            self.checkpoint_data["provider_rows_read_total"] = self.provider_rows_read if self.provider_rows_read_complete else None
            self.checkpoint_data["provider_rows_written_total"] = self.provider_rows_written if self.provider_rows_written_complete else None
            phase_counts["errors"] += row["status"] != "ok"
            self.raw_rows += 1
            if row["phase"].startswith("P-") and row["operation"] != "POLL" and row["instrumented_adapter_statement_count"] is None:
                self.uninstrumented_count += 1
            if self.counts["completed"] % 100 == 0:
                os.fsync(self.raw.fileno())
                self.save("IN_PROGRESS")
                usage = shutil.disk_usage(self.raw_path.parent)
                scratch_root = self.raw_path.parent.parent
                scratch = sum(p.stat().st_size for p in scratch_root.rglob("*") if p.is_file())
                peak_rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * 1024
                current_memory = None
                try:
                    raw_memory = Path("/sys/fs/cgroup/memory.current").read_text().strip()
                    current_memory = int(raw_memory) if raw_memory.isdigit() else None
                except OSError:
                    pass
                if (usage.free < 256 * 1024**2 or scratch > 10 * 1024**3
                        or peak_rss > 8 * 1024**3 or (current_memory is not None and current_memory > 8 * 1024**3)):
                    self.resource_exceeded = True

    def save(self, status):
        checkpoint(self.checkpoint_path, {**self.checkpoint_data, "series_id": self.series_id,
            "runtime": self.runtime, "status": status, "counts": self.counts,
            "resource_observations": self.resource_observations,
            "updated_utc": datetime.now(timezone.utc).isoformat(),
            "updated_monotonic_ns": time.monotonic_ns(), "raw_sha256_so_far": sha(self.raw_path.read_bytes())})

    def finish(self, status):
        if not self.raw.closed:
            self.raw.flush()
            os.fsync(self.raw.fileno())
        self.save(status)
        if not self.raw.closed:
            self.raw.close()
            os.chmod(self.raw_path, 0o444)

    def observe_resources(self):
        snapshot = local_resource_snapshot(self.raw_path.parent.parent)
        with self.lock:
            self.resource_observations.append(snapshot)
            if not snapshot["pass"]: self.resource_exceeded = True
            self.raw.flush(); os.fsync(self.raw.fileno())
            self.save("IN_PROGRESS")
        return snapshot["pass"]


def measured_call(adapter, journal, phase, sequence, command, virtual_session):
    operation, key = command["op"], command.get("key", "")
    command_id = command["command_id"]
    multiplier = command.get("payload_multiplier", 1)
    probe_category = command.get("probe_category", "")
    input_kind = command.get("input_kind", "")
    p95_packet = command.get("p95_packet", False)
    unique = command.get("unique_command", True)

    def one(logical_class, segment, callback, input_key=key, unique_command=unique):
        start_utc = datetime.now(timezone.utc).isoformat()
        start_ns = time.monotonic_ns()
        before = getattr(adapter, "statement_count", None) if adapter is not None else None
        requests_before = getattr(adapter, "request_count", 0) if adapter is not None else 0
        rows_read_before = getattr(adapter, "provider_rows_read", None) if adapter is not None else None
        rows_written_before = getattr(adapter, "provider_rows_written", None) if adapter is not None else None
        status, result_digest, payload_bytes = "ok", "", None
        try:
            result = callback()
            payload = canonical_bytes(result)
            if multiplier == 2: payload += payload
            payload_bytes = len(payload)
            result_digest = sha(payload)
        except BaseException as exc:
            status, result_digest = "error:" + type(exc).__name__, str(exc)[:200]
        after = getattr(adapter, "statement_count", None) if adapter is not None else None
        instrumented = after-before if before is not None and after is not None else None
        provider_rows_read = (adapter.provider_rows_read - rows_read_before
            if isinstance(adapter, WorkersHttpAdapter) and adapter.provider_rows_read_complete and rows_read_before is not None else None)
        provider_rows_written = (adapter.provider_rows_written - rows_written_before
            if isinstance(adapter, WorkersHttpAdapter) and adapter.provider_rows_written_complete and rows_written_before is not None else None)
        end_ns = time.monotonic_ns()
        journal.row({"series_id": journal.series_id, "runtime": journal.runtime, "phase": phase,
            "sequence": sequence, "command_id": command_id, "segment": segment, "virtual_session": virtual_session,
            "operation": logical_class, "probe_category": probe_category, "input_kind": input_kind,
            "input_key": input_key, "unique_command": unique_command, "payload_multiplier": multiplier,
            "p95_packet": p95_packet, "payload_bytes": payload_bytes,
            "start_utc": start_utc, "end_utc": datetime.now(timezone.utc).isoformat(),
            "start_monotonic_ns": start_ns, "end_monotonic_ns": end_ns, "latency_ns": end_ns-start_ns,
            "status": status, "result_digest": result_digest,
            "instrumented_adapter_statement_count": instrumented,
            "provider_requests": (getattr(adapter, "request_count", 0) - requests_before) if adapter is not None else 0,
            "provider_rows_read": provider_rows_read, "provider_rows_written": provider_rows_written})
        return status == "ok", end_ns

    if operation == "POLL":
        provider = command["provider"]
        return one("POLL", "mock-poll", lambda: {"source": provider, "status": "synthetic-ok", "seed": SEED}, provider, False)
    lock = getattr(adapter, "operation_lock", threading.RLock())
    with lock:
        if operation == "PROBE":
            category = probe_category
            if category == "list": callback, logical = lambda: adapter.list_collection(key), "R"
            elif category in ("card", "profile"): callback, logical = lambda: adapter.get(key), "R"
            elif category == "aggregate": callback, logical = adapter.aggregate, "A"
            elif category == "permission": callback, logical = lambda: adapter.get_authority(key), "R"
            else: raise ValueError(category)
            return one(logical, "probe-" + category, callback, key, True)
        if operation == "RA":
            ok_r, end_r = one("R", "read", lambda: adapter.get(key), key, True)
            ok_a, end_a = one("A", "nested-aggregate", adapter.aggregate, key, False)
            return ok_r and ok_a, max(end_r, end_a)
        if operation == "R": callback = lambda: adapter.get(key)
        elif operation == "A": callback = adapter.aggregate
        elif operation == "W":
            def write():
                body = {"id": key, "kind": "synthetic-p-write", "version": 1}
                adapter.put(key, body); return body
            callback = write
        elif operation == "U":
            def update():
                previous = adapter.get(key)
                if previous is None: raise AssertionError(f"missing synthetic update target {key}")
                previous["version"] += 1
                adapter.put(key, previous)
                return previous
            callback = update
        else: raise ValueError(operation)
        return one(operation, "main", callback)


def timed_phase(adapter, journal, phase, commands, duration_s, workers, polls=()):
    phase_start = time.monotonic()
    start_utc = datetime.now(timezone.utc).isoformat()
    start_ns = time.monotonic_ns()
    end = phase_start + duration_s
    pending = set()
    failures = 0
    submitted = 0
    poll_submitted = 0
    all_finished_in_window = True
    next_resource_check = [phase_start + 60]

    def monitor_resources_if_due():
        now = time.monotonic()
        if now >= next_resource_check[0]:
            journal.observe_resources()
            next_resource_check[0] = now + 60

    with ThreadPoolExecutor(max_workers=workers, thread_name_prefix="mad213-session") as pool:
        while time.monotonic() < end and not journal.resource_exceeded and (submitted < len(commands) or poll_submitted < len(polls)):
            monitor_resources_if_due()
            elapsed = time.monotonic() - phase_start
            due = min(len(commands)-1, int(elapsed / duration_s * len(commands)))
            while submitted <= due and submitted < len(commands):
                command = commands[submitted]
                pending.add(pool.submit(measured_call, adapter, journal, phase, submitted, command, submitted % workers))
                submitted += 1
            while poll_submitted < len(polls) and elapsed >= polls[poll_submitted]["at_s"]:
                event = polls[poll_submitted]
                poll_command = {"op": "POLL", "provider": event["provider"], "key": event["provider"],
                                "command_id": f"trace-poll-{poll_submitted}", "unique_command": False}
                pending.add(pool.submit(measured_call, adapter, journal, phase, len(commands)+poll_submitted,
                                        poll_command, None))
                poll_submitted += 1
            next_deadline = end
            if submitted < len(commands):
                next_deadline = min(next_deadline, phase_start + submitted / len(commands) * duration_s)
            if poll_submitted < len(polls):
                next_deadline = min(next_deadline, phase_start + polls[poll_submitted]["at_s"])
            wait_s = min(0.05, max(0.0, next_deadline - time.monotonic()))
            if pending:
                done, pending = wait(pending, timeout=wait_s, return_when=FIRST_COMPLETED)
                for f in done:
                    ok, end_ns = f.result(); failures += not ok
                    all_finished_in_window &= end_ns <= start_ns + duration_s * 1_000_000_000
            else:
                if wait_s > 0:
                    time.sleep(wait_s)
            if time.monotonic() >= end and (submitted < len(commands) or poll_submitted < len(polls)):
                break
        while submitted == len(commands) and poll_submitted == len(polls) and time.monotonic() < end and not journal.resource_exceeded:
            monitor_resources_if_due()
            if pending:
                done, pending = wait(pending, timeout=min(0.05, max(0, end-time.monotonic())), return_when=FIRST_COMPLETED)
                for f in done:
                    ok, end_ns = f.result(); failures += not ok
                    all_finished_in_window &= end_ns <= start_ns + duration_s * 1_000_000_000
            else:
                time.sleep(min(0.05, end-time.monotonic()))
        # Drain issued tasks for an auditable outcome; if they overrun, do not append another phase.
        for f in list(pending):
            ok, end_ns = f.result(); failures += not ok
            all_finished_in_window &= end_ns <= start_ns + duration_s * 1_000_000_000
    actual_s = time.monotonic() - phase_start
    if submitted == len(commands):
        # The measured window is a real elapsed interval, not shortened to the last input.
        end = phase_start + duration_s
        while time.monotonic() < end:
            time.sleep(min(0.05, end-time.monotonic()))
    actual_s = time.monotonic() - phase_start
    return {"planned": len(commands), "submitted": submitted, "failures": failures,
            "window_s": duration_s, "actual_s": actual_s, "start_utc": start_utc,
            "start_monotonic_ns": start_ns, "polls_planned": len(polls), "polls_submitted": poll_submitted,
            "finished_inside_window": all_finished_in_window, "end_utc": datetime.now(timezone.utc).isoformat(),
            "end_monotonic_ns": time.monotonic_ns(), "complete": submitted == len(commands) and poll_submitted == len(polls) and failures == 0 and all_finished_in_window}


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


def protocol_probe_commands(label):
    return ([{"op": "PROBE", "probe_category": "list", "key": "matches", "command_id": f"{label}-list-1"},
             {"op": "PROBE", "probe_category": "list", "key": "content", "command_id": f"{label}-list-2"}] +
            [{"op": "PROBE", "probe_category": "card", "key": f"matches/synthetic-match-{i:06d}", "command_id": f"{label}-card-{i}"} for i in range(2)] +
            [{"op": "PROBE", "probe_category": "profile", "key": f"members/synthetic-member-{i:04d}", "command_id": f"{label}-profile-{i}"} for i in range(2)] +
            [{"op": "PROBE", "probe_category": "aggregate", "key": f"aggregate-{i}", "command_id": f"{label}-aggregate-{i}"} for i in range(2)] +
            [{"op": "PROBE", "probe_category": "permission", "key": role, "command_id": f"{label}-permission-{role}"}
             for role in ("public", "revoked")])


def resource_gate(outdir):
    outdir = Path(outdir)
    outdir.mkdir(parents=True, exist_ok=True)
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


def local_resource_snapshot(outdir):
    outdir = Path(outdir)
    usage = shutil.disk_usage(outdir)
    scratch = sum(p.stat().st_size for p in outdir.rglob("*") if p.is_file())
    peak_rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * 1024
    current_memory = None
    for path in ("/sys/fs/cgroup/memory.current", "/sys/fs/cgroup/memory/memory.usage_in_bytes"):
        try:
            value = Path(path).read_text().strip()
            if value.isdigit(): current_memory = int(value); break
        except OSError:
            pass
    passed = (usage.free >= 256 * 1024**2 and scratch <= 10 * 1024**3
              and peak_rss <= 8 * 1024**3
              and (current_memory is None or current_memory <= 8 * 1024**3))
    return {"utc": datetime.now(timezone.utc).isoformat(), "monotonic_ns": time.monotonic_ns(),
        "free_disk_bytes": usage.free, "scratch_bytes": scratch, "peak_rss_bytes": peak_rss,
        "current_cgroup_memory_bytes": current_memory, "pass": passed}


def run_p(scale, adapter_name, series_id, outdir, repetition):
    if scale != "S": raise RuntimeError("runner currently accepts only protocol P/S")
    if repetition not in (1, 2, 3): raise RuntimeError("protocol P/S requires repetition 1, 2, or 3")
    if adapter_name in WorkersHttpAdapter.PROVIDER_ENV:
        from cloud_preflight import evaluate_preflight
        provider = WorkersHttpAdapter.PROVIDER_ENV[adapter_name]
        cloud_gate = evaluate_preflight({"schema_version": 1, "provider": provider, "scenario": "P",
            "scale": "S", "repetition": repetition})
        if not cloud_gate["launch_permitted"]:
            raise RuntimeError("cloud run blocked by verified-account/resource gate; no cloud or provider request attempted")
    outdir = Path(outdir).resolve()
    if Path("/workspace") in outdir.parents:
        raise RuntimeError("raw measurements must remain outside Git workspace")
    outdir.mkdir(parents=True, exist_ok=True)
    raw_path = outdir / "private" / f"{series_id}.csv"
    checkpoint_path = outdir / "checkpoints" / f"{series_id}.json"
    summary_path = outdir / "summaries" / f"{series_id}.json"
    from continuity import reconcile_interrupted
    # Reconcile a previous run for this exact ID before the reuse guard below;
    # the same ID stays consumed and cannot be stitched or restarted.
    if checkpoint_path.exists() and not summary_path.exists():
        reconcile_interrupted(checkpoint_path, summary_path)
    if raw_path.exists() or checkpoint_path.exists() or summary_path.exists():
        raise RuntimeError("series ID already exists; use a new whole-series ID")
    from continuity import ContinuityBlocked, require_authoritative_runtime_window
    try:
        require_authoritative_runtime_window(minimum_seconds=600 + 300 + 30)
    except ContinuityBlocked as exc:
        raise RuntimeError(f"continuity gate blocked before resource gate or measurement: {exc}") from exc
    if adapter_name in WorkersHttpAdapter.PROVIDER_ENV:
        phases, polls, trace_manifest, manifest_bytes = verify_p_cloud_preflight_manifest(repetition)
    else:
        phases, polls, trace_manifest = build_p_trace(repetition)
        manifest_name = "p-s-trace-manifest-r3-skew.json" if repetition == 3 else "p-s-trace-manifest.json"
        manifest_path = Path(__file__).parent / "evidence" / manifest_name
        manifest_bytes = manifest_path.read_bytes()
        committed_manifest = json.loads(manifest_bytes)
        if committed_manifest != trace_manifest:
            raise RuntimeError("committed deterministic P/S trace manifest mismatch; no series started")
    manifest_sha = sha(manifest_bytes)
    gate = resource_gate(outdir)
    print("LIVE_RESOURCE_GATE " + json.dumps(gate, sort_keys=True), flush=True)
    if not gate["pass"]: raise RuntimeError("live local resource gate failed; no series started")
    if hasattr(os, "sched_setaffinity"):
        os.sched_setaffinity(0, set(sorted(os.sched_getaffinity(0))[:4]))
    try:
        import resource
        resource.setrlimit(resource.RLIMIT_AS, (8*1024**3, 8*1024**3))
    except (ImportError, OSError, ValueError):
        raise RuntimeError("could not enforce 8 GiB runner limit; no series started")
    workdir = outdir / f"runtime-{adapter_name}-{series_id}"
    rows = build_fixture("S")
    oracle = flattened_fixture(rows)
    targets = [{"id": f"p-target-{i:04d}", "kind": "synthetic-p-update-target", "version": 0,
                "_collection": "benchmark-targets"} for i in range(256)]
    adapter = make_adapter(adapter_name, workdir, series_id, repetition, manifest_sha)
    info = {"baseline": BASELINE, "seed": SEED, "scale": "S", "scenario": "P", "repetition": repetition,
        "provider_requests": 0, "fixture_sha256": sha(canonical_bytes(oracle)), "trace_sha256": trace_manifest["commands_sha256"],
        "manifest_sha256": manifest_sha, "runtime_identity": adapter.label, "resource_gate": gate,
        "protocol": {"cold_probe_reads": 10, "probe_mix": {k: 2 for k in ("list", "card", "profile", "aggregate", "permission")},
            "warmup_seconds": 600, "warmup_classifications": {"R": 90, "A": 30, "unique_commands": 90},
            "p10x_seconds": 300, "p30x_seconds": 30, "classifications": trace_manifest["classifications"],
            "unique_interactive_commands": trace_manifest["unique_interactive_commands"], "polls": polls,
            "p95_packet_count": trace_manifest["p95_packet_count"], "p95_payload_multiplier": 2, "virtual_sessions": 50,
            "read_profile": trace_manifest["read_profile"]}}
    journal = SeriesJournal(series_id, adapter.label, raw_path, checkpoint_path, info)
    journal.save("PREPARED")
    process_cpu_start = time.process_time()
    try:
        if isinstance(adapter, WorkersHttpAdapter):
            adapter.claim_series()
            sync_provider_checkpoint(journal, adapter, "PREPARED")
        adapter.load(oracle + targets)
        adapter.record_conflict("conflict-match-000", {"event": "conflicting-synthetic-delivery", "outcome": "quarantined"})
        for role, grants in authority_rules().items(): adapter.set_authority(role, grants)
        base_expected = oracle + targets
        base_expected.sort(key=lambda x: f'{x["_collection"]}/{x["id"]}')
        if canonical_bytes(adapter.canonical_state()) != canonical_bytes(base_expected):
            raise RuntimeError("fixture load did not match independent oracle; P window not started")
        if adapter.aggregate() != len(base_expected):
            raise RuntimeError("fixture aggregate did not match independent oracle; P window not started")
        sync_provider_checkpoint(journal, adapter, "PREPARED")
        provider_requests_before_probes = getattr(adapter, "request_count", 0)

        cold_commands = protocol_probe_commands("cold-probe")
        for seq, command in enumerate(cold_commands): measured_call(adapter, journal, "cold-probe", seq, command, seq)
        warm_commands = ([{"op": "R", "key": f"matches/synthetic-match-{i%300:06d}", "command_id": f"warm-r-{i:03d}"} for i in range(60)] +
            [{"op": "RA", "key": f"matches/synthetic-match-{i%300:06d}", "command_id": f"warm-ra-{i:03d}"} for i in range(30)])
        random.Random(SEED).shuffle(warm_commands)
        warm_result = timed_phase(adapter, journal, "warmup-10m", warm_commands, 600, 50)
        warm_counts = journal.counts_by_phase.get("warmup-10m", {})
        for seq, command in enumerate(protocol_probe_commands("warm-probe")):
            measured_call(adapter, journal, "warm-probe", seq, command, seq)
        required_probe = {"list": 2, "card": 2, "profile": 2, "aggregate": 2, "permission": 2}
        probe_ok = journal.probe_counts.get("cold-probe") == required_probe and journal.probe_counts.get("warm-probe") == required_probe
        warm_ok = (warm_result["complete"] and not journal.resource_exceeded
            and {k: warm_counts.get(k, 0) for k in ("R", "A", "unique_commands")} == {"R": 90, "A": 30, "unique_commands": 90})
        if not probe_ok or not warm_ok or journal.counts["errors"]:
            result = {"status": "INCONCLUSIVE", "reason": "preload_probe_or_real_warmup_gate_failed",
                "probe_counts": journal.probe_counts, "warmup": warm_result, "warmup_classifications": warm_counts,
                "utc_recorded": datetime.now(timezone.utc).isoformat(), "measurement_series_completed": 0}
            journal.finish("INCONCLUSIVE")
            (outdir / "summaries").mkdir(exist_ok=True)
            from continuity import atomic_json
            atomic_json(outdir / "summaries" / f"{series_id}.json", result)
            print(json.dumps(result, sort_keys=True), flush=True)
            return result

        provider_requests_before_p = getattr(adapter, "request_count", 0)
        sync_provider_checkpoint(journal, adapter, "PREPARED")

        phase10 = timed_phase(adapter, journal, "P-10x", phases["10x"], 300, 50, polls)
        if not phase10["complete"] or journal.resource_exceeded:
            result = {"status": "INCONCLUSIVE", "reason": "P-10x_window_counts_errors_or_resource_gate",
                "P_10x": phase10, "poll_counts": journal.poll_counts,
                "measurement_series_completed": 0, "provider_requests": 0}
            journal.finish("INCONCLUSIVE")
            (outdir / "summaries").mkdir(exist_ok=True)
            from continuity import atomic_json
            atomic_json(outdir / "summaries" / f"{series_id}.json", result)
            print(json.dumps(result, sort_keys=True), flush=True)
            return result

        phase30 = timed_phase(adapter, journal, "P-30x", phases["30x"], 30, 50)
        provider_requests_after_p = getattr(adapter, "request_count", 0)
        sync_provider_checkpoint(journal, adapter, "IN_PROGRESS")
        expected = oracle + [dict(x, version=1) for x in targets]
        expected += [{"id": f"p-write-{i:04d}", "kind": "synthetic-p-write", "version": 1} for i in range(184)]
        expected.sort(key=lambda x: f'{x["_collection"]}/{x["id"]}' if "_collection" in x else x["id"])
        expected_hash = sha(canonical_bytes(expected))
        actual = adapter.canonical_state()
        actual_hash = sha(canonical_bytes(actual))
        backup_path = outdir / "backups" / f"{series_id}.copy"
        copied = adapter.snapshot_restore(str(backup_path))
        restored_hash = sha(canonical_bytes(adapter.canonical_state()))
        provider_requests_after_restore = getattr(adapter, "request_count", 0)
        p_counts = {key: journal.counts_by_phase.get("P-10x", {}).get(key, 0) + journal.counts_by_phase.get("P-30x", {}).get(key, 0)
                    for key in ("R", "W", "U", "A")}
        p_unique = sum(journal.counts_by_phase.get(p, {}).get("unique_commands", 0) for p in ("P-10x", "P-30x"))
        expected_polls = {"F08": 2, "F18": 2, "F12": 2}
        p_errors = sum(journal.counts_by_phase.get(p, {}).get("errors", 0) for p in ("P-10x", "P-30x"))
        metadata_ok = canonical_bytes(adapter.metadata_state()) == canonical_bytes(metadata_for_oracle()) and all(check_authority_vector(adapter).values())
        sync_provider_checkpoint(journal, adapter, "IN_PROGRESS")
        state_ok = actual_hash == expected_hash and sha(canonical_bytes(copied)) == expected_hash and restored_hash == expected_hash
        counts_ok = (phase30["complete"] and p_counts == trace_manifest["classifications"] and p_unique == trace_manifest["unique_interactive_commands"]
            and journal.poll_counts == expected_polls and p_errors == 0 and journal.uninstrumented_count == 0
            and journal.counts["errors"] == 0 and state_ok and metadata_ok and not journal.resource_exceeded
            and (not isinstance(adapter, WorkersHttpAdapter) or adapter.request_count <= 12_000
                 and adapter.provider_rows_read_complete and adapter.provider_rows_written_complete))
        journal.raw.flush()
        raw_sha = sha(raw_path.read_bytes())
        result = {"status": "SERIES_COMPLETE" if counts_ok else "INCONCLUSIVE", "series_id": series_id,
            "runtime": adapter.label, "baseline": BASELINE, "seed": SEED, "scale": "S", "scenario": "P", "repetition": repetition,
            "runner_commit": runner_commit(), "scheduler_version": "deadline-aware-next-due-v1",
            "python": platform.python_version(), "sqlite_runtime": sqlite3.sqlite_version, "sqlite_module": sqlite3.version,
            "reproduction_command": ["python3", "benchmarks/mad-02.1.3/harness.py", "run-p", "--scale", "S",
                "--adapter", adapter_name, "--series-id", series_id, "--repetition", str(repetition), "--out", str(outdir)],
            "trace_sha256": trace_manifest["commands_sha256"], "trace_manifest_sha256": manifest_sha,
            "P_window_utc_start": phase10["start_utc"], "P_window_monotonic_start_ns": phase10["start_monotonic_ns"],
            "P_window_utc_end": phase30["end_utc"], "P_window_monotonic_end_ns": phase30["end_monotonic_ns"],
            "warmup": warm_result, "P_10x": phase10, "P_30x": phase30, "probe_counts": journal.probe_counts,
            "classifications": p_counts, "unique_interactive_commands": p_unique, "poll_counts": journal.poll_counts,
            "p95_packet_count": trace_manifest["p95_packet_count"], "p95_payload_multiplier": 2,
            "read_profile": trace_manifest["read_profile"],
            "cold_path_status": "INCONCLUSIVE; local SQLite first access is not a confirmed Worker/DB cold state",
            "latency_percentiles": percentile_rows(raw_path), "expected_state_sha256": expected_hash,
            "actual_state_sha256": actual_hash, "restored_state_sha256": restored_hash, "metadata_match": metadata_ok,
            "instrumented_adapter_statement_counters": journal.counts_by_phase,
            "resource_monitor_observations": journal.resource_observations,
            "uninstrumented_measurements": journal.uninstrumented_count,
            "provider_requests": getattr(adapter, "request_count", 0),
            "provider_rows_read": getattr(adapter, "provider_rows_read", None) if getattr(adapter, "provider_rows_read_complete", False) else None,
            "provider_rows_written": getattr(adapter, "provider_rows_written", None) if getattr(adapter, "provider_rows_written_complete", False) else None,
            "provider_request_breakdown": {"fixture_and_oracle": provider_requests_before_probes,
                "probes_and_warmup": provider_requests_before_p - provider_requests_before_probes,
                "P_windows": provider_requests_after_p - provider_requests_before_p,
                "post_window_copy_and_verification": provider_requests_after_restore - provider_requests_after_p,
                "total": getattr(adapter, "request_count", 0)},
            "raw_evidence_id": raw_path.name, "raw_sha256": raw_sha,
            "limitations": {"cloud_cold_path": "INCONCLUSIVE", "rows_scanned": None, "network_bytes": None,
                "provider_cpu_and_quota": "not measured", "D1_worker_and_vendor_characteristics": "not measured",
                "candidate_verdict": "INCONCLUSIVE until all required repeats and series pass"},
            "runner_cpu_seconds": time.process_time()-process_cpu_start,
            "runner_peak_rss_bytes": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss*1024,
            "runtime_gate": gate, "platform": platform.platform(),
            "measurement_series_completed": int(counts_ok)}
        journal.finish("COMPLETE" if counts_ok else "INCONCLUSIVE")
        (outdir / "summaries").mkdir(exist_ok=True)
        from continuity import atomic_json
        result_path = outdir / "summaries" / f"{series_id}.json"
        result_receipt = atomic_json(result_path, result)
        atomic_json(str(result_path) + ".receipt.json", result_receipt)
        print(json.dumps(result, indent=2, sort_keys=True), flush=True)
        return result
    except KeyboardInterrupt:
        journal.finish("INCONCLUSIVE")
        raise
    finally:
        if not journal.raw.closed: journal.finish("INCONCLUSIVE")
        adapter.close()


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
    r.add_argument("--adapter", choices=("d1-local-emulation", "libsql-local", "postgres-local", "workers-d1", "workers-turso", "workers-neon"), required=True)
    r.add_argument("--series-id", required=True)
    r.add_argument("--repetition", choices=(1, 2, 3), type=int, required=True)
    r.add_argument("--out", default="/tmp/mad213-private")
    resume = sub.add_parser("resume")
    resume.add_argument("--checkpoint", required=True)
    resume.add_argument("--next-series-id", required=True)
    gate = sub.add_parser("resource-gate")
    gate.add_argument("--out", default="/tmp/mad213-private")
    tm = sub.add_parser("trace-manifest")
    tm.add_argument("--repetition", choices=(1, 2, 3), type=int, default=1)
    tm.add_argument("--out")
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
        run_p(args.scale, args.adapter, args.series_id, args.out, args.repetition)
    elif args.command == "resource-gate":
        result = resource_gate(args.out)
        print(json.dumps(result, indent=2, sort_keys=True))
        if not result["pass"]: raise SystemExit(2)
    elif args.command == "trace-manifest":
        _, _, manifest = build_p_trace(args.repetition)
        default_name = "p-s-trace-manifest-r3-skew.json" if args.repetition == 3 else "p-s-trace-manifest.json"
        path = Path(args.out or (Path(__file__).parent / "evidence" / default_name))
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(manifest, indent=2, sort_keys=True)+"\n")
        print(json.dumps({"path": str(path), "sha256": sha(path.read_bytes()), "manifest": manifest}, indent=2, sort_keys=True))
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
