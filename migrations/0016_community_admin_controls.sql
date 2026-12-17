-- F11 Community Administration: Automation Control (MAC-01–20),
-- Site Administrator technical grants (AUTH-05), and append-only audit log (AUTH-07).

CREATE TABLE community_technical_grants (
  person_ref TEXT NOT NULL,
  grant_key TEXT NOT NULL CHECK (grant_key = 'site_administrator'),
  status TEXT NOT NULL CHECK (status = 'active'),
  granted_by_ref TEXT NOT NULL,
  granted_at INTEGER NOT NULL,
  note TEXT,
  idempotency_key TEXT,
  PRIMARY KEY (person_ref, grant_key)
) STRICT;

CREATE UNIQUE INDEX idx_community_technical_grants_idempotency
  ON community_technical_grants (granted_by_ref, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE TABLE community_automation_controls (
  control_key TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  mode TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  previous_enabled INTEGER CHECK (previous_enabled IS NULL OR previous_enabled IN (0, 1)),
  previous_mode TEXT,
  updated_by_ref TEXT NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE community_admin_audit (
  audit_id TEXT PRIMARY KEY,
  category TEXT NOT NULL CHECK (category IN ('automation_control', 'technical_grant')),
  target_key TEXT NOT NULL,
  action TEXT NOT NULL,
  actor_ref TEXT NOT NULL,
  previous_state TEXT,
  next_state TEXT NOT NULL,
  reason TEXT,
  recorded_at INTEGER NOT NULL
) STRICT;

CREATE INDEX idx_community_admin_audit_recorded
  ON community_admin_audit (recorded_at DESC);
