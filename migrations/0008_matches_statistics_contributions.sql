CREATE TABLE match_statistics_contributions (
  match_id TEXT NOT NULL,
  revision TEXT NOT NULL,
  person_id TEXT NOT NULL,
  contribution_json TEXT NOT NULL CHECK (json_valid(contribution_json)),
  PRIMARY KEY (match_id, person_id),
  FOREIGN KEY (match_id, revision) REFERENCES match_canonical_revisions(match_id, revision)
);

CREATE INDEX match_statistics_contributions_by_person
  ON match_statistics_contributions (person_id, match_id);
