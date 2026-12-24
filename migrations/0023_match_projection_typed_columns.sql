-- 0023: Additive typed SQL projections for match_statistics_contributions and match_canonical_records.
-- Canonical source of truth remains match_canonical_revisions + match_import_receipts.
-- Tables 0002 and 0008 are non-STRICT SQLite tables, so explicit typeof() and range CHECK constraints
-- are used without rebuilding existing tables. NULL always represents unknown/absent data, never 0.

ALTER TABLE match_statistics_contributions
  ADD COLUMN kills INTEGER CHECK (kills IS NULL OR (typeof(kills) = 'integer' AND kills >= 0));
ALTER TABLE match_statistics_contributions
  ADD COLUMN deaths INTEGER CHECK (deaths IS NULL OR (typeof(deaths) = 'integer' AND deaths >= 0));
ALTER TABLE match_statistics_contributions
  ADD COLUMN assists INTEGER CHECK (assists IS NULL OR (typeof(assists) = 'integer' AND assists >= 0));
ALTER TABLE match_statistics_contributions
  ADD COLUMN result TEXT CHECK (result IS NULL OR result IN ('win', 'draw', 'loss', 'unknown'));
ALTER TABLE match_statistics_contributions
  ADD COLUMN team_number INTEGER CHECK (team_number IS NULL OR (typeof(team_number) = 'integer' AND team_number IN (1, 2)));
ALTER TABLE match_statistics_contributions
  ADD COLUMN damage INTEGER CHECK (damage IS NULL OR (typeof(damage) = 'integer' AND damage >= 0));
ALTER TABLE match_statistics_contributions
  ADD COLUMN rounds_played INTEGER CHECK (rounds_played IS NULL OR (typeof(rounds_played) = 'integer' AND rounds_played >= 0));
ALTER TABLE match_statistics_contributions
  ADD COLUMN adr REAL CHECK (adr IS NULL OR (typeof(adr) IN ('integer', 'real') AND adr >= 0));
ALTER TABLE match_statistics_contributions
  ADD COLUMN headshot_kills INTEGER CHECK (headshot_kills IS NULL OR (typeof(headshot_kills) = 'integer' AND headshot_kills >= 0));
ALTER TABLE match_statistics_contributions
  ADD COLUMN hs_percent REAL CHECK (hs_percent IS NULL OR (typeof(hs_percent) IN ('integer', 'real') AND hs_percent >= 0 AND hs_percent <= 100));
ALTER TABLE match_statistics_contributions
  ADD COLUMN kast_percent REAL CHECK (kast_percent IS NULL OR (typeof(kast_percent) IN ('integer', 'real') AND kast_percent >= 0 AND kast_percent <= 100));
ALTER TABLE match_statistics_contributions
  ADD COLUMN kast_numerator INTEGER CHECK (kast_numerator IS NULL OR (typeof(kast_numerator) = 'integer' AND kast_numerator >= 0));
ALTER TABLE match_statistics_contributions
  ADD COLUMN kast_denominator INTEGER CHECK (kast_denominator IS NULL OR (typeof(kast_denominator) = 'integer' AND kast_denominator >= 0));
ALTER TABLE match_statistics_contributions
  ADD COLUMN rating REAL CHECK (rating IS NULL OR (typeof(rating) IN ('integer', 'real') AND rating >= 0));
ALTER TABLE match_statistics_contributions
  ADD COLUMN rating_version TEXT;
ALTER TABLE match_statistics_contributions
  ADD COLUMN shots_fired INTEGER CHECK (shots_fired IS NULL OR (typeof(shots_fired) = 'integer' AND shots_fired >= 0));
ALTER TABLE match_statistics_contributions
  ADD COLUMN shots_hit INTEGER CHECK (shots_hit IS NULL OR (typeof(shots_hit) = 'integer' AND shots_hit >= 0));
ALTER TABLE match_statistics_contributions
  ADD COLUMN s_acc_percent REAL CHECK (s_acc_percent IS NULL OR (typeof(s_acc_percent) IN ('integer', 'real') AND s_acc_percent >= 0 AND s_acc_percent <= 100));
ALTER TABLE match_statistics_contributions
  ADD COLUMN historical_eligible INTEGER NOT NULL DEFAULT 0 CHECK (typeof(historical_eligible) = 'integer' AND historical_eligible IN (0, 1));
ALTER TABLE match_statistics_contributions
  ADD COLUMN strict_eligible INTEGER NOT NULL DEFAULT 0 CHECK (typeof(strict_eligible) = 'integer' AND strict_eligible IN (0, 1));
ALTER TABLE match_statistics_contributions
  ADD COLUMN date_sort_key INTEGER CHECK (date_sort_key IS NULL OR typeof(date_sort_key) = 'integer');
ALTER TABLE match_statistics_contributions
  ADD COLUMN stats_source TEXT;
ALTER TABLE match_statistics_contributions
  ADD COLUMN calc_method TEXT;
ALTER TABLE match_statistics_contributions
  ADD COLUMN source_evidence_ref TEXT;
ALTER TABLE match_statistics_contributions
  ADD COLUMN metrics_coverage TEXT NOT NULL DEFAULT 'unknown' CHECK (metrics_coverage IN ('complete', 'partial', 'unknown'));

ALTER TABLE match_canonical_records
  ADD COLUMN completeness TEXT NOT NULL DEFAULT 'incomplete' CHECK (completeness IN ('complete', 'incomplete'));
ALTER TABLE match_canonical_records
  ADD COLUMN statistical_scope TEXT NOT NULL DEFAULT 'unknown' CHECK (statistical_scope IN ('eligible', 'excluded', 'unknown'));
ALTER TABLE match_canonical_records
  ADD COLUMN historical_eligibility TEXT NOT NULL DEFAULT 'unknown' CHECK (historical_eligibility IN ('eligible', 'excluded', 'unknown'));
ALTER TABLE match_canonical_records
  ADD COLUMN outcome TEXT NOT NULL DEFAULT 'unknown' CHECK (outcome IN ('win', 'draw', 'loss', 'unknown'));
ALTER TABLE match_canonical_records
  ADD COLUMN opposing_results INTEGER NOT NULL DEFAULT 0 CHECK (typeof(opposing_results) = 'integer' AND opposing_results IN (0, 1));
ALTER TABLE match_canonical_records
  ADD COLUMN map_name TEXT;
ALTER TABLE match_canonical_records
  ADD COLUMN mode TEXT;
ALTER TABLE match_canonical_records
  ADD COLUMN platform TEXT;
ALTER TABLE match_canonical_records
  ADD COLUMN match_format TEXT;
ALTER TABLE match_canonical_records
  ADD COLUMN rounds_count INTEGER CHECK (rounds_count IS NULL OR (typeof(rounds_count) = 'integer' AND rounds_count >= 0));
ALTER TABLE match_canonical_records
  ADD COLUMN duration_seconds INTEGER CHECK (duration_seconds IS NULL OR (typeof(duration_seconds) = 'integer' AND duration_seconds >= 0));
ALTER TABLE match_canonical_records
  ADD COLUMN score_a INTEGER CHECK (score_a IS NULL OR (typeof(score_a) = 'integer' AND score_a >= 0));
ALTER TABLE match_canonical_records
  ADD COLUMN score_b INTEGER CHECK (score_b IS NULL OR (typeof(score_b) = 'integer' AND score_b >= 0));

CREATE INDEX IF NOT EXISTS match_canonical_records_scope_recent
  ON match_canonical_records (statistical_scope, historical_eligibility, date_sort_key DESC);

CREATE INDEX IF NOT EXISTS match_statistics_contributions_by_person_date
  ON match_statistics_contributions (person_id, date_sort_key DESC);
