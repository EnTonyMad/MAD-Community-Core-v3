CREATE TABLE community_calendar_creations (
  actor_id TEXT NOT NULL CHECK (length(actor_id) > 0),
  command_id TEXT NOT NULL CHECK (length(command_id) BETWEEN 1 AND 120),
  digest TEXT NOT NULL CHECK (length(digest) = 64 AND digest NOT GLOB '*[^0-9a-f]*'),
  access_revision TEXT NOT NULL CHECK (length(access_revision) > 0),
  created_at TEXT NOT NULL,
  event_json TEXT NOT NULL,
  PRIMARY KEY (actor_id, command_id)
) STRICT;

CREATE INDEX community_calendar_creations_order
  ON community_calendar_creations (created_at, actor_id, command_id);
