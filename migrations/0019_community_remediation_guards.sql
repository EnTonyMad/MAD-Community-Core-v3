-- AG-04 Review Remediation:
-- 1. FG-05 / DP-07 recovery gate keeping internal access closed after restore until reconciliation is confirmed.
-- 2. Request payload digest column on community_lobby_invitations to enforce strict Idempotency-Key conflict detection.

CREATE TABLE community_recovery_gate (
  gate_id TEXT PRIMARY KEY CHECK (gate_id = 'primary'),
  state TEXT NOT NULL CHECK (state IN ('open', 'locked_pending_reconciliation')),
  restored_from_sha256 TEXT,
  reconciled_by_ref TEXT,
  reconciled_at INTEGER,
  updated_at INTEGER NOT NULL
) STRICT;

INSERT INTO community_recovery_gate (gate_id, state, restored_from_sha256, reconciled_by_ref, reconciled_at, updated_at)
VALUES ('primary', 'open', NULL, NULL, NULL, 0);

ALTER TABLE community_lobby_invitations ADD COLUMN request_digest TEXT;
