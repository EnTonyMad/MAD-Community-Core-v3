#!/usr/bin/env python3
"""Local continuity guard primitives; never asserts a hosted runner lease."""
from __future__ import annotations

import hashlib
import json
import os
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


class ContinuityBlocked(RuntimeError):
    pass


def atomic_bytes(path: str | Path, content: bytes) -> dict[str, Any]:
    """Atomically replace a local file, fsync it, then verify byte count/SHA."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(tmp_name, path)
        try:
            dir_fd = os.open(path.parent, os.O_RDONLY)
            try:
                os.fsync(dir_fd)
            finally:
                os.close(dir_fd)
        except OSError:
            pass
        readback = path.read_bytes()
        digest = hashlib.sha256(content).hexdigest()
        actual = hashlib.sha256(readback).hexdigest()
        if len(readback) != len(content) or actual != digest:
            raise ContinuityBlocked("atomic_result_readback_mismatch")
        return {"path": str(path), "bytes": len(readback), "sha256": actual,
                "verified_at_utc": datetime.now(timezone.utc).isoformat(),
                "durability_scope": "local filesystem only; external persistence unverified"}
    finally:
        try:
            os.unlink(tmp_name)
        except FileNotFoundError:
            pass


def atomic_json(path: str | Path, value: Any) -> dict[str, Any]:
    payload = (json.dumps(value, sort_keys=True, indent=2) + "\n").encode()
    return atomic_bytes(path, payload)


def require_authoritative_runtime_window(*, minimum_seconds: int, now: datetime | None = None) -> dict[str, Any]:
    """Fail closed: this Codex Cloud runtime has no authoritative lease source.

    The only current host observation is `cloud_environment.environment_status`.
    It reports environment phase/connectivity, but no session deadline,
    session-independent runner, or signed runtime attestation. The benchmark
    runner has no connector to a separate attestation service. Local JSON,
    environment variables, timestamps, and test signatures cannot substitute.
    """
    if isinstance(minimum_seconds, bool) or not isinstance(minimum_seconds, int) or minimum_seconds <= 0:
        raise ContinuityBlocked("invalid_required_runtime_window")
    raise ContinuityBlocked(
        "authoritative_runner_window_unavailable: Codex Cloud environment status exposes no session expiry, "
        "session-independent runner guarantee, or signed lease source; no runner-bound verifier is connected")


def reconcile_interrupted(checkpoint_path: str | Path, summary_path: str | Path) -> dict[str, Any] | None:
    """Convert a stale in-progress checkpoint to INCONCLUSIVE, never resume it."""
    checkpoint_path, summary_path = Path(checkpoint_path), Path(summary_path)
    if not checkpoint_path.exists():
        return None
    try:
        state = json.loads(checkpoint_path.read_text())
    except (OSError, json.JSONDecodeError):
        raise ContinuityBlocked("checkpoint_unreadable; refuse series start")
    if state.get("status") not in {"IN_PROGRESS", "PREPARED"}:
        return None
    state.update({"status": "INCONCLUSIVE", "interruption_detected": True,
                  "interruption_detected_utc": datetime.now(timezone.utc).isoformat(),
                  "resume_policy": "no stitching; any future attempt requires a new series ID"})
    receipt = atomic_json(checkpoint_path, state)
    summary = {"status": "INCONCLUSIVE", "series_id": state.get("series_id"),
               "reason": "prior_process_not_confirmed_continuous",
               "checkpoint_sha256": receipt["sha256"], "completed_window_reusable": False,
               "resume_policy": "new complete series ID only"}
    atomic_json(summary_path, summary)
    return summary
