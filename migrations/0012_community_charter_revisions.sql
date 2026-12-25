CREATE TABLE community_charter_revisions (
  revision_id TEXT PRIMARY KEY CHECK (length(trim(revision_id)) > 0 AND length(revision_id) <= 80),
  version_label TEXT NOT NULL CHECK (length(trim(version_label)) > 0 AND length(version_label) <= 60),
  revision_order INTEGER NOT NULL UNIQUE CHECK (revision_order >= 1),
  effective_at TEXT NOT NULL CHECK (length(effective_at) > 0 AND length(effective_at) <= 40),
  published_at TEXT NOT NULL CHECK (length(published_at) > 0 AND length(published_at) <= 40),
  source_ref TEXT NOT NULL CHECK (length(trim(source_ref)) > 0 AND length(source_ref) <= 200),
  title_json TEXT NOT NULL CHECK (length(title_json) > 0),
  summary_json TEXT NOT NULL CHECK (length(summary_json) > 0),
  sections_json TEXT NOT NULL CHECK (length(sections_json) > 0),
  content_digest TEXT NOT NULL CHECK (length(content_digest) = 64),
  is_current INTEGER NOT NULL CHECK (is_current IN (0, 1))
) STRICT;

CREATE UNIQUE INDEX community_charter_revisions_one_current
  ON community_charter_revisions (is_current)
  WHERE is_current = 1;
