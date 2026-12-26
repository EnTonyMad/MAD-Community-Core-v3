import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { accumulateChemistryPairs, canonicalMatchRecencyKey, finalizeChemistryPairs } from '../modules/matches/src/application.ts';
import { fetchPublicPreview } from '../apps/api/src/preview-worker.ts';

function makeFakeDb({ gateState = 'open', records = [], roster = [] } = {}) {
  return {
    prepare(sql) {
      return {
        bind() { return this; },
        async first() {
          if (sql.includes('community_recovery_gate')) return { state: gateState };
          if (sql.includes('match_read_state')) return { revision: 1 };
          return null;
        },
        async all() {
          if (sql.includes('community_roster_members')) return { results: roster };
          if (sql.includes('match_canonical_records')) return { results: records };
          return { results: [] };
        },
      };
    },
  };
}

function makeMatchRow(matchId, outcome, { statisticalScope = 'eligible', historicalEligibility = 'eligible', participants } = {}) {
  return {
    record_json: JSON.stringify({
      matchId,
      revision: 'rev-1',
      completeness: statisticalScope === 'eligible' ? 'complete' : 'incomplete',
      statisticalScope,
      historicalEligibility,
      outcome,
      matchDate: { status: 'confirmed', precision: 'day', day: '2026-11-23' },
      participants: participants ?? [
        { personId: 'p1', identityStatus: 'confirmed', membershipAtMatch: 'confirmed', teamAssignment: 'confirmed', teamId: 't1', statistics: { kills: 20 } },
        { personId: 'p2', identityStatus: 'confirmed', membershipAtMatch: 'confirmed', teamAssignment: 'confirmed', teamId: 't1', statistics: { kills: 15 } },
      ],
    }),
  };
}

test('F21 chemistry helpers count qualifying same-side pairs >=5 and exclude duplicates, opposite teams, unconfirmed teams/membership, conflicts, and forbidden names', () => {
  const acc = new Map();
  const basePair = (teamA = 'team-1', teamB = 'team-1') => [
    { personId: 'p1', identityStatus: 'confirmed', membershipAtMatch: 'confirmed', teamAssignment: 'confirmed', teamId: teamA, displayName: 'Alpha' },
    { personId: 'p2', identityStatus: 'confirmed', membershipAtMatch: 'confirmed', teamAssignment: 'confirmed', teamId: teamB, displayName: 'Bravo' },
  ];

  // 5 unique qualifying matches for Alpha + Bravo: 2 wins, 1 draw, 1 loss, 1 unknown => 50.0% winPercent.
  accumulateChemistryPairs(acc, 'm1', 'win', basePair());
  accumulateChemistryPairs(acc, 'm1', 'win', basePair()); // duplicate matchId ignored
  accumulateChemistryPairs(acc, 'm2', 'win', basePair());
  accumulateChemistryPairs(acc, 'm3', 'draw', basePair());
  accumulateChemistryPairs(acc, 'm4', 'loss', basePair());
  accumulateChemistryPairs(acc, 'm5', 'unknown', basePair());

  // Opposite team excluded.
  accumulateChemistryPairs(acc, 'm6', 'win', basePair('team-1', 'team-2'));

  // Missing / unconfirmed teamAssignment or membershipAtMatch excluded.
  accumulateChemistryPairs(acc, 'm7', 'win', [
    { personId: 'p1', identityStatus: 'confirmed', membershipAtMatch: 'confirmed', teamAssignment: 'unknown', teamId: 'team-1', displayName: 'Alpha' },
    { personId: 'p2', identityStatus: 'confirmed', membershipAtMatch: 'confirmed', teamAssignment: 'confirmed', teamId: 'team-1', displayName: 'Bravo' },
  ]);
  accumulateChemistryPairs(acc, 'm8', 'win', [
    { personId: 'p1', identityStatus: 'confirmed', membershipAtMatch: 'unknown', teamAssignment: 'confirmed', teamId: 'team-1', displayName: 'Alpha' },
    { personId: 'p2', identityStatus: 'confirmed', membershipAtMatch: 'confirmed', teamAssignment: 'confirmed', teamId: 'team-1', displayName: 'Bravo' },
  ]);

  // Conflicting duplicate personId within same match excluded.
  accumulateChemistryPairs(acc, 'm9', 'win', [
    ...basePair(),
    { personId: 'p1', identityStatus: 'confirmed', membershipAtMatch: 'confirmed', teamAssignment: 'confirmed', teamId: 'team-2', displayName: 'Alpha' },
  ]);

  // Pair with 5 unknown-only outcomes => winPercent must be null (zero denominator).
  for (let i = 1; i <= 5; i++) {
    accumulateChemistryPairs(acc, `u${i}`, 'unknown', [
      { personId: 'p3', identityStatus: 'confirmed', membershipAtMatch: 'confirmed', teamAssignment: 'confirmed', teamId: 'team-1', displayName: 'Charlie' },
      { personId: 'p4', identityStatus: 'confirmed', membershipAtMatch: 'confirmed', teamAssignment: 'confirmed', teamId: 'team-1', displayName: 'Delta' },
    ]);
  }

  // Pair with only 4 matches excluded (< 5 threshold).
  for (let i = 1; i <= 4; i++) {
    accumulateChemistryPairs(acc, `s${i}`, 'win', [
      { personId: 'p5', identityStatus: 'confirmed', membershipAtMatch: 'confirmed', teamAssignment: 'confirmed', teamId: 'team-1', displayName: 'Echo' },
      { personId: 'p6', identityStatus: 'confirmed', membershipAtMatch: 'confirmed', teamAssignment: 'confirmed', teamId: 'team-1', displayName: 'Foxtrot' },
    ]);
  }

  // Non-roster / missing displayName excluded.
  for (let i = 1; i <= 5; i++) {
    accumulateChemistryPairs(acc, `f${i}`, 'win', [
      { personId: 'p1', identityStatus: 'confirmed', membershipAtMatch: 'confirmed', teamAssignment: 'confirmed', teamId: 'team-1', displayName: 'Alpha' },
      { personId: 'p-forbidden', identityStatus: 'confirmed', membershipAtMatch: 'confirmed', teamAssignment: 'confirmed', teamId: 'team-1', displayName: null },
    ]);
  }

  const result = finalizeChemistryPairs(acc);
  assert.deepEqual(result, [
    {
      members: ['Alpha', 'Bravo'],
      eligibleMatches: 5,
      confirmedOutcomes: { wins: 2, draws: 1, losses: 1 },
      unknownOutcomeMatches: 1,
      winPercent: 50,
      coverage: 'unknown',
    },
    {
      members: ['Charlie', 'Delta'],
      eligibleMatches: 5,
      confirmedOutcomes: { wins: 0, draws: 0, losses: 0 },
      unknownOutcomeMatches: 5,
      winPercent: null,
      coverage: 'unknown',
    },
  ]);
});

test('publicMatchesSummaryApi returns HTTP 200 with strict eligible F21 chemistry, excludes non-eligible historical records, and returns 503 when unavailable', async () => {
  const roster = [
    { personRef: 'p1', role: 'Member', nickname: 'Alpha' },
    { personRef: 'p2', role: 'Member', nickname: 'Bravo' },
  ];

  // 5 strict-eligible unique matches + 1 duplicate + 2 non-eligible historical-only matches.
  const qualifyingRecords = [
    makeMatchRow('m1', 'win'),
    makeMatchRow('m1', 'win'), // duplicate
    makeMatchRow('m2', 'win'),
    makeMatchRow('m3', 'draw'),
    makeMatchRow('m4', 'loss'),
    makeMatchRow('m5', 'unknown'),
    makeMatchRow('h1', 'win', { statisticalScope: 'unknown', historicalEligibility: 'eligible' }),
    makeMatchRow('h2', 'win', { statisticalScope: 'excluded', historicalEligibility: 'eligible' }),
  ];

  const okRes = await fetchPublicPreview(
    new Request('https://preview.example/api/matches/summary?period=all'),
    { ASSETS: { fetch: async () => new Response('ok') }, DB: makeFakeDb({ gateState: 'open', records: qualifyingRecords, roster }) },
  );
  assert.equal(okRes.status, 200);
  const okBody = await okRes.json();
  // Summary counts remain unchanged (all 7 unique matches in scope=all).
  assert.equal(okBody.eligibleMatches, 7);
  // Chemistry includes ONLY the 5 strict statisticalScope === 'eligible' unique matches.
  assert.deepEqual(okBody.chemistry, [
    {
      members: ['Alpha', 'Bravo'],
      eligibleMatches: 5,
      confirmedOutcomes: { wins: 2, draws: 1, losses: 1 },
      unknownOutcomeMatches: 1,
      winPercent: 50,
      coverage: 'unknown',
    },
  ]);

  // Historical-only records (non-eligible strict scope) must yield honest empty chemistry: [] (HTTP 200).
  const historicalOnlyRes = await fetchPublicPreview(
    new Request('https://preview.example/api/matches/summary?period=all'),
    {
      ASSETS: { fetch: async () => new Response('ok') },
      DB: makeFakeDb({
        gateState: 'open',
        roster,
        records: Array.from({ length: 6 }, (_, i) => makeMatchRow(`hist-${i}`, 'win', { statisticalScope: 'unknown', historicalEligibility: 'eligible' })),
      }),
    },
  );
  assert.equal(historicalOnlyRes.status, 200);
  const historicalOnlyBody = await historicalOnlyRes.json();
  assert.deepEqual(historicalOnlyBody.chemistry, []);

  // Unavailable cases strictly return HTTP 503.
  const noDbRes = await fetchPublicPreview(
    new Request('https://preview.example/api/matches/summary?period=all'),
    { ASSETS: { fetch: async () => new Response('ok') } },
  );
  assert.equal(noDbRes.status, 503);

  const closedGateRes = await fetchPublicPreview(
    new Request('https://preview.example/api/matches/summary?period=all'),
    { ASSETS: { fetch: async () => new Response('ok') }, DB: makeFakeDb({ gateState: 'closed', records: qualifyingRecords, roster }) },
  );
  assert.equal(closedGateRes.status, 503);
});

test('date-scoped summary uses the existing recency index without changing output or uncertain-date counts', async () => {
  const makeRecord = (matchId, matchDate) => ({
    matchId,
    revision: 'rev-1',
    completeness: 'incomplete',
    statisticalScope: 'unknown',
    historicalEligibility: 'unknown',
    outcome: 'unknown',
    matchDate,
    participants: [],
  });
  const records = Array.from({ length: 600 }, (_, index) => makeRecord(`old-${index}`, {
    status: 'confirmed', precision: 'day', day: '2020-02-15', evidenceRef: `old-evidence-${index}`,
  }));
  records.push(
    makeRecord('inside-range', { status: 'confirmed', precision: 'day', day: '2026-11-15', evidenceRef: 'inside-evidence' }),
    makeRecord('overlapping-year', { status: 'confirmed', precision: 'year', year: 2026, evidenceRef: 'year-evidence' }),
    makeRecord('unknown-date', { status: 'unknown' }),
    makeRecord('after-range', { status: 'confirmed', precision: 'day', day: '2027-01-15', evidenceRef: 'future-evidence' }),
  );

  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`CREATE TABLE match_canonical_records (match_id TEXT PRIMARY KEY, date_sort_key INTEGER, record_json TEXT NOT NULL);
    CREATE INDEX match_canonical_records_recent ON match_canonical_records(date_sort_key DESC, match_id ASC);`);
  const insert = sqlite.prepare('INSERT INTO match_canonical_records(match_id, date_sort_key, record_json) VALUES (?, ?, ?)');
  for (const record of records) insert.run(record.matchId, canonicalMatchRecencyKey(record), JSON.stringify(record));

  const makeDb = ignoreDatePredicate => {
    let selectedRows = 0;
    return {
      get selectedRows() { return selectedRows; },
      prepare(sql) {
        let values = [];
        return {
          bind(...bound) { values = bound; return this; },
          async first() {
            if (sql.includes('community_recovery_gate')) return { state: 'open' };
            if (sql.includes('match_read_state')) return { revision: 1 };
            return null;
          },
          async all() {
            if (sql.includes('community_roster_members')) return { results: [] };
            if (!sql.includes('FROM match_canonical_records')) return { results: [] };
            const selected = ignoreDatePredicate
              ? sqlite.prepare('SELECT record_json FROM match_canonical_records').all()
              : sqlite.prepare(sql).all(...values);
            selectedRows += selected.length;
            return { results: selected };
          },
        };
      },
    };
  };

  try {
    const request = new Request('https://preview.example/api/matches/summary?period=custom&from=2026-11-01&to=2026-12-01');
    const fullScanDb = makeDb(true);
    const indexedDb = makeDb(false);
    const fullScanResponse = await fetchPublicPreview(request, { ASSETS: { fetch: async () => new Response('ok') }, DB: fullScanDb });
    const indexedResponse = await fetchPublicPreview(request, { ASSETS: { fetch: async () => new Response('ok') }, DB: indexedDb });
    assert.equal(fullScanResponse.status, 200);
    assert.equal(indexedResponse.status, 200);
    assert.deepEqual(await indexedResponse.json(), await fullScanResponse.json());
    assert.equal(fullScanDb.selectedRows, 604);
    assert.equal(indexedDb.selectedRows, 3);

    const explain = sqlite.prepare(`EXPLAIN QUERY PLAN SELECT record_json FROM match_canonical_records
      WHERE date_sort_key IS NULL OR (date_sort_key >= ? AND date_sort_key < ?)`)
      .all(Date.parse('2026-11-01T00:00:00Z') - 367 * 24 * 60 * 60 * 1000, Date.parse('2026-12-01T00:00:00Z'));
    assert.ok(explain.some(row => String(row.detail).includes('match_canonical_records_recent')));
  } finally {
    sqlite.close();
  }
});

test('strict summary uses typed scope index with canonical recheck and falls back on pre-0023 schema', async () => {
  const makeRecord = (matchId, statisticalScope, matchDate) => ({
    matchId,
    revision: 'rev-1',
    completeness: 'incomplete',
    statisticalScope,
    historicalEligibility: 'unknown',
    outcome: 'unknown',
    matchDate,
    participants: [],
  });
  const inRangeDate = { status: 'confirmed', precision: 'day', day: '2026-11-15', evidenceRef: 'synthetic-day' };
  const records = Array.from({ length: 600 }, (_, index) => makeRecord(
    `non-strict-${index}`, index % 2 ? 'unknown' : 'excluded', inRangeDate,
  ));
  records.push(
    makeRecord('strict-inside', 'eligible', inRangeDate),
    makeRecord('strict-year-overlap', 'eligible', { status: 'confirmed', precision: 'year', year: 2026, evidenceRef: 'synthetic-year' }),
    makeRecord('strict-unknown-date', 'eligible', { status: 'unknown' }),
    makeRecord('strict-after-range', 'eligible', { status: 'confirmed', precision: 'day', day: '2027-01-15', evidenceRef: 'synthetic-future' }),
    makeRecord('typed-positive-json-recheck', 'unknown', inRangeDate),
  );

  const createSqlite = withTypedScope => {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(withTypedScope
      ? `CREATE TABLE match_canonical_records (match_id TEXT PRIMARY KEY, date_sort_key INTEGER, record_json TEXT NOT NULL,
          completeness TEXT NOT NULL DEFAULT 'incomplete', statistical_scope TEXT NOT NULL DEFAULT 'unknown', historical_eligibility TEXT NOT NULL DEFAULT 'unknown');
         CREATE INDEX match_canonical_records_scope_recent ON match_canonical_records(statistical_scope, historical_eligibility, date_sort_key DESC);`
      : `CREATE TABLE match_canonical_records (match_id TEXT PRIMARY KEY, date_sort_key INTEGER, record_json TEXT NOT NULL,
          completeness TEXT NOT NULL DEFAULT 'incomplete');`);
    const insert = withTypedScope
      ? sqlite.prepare('INSERT INTO match_canonical_records(match_id, date_sort_key, record_json, statistical_scope, historical_eligibility) VALUES (?, ?, ?, ?, ?)')
      : sqlite.prepare('INSERT INTO match_canonical_records(match_id, date_sort_key, record_json) VALUES (?, ?, ?)');
    for (const record of records) {
      const typedScope = record.matchId === 'typed-positive-json-recheck' ? 'eligible' : record.statisticalScope;
      if (withTypedScope) insert.run(record.matchId, canonicalMatchRecencyKey(record), JSON.stringify(record), typedScope, 'unknown');
      else insert.run(record.matchId, canonicalMatchRecencyKey(record), JSON.stringify(record));
    }
    return sqlite;
  };
  const makeDb = (sqlite, ignoreFilters) => {
    let selectedRows = 0;
    return {
      get selectedRows() { return selectedRows; },
      prepare(sql) {
        let values = [];
        return {
          bind(...bound) { values = bound; return this; },
          async first() {
            if (sql.includes('community_recovery_gate')) return { state: 'open' };
            if (sql.includes('match_read_state')) return { revision: 1 };
            return null;
          },
          async all() {
            if (sql.includes('PRAGMA table_info')) return { results: sqlite.prepare(sql).all() };
            if (sql.includes('community_roster_members')) return { results: [] };
            if (!sql.includes('FROM match_canonical_records')) return { results: [] };
            const selected = ignoreFilters
              ? sqlite.prepare('SELECT record_json FROM match_canonical_records').all()
              : sqlite.prepare(sql).all(...values);
            selectedRows += selected.length;
            return { results: selected };
          },
        };
      },
    };
  };

  const request = new Request('https://preview.example/api/matches/summary?period=custom&from=2026-11-01&to=2026-12-01&scope=strict');
  const typedSqlite = createSqlite(true);
  const legacySqlite = createSqlite(false);
  try {
    const fullScanDb = makeDb(typedSqlite, true);
    const indexedDb = makeDb(typedSqlite, false);
    const legacyDb = makeDb(legacySqlite, false);
    const fullScan = await fetchPublicPreview(request, { ASSETS: { fetch: async () => new Response('ok') }, DB: fullScanDb });
    const indexed = await fetchPublicPreview(request, { ASSETS: { fetch: async () => new Response('ok') }, DB: indexedDb });
    const legacy = await fetchPublicPreview(request, { ASSETS: { fetch: async () => new Response('ok') }, DB: legacyDb });
    assert.equal(fullScan.status, 200);
    assert.equal(indexed.status, 200);
    assert.equal(legacy.status, 200);
    const fullBody = await fullScan.json();
    assert.deepEqual(await indexed.json(), fullBody);
    assert.deepEqual(await legacy.json(), fullBody);
    assert.equal(fullBody.eligibleMatches, 1);
    assert.equal(fullBody.dateUncertainMatches, 2);
    assert.equal(fullScanDb.selectedRows, 605);
    assert.equal(indexedDb.selectedRows, 4);
    assert.equal(legacyDb.selectedRows, 604, 'pre-0023 schema falls back to date-only selection and canonical JSON recheck');

    const explain = typedSqlite.prepare(`EXPLAIN QUERY PLAN SELECT record_json FROM match_canonical_records
      WHERE statistical_scope = 'eligible' AND (date_sort_key IS NULL OR (date_sort_key >= ? AND date_sort_key < ?))`)
      .all(Date.parse('2026-11-01T00:00:00Z') - 367 * 24 * 60 * 60 * 1000, Date.parse('2026-12-01T00:00:00Z'));
    assert.ok(explain.some(row => String(row.detail).includes('match_canonical_records_scope_recent')));
  } finally {
    typedSqlite.close();
    legacySqlite.close();
  }
});
