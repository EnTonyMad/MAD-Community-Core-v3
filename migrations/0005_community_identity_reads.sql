CREATE TABLE community_external_account_links (
  account_link_id TEXT PRIMARY KEY CHECK (length(account_link_id) > 0),
  provider TEXT NOT NULL CHECK (length(provider) > 0),
  subject TEXT NOT NULL CHECK (length(subject) > 0),
  person_ref TEXT NOT NULL CHECK (length(person_ref) > 0),
  status TEXT NOT NULL CHECK (status IN ('confirmed', 'pending', 'disputed')),
  evidence_ref TEXT,
  confirmed_by TEXT,
  valid_from TEXT,
  valid_until TEXT,
  CHECK (status <> 'confirmed' OR (length(evidence_ref) > 0 AND length(confirmed_by) > 0))
) STRICT;

CREATE INDEX community_external_account_links_by_subject
  ON community_external_account_links (provider, subject);
CREATE INDEX community_external_account_links_by_person
  ON community_external_account_links (person_ref, provider, subject);

CREATE TABLE community_roster_members (
  person_ref TEXT PRIMARY KEY CHECK (length(person_ref) > 0),
  revision TEXT NOT NULL CHECK (length(revision) > 0),
  identity_status TEXT NOT NULL CHECK (identity_status IN ('confirmed', 'unknown', 'conflicted')),
  membership_status TEXT NOT NULL CHECK (membership_status IN ('active', 'former', 'unknown')),
  role_status TEXT NOT NULL CHECK (role_status IN ('confirmed', 'unknown')),
  role_value TEXT,
  CHECK (
    (role_status = 'confirmed' AND role_value IN (
      'MAD DAD', 'President', 'Vice-President', 'Main Warden', 'Warden', 'Game Warden',
      'Ancient', 'Legend', 'Member', 'MAD Junior', 'Candidate', 'MAD VISA', 'Guest'
    ))
    OR (role_status = 'unknown' AND role_value IS NULL)
  )
) STRICT;

CREATE INDEX community_roster_members_by_status
  ON community_roster_members (membership_status, identity_status, person_ref);
