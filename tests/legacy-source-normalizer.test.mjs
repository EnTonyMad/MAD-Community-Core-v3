import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeLegacySnapshotSource } from '../modules/matches/src/persistence/legacy-snapshot-source-normalizer.ts';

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
