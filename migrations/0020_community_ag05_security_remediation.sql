-- AG-05 Final Security Remediation:
-- 1. Seed mandatory MAC-06 security guard rows so absence of mandatory rows is always a detectable violation.
-- 2. Add canonical D1 tables for DP-06/DP-07 processing restrictions and CR-02/FG-05 unfinished recovery obligations.
-- 3. Record backup timestamp, verified ledger digest, and independent authority key fingerprint on community_recovery_gate.

INSERT OR IGNORE INTO community_automation_controls (
  control_key, enabled, mode, revision, previous_enabled, previous_mode, updated_by_ref, updated_at
) VALUES
  ('security_access_revocation_guard', 1, 'enforced', 1, NULL, NULL, 'system:migration-0020', 0),
  ('security_audit_logging_guard', 1, 'enforced', 1, NULL, NULL, 'system:migration-0020', 0);

CREATE TABLE community_processing_restrictions (
  restriction_id TEXT PRIMARY KEY CHECK (length(restriction_id) > 0),
  subject_ref TEXT NOT NULL CHECK (length(subject_ref) > 0),
  scope TEXT NOT NULL CHECK (scope IN ('public_display', 'external_publication', 'analytics_export', 'all_non_essential')),
  status TEXT NOT NULL CHECK (status IN ('active', 'lifted')),
  reason TEXT NOT NULL CHECK (length(reason) > 0),
  recorded_by_ref TEXT NOT NULL CHECK (length(recorded_by_ref) > 0),
  recorded_at INTEGER NOT NULL CHECK (recorded_at >= 0)
) STRICT;

CREATE INDEX idx_community_processing_restrictions_subject
  ON community_processing_restrictions (subject_ref, status);

CREATE TABLE community_recovery_obligations (
  obligation_id TEXT PRIMARY KEY CHECK (length(obligation_id) > 0),
  subject_ref TEXT NOT NULL CHECK (length(subject_ref) > 0),
  target_system TEXT NOT NULL CHECK (target_system IN ('discord', 'telegram', 'steam_session', 'external_integration')),
  action TEXT NOT NULL CHECK (action IN ('revoke_access', 'delete_data', 'restrict_processing')),
  status TEXT NOT NULL CHECK (status IN ('pending', 'confirmed_completed')),
  reason TEXT NOT NULL CHECK (length(reason) > 0),
  recorded_by_ref TEXT NOT NULL CHECK (length(recorded_by_ref) > 0),
  recorded_at INTEGER NOT NULL CHECK (recorded_at >= 0),
  completed_at INTEGER
) STRICT;

CREATE INDEX idx_community_recovery_obligations_status
  ON community_recovery_obligations (status, recorded_at DESC);

ALTER TABLE community_recovery_gate ADD COLUMN backup_created_at INTEGER;
ALTER TABLE community_recovery_gate ADD COLUMN reconciled_ledger_sha256 TEXT;
ALTER TABLE community_recovery_gate ADD COLUMN authority_key_fingerprint TEXT;
