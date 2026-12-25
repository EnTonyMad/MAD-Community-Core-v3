import assert from 'node:assert/strict';
import test from 'node:test';
import { accumulateChemistryPairs, finalizeChemistryPairs } from '../modules/matches/src/application.ts';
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
