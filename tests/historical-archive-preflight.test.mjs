import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createOwnerLabelHistoricalAdmissionPort, PINNED_ARCHIVE_TARGET, PINNED_HISTORICAL_SOURCE } from '../apps/api/src/ops/owner-label-historical-admission.ts';
import { deriveTargetConfirmedCrosswalkFromReadPorts, readD1HistoricalRecoveryGate } from '../apps/api/src/ops/legacy-target-crosswalk.ts';

const hash = value => createHash('sha256').update(value).digest('hex');

function ownerLabelEvent() {
  return {
    action: 'labeled', label: { name: 'mad-historical-import-once' },
    sender: { id: 171423972, login: 'EnTonyMad' },
    repository: { id: 1484819914, full_name: 'EnTonyMad/MAD-Community-Core-v3' },
    pull_request: {
      number: 44, state: 'open', draft: true,
      base: { ref: 'feat/mad-03-3-connected-matches', repo: { id: 1484819914, full_name: 'EnTonyMad/MAD-Community-Core-v3' } },
      head: { sha: '3'.repeat(40), ref: 'feat/mad-unified-application-a', repo: { id: 1484819914, full_name: 'EnTonyMad/MAD-Community-Core-v3' } },
    },
  };
}

test('target-derived mapping suppresses before mapping and never falls back to participant Steam', async () => {
  const deletedId = 'synthetic-deleted-member';
  const deletedSteam = '76561198000000002';
  const order = [];
  const result = await deriveTargetConfirmedCrosswalkFromReadPorts({
    sourceSha256: PINNED_HISTORICAL_SOURCE.sha256,
    roster: [
      { member_id: 'synthetic-member-a', steam_id64: '76561198000000001' },
      { member_id: deletedId, steam_id64: deletedSteam },
      { member_id: 'synthetic-unlinked', steam_id64: '76561198000000003' },
    ],
    participants: [
      { match_id: 'synthetic-match-1', member_id: 'synthetic-member-a', steam_id64: '76561198000000001' },
      { match_id: 'synthetic-match-2', member_id: deletedId, steam_id64: deletedSteam },
      { match_id: 'synthetic-match-3', member_id: null, steam_id64: '76561198000000001' },
    ],
    readSuppressions: async () => {
      order.push('suppressions');
      return [
      { digestKind: 'legacy-source-id', subjectDigest: hash(deletedId) },
      { digestKind: 'steam-id64', subjectDigest: hash(deletedSteam) },
      { digestKind: 'legacy-source-id', subjectDigest: 'a'.repeat(64) },
      { digestKind: 'legacy-source-id', subjectDigest: 'b'.repeat(64) },
      { digestKind: 'steam-id64', subjectDigest: 'c'.repeat(64) },
      { digestKind: 'steam-id64', subjectDigest: 'd'.repeat(64) },
      ];
    },
    accountLinks: { async resolveConfirmed({ subject }) {
      order.push(`link:${subject}`);
      return subject === '76561198000000001'
        ? { status: 'confirmed', personRef: 'synthetic-person-a', evidenceRef: 'synthetic-target-evidence' }
        : { status: 'unknown' };
    } },
    at: Date.parse('2026-12-23T00:00:00.000Z'),
  });
  assert.equal(order[0], 'suppressions');
  assert.equal(order.includes(`link:${deletedSteam}`), false, 'suppressed identities are never sent to the resolver');
  assert.deepEqual(result.counts, { linked: 1, unresolved: 1, suppressed: 1, conflicts: 0 });
  assert.deepEqual(result.crosswalk.crosswalk.map(row => [row.legacyMemberId, row.currentPersonRef]),
    [['synthetic-member-a', 'synthetic-person-a']]);
});

test('owner label admission is exact and fails closed on source, recovery, target, suppression or aggregate mismatch', async () => {
  const event = ownerLabelEvent();
  const crosswalk = {
    crosswalk: { crosswalk: [], suppression: Array.from({ length: 6 }, (_, index) => ({
      digestKind: index < 4 ? 'legacy-source-id' : 'steam-id64', subjectDigest: String(index).padStart(64, '0'), evidence: 'synthetic',
    })) },
    counts: { linked: 5587, unresolved: 411, suppressed: 5, conflicts: 0 },
  };
  const validPreflight = {
    sourceSha256: PINNED_HISTORICAL_SOURCE.sha256, sourceGitBlob: PINNED_HISTORICAL_SOURCE.blob,
    successfulCi: { headSha: event.pull_request.head.sha, conclusion: 'success' },
    target: { ...PINNED_ARCHIVE_TARGET },
    recoveryGateState: 'open', suppressionRecordCount: 6, crosswalk,
  };
  let preflightCalls = 0;
  const port = createOwnerLabelHistoricalAdmissionPort(event, async () => { preflightCalls += 1; return validPreflight; });
  const admission = await port.readAdmission(PINNED_HISTORICAL_SOURCE.sourceId);
  assert.equal(admission?.allowed, true);
  assert.equal(admission?.archiveRights, 'confirmed');
  assert.equal(admission?.retentionClass, 'permitted-match-archive');
  assert.equal(await port.readAdmission('caller-selected-source'), null);
  assert.equal(await port.readAdmission(PINNED_HISTORICAL_SOURCE.sourceId), admission);
  assert.equal(preflightCalls, 1, 'the private operator reads one preflight snapshot per invocation');

  const denied = async overrides => createOwnerLabelHistoricalAdmissionPort(event,
    async () => ({ ...validPreflight, ...overrides })).readAdmission(PINNED_HISTORICAL_SOURCE.sourceId);
  assert.equal(await denied({ sourceSha256: '0'.repeat(64) }), null);
  assert.equal(await denied({ successfulCi: { headSha: '4'.repeat(40), conclusion: 'success' } }), null);
  assert.equal(await denied({ successfulCi: { headSha: event.pull_request.head.sha, conclusion: 'pending' } }), null);
  assert.equal(await denied({ target: { ...PINNED_ARCHIVE_TARGET, databaseId: 'synthetic-wrong-target' } }), null);
  assert.equal(await denied({ recoveryGateState: 'locked_pending_reconciliation' }), null);
  assert.equal(await denied({ suppressionRecordCount: 5 }), null);
  assert.equal(await denied({ crosswalk: { ...crosswalk, counts: { ...crosswalk.counts, conflicts: 1 } } }), null);
  const untrustedEvent = { ...event, sender: { id: 42, login: 'not-owner' } };
  assert.equal(await createOwnerLabelHistoricalAdmissionPort(untrustedEvent, async () => validPreflight)
    .readAdmission(PINNED_HISTORICAL_SOURCE.sourceId), null);
});

test('recovery admission cannot use the legacy source-wide admission path', async () => {
  const legacy = ownerLabelEvent();
  const event = { ...legacy, mode: 'historical-identity-recovery', pull_request: {
    ...legacy.pull_request, number: 113,
    base: { ref: 'main', repo: { id: 1484819914, full_name: 'EnTonyMad/MAD-Community-Core-v3' } },
    head: { ...legacy.pull_request.head, ref: 'fix/home-explicit-scope-and-private-refresh' },
  } };
  const scopeDigest = `sha256:${'d'.repeat(64)}`;
  const record = { sourceRecordId: 'synthetic-record', payloadDigest: `sha256:${'e'.repeat(64)}`,
    priorQuarantinedPayloadDigest: `sha256:${'f'.repeat(64)}`, canonicalMatchId: 'synthetic-canonical' };
  const validPreflight = {
    sourceSha256: PINNED_HISTORICAL_SOURCE.sha256, sourceGitBlob: PINNED_HISTORICAL_SOURCE.blob,
    successfulCi: { headSha: event.pull_request.head.sha, conclusion: 'success' }, target: { ...PINNED_ARCHIVE_TARGET },
    recoveryGateState: 'open', suppressionRecordCount: 6,
    crosswalk: { crosswalk: { crosswalk: [], suppression: Array.from({ length: 6 }, (_, index) => ({
      digestKind: index < 4 ? 'legacy-source-id' : 'steam-id64', subjectDigest: String(index).padStart(64, '0'), evidence: 'synthetic',
    })) }, counts: { linked: 5587, unresolved: 411, suppressed: 5, conflicts: 0 } },
    recoveryScopeDigest: scopeDigest, recoveryRecords: [record],
  };
  let calls = 0;
  const port = createOwnerLabelHistoricalAdmissionPort(event, async () => { calls += 1; return validPreflight; });
  assert.equal(await port.readAdmission(PINNED_HISTORICAL_SOURCE.sourceId), null,
    'recovery event cannot obtain source-wide legacy admission');
  assert.equal((await port.readRecoveryAdmission({ sourceId: PINNED_HISTORICAL_SOURCE.sourceId, scopeDigest, ...record }))?.allowed, true);
  assert.equal(calls, 1);
  assert.equal(await port.readRecoveryAdmission({ sourceId: PINNED_HISTORICAL_SOURCE.sourceId, scopeDigest,
    ...record, canonicalMatchId: 'out-of-scope-canonical' }), null);
});

test('D1 recovery gate read adapter fails closed on missing or malformed state', async () => {
  const database = state => ({ prepare(sql) {
    assert.match(sql, /community_recovery_gate/);
    assert.match(sql, /gate_id = 'primary'/);
    return { async all() { return { results: state === null ? [] : [{ state }] }; } };
  } });
  assert.equal(await readD1HistoricalRecoveryGate(database('open')), 'open');
  assert.equal(await readD1HistoricalRecoveryGate(database('locked_pending_reconciliation')), 'locked_pending_reconciliation');
  assert.equal(await readD1HistoricalRecoveryGate(database(null)), 'unknown');
  assert.equal(await readD1HistoricalRecoveryGate({ prepare() { throw new Error('synthetic unavailable'); } }), 'unknown');
});
