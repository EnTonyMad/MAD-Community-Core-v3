import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { isRecoveryPinReady, RECOVERY_OPERATOR_PIN, recoverySourceCommitment, verifyPinnedRecoverySources } from '../tools/historical-archive-owner-guard.mjs';
import { createRecoveryCommitment, deriveRecoveryPairs, preserveRecoverySourceFacts, verifyOriginalReceiptCommitments } from '../tools/historical-identity-recovery-plan.mjs';

const digest = value => createHash('sha256').update(value, 'utf8').digest('hex');

test('recovery workflow is separately selected, commitment-bound, and closed until Dot pins the reviewed writer SHA', async () => {
  assert.equal(isRecoveryPinReady({ ...RECOVERY_OPERATOR_PIN, headSha: '' }), false,
    'an unfilled synthetic reviewed-writer SHA pin denies recovery');
  const workflow = await readFile(new URL('../.github/workflows/historical-archive-once.yml', import.meta.url), 'utf8');
  assert.match(workflow, /default:\s*legacy-import/);
  assert.match(workflow, /- recovery-dry-run/);
  assert.match(workflow, /- recovery-apply/);
  assert.match(workflow, /MAD22_RECOVERY_SCOPE_COMMITMENT: \$\{\{ inputs\.recovery_scope_commitment \}\}/);
  assert.match(workflow, /MAD22_RECOVERY_PLAN_DIGEST: \$\{\{ inputs\.recovery_plan_digest \}\}/);

  const pairs = [['legacy-a', 'steam-a'], ['legacy-b', 'steam-b']];
  const suppressions = [{ digestKind: 'legacy-source-id', subjectDigest: digest('suppressed') }];
  const derived = deriveRecoveryPairs([
    { member_id: 'legacy-b', steam_id64: 'steam-b' },
    { member_id: 'legacy-a', steam_id64: 'steam-a' },
    { member_id: 'already-mapped', steam_id64: 'steam-c' },
    { member_id: 'suppressed', steam_id64: 'steam-d' },
    { member_id: 'conflicted', steam_id64: 'steam-x' },
    { member_id: 'conflicted', steam_id64: 'steam-y' },
    { member_id: 'incomplete', steam_id64: 'steam-z' },
    { member_id: 'incomplete', steam_id64: null },
  ], new Set(['already-mapped']), suppressions, digest(JSON.stringify(pairs)));
  assert.deepEqual(derived, pairs, 'suppression precedes recovery identity derivation and conflicts are not selected');

  const entries = [{ sourceRecordId: 'record-a', canonicalKey: 'canonical-a',
    priorQuarantinedPayloadDigest: `sha256:${'a'.repeat(64)}`, recoveryPayloadDigest: `sha256:${'b'.repeat(64)}` }];
  const held = [['record-held', 'canonical-held', `sha256:${'c'.repeat(64)}`]];
  const tuples = entries.map(row => [row.sourceRecordId, row.canonicalKey, row.priorQuarantinedPayloadDigest, row.recoveryPayloadDigest]);
  const scope = digest(JSON.stringify(['d'.repeat(64), 'target-id', pairs, tuples, held]));
  const plan = createRecoveryCommitment({ snapshotSha256: 'd'.repeat(64), targetId: 'target-id', pairs, entries, held }, {
    scope,
    pairs: digest(JSON.stringify(pairs)),
    entries: digest(JSON.stringify(tuples)),
    held: digest(JSON.stringify(held)),
  });
  assert.equal(plan.scope, scope);
  assert.equal(plan.planDigest, digest(JSON.stringify([scope, tuples])));
  assert.throws(() => createRecoveryCommitment({ snapshotSha256: 'd'.repeat(64), targetId: 'target-id', pairs,
    entries: [{ ...entries[0], recoveryPayloadDigest: `sha256:${'e'.repeat(64)}` }], held }, {
    scope, pairs: digest(JSON.stringify(pairs)), entries: digest(JSON.stringify(tuples)), held: digest(JSON.stringify(held)),
  }), /commitment mismatch/);

  const receipts = Array.from({ length: 397 }, (_, index) => ({
    sourceRecordId: `record-${String(index).padStart(3, '0')}`,
    payloadDigest: `sha256:${String(index).padStart(64, '0')}`,
    disposition: 'quarantined',
  }));
  const sorted = [...receipts].sort((left, right) => left.sourceRecordId < right.sourceRecordId ? -1 : 1);
  const receiptCommitment = digest(sorted.map(row => `${row.sourceRecordId}=${row.payloadDigest}`).join('|'));
  assert.equal(verifyOriginalReceiptCommitments(receipts, {
    originalReceipts: receiptCommitment,
    originalSourceIds: digest(sorted.map(row => row.sourceRecordId).join('|')),
  }), true);
  assert.notEqual(receiptCommitment, digest(sorted.map(row => `${row.sourceRecordId}|${row.payloadDigest}`).join('|')),
    'the original receipt commitment uses sourceRecordId=payloadDigest before the | row separator');
  assert.equal(verifyOriginalReceiptCommitments([...receipts.slice(1), { ...receipts[0], disposition: 'accepted' }], {
    originalReceipts: receiptCommitment,
    originalSourceIds: digest(sorted.map(row => row.sourceRecordId).join('|')),
  }), false, 'changed receipt disposition fails closed');
});

test('recovery preserves source-confirmed normalized facts while strict scope stays unknown', () => {
  const input = { observed: { participants: [{ statistics: { kills: 9, deaths: 4, assists: 2 } }] } };
  const record = { statisticalScope: 'eligible', participants: [{ personId: 'synthetic-person', statistics: { kills: 9, deaths: 4, assists: 2 } }] };
  const recovered = preserveRecoverySourceFacts(input, {
    mode: 'mad', historicalEligibility: 'eligible-historical', score: { sides: [13, 7] },
    participants: [{ teamNumber: 1, result: 'win' }],
  }, record);
  assert.deepEqual(recovered.canonicalReadRecord.sourceScoreSides, [13, 7]);
  assert.equal(recovered.canonicalReadRecord.sourceMode, 'mad');
  assert.deepEqual(recovered.canonicalReadRecord.score.sides.map(side => side.score), [13, 7]);
  assert.equal(recovered.canonicalReadRecord.mode, 'mad');
  assert.equal(recovered.canonicalReadRecord.historicalEligibility, 'eligible');
  assert.equal(recovered.canonicalReadRecord.statisticalScope, 'unknown');
  assert.deepEqual(recovered.canonicalReadRecord.participants[0], {
    personId: 'synthetic-person', statistics: { kills: 9, deaths: 4, assists: 2 }, sourceTeamNumber: 1, sourceResult: 'win', teamNumber: 1, result: 'win',
  });
  const ambiguous = preserveRecoverySourceFacts(input, { ...({}), historicalEligibility: 'mixed-sides-conflict', participants: [{}] }, record);
  assert.equal(ambiguous.canonicalReadRecord.historicalEligibility, 'unknown');
  assert.equal(ambiguous.canonicalReadRecord.statisticalScope, 'unknown');
});

test('recovery source integrity pin is separate from PR CI and covers integrated operator files', async () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const commitment = await recoverySourceCommitment(root);
  const pin = { ...RECOVERY_OPERATOR_PIN, headSha: 'a'.repeat(40), recoverySourceCommitment: commitment };
  assert.equal(isRecoveryPinReady(pin), true);
  assert.equal(await verifyPinnedRecoverySources(root, pin), true);
  assert.equal(await verifyPinnedRecoverySources(root, { ...pin, recoverySourceCommitment: '0'.repeat(64) }), false);
});

test('public and repository archive coverage require the exact live recovery association', async () => {
  const repository = await readFile(new URL('../modules/matches/src/persistence/d1-match-read-repository.ts', import.meta.url), 'utf8');
  const worker = await readFile(new URL('../apps/api/src/preview-worker.ts', import.meta.url), 'utf8');
  for (const source of [repository, worker]) {
    assert.match(source, /recovery_receipt\.disposition IN \('accepted', 'incomplete'\)/);
    assert.match(source, /recovery_association\.source_record_version = recovery_receipt\.source_record_version/);
    assert.match(source, /current_canonical\.revision = recovery_receipt\.payload_digest/);
    assert.match(source, /recovery_receipt\.source_record_version LIKE 'recovery-v1:sha256:%'/);
  }
});

 test('recovery obtains scoped admission and fixes source version before canonical static preflight', async () => {
  const operator = await readFile(new URL('../tools/mad22-historical-archive-once.mjs', import.meta.url), 'utf8');
  const version = operator.indexOf('sourceRecordVersion: recoveryVersionPrefix');
  const admission = operator.indexOf('const recoveryAdmission = await admissions.readRecoveryAdmission');
  const preflight = operator.indexOf('const canonicalPreflight = importOps.preflightHistoricalImport(admittedInput)');
  assert.ok(version >= 0 && admission > version && preflight > admission);
  assert.ok(!operator.includes('preflightHistoricalImport(input)'));
});
