-- F20 MAD Lobby in-app lineup invitations extending canonical community_lobby_play_intents.
-- Starts empty; never duplicates play intents stored in community_lobby_play_intents.

CREATE TABLE community_lobby_invitations (
  invitation_id TEXT PRIMARY KEY,
  sender_person_ref TEXT NOT NULL,
  recipient_person_ref TEXT NOT NULL,
  note TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'declined', 'cancelled')),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  idempotency_key TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  responded_at INTEGER,
  CHECK (sender_person_ref <> recipient_person_ref),
  CHECK (expires_at > created_at)
) STRICT;

CREATE UNIQUE INDEX idx_community_lobby_invitations_idempotency
  ON community_lobby_invitations (sender_person_ref, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX idx_community_lobby_invitations_recipient
  ON community_lobby_invitations (recipient_person_ref, status, expires_at DESC);

CREATE INDEX idx_community_lobby_invitations_sender
  ON community_lobby_invitations (sender_person_ref, status, expires_at DESC);
