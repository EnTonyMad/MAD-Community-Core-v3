import assert from 'node:assert/strict';
import test from 'node:test';
import {
  countD1BatchUpdates,
  normalizeLegacySnapshotSource,
  projectPinnedLegacySnapshot,
  summarizeLegacyFieldRecoveryDryRun,
} from '../apps/api/src/ops/legacy-snapshot-source-normalizer.ts';

test('legacy normalizer suppresses first and only sends confirmed crosswalk rows to trusted confirmation', () => {
  const base = { sourceId: 'synthetic-legacy', payloadDigest: `sha256:${'a'.repeat(64)}`, outcome: 'unknown', playedAt: null, map: null };
  const snapshot = { sourceSha256: 'b'.repeat(64), matches: [
    { ...base, sourceRecordId: 'mapped', participants: [{ legacyPersonRef: 'old-a' }] },
    { ...base, sourceRecordId: 'suppressed', participants: [{ legacyPersonRef: 'deleted' }] },
    { ...base, sourceRecordId: 'unresolved', participants: [{ legacyPersonRef: 'not-linked' }] },
  ] };
  const seen = [];
  const result = normalizeLegacySnapshotSource(snapshot, {
    sourceSha256: snapshot.sourceSha256,
    people: new Map([['old-a', 'canonical-a']]),
    suppressedPeople: new Set(['deleted']),
  }, (row, people) => {
    seen.push({ record: row.sourceRecordId, people });
    return null;
  });
  assert.deepEqual(seen, [{ record: 'mapped', people: ['canonical-a'] }]);
  assert.deepEqual(result.counts, { input: 3, normalized: 0, suppressed: 1, unresolved: 1, pendingReadback: 1 });
  assert.equal(result.source, null, 'no runner source is emitted before trusted target readback/admission');
  assert.deepEqual(result.pending.map(row => row.status), ['pending-target-readback', 'suppressed', 'unresolved-identity']);
});

test('pinned projector suppresses before map and retains private provenance while unresolved stays out', async () => {
  const tables = {
    matches: [{ id: 'm1', canonical_key: 'k1', started_at: null, map_name: null }],
    match_participants: [
      { match_id: 'm1', member_id: 'mapped', steam_id64: 'steam-ok' },
      { match_id: 'm1', member_id: 'deleted', steam_id64: null },
      { match_id: 'm1', member_id: 'unknown', steam_id64: null },
    ],
    match_source_refs: [{ match_id: 'm1', provider: 'p', provider_match_id: 'r1', source_ref: 'private-ref' }],
    match_provenance: [{ match_id: 'm1', source_id: 's1', source_path: 'private-path', source_line: 2 }],
  };
  const digest = async text => Buffer.from(await crypto.subtle.digest('SHA-256', Buffer.from(text))).toString('hex');
  const projected = await projectPinnedLegacySnapshot(tables, {
    crosswalk: [{ legacyMemberId: 'mapped', currentPersonRef: 'person-a', basis: 'exact', legacyIdAlsoMatches: true }],
    suppression: [{ digestKind: 'legacy-source-id', subjectDigest: await digest('deleted'), evidence: 'synthetic' }],
  }, 'b'.repeat(64), 'synthetic-source');
  assert.equal(projected.suppressedParticipants, 1);
  assert.equal(projected.unresolvedParticipants, 1);
  assert.deepEqual(projected.matches[0].participants, [{ legacyPersonRef: 'mapped' }]);
  assert.equal(projected.matches[0].outcome, 'unknown');
  assert.equal(projected.matches[0].historicalEligibility, 'fewer-than-two-members');
  assert.equal(projected.matches[0].sourceRefs.length, 1);
  assert.equal(projected.matches[0].provenanceRefs.length, 1);
  assert.match(projected.matches[0].payloadDigest, /^sha256:[a-f0-9]{64}$/);
});

test('MAD 2.2 compatibility projector preserves K/D/A, individual result, unoriented score, and opposing-side conflicts without altering payloadDigest', async () => {
  const baseTables = {
    matches: [
      { id: 'm-win', canonical_key: 'k-win', started_at: '2026-11-20T18:00:00Z', map_name: 'de_mirage' },
      { id: 'm-civil', canonical_key: 'k-civil', started_at: '2026-11-21T18:00:00Z', map_name: 'de_dust2' },
      { id: 'm-faceit', canonical_key: 'k-faceit', started_at: '2026-11-22T18:00:00Z', map_name: 'de_inferno' },
    ],
    match_participants: [
      { match_id: 'm-win', member_id: 'a', steam_id64: 'sa' },
      { match_id: 'm-win', member_id: 'b', steam_id64: 'sb' },
      { match_id: 'm-civil', member_id: 'a', steam_id64: 'sa' },
      { match_id: 'm-civil', member_id: 'b', steam_id64: 'sb' },
      { match_id: 'm-faceit', member_id: 'a', steam_id64: 'sa' },
      { match_id: 'm-faceit', member_id: 'b', steam_id64: 'sb' },
    ],
    match_source_refs: [],
    match_provenance: [],
  };
  const enrichedTables = {
    ...baseTables,
    matches: [
      { ...baseTables.matches[0], mode: 'mad', score_a: 13, score_b: 9 },
      { ...baseTables.matches[1], mode: 'mad', score_a: 13, score_b: 11 },
      { ...baseTables.matches[2], mode: 'faceit', score_a: 10, score_b: 13 },
    ],
    match_participants: [
      { ...baseTables.match_participants[0], kills: 21, deaths: 14, assists: 5, result: 'win', team_number: 1 },
      { ...baseTables.match_participants[1], kills: -1, deaths: NaN, assists: null, result: 'win', team_number: null },
      { ...baseTables.match_participants[2], kills: 18, deaths: 12, assists: 4, result: 'win', team_number: 1 },
      { ...baseTables.match_participants[3], kills: 15, deaths: 16, assists: 3, result: 'loss', team_number: 2 },
      { ...baseTables.match_participants[4], kills: 10, deaths: 10, assists: 2, result: 'loss', team_number: 2 },
      { ...baseTables.match_participants[5], kills: 8, deaths: 11, assists: 1, result: 'loss', team_number: 2 },
    ],
  };
  const crosswalk = {
    crosswalk: [
      { legacyMemberId: 'a', currentPersonRef: 'person-a', basis: 'exact', legacyIdAlsoMatches: true },
      { legacyMemberId: 'b', currentPersonRef: 'person-b', basis: 'exact', legacyIdAlsoMatches: true },
    ],
    suppression: [],
  };

  const baseProjected = await projectPinnedLegacySnapshot(baseTables, crosswalk, 'c'.repeat(64), 'src-test');
  const enrichedProjected = await projectPinnedLegacySnapshot(enrichedTables, crosswalk, 'c'.repeat(64), 'src-test');

  // payloadDigest must stay byte-for-byte identical for existing receipts.
  for (let i = 0; i < 3; i++) {
    assert.equal(enrichedProjected.matches[i].payloadDigest, baseProjected.matches[i].payloadDigest);
  }

  // m-win: unanimous 'win', unoriented score, eligible-historical (separate from strict 5x5).
  const winMatch = enrichedProjected.matches[0];
  assert.equal(winMatch.outcome, 'win');
  assert.equal(winMatch.opposingResults, undefined);
  assert.deepEqual(winMatch.score, { sides: [13, 9] });
  assert.equal('madSide' in winMatch.score, false);
  assert.equal(winMatch.historicalEligibility, 'eligible-historical');
  assert.deepEqual(winMatch.participants[0], {
    legacyPersonRef: 'a',
    result: 'win',
    teamNumber: 1,
    statistics: { kills: 21, deaths: 14, assists: 5 },
  });
  assert.deepEqual(winMatch.participants[1], {
    legacyPersonRef: 'b',
    result: 'win',
  });

  // m-civil: opposing win vs loss MUST NOT collapse into one global outcome.
  const civilMatch = enrichedProjected.matches[1];
  assert.equal(civilMatch.outcome, 'unknown');
  assert.equal(civilMatch.opposingResults, true);
  assert.equal(civilMatch.historicalEligibility, 'mixed-sides-conflict');
  assert.equal(civilMatch.participants[0].result, 'win');
  assert.equal(civilMatch.participants[1].result, 'loss');

  // m-faceit: non-mad mode stays non-mad-mode even with unanimous result.
  const faceitMatch = enrichedProjected.matches[2];
  assert.equal(faceitMatch.outcome, 'loss');
  assert.equal(faceitMatch.historicalEligibility, 'non-mad-mode');

  const dryRun = summarizeLegacyFieldRecoveryDryRun(enrichedProjected.matches);
  assert.deepEqual(dryRun, {
    totalMatches: 3,
    matchesWithKda: 3,
    participantsWithKda: 5,
    participantsWithResult: 6,
    participantsWithTeamNumber: 5,
    matchesWithScore: 3,
    confirmedOutcomes: { win: 1, draw: 0, loss: 1 },
    matchesWithOpposingResults: 1,
    matchesRetainingUnknownOutcome: 1,
    historicalEligibility: {
      eligibleHistorical: 1,
      mixedSidesConflict: 1,
      nonMadMode: 1,
      fewerThanTwoMembers: 0,
      outcomeUnknown: 0,
    },
    strictCs2ScopeEligible: 0,
    writes: 0,
  });
});

test('countD1BatchUpdates counts trigger-amplified D1 UPDATE changes (>= 1) accurately', () => {
  const results = [
    { success: true, meta: { changes: 1 } }, // INSERT revision
    { success: true, meta: { changes: 2 } }, // UPDATE canonical + AFTER UPDATE trigger
    { success: true, meta: { changes: 0 } }, // INSERT ignored
    { success: true, meta: { changes: 0 } }, // UPDATE skipped (stale revision)
    { success: false, meta: { changes: 2 } }, // failed
  ];
  assert.equal(countD1BatchUpdates(results), 1);
});
