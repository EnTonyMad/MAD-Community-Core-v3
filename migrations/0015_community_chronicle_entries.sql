-- F07 MAD Chronicle persistent D1 storage (IF-08, DATA_MODEL.md MAD-01.2.2 §4).
-- Starts empty by default: no synthetic or fabricated chronicle entries are seeded.

CREATE TABLE community_chronicle_entries (
  entry_id TEXT PRIMARY KEY,
  event_date TEXT NOT NULL,
  date_precision TEXT NOT NULL CHECK (date_precision IN ('day', 'month', 'year')),
  title_ru TEXT NOT NULL,
  title_uk TEXT NOT NULL,
  title_en TEXT NOT NULL,
  summary_ru TEXT NOT NULL,
  summary_uk TEXT NOT NULL,
  summary_en TEXT NOT NULL,
  source_note TEXT,
  status TEXT NOT NULL CHECK (status IN ('published', 'archived')),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  idempotency_key TEXT,
  created_by_ref TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_by_ref TEXT NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE UNIQUE INDEX idx_community_chronicle_idempotency
  ON community_chronicle_entries (created_by_ref, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX idx_community_chronicle_status_date
  ON community_chronicle_entries (status, event_date DESC, created_at DESC);

CREATE TABLE community_chronicle_audit (
  audit_id TEXT PRIMARY KEY,
  entry_id TEXT NOT NULL REFERENCES community_chronicle_entries (entry_id),
  action TEXT NOT NULL CHECK (action IN ('create', 'update', 'archive', 'restore')),
  actor_ref TEXT NOT NULL,
  previous_revision INTEGER,
  next_revision INTEGER NOT NULL CHECK (next_revision >= 1),
  reason TEXT,
  recorded_at INTEGER NOT NULL
) STRICT;

CREATE INDEX idx_community_chronicle_audit_entry
  ON community_chronicle_audit (entry_id, recorded_at DESC);
