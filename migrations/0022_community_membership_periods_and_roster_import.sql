CREATE TABLE community_membership_periods (
  membership_period_id TEXT PRIMARY KEY CHECK (length(membership_period_id) > 0),
  person_ref TEXT NOT NULL CHECK (length(person_ref) > 0) REFERENCES community_roster_members(person_ref),
  start_status TEXT NOT NULL CHECK (start_status IN ('confirmed', 'unknown')),
  starts_at TEXT,
  start_precision TEXT CHECK (start_precision IS NULL OR start_precision IN ('instant', 'day', 'approximate')),
  start_evidence_ref TEXT NOT NULL CHECK (length(start_evidence_ref) > 0),
  end_status TEXT NOT NULL CHECK (end_status IN ('open', 'closed', 'unknown')),
  ends_at TEXT,
  end_precision TEXT CHECK (end_precision IS NULL OR end_precision IN ('instant', 'day', 'approximate')),
  end_evidence_ref TEXT NOT NULL CHECK (length(end_evidence_ref) > 0),
  source_ref TEXT NOT NULL CHECK (length(source_ref) > 0),
  evidence_ref TEXT NOT NULL CHECK (length(evidence_ref) > 0),
  confirmed_by TEXT NOT NULL CHECK (length(confirmed_by) > 0),
  confirmed_at TEXT NOT NULL,
  payload_digest TEXT NOT NULL CHECK (length(payload_digest) = 64),
  CHECK ((start_status = 'confirmed' AND starts_at IS NOT NULL AND start_precision IS NOT NULL)
    OR (start_status = 'unknown' AND starts_at IS NULL AND start_precision IS NULL)),
  CHECK ((end_status = 'closed' AND ends_at IS NOT NULL AND end_precision IS NOT NULL)
    OR (end_status IN ('open', 'unknown') AND ends_at IS NULL AND end_precision IS NULL))
) STRICT;

CREATE INDEX community_membership_periods_by_person
  ON community_membership_periods (person_ref, membership_period_id);

CREATE UNIQUE INDEX community_membership_periods_one_open
  ON community_membership_periods (person_ref)
  WHERE end_status = 'open';

CREATE TRIGGER community_membership_periods_no_update
BEFORE UPDATE ON community_membership_periods
BEGIN
  SELECT RAISE(ABORT, 'membership periods are append-only');
END;

CREATE TRIGGER community_membership_periods_no_delete
BEFORE DELETE ON community_membership_periods
BEGIN
  SELECT RAISE(ABORT, 'membership periods are append-only');
END;

CREATE TRIGGER community_membership_periods_payload_conflict
BEFORE INSERT ON community_membership_periods
WHEN EXISTS (
  SELECT 1 FROM community_membership_periods p
   WHERE p.membership_period_id = NEW.membership_period_id
     AND (p.person_ref IS NOT NEW.person_ref OR p.start_status IS NOT NEW.start_status
       OR p.starts_at IS NOT NEW.starts_at OR p.start_precision IS NOT NEW.start_precision
       OR p.start_evidence_ref IS NOT NEW.start_evidence_ref OR p.end_status IS NOT NEW.end_status
       OR p.ends_at IS NOT NEW.ends_at OR p.end_precision IS NOT NEW.end_precision
       OR p.end_evidence_ref IS NOT NEW.end_evidence_ref OR p.source_ref IS NOT NEW.source_ref
       OR p.evidence_ref IS NOT NEW.evidence_ref OR p.confirmed_by IS NOT NEW.confirmed_by
       OR p.confirmed_at IS NOT NEW.confirmed_at OR p.payload_digest IS NOT NEW.payload_digest)
)
BEGIN
  SELECT RAISE(ABORT, 'roster import payload conflict: membership period changed');
END;

CREATE TABLE community_roster_import_suppressions (
  suppression_ref TEXT PRIMARY KEY CHECK (length(suppression_ref) > 0),
  digest_kind TEXT NOT NULL CHECK (digest_kind IN ('legacy-source-id', 'steam-id64')),
  subject_digest TEXT NOT NULL CHECK (length(subject_digest) = 64),
  source_ref TEXT NOT NULL CHECK (length(source_ref) > 0),
  evidence_ref TEXT NOT NULL CHECK (length(evidence_ref) > 0),
  recorded_by TEXT NOT NULL CHECK (length(recorded_by) > 0),
  recorded_at TEXT NOT NULL,
  UNIQUE (digest_kind, subject_digest)
) STRICT;

CREATE TRIGGER community_roster_import_suppressions_no_update
BEFORE UPDATE ON community_roster_import_suppressions
BEGIN
  SELECT RAISE(ABORT, 'roster suppressions are append-only');
END;

CREATE TRIGGER community_roster_import_suppressions_no_delete
BEFORE DELETE ON community_roster_import_suppressions
BEGIN
  SELECT RAISE(ABORT, 'roster suppressions are append-only');
END;

CREATE TRIGGER community_roster_import_suppressions_payload_conflict
BEFORE INSERT ON community_roster_import_suppressions
WHEN EXISTS (
  SELECT 1 FROM community_roster_import_suppressions s
   WHERE s.suppression_ref = NEW.suppression_ref
     AND (s.digest_kind IS NOT NEW.digest_kind OR s.subject_digest IS NOT NEW.subject_digest
       OR s.source_ref IS NOT NEW.source_ref OR s.evidence_ref IS NOT NEW.evidence_ref
       OR s.recorded_by IS NOT NEW.recorded_by OR s.recorded_at IS NOT NEW.recorded_at)
)
BEGIN
  SELECT RAISE(ABORT, 'roster import payload conflict: suppression changed');
END;

CREATE TABLE community_roster_import_receipts (
  receipt_ref TEXT PRIMARY KEY CHECK (length(receipt_ref) > 0),
  source_ref TEXT NOT NULL CHECK (length(source_ref) > 0),
  source_record_ref TEXT NOT NULL CHECK (length(source_record_ref) > 0),
  person_ref TEXT NOT NULL CHECK (length(person_ref) > 0) REFERENCES community_roster_members(person_ref),
  mapping_evidence_ref TEXT NOT NULL CHECK (length(mapping_evidence_ref) > 0),
  identity_evidence_ref TEXT NOT NULL CHECK (length(identity_evidence_ref) > 0),
  membership_evidence_ref TEXT NOT NULL CHECK (length(membership_evidence_ref) > 0),
  role_evidence_ref TEXT NOT NULL CHECK (length(role_evidence_ref) > 0),
  nickname_evidence_ref TEXT NOT NULL CHECK (length(nickname_evidence_ref) > 0),
  payload_digest TEXT NOT NULL CHECK (length(payload_digest) = 64),
  recorded_at TEXT NOT NULL,
  UNIQUE (source_ref, source_record_ref)
) STRICT;

CREATE TRIGGER community_roster_import_receipts_payload_conflict
BEFORE INSERT ON community_roster_import_receipts
WHEN EXISTS (
  SELECT 1 FROM community_roster_import_receipts r
   WHERE r.receipt_ref = NEW.receipt_ref
     AND (r.source_ref IS NOT NEW.source_ref OR r.source_record_ref IS NOT NEW.source_record_ref
       OR r.person_ref IS NOT NEW.person_ref OR r.mapping_evidence_ref IS NOT NEW.mapping_evidence_ref
       OR r.identity_evidence_ref IS NOT NEW.identity_evidence_ref OR r.membership_evidence_ref IS NOT NEW.membership_evidence_ref
       OR r.role_evidence_ref IS NOT NEW.role_evidence_ref OR r.nickname_evidence_ref IS NOT NEW.nickname_evidence_ref
       OR r.payload_digest IS NOT NEW.payload_digest OR r.recorded_at IS NOT NEW.recorded_at)
)
BEGIN
  SELECT RAISE(ABORT, 'roster import payload conflict: receipt changed');
END;

CREATE TRIGGER community_roster_import_receipts_no_update
BEFORE UPDATE ON community_roster_import_receipts
BEGIN
  SELECT RAISE(ABORT, 'roster import receipts are append-only');
END;

CREATE TRIGGER community_roster_import_receipts_no_delete
BEFORE DELETE ON community_roster_import_receipts
BEGIN
  SELECT RAISE(ABORT, 'roster import receipts are append-only');
END;

CREATE TRIGGER community_roster_members_import_payload_conflict
BEFORE INSERT ON community_roster_members
WHEN EXISTS (
  SELECT 1 FROM community_roster_members m
   WHERE m.person_ref = NEW.person_ref
     AND (m.revision IS NOT NEW.revision OR m.identity_status IS NOT NEW.identity_status
       OR m.membership_status IS NOT NEW.membership_status OR m.role_status IS NOT NEW.role_status
       OR m.role_value IS NOT NEW.role_value)
)
BEGIN
  SELECT RAISE(ABORT, 'roster import payload conflict: current membership changed');
END;

CREATE TRIGGER community_external_account_links_import_overlap
BEFORE INSERT ON community_external_account_links
WHEN NEW.status = 'confirmed' AND EXISTS (
  SELECT 1 FROM community_external_account_links a
   WHERE a.provider = NEW.provider AND a.subject = NEW.subject AND a.status = 'confirmed'
     AND a.person_ref <> NEW.person_ref
     AND (NEW.valid_until IS NULL OR a.valid_from IS NULL OR a.valid_from < NEW.valid_until)
     AND (a.valid_until IS NULL OR NEW.valid_from IS NULL OR NEW.valid_from < a.valid_until)
)
BEGIN
  SELECT RAISE(ABORT, 'roster import payload conflict: external identity overlaps another person');
END;
