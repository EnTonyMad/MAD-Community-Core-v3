import test from 'node:test';
import assert from 'node:assert/strict';
import { HistoricalImportRepository, preflightHistoricalImport, summarizeHistoricalImportPreflight } from '../modules/matches/src/persistence/historical-import-repository.ts';
import { InMemoryHistoricalImportTransactionBoundary } from '../modules/matches/src/testing/in-memory-historical-import-transaction.ts';
import { EXPECTED_FIRST_IMPORT, importInput } from './support/persistence/historical-import-fixtures.mjs';

function setup() {
  const boundary = new InMemoryHistoricalImportTransactionBoundary();
  let id = 0;
  const repository = new HistoricalImportRepository(boundary, () => `synthetic-import-${++id}`);
  return { boundary, repository };
}

test('no-write legacy preflight separates missing archive basis, ambiguous association, and existing canonical target', async () => {
  const { boundary } = setup();
  const before = await boundary.snapshot();
  const existingTarget = importInput({
    association: { status: 'accepted', canonicalMatchId: 'match-stable-opaque-1', expectedRevision: 'match-revision-1', evidenceRef: 'evidence:reviewed-source-link' },
    canonicalRevision: 'match-revision-2',
  });
  const existing = preflightHistoricalImport(existingTarget);
  assert.equal(existing.disposition, null);
  assert.equal(existing.association.status, 'accepted');
  if (existing.association.status === 'accepted') assert.equal(existing.association.expectedRevision, 'match-revision-1');
  assert.equal(existing.canonicalReadRecord?.matchId, 'match-stable-opaque-1');
  assert.equal(existing.canonicalReadRecord?.statisticalScope, 'unknown', 'the conservative input projection has no confirmed format/team eligibility');
  assert.equal(existing.canonicalReadRecord?.statistics, 'unknown');
  assert.deepEqual(existing.canonicalReadRecord?.sourceAssociations, [{
    sourceId: existingTarget.identity.sourceId,
    sourceRecordId: existingTarget.identity.sourceRecordId,
    sourceRecordVersion: existingTarget.identity.sourceRecordVersion,
    payloadDigest: existingTarget.identity.payloadDigest,
  }], 'preflight exposes the existing provenance reference without persisting it');

  const unknownOutcome = preflightHistoricalImport(importInput({
    observed: { ...importInput().observed, outcome: { status: 'unknown' } },
  }));
  assert.equal(unknownOutcome.canonicalReadRecord?.outcome, 'unknown');
  assert.equal(unknownOutcome.canonicalReadRecord?.statistics, 'unknown', 'unknown result never becomes a zero or a loss');

  const noArchiveBasis = preflightHistoricalImport(importInput({
    admission: { ...importInput().admission, archiveRights: 'unknown' },
  }));
  assert.deepEqual(noArchiveBasis.disposition, { status: 'rejected', reason: 'archive-rights-unconfirmed' });

  const ambiguous = preflightHistoricalImport(importInput({
    association: { status: 'quarantine', reason: 'insufficient-match-evidence' },
  }));
  assert.deepEqual(ambiguous.disposition, { status: 'quarantined', reason: 'insufficient-match-evidence' });

  const summary = summarizeHistoricalImportPreflight([existing, unknownOutcome, noArchiveBasis, ambiguous]);
  assert.equal(summary.total, 4);
  assert.equal(summary.staticInputChecksPassed, 2, 'static checks passing is not admission or authorization to write');
  assert.equal(summary.nonAdmissionReasons['archive-rights-unconfirmed'], 1);
  assert.equal(summary.nonAdmissionReasons['insufficient-match-evidence'], 1);
  assert.equal(summary.statisticalEligibility.statisticalScope.unknown, 2);
  assert.equal(summary.statisticalEligibility.statisticalScope.notEvaluated, 2);
  assert.equal(summary.statisticalEligibility.statistics.unknown, 2);
  assert.equal(summary.statisticalEligibility.statistics.notEvaluated, 2);
  assert.deepEqual(summary.checksNotPerformedByThisHelper, {
    purposeSpecificRights: 4, currentReceiptState: 4, currentSourceAssociation: 4,
    currentSuppression: 4, currentCanonicalRevision: 4,
  });
  assert.equal(summary.writes, 0);
  assert.equal(/sourceId|sourceRecordId|recordId|personId|matchId|evidenceRef|payloadDigest/i.test(JSON.stringify(summary)), false, 'summary contains no row, source, or evidence identifiers');

  assert.deepEqual(await boundary.snapshot(), before, 'read-only preflight writes no receipts, dispositions, or canonical rows');
});

test('synthetic historical import normalizes provenance and keeps unknown participants unknown', async () => {
  const { boundary, repository } = setup();
  const result = await repository.ingest(importInput());
  assert.deepEqual({ status: result.status, receiptId: result.receiptId, processingKey: result.processingKey, canonicalMatchId: result.canonicalMatchId, canonicalRevision: result.canonicalRevision }, EXPECTED_FIRST_IMPORT);
  const saved = await boundary.snapshot();
  assert.equal(saved.receipts.length, 1);
  assert.equal(saved.canonical.get('match-stable-opaque-1').revision, 'match-revision-1');
  assert.equal(saved.canonical.get('match-stable-opaque-1').observation.participants[2].personId, null);
  assert.equal(saved.canonical.get('match-stable-opaque-1').observation.participants[2].identity, 'unknown');
  assert.equal(saved.canonical.get('match-stable-opaque-1').observation.participants[2].nicknameEvidence, 'SameNick');
});

test('unknown result remains incomplete; invalid, conflict and unreviewed association never become canonical', async () => {
  const { boundary, repository } = setup();
  const unknown = importInput({ identity: { ...importInput().identity, sourceRecordId: 'unknown-result', payloadDigest: 'sha256:unknown' }, observed: { ...importInput().observed, source: { sourceId: 'source-synthetic-a', sourceRecordId: 'unknown-result' }, outcome: { status: 'unknown' } }, association: { status: 'accepted', canonicalMatchId: 'match-unknown', expectedRevision: null, evidenceRef: 'evidence:match' }, canonicalRevision: 'revision-1' });
  const incomplete = await repository.ingest(unknown);
  assert.equal(incomplete.status, 'incomplete');
  assert.deepEqual((await boundary.snapshot()).canonical.get('match-unknown').observation.outcome, { status: 'unknown' });

  const unreviewed = await repository.ingest(importInput({ identity: { ...importInput().identity, sourceRecordId: 'similar-nickname', payloadDigest: 'sha256:nick' }, observed: { ...importInput().observed, source: { sourceId: 'source-synthetic-a', sourceRecordId: 'similar-nickname' }, participants: [{ personId: null, identity: 'unknown', nicknameEvidence: 'SameNick' }] }, association: { status: 'quarantine', reason: 'insufficient-match-evidence' } }));
  assert.equal(unreviewed.status, 'quarantined');
  assert.equal(unreviewed.reason, 'insufficient-match-evidence');

  const invalid = await repository.ingest(importInput({ identity: { ...importInput().identity, sourceRecordId: 'invalid', payloadDigest: 'sha256:invalid' }, observed: { ...importInput().observed, source: { sourceId: 'source-synthetic-a', sourceRecordId: 'invalid' }, participants: [{ personId: null, identity: 'confirmed' }] } }));
  assert.equal(invalid.status, 'quarantined');
  assert.equal(invalid.reason, 'invalid-structure');
  const saved = await boundary.snapshot();
  assert.equal(saved.canonical.has('similar-nickname'), false);
  assert.equal(saved.canonical.has('invalid'), false);
  assert.equal(saved.canonical.size, 1);
});

test('replay is idempotent; same receipt key with different digest conflicts; source version stays separate', async () => {
  const { boundary, repository } = setup();
  const first = await repository.ingest(importInput());
  const replay = await repository.ingest(importInput());
  assert.equal(replay.status, 'replay');
  if (replay.status === 'replay') {
    assert.equal(replay.prior.canonicalRevision, 'match-revision-1');
    assert.equal(replay.processingKey, first.processingKey, 'same material and processing versions preserve the processing key');
  }
  const conflict = await repository.ingest(importInput({ identity: { ...importInput().identity, payloadDigest: 'sha256:changed-bytes' }, archiveDigest: 'sha256:changed-bytes' }));
  assert.equal(conflict.status, 'receipt-conflict');
  if (conflict.status === 'receipt-conflict') assert.deepEqual([conflict.acceptedDigest, conflict.incomingDigest], ['sha256:bytes-a', 'sha256:changed-bytes']);
  const newVersion = await repository.ingest(importInput({ identity: { ...importInput().identity, sourceRecordVersion: 'upstream-revision-8', payloadDigest: 'sha256:bytes-b' }, archiveDigest: 'sha256:bytes-b', association: { status: 'accepted', canonicalMatchId: 'match-stable-opaque-1', expectedRevision: 'match-revision-1', evidenceRef: 'evidence:reviewed-change' }, canonicalRevision: 'match-revision-2' }));
  assert.equal(newVersion.status, 'incomplete');
  if (newVersion.status === 'incomplete') assert.equal(newVersion.canonicalRevision, 'match-revision-2');
  const saved = await boundary.snapshot();
  assert.equal(saved.receipts.length, 2);
  assert.equal(saved.canonical.get('match-stable-opaque-1').revision, 'match-revision-2');
  assert.equal(first.canonicalRevision, 'match-revision-1');

  const stale = await repository.ingest(importInput({ identity: { ...importInput().identity, sourceRecordVersion: 'upstream-revision-9', payloadDigest: 'sha256:bytes-c' }, archiveDigest: 'sha256:bytes-c', association: { status: 'accepted', canonicalMatchId: 'match-stable-opaque-1', expectedRevision: 'match-revision-1', evidenceRef: 'evidence:reviewed-stale' }, canonicalRevision: 'match-revision-3' }));
  assert.equal(stale.status, 'quarantined');
  assert.equal(stale.reason, 'revision-conflict');
  assert.equal((await boundary.snapshot()).canonical.get('match-stable-opaque-1').revision, 'match-revision-2');
});

test('independent source record supporting an existing canonical match requires explicit link evidence', async () => {
  const { boundary, repository } = setup();
  await repository.ingest(importInput());
  const second = await repository.ingest(importInput({ identity: { sourceId: 'source-synthetic-b', sourceRecordId: 'record-other-99', sourceRecordVersion: 'v1', reliableVersion: true, payloadDigest: 'sha256:bytes-other' }, admission: { sourceId: 'source-synthetic-b', descriptorRevision: 'terms-r1', allowed: true, archiveRights: 'confirmed', purpose: 'historical-mad-match', retentionClass: 'permitted-match-archive' }, observed: { ...importInput().observed, source: { sourceId: 'source-synthetic-b', sourceRecordId: 'record-other-99' } }, association: { status: 'quarantine', reason: 'insufficient-match-evidence' } }));
  assert.equal(second.status, 'quarantined');
  assert.equal((await boundary.snapshot()).receipts.length, 2);
  assert.equal((await boundary.snapshot()).canonical.size, 1);
});

test('replay records its ordered source position without replaying canonical effects', async () => {
  const { boundary, repository } = setup();
  const first = await repository.ingest(importInput({ sourcePosition: { sourceId: 'source-synthetic-a', sequence: 1 } }));
  const replay = await repository.ingest(importInput({ sourcePosition: { sourceId: 'source-synthetic-a', sequence: 2 } }));
  assert.equal(first.status, 'incomplete');
  assert.equal(replay.status, 'replay');
  const saved = await boundary.snapshot();
  assert.equal(saved.receipts.length, 1);
  assert.equal(saved.canonical.size, 1);
  assert.equal(saved.canonical.get('match-stable-opaque-1').revision, 'match-revision-1');
  assert.deepEqual(saved.sourcePositions, [
    { sourceId: 'source-synthetic-a', sequence: 1, disposition: 'incomplete' },
    { sourceId: 'source-synthetic-a', sequence: 2, disposition: 'replay' },
  ]);
  await assert.rejects(repository.ingest(importInput({
    identity: { ...importInput().identity, sourceRecordId: 'another-record', payloadDigest: 'sha256:another-record' },
    observed: { ...importInput().observed, source: { sourceId: 'source-synthetic-a', sourceRecordId: 'another-record' } },
    sourcePosition: { sourceId: 'source-synthetic-a', sequence: 2 },
  })), /source position already has a different receipt/);
  assert.equal((await boundary.snapshot()).canonical.get('match-stable-opaque-1').revision, 'match-revision-1');
});

test('transaction exception rolls back staged receipt and canonical state', async () => {
  const { boundary } = setup();
  await assert.rejects(boundary.run(async tx => {
    await tx.recordDisposition({ identity: importInput().identity, receiptId: 'r', processingKey: 'p', result: { status: 'quarantined', receiptId: 'r', processingKey: 'p', reason: 'invalid-structure' } });
    throw new Error('synthetic interruption before commit');
  }), /synthetic interruption/);
  const saved = await boundary.snapshot();
  assert.equal(saved.receipts.length, 0);
  assert.equal(saved.canonical.size, 0);
});
