-- Community-owned, private play intent. The app derives expired state; no scheduled cleanup is required.
CREATE TABLE community_lobby_play_intents (
  person_ref TEXT PRIMARY KEY CHECK (length(person_ref) > 0),
  created_at INTEGER NOT NULL CHECK (created_at >= 0),
  expires_at INTEGER NOT NULL CHECK (expires_at = created_at + 7200000),
  withdrawn_at INTEGER CHECK (withdrawn_at IS NULL OR withdrawn_at >= created_at)
) STRICT;
