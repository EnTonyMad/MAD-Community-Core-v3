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
    crosswalk: [{ legacyMemberId: 'mapped', currentPersonRef: 'person-a', basis: 'exact', legacyIdAlsoMatches: ['steam-ok'] }],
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
