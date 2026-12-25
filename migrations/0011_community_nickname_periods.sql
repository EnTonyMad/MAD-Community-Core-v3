CREATE TABLE community_nickname_periods (
  nickname_period_id TEXT PRIMARY KEY CHECK (length(nickname_period_id) > 0),
  person_ref TEXT NOT NULL CHECK (length(person_ref) > 0),
  nickname TEXT NOT NULL CHECK (length(trim(nickname)) > 0 AND length(nickname) <= 80),
  status TEXT NOT NULL CHECK (status IN ('confirmed', 'disputed')),
  source_kind TEXT NOT NULL CHECK (source_kind IN ('roster-entry', 'human-confirmed-change', 'external-observation')),
  start_status TEXT NOT NULL CHECK (start_status IN ('confirmed', 'unknown')),
  effective_from TEXT,
  effective_from_evidence_ref TEXT,
  end_status TEXT NOT NULL CHECK (end_status IN ('open', 'closed', 'unknown')),
  effective_until TEXT,
  end_evidence_ref TEXT,
  evidence_ref TEXT,
  identity_link_evidence_ref TEXT,
  confirmed_by TEXT,
  confirmed_at TEXT,
  FOREIGN KEY (person_ref) REFERENCES community_roster_members (person_ref),
  CHECK ((start_status = 'confirmed' AND length(effective_from_evidence_ref) > 0)
    OR (start_status = 'unknown' AND effective_from IS NULL)),
  CHECK ((end_status = 'open' AND effective_until IS NULL)
    OR (end_status = 'closed' AND effective_until IS NOT NULL)
    OR (end_status = 'unknown' AND effective_until IS NULL)),
  CHECK (status <> 'confirmed' OR (length(evidence_ref) > 0 AND length(identity_link_evidence_ref) > 0
    AND length(confirmed_by) > 0 AND length(confirmed_at) > 0)),
  CHECK (status <> 'confirmed' OR source_kind <> 'external-observation')
) STRICT;

CREATE INDEX community_nickname_periods_by_person_time
  ON community_nickname_periods (person_ref, effective_from, nickname_period_id);

-- Prevent concurrent writes from creating two confirmed open rows. Existing disputed/overlapping
-- history remains representable and is returned as unknown by the resolver.
CREATE UNIQUE INDEX community_nickname_periods_one_confirmed_open
  ON community_nickname_periods (person_ref)
  WHERE status = 'confirmed' AND end_status = 'open';
