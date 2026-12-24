import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeLegacySnapshotSource, projectPinnedLegacySnapshot } from '../apps/api/src/ops/legacy-snapshot-source-normalizer.ts';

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
  assert.equal(projected.matches[0].sourceRefs.length, 1);
  assert.equal(projected.matches[0].provenanceRefs.length, 1);
  assert.match(projected.matches[0].payloadDigest, /^sha256:[a-f0-9]{64}$/);
});

test('pinned projector preserves unambiguous integer K/D/A without altering payloadDigest or inferring outcome/scope', async () => {
  const baseTables = {
    matches: [{ id: 'm1', canonical_key: 'k1', started_at: '2026-11-20T18:00:00Z', map_name: 'de_mirage' }],
    match_participants: [
      { match_id: 'm1', member_id: 'mapped-a', steam_id64: 'steam-a' },
      { match_id: 'm1', member_id: 'mapped-b', steam_id64: 'steam-b' },
    ],
    match_source_refs: [{ match_id: 'm1', provider: 'mad', provider_match_id: 'r1', source_ref: 'ref-1' }],
    match_provenance: [{ match_id: 'm1', source_id: 's1', source_path: 'path', source_line: 1 }],
  };
  const enrichedTables = {
    ...baseTables,
    matches: [{ ...baseTables.matches[0], mode: 'mad', score_a: 13, score_b: 9, status: 'imported' }],
    match_participants: [
      { ...baseTables.match_participants[0], kills: 21, deaths: 14, assists: 5, result: 'win', team_number: 1 },
      { ...baseTables.match_participants[1], kills: -1, deaths: NaN, assists: null, result: 'win', team_number: null },
    ],
  };
  const crosswalk = {
    crosswalk: [
      { legacyMemberId: 'mapped-a', currentPersonRef: 'person-a', basis: 'exact', legacyIdAlsoMatches: true },
      { legacyMemberId: 'mapped-b', currentPersonRef: 'person-b', basis: 'exact', legacyIdAlsoMatches: true },
    ],
    suppression: [],
  };
  const baseProjected = await projectPinnedLegacySnapshot(baseTables, crosswalk, 'c'.repeat(64), 'src-test');
  const enrichedProjected = await projectPinnedLegacySnapshot(enrichedTables, crosswalk, 'c'.repeat(64), 'src-test');

  assert.equal(enrichedProjected.matches[0].payloadDigest, baseProjected.matches[0].payloadDigest, 'payloadDigest must stay stable for existing import receipts');
  assert.equal(enrichedProjected.matches[0].outcome, 'unknown', 'outcome must remain unknown pending owner decision on result semantics');
  assert.deepEqual(enrichedProjected.matches[0].participants[0], {
    legacyPersonRef: 'mapped-a',
    statistics: { kills: 21, deaths: 14, assists: 5 },
  });
  assert.deepEqual(enrichedProjected.matches[0].participants[1], {
    legacyPersonRef: 'mapped-b',
  }, 'invalid or null K/D/A values must be omitted rather than coerced to zero');

  const { summarizeLegacyFieldRecoveryDryRun } = await import('../apps/api/src/ops/legacy-snapshot-source-normalizer.ts');
  const dryRun = summarizeLegacyFieldRecoveryDryRun(enrichedProjected.matches);
  assert.deepEqual(dryRun, {
    totalMatches: 1,
    matchesWithKda: 1,
    participantsWithKda: 1,
    matchesRetainingUnknownOutcome: 1,
    matchesRetainingUnknownScope: 1,
    matchesRetainingIncomplete: 1,
    writes: 0,
  });
});

