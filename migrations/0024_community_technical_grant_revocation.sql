-- AUTH-05: retain technical grant rows while recording explicit revocation.
PRAGMA foreign_keys = OFF;
BEGIN IMMEDIATE;

CREATE TABLE community_technical_grants_next (
  person_ref TEXT NOT NULL,
  grant_key TEXT NOT NULL CHECK (grant_key = 'site_administrator'),
  status TEXT NOT NULL CHECK (status IN ('active', 'revoked')),
  granted_by_ref TEXT NOT NULL,
  granted_at INTEGER NOT NULL,
  note TEXT,
  idempotency_key TEXT,
  revoked_by_ref TEXT,
  revoked_at TEXT,
  revocation_reason TEXT,
  PRIMARY KEY (person_ref, grant_key)
) STRICT;

INSERT INTO community_technical_grants_next (
  person_ref, grant_key, status, granted_by_ref, granted_at, note, idempotency_key
)
SELECT person_ref, grant_key, status, granted_by_ref, granted_at, note, idempotency_key
FROM community_technical_grants;

DROP INDEX idx_community_technical_grants_idempotency;
DROP TABLE community_technical_grants;
ALTER TABLE community_technical_grants_next RENAME TO community_technical_grants;
CREATE UNIQUE INDEX idx_community_technical_grants_idempotency
  ON community_technical_grants (granted_by_ref, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

COMMIT;
PRAGMA foreign_keys = ON;
