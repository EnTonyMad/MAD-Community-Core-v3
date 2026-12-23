-- MAD-02.1.3 isolated synthetic schema. Apply only to newly created benchmark DBs.
-- Never apply to an existing account/database or Dev/Production resource.
CREATE TABLE mad213_records (
  series_id TEXT NOT NULL,
  record_id TEXT NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY (series_id, record_id)
);
CREATE TABLE mad213_record_counts (
  series_id TEXT PRIMARY KEY,
  record_count INTEGER NOT NULL
);
CREATE TABLE mad213_series_locks (
  series_id TEXT PRIMARY KEY,
  manifest_sha256 TEXT NOT NULL,
  repetition INTEGER NOT NULL,
  claimed_at_utc TEXT NOT NULL
);
CREATE TABLE mad213_conflicts (
  series_id TEXT NOT NULL,
  conflict_id TEXT NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY (series_id, conflict_id)
);
CREATE TABLE mad213_authority (
  series_id TEXT NOT NULL,
  role TEXT NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY (series_id, role)
);
