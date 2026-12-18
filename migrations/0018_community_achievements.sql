-- F06 MAD Achievements & Verified Community Records (PRODUCT.md IF-02).
-- Starts empty by default: no synthetic awards or unapproved automatic award algorithms.

CREATE TABLE community_achievements (
  achievement_id TEXT PRIMARY KEY,
  category TEXT NOT NULL CHECK (category IN ('record', 'milestone', 'community_award')),
  title_ru TEXT NOT NULL,
  title_uk TEXT NOT NULL,
  title_en TEXT NOT NULL,
  description_ru TEXT NOT NULL,
  description_uk TEXT NOT NULL,
  description_en TEXT NOT NULL,
  holder_person_ref TEXT,
  metric_value TEXT,
  evidence_note TEXT NOT NULL,
  achieved_date TEXT,
  date_precision TEXT NOT NULL CHECK (date_precision IN ('day', 'month', 'year', 'unknown')),
  status TEXT NOT NULL CHECK (status IN ('verified', 'archived')),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  idempotency_key TEXT,
  recorded_by_ref TEXT NOT NULL,
  recorded_at INTEGER NOT NULL,
  updated_by_ref TEXT NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE UNIQUE INDEX idx_community_achievements_idempotency
  ON community_achievements (recorded_by_ref, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX idx_community_achievements_status_date
  ON community_achievements (status, achieved_date DESC, recorded_at DESC);

CREATE TABLE community_achievements_audit (
  audit_id TEXT PRIMARY KEY,
  achievement_id TEXT NOT NULL REFERENCES community_achievements (achievement_id),
  action TEXT NOT NULL CHECK (action IN ('create', 'update', 'archive', 'restore')),
  actor_ref TEXT NOT NULL,
  previous_revision INTEGER,
  next_revision INTEGER NOT NULL CHECK (next_revision >= 1),
  reason TEXT,
  recorded_at INTEGER NOT NULL
) STRICT;

CREATE INDEX idx_community_achievements_audit_target
  ON community_achievements_audit (achievement_id, recorded_at DESC);
