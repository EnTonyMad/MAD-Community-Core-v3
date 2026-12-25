CREATE TABLE match_import_receipts (
  receipt_key TEXT PRIMARY KEY,
  source_key TEXT NOT NULL,
  receipt_id TEXT NOT NULL UNIQUE,
  source_id TEXT NOT NULL,
  source_record_id TEXT NOT NULL,
  source_record_version TEXT,
  reliable_version INTEGER NOT NULL CHECK (reliable_version IN (0, 1)),
  payload_digest TEXT NOT NULL,
  processing_key TEXT NOT NULL,
  disposition TEXT NOT NULL CHECK (disposition IN ('accepted', 'incomplete', 'quarantined', 'rejected', 'receipt-conflict')),
  result_json TEXT NOT NULL,
  source_position INTEGER CHECK (source_position IS NULL OR source_position > 0)
);

CREATE INDEX match_import_receipts_by_source ON match_import_receipts(source_key, receipt_key);

CREATE TABLE match_source_positions (
  source_id TEXT NOT NULL,
  sequence INTEGER NOT NULL CHECK (sequence > 0),
  receipt_key TEXT NOT NULL,
  disposition TEXT NOT NULL CHECK (disposition IN ('accepted', 'incomplete', 'quarantined', 'rejected', 'receipt-conflict', 'replay')),
  result_json TEXT NOT NULL,
  PRIMARY KEY (source_id, sequence)
);

CREATE INDEX match_source_positions_by_receipt ON match_source_positions(receipt_key, source_id, sequence);

CREATE TABLE match_source_associations (
  source_id TEXT NOT NULL,
  source_record_id TEXT NOT NULL,
  match_id TEXT NOT NULL,
  source_record_version TEXT,
  payload_digest TEXT NOT NULL,
  PRIMARY KEY (source_id, source_record_id)
);

CREATE INDEX match_source_associations_by_match ON match_source_associations(match_id, source_id, source_record_id);

CREATE TABLE match_canonical_revisions (
  match_id TEXT NOT NULL,
  revision TEXT NOT NULL,
  expected_revision TEXT,
  record_json TEXT NOT NULL,
  evidence_ref TEXT NOT NULL,
  PRIMARY KEY (match_id, revision)
);

CREATE TABLE match_canonical_records (
  match_id TEXT PRIMARY KEY,
  revision TEXT NOT NULL,
  date_sort_key INTEGER,
  record_json TEXT NOT NULL
);

CREATE INDEX match_canonical_records_recent ON match_canonical_records(date_sort_key DESC, match_id ASC);

CREATE TABLE match_participations (
  match_id TEXT NOT NULL,
  person_id TEXT NOT NULL,
  PRIMARY KEY (match_id, person_id)
);

CREATE INDEX match_participations_by_person ON match_participations(person_id, match_id);

CREATE TABLE match_outbox (
  task_key TEXT PRIMARY KEY,
  match_id TEXT NOT NULL,
  revision TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'delivered', 'superseded'))
);

CREATE INDEX match_outbox_pending ON match_outbox(state, task_key) WHERE state = 'pending';

CREATE TABLE match_read_state (
  view_id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL CHECK (revision >= 0)
);

INSERT INTO match_read_state(view_id, revision) VALUES ('canonical-match-list-v1', 0);

CREATE TRIGGER match_read_state_insert AFTER INSERT ON match_canonical_records
BEGIN
  UPDATE match_read_state SET revision = revision + 1 WHERE view_id = 'canonical-match-list-v1';
END;

CREATE TRIGGER match_read_state_update AFTER UPDATE ON match_canonical_records
WHEN OLD.revision IS NOT NEW.revision OR OLD.date_sort_key IS NOT NEW.date_sort_key OR OLD.record_json IS NOT NEW.record_json
BEGIN
  UPDATE match_read_state SET revision = revision + 1 WHERE view_id = 'canonical-match-list-v1';
END;

CREATE TRIGGER match_read_state_delete AFTER DELETE ON match_canonical_records
BEGIN
  UPDATE match_read_state SET revision = revision + 1 WHERE view_id = 'canonical-match-list-v1';
END;

CREATE TABLE match_read_cursors (
  cursor_id TEXT PRIMARY KEY,
  view_id TEXT NOT NULL,
  view_revision INTEGER NOT NULL,
  last_date_sort_key INTEGER,
  last_match_id TEXT NOT NULL
);

CREATE INDEX match_read_cursors_by_view ON match_read_cursors(view_id, view_revision);

CREATE TABLE match_opaque_references (
  reference TEXT PRIMARY KEY,
  reference_kind TEXT NOT NULL CHECK (reference_kind IN ('match', 'profile')),
  entity_id TEXT NOT NULL,
  UNIQUE (reference_kind, entity_id)
);

CREATE INDEX match_opaque_references_by_entity ON match_opaque_references(reference_kind, entity_id);
