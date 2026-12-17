CREATE TABLE community_media_items (
  media_id TEXT PRIMARY KEY CHECK (length(trim(media_id)) > 0 AND length(media_id) <= 80),
  command_key TEXT NOT NULL UNIQUE CHECK (length(trim(command_key)) > 0 AND length(command_key) <= 280),
  request_digest TEXT NOT NULL CHECK (length(request_digest) = 64),
  category TEXT NOT NULL CHECK (category IN ('photo', 'video', 'meme', 'highlight')),
  title TEXT NOT NULL CHECK (length(trim(title)) > 0 AND length(title) <= 160),
  description TEXT NOT NULL CHECK (length(trim(description)) > 0 AND length(description) <= 1000),
  source_kind TEXT NOT NULL CHECK (source_kind IN ('discord', 'telegram', 'member-submission')),
  source_url TEXT CHECK (source_url IS NULL OR (length(source_url) > 0 AND length(source_url) <= 500)),
  audience TEXT NOT NULL CHECK (audience IN ('internal', 'public')),
  moderation_status TEXT NOT NULL CHECK (moderation_status IN ('pending', 'approved', 'rejected', 'removed')),
  submitted_by TEXT NOT NULL CHECK (length(trim(submitted_by)) > 0 AND length(submitted_by) <= 160),
  submitted_at TEXT NOT NULL CHECK (length(submitted_at) > 0 AND length(submitted_at) <= 40),
  moderated_by TEXT CHECK (moderated_by IS NULL OR length(trim(moderated_by)) > 0),
  moderated_at TEXT CHECK (moderated_at IS NULL OR length(moderated_at) > 0),
  moderation_reason TEXT CHECK (moderation_reason IS NULL OR length(moderation_reason) <= 300),
  revision INTEGER NOT NULL CHECK (revision >= 1)
) STRICT;

CREATE INDEX community_media_items_by_status_time
  ON community_media_items (moderation_status, category, submitted_at DESC, media_id ASC);

CREATE TABLE community_media_audit (
  audit_id TEXT PRIMARY KEY CHECK (length(trim(audit_id)) > 0 AND length(audit_id) <= 80),
  media_id TEXT NOT NULL CHECK (length(trim(media_id)) > 0 AND length(media_id) <= 80),
  action TEXT NOT NULL CHECK (action IN ('submitted', 'approved', 'rejected', 'removed')),
  actor_ref TEXT NOT NULL CHECK (length(trim(actor_ref)) > 0 AND length(actor_ref) <= 160),
  access_revision TEXT NOT NULL CHECK (length(trim(access_revision)) > 0),
  recorded_at TEXT NOT NULL CHECK (length(recorded_at) > 0 AND length(recorded_at) <= 40),
  reason TEXT CHECK (reason IS NULL OR length(reason) <= 300),
  FOREIGN KEY (media_id) REFERENCES community_media_items (media_id)
) STRICT;

CREATE INDEX community_media_audit_by_media
  ON community_media_audit (media_id, recorded_at ASC);
