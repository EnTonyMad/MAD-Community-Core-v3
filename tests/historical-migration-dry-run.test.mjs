import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runSyntheticHistoricalMigration, runSyntheticSnapshotPlan, verifySnapshotPlanInput } from './support/persistence/historical-migration-dry-run.mjs';
import { createHash } from 'node:crypto';
import { InMemoryHistoricalImportTransactionBoundary } from '../modules/matches/src/testing/in-memory-historical-import-transaction.ts';

test('snapshot-shaped synthetic operator plan is deterministic, aggregate-only and has no write authority', async () => {
  const registry = new InMemoryHistoricalImportTransactionBoundary();
  const before = await registry.snapshot();
  const first = runSyntheticSnapshotPlan();
  const second = runSyntheticSnapshotPlan();
  assert.deepEqual(second, first, 'repeated planning returns the same aggregate disposition');
  assert.deepEqual(first, {
    mode: 'synthetic-snapshot-plan-only', registry: 'complete', inputVerification: 'verified-synthetic-fixture', recoveryCheckpoint: 'synthetic-fixture-only',
    writePermission: 'none: no current scoped grant or target observation',
    counts: { inputMatches: 2433, distinctCanonical: 2428, duplicate: 1, suppressed: 1, held: 2, quarantine: 1, unknownOutcome: 1, acceptedCrosswalk: 2428 },
    reasons: { crosswalkIncomplete: 1, proposedNotAccepted: 1, ambiguousAssociation: 1 }, noWrite: true,
  });
  assert.deepEqual(await registry.snapshot(), before, 'dry-run does not create receipts or canonical records');
  assert.equal(JSON.stringify(first).includes('synthetic-snapshot-record'), false, 'operator output contains aggregates only');
});

test('snapshot adapter verifies digest, manifest, trusted read scope, complete crosswalk and recovery before classification', () => {
  const bytes = Buffer.from(JSON.stringify({ manifest: { matchCount: 2, distinctSourceRecords: 2 }, matches: [
    { sourceId: 'fixture', sourceRecordId: 'one', payloadDigest: 'sha256:one' },
    { sourceId: 'fixture', sourceRecordId: 'two', payloadDigest: 'sha256:two' },
  ] }));
  const digest = createHash('sha256').update(bytes).digest('hex');
  const context = {
    pinnedSource: { repository: 'synthetic/fixtures', commit: 'b'.repeat(40), path: 'snapshot.json', sha256: digest },
    scopeApproval: { status: 'confirmed', scope: 'historical-snapshot-read-dry-run', writeAllowed: false, evidenceRef: 'synthetic-scope-only' },
    registry: { status: 'complete', coverage: 'complete', accepted: new Map(), proposed: new Map(), ambiguous: new Set(),
      held: new Set([JSON.stringify(['fixture', 'one']), JSON.stringify(['fixture', 'two'])]) },
    suppressedSourceRecords: new Set(),
    recoveryCheckpoint: { status: 'verified', snapshotSha256: digest, evidenceRef: 'synthetic-checkpoint-only' },
  };
  assert.equal(verifySnapshotPlanInput(bytes, context).status, 'verified');
  assert.equal(verifySnapshotPlanInput(bytes, { ...context, pinnedSource: { ...context.pinnedSource, sha256: '0'.repeat(64) } }).reason, 'pinned-digest-mismatch');
  const truncated = Buffer.from(JSON.stringify({ manifest: { matchCount: 3, distinctSourceRecords: 2 }, matches: JSON.parse(bytes).matches }));
  const truncatedDigest = createHash('sha256').update(truncated).digest('hex');
  assert.equal(verifySnapshotPlanInput(truncated, { ...context, pinnedSource: { ...context.pinnedSource, sha256: truncatedDigest },
    recoveryCheckpoint: { status: 'verified', snapshotSha256: truncatedDigest, evidenceRef: 'synthetic-checkpoint-only' } }).reason, 'snapshot-manifest-count-mismatch');
  assert.equal(verifySnapshotPlanInput(bytes, { ...context, scopeApproval: undefined }).reason, 'read-dry-run-scope-not-confirmed');
  assert.equal(verifySnapshotPlanInput(bytes, { ...context, registry: { ...context.registry, status: 'incomplete' } }).reason, 'registry-crosswalk-incomplete');
  assert.equal(verifySnapshotPlanInput(bytes, { ...context, registry: { ...context.registry, held: new Set() } }).reason, 'registry-crosswalk-incomplete');
  assert.equal(verifySnapshotPlanInput(bytes, { ...context, recoveryCheckpoint: undefined }).reason, 'recovery-checkpoint-unverified');
});

const expected = [
  ['first', 'accepted'],
  ['exact-replay', 'replay'],
  ['changed-bytes', 'receipt-conflict'],
  ['second-source', 'accepted'],
  ['correction', 'accepted'],
  ['stale-correction', 'quarantined', 'revision-conflict'],
  ['unproven-link', 'quarantined', 'insufficient-match-evidence'],
  ['unknown-time', 'quarantined', 'insufficient-match-evidence'],
  ['unknown-membership', 'quarantined', 'insufficient-match-evidence'],
  ['outside-membership', 'quarantined', 'insufficient-match-evidence'],
  ['ambiguous-account', 'quarantined', 'identity-conflict'],
  ['unknown-outcome', 'incomplete'],
  ['archive-rights', 'rejected', 'archive-rights-unconfirmed'],
  ['invalid-time', 'quarantined', 'invalid-match-timestamp'],
  ['checksum-mismatch', 'quarantined', 'checksum-mismatch'],
  ['suppressed-source', 'suppressed', 'synthetic-source-suppression'],
];

test('synthetic migration command reports one disposition per delivery with evidence', () => {
  const command = fileURLToPath(new URL('./support/persistence/historical-migration-dry-run.mjs', import.meta.url));
  const output = execFileSync(process.execPath, [command], { encoding: 'utf8' });
  const report = JSON.parse(output);
  assert.equal(report.mode, 'synthetic-only');
  assert.deepEqual(report.rows.map(({ label, status, reason }) => reason ? [label, status, reason] : [label, status]), expected);
  assert.deepEqual(report.counts, {
    accepted: 3, replay: 1, 'receipt-conflict': 1, quarantined: 8, incomplete: 1, rejected: 1, suppressed: 1,
  });
  const rows = new Map(report.rows.map(row => [row.label, row]));
  assert.equal(rows.get('first').stableKey, rows.get('changed-bytes').stableKey);
  assert.notEqual(rows.get('first').payloadDigest, rows.get('changed-bytes').payloadDigest);
  assert.equal(rows.get('first').receiptId, rows.get('exact-replay').receiptId);
  assert.equal(rows.get('first').processingKey, rows.get('exact-replay').processingKey);
  assert.deepEqual(rows.get('first').evidence[0].membership, {
    status: 'confirmed', membershipPeriodId: 'synthetic-period-0', revision: 3,
    evidenceRef: 'start-proof:0;end-proof:0',
  });
  assert.equal(rows.get('unknown-time').evidence[0].identity.reason, 'match-time-unknown');
  assert.equal(rows.get('unknown-membership').evidence[0].membership.reason, 'missing-or-uncertain-dates');
  assert.equal(rows.get('outside-membership').evidence[0].membership.reason, 'outside-confirmed-periods');
  assert.equal(rows.get('ambiguous-account').evidence[0].identity.reason, 'overlapping-account-assignments');
  assert.equal(rows.get('checksum-mismatch').receiptId, undefined);
  assert.notEqual(rows.get('checksum-mismatch').expectedDigest, rows.get('checksum-mismatch').payloadDigest);
  assert.equal(output.includes('SameNick'), false);
  assert.deepEqual(rows.get('suppressed-source'), { label: 'suppressed-source', status: 'suppressed', reason: 'synthetic-source-suppression' });
});

test('verified backup restores exact import state and delivers only current contribution revisions', async () => {
  const report = await runSyntheticHistoricalMigration();
  assert.equal(report.verification.status, 'verified');
  assert.deepEqual(report.restored, report.beforeBackup);
  assert.deepEqual(report.afterReplay, report.restored);
  assert.equal(report.replay.status, 'replay');
  assert.equal(report.replay.prior.canonicalRevision, 'r2');
  assert.equal(report.replay.receiptId, report.rows.find(row => row.label === 'correction').receiptId);
  assert.equal(report.restored.receipts.length, 11, 'suppressed fixture never creates an import receipt');
  assert.deepEqual(report.restored.outbox.map(row => row.state), Array(4).fill('pending'));
  assert.deepEqual(report.delivery.map(row => row.outcome), ['superseded', 'superseded', 'delivered', 'delivered']);

  const canonical = new Map(report.final.canonical);
  assert.deepEqual([...canonical.keys()], ['synthetic-match-a', 'synthetic-match-unknown-outcome']);
  const corrected = canonical.get('synthetic-match-a');
  assert.equal(corrected.revision, 'r2');
  assert.equal(corrected.observation.map.value, 'de_mirage');
  assert.equal(corrected.observation.playedAt.value.value, '2023-04-12T18:00:00.000Z');
  assert.deepEqual(corrected.sourceAssociations.map(row => row.sourceId), ['synthetic-primary', 'synthetic-secondary']);
  assert.deepEqual(corrected.revisionEvidence.map(row => row.revision), ['r1', 'r1-linked', 'r2']);
  assert.equal(corrected.revisionEvidence.at(-1).evidenceRef, 'synthetic-review-correction');
  assert.equal(corrected.archiveDigest, report.rows.find(row => row.label === 'correction').payloadDigest);

  const current = report.final.contributions.filter(row => row.canonicalMatchId === 'synthetic-match-a');
  assert.equal(current.length, 10);
  assert.ok(current.every(row => row.revision === 'r2'));
  assert.equal(current.find(row => row.personId === 'synthetic-person-0').statistics.kills, 21);
  assert.equal(current.find(row => row.personId === 'synthetic-person-1').statistics.kills, undefined);
  assert.deepEqual(canonical.get('synthetic-match-unknown-outcome').observation.outcome, { status: 'unknown' });
  const unknown = report.final.contributions.filter(row => row.canonicalMatchId === 'synthetic-match-unknown-outcome');
  assert.equal(unknown.length, 10);
  assert.ok(unknown.every(row => row.outcome === 'unknown' && !row.eligible));
});
