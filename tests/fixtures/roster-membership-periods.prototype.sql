-- TEST FIXTURE PROTOTYPE ONLY. Never applied by migrations or the rehearsal.
-- Requires owner approval of precision, interval semantics, provenance, retention and conflict policy.
CREATE TABLE proposed_membership_periods (
  period_ref TEXT PRIMARY KEY CHECK (length(period_ref) > 0),
  person_ref TEXT NOT NULL CHECK (length(person_ref) > 0),
  start_state TEXT NOT NULL CHECK (start_state IN ('known', 'unknown')),
  start_value TEXT,
  start_precision TEXT NOT NULL CHECK (start_precision IN ('instant', 'day', 'month', 'unknown')),
  start_evidence_ref TEXT,
  end_state TEXT NOT NULL CHECK (end_state IN ('known', 'unknown', 'open')),
  end_value TEXT,
  end_precision TEXT NOT NULL CHECK (end_precision IN ('instant', 'day', 'month', 'unknown')),
  end_evidence_ref TEXT,
  provenance_ref TEXT NOT NULL,
  CHECK ((start_state = 'known' AND start_value IS NOT NULL AND start_precision <> 'unknown' AND length(start_evidence_ref) > 0)
      OR (start_state = 'unknown' AND start_value IS NULL)),
  CHECK ((end_state = 'known' AND end_value IS NOT NULL AND end_precision <> 'unknown' AND length(end_evidence_ref) > 0)
      OR (end_state = 'unknown' AND end_value IS NULL)
      OR (end_state = 'open' AND end_value IS NULL))
) STRICT;
