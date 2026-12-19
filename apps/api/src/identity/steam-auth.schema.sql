-- C-owned additive DDL for local D1 verification and A/B integration.
-- Migration numbering is intentionally not assigned here; reserve an immutable owner migration before adoption.

CREATE TABLE IF NOT EXISTS steam_sign_in_states (
  state_digest TEXT PRIMARY KEY
    CHECK (length(state_digest) = 64 AND state_digest NOT GLOB '*[^0-9a-f]*'),
  callback_uri TEXT NOT NULL CHECK (callback_uri LIKE 'https://%'),
  expires_at INTEGER NOT NULL CHECK (expires_at > 0),
  created_at INTEGER NOT NULL CHECK (created_at > 0)
) STRICT;

CREATE INDEX IF NOT EXISTS steam_sign_in_states_expiry
  ON steam_sign_in_states (expires_at);

CREATE TABLE IF NOT EXISTS access_sessions (
  session_id TEXT PRIMARY KEY,
  token_digest TEXT NOT NULL UNIQUE
    CHECK (length(token_digest) = 64 AND token_digest NOT GLOB '*[^0-9a-f]*'),
  person_ref TEXT NOT NULL CHECK (length(person_ref) > 0),
  provider TEXT NOT NULL CHECK (provider = 'steam'),
  provider_subject TEXT NOT NULL
    CHECK (
      length(provider_subject) BETWEEN 1 AND 20
      AND provider_subject NOT GLOB '*[^0-9]*'
      AND provider_subject <> '0'
      AND (length(provider_subject) < 20 OR provider_subject <= '18446744073709551615')
    ),
  authentication_method TEXT NOT NULL CHECK (authentication_method = 'steam-openid-2.0'),
  identity_revision TEXT NOT NULL CHECK (length(identity_revision) > 0),
  community_revision TEXT NOT NULL CHECK (length(community_revision) > 0),
  access_revision TEXT NOT NULL CHECK (length(access_revision) > 0),
  created_at INTEGER NOT NULL CHECK (created_at > 0),
  expires_at INTEGER NOT NULL CHECK (expires_at > created_at),
  revoked_at INTEGER CHECK (revoked_at IS NULL OR revoked_at >= created_at)
) STRICT;

CREATE INDEX IF NOT EXISTS access_sessions_person_active
  ON access_sessions (person_ref, expires_at)
  WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS access_sessions_expiry
  ON access_sessions (expires_at);
