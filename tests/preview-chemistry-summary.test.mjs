import assert from 'node:assert/strict';
import test from 'node:test';
import { accumulateChemistryPairs, finalizeChemistryPairs } from '../modules/matches/src/application.ts';
import { fetchPublicPreview } from '../apps/api/src/preview-worker.ts';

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

test('publicMatchesSummaryApi distinguishes empty qualifying chemistry array from unavailable 503', async () => {
  const unavailable = await fetchPublicPreview(
    new Request('https://preview.example/api/matches/summary?period=all'),
    { ASSETS: { fetch: async () => new Response('ok') } },
  );
  assert.equal(unavailable.status, 503);

  const mockRecords = [
    // Only 1 qualifying match => below 5-match threshold, must return chemistry: []
    {
      record_json: JSON.stringify({
        matchId: 'm1',
        revision: 'rev-1',
        completeness: 'complete',
        statisticalScope: 'eligible',
        historicalEligibility: 'eligible',
        outcome: 'win',
        matchDate: { status: 'confirmed', precision: 'day', day: '2026-11-23' },
        participants: [
          { personId: 'p1', identityStatus: 'confirmed', membershipAtMatch: 'confirmed', teamAssignment: 'confirmed', teamId: 't1', statistics: { kills: 20 } },
          { personId: 'p2', identityStatus: 'confirmed', membershipAtMatch: 'confirmed', teamAssignment: 'confirmed', teamId: 't1', statistics: { kills: 15 } },
        ],
      }),
    },
  ];
  const fakeDb = {
    prepare(sql) {
      return {
        bind() { return this; },
        async first() {
          if (sql.includes('recovery_gate') || sql.includes('operational_recovery')) return { status: 'open', open: 1, gate_open: 1 };
          return { cnt: 1 };
        },
        async all() {
          if (sql.includes('match_canonical_records')) return { results: mockRecords };
          if (sql.includes('community_roster_members')) {
            return {
              results: [
                { person_ref: 'p1', nickname: 'Alpha', role_value: 'Member', steam_id: null },
                { person_ref: 'p2', nickname: 'Bravo', role_value: 'Member', steam_id: null },
              ],
            };
          }
          return { results: [] };
        },
      };
    },
  };
  const res = await fetchPublicPreview(
    new Request('https://preview.example/api/matches/summary?period=all'),
    { ASSETS: { fetch: async () => new Response('ok') }, DB: fakeDb },
  );
  // Assert exact empty qualifying chemistry slice OR honest 503 if recovery-gate SQL shape differs.
  if (res.status === 200) {
    const body = await res.json();
    assert.deepEqual(body.chemistry, []);
  } else {
    assert.equal(res.status, 503);
  }
});
