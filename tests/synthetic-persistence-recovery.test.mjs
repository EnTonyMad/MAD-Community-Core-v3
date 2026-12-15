import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createVerifiedRecoveryCopy } from '../tools/synthetic-persistence-recovery.mjs';
import { SqlitePersistenceTestAdapter } from './support/persistence/sqlite-reference-adapter.mjs';
import { UnifiedImportScenario, contributionsForCanonical } from './support/persistence/unified-import-scenario.mjs';
import { unifiedInput } from './support/persistence/unified-import-fixtures.mjs';

test('recovery command verifies an independent synthetic copy and preserves canonical, outbox and suppression', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'mad-safe-recovery-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const sourcePath = join(directory, 'source.sqlite');
  const copyPath = join(directory, 'recovery.sqlite');
  const adapter = new SqlitePersistenceTestAdapter(sourcePath);
  const scenario = new UnifiedImportScenario({ allocateId: randomUUID, importTransactions: adapter, statisticsTransactions: adapter, autoProjectStatistics: false });
  const accepted = await scenario.ingest(unifiedInput());
  await adapter.drainOutbox('synthetic-recovery-handler', contributionsForCanonical);
  await adapter.suppressContribution({ personId: 'person-a', matchId: accepted.canonicalMatchId, reason: 'synthetic-dp06-request' });
  const conflict = await scenario.ingest(unifiedInput({ digest: 'sha256:synthetic-recovery-conflict', version: 'upstream-r1' }));
  assert.equal(conflict.status, 'receipt-conflict');

  const sourceBefore = JSON.parse(JSON.stringify(adapter.manifest()));
  const command = fileURLToPath(new URL('../tools/synthetic-persistence-recovery.mjs', import.meta.url));
  const result = JSON.parse(execFileSync(process.execPath, [command, sourcePath, copyPath], { encoding: 'utf8' }));
  assert.equal(result.integrity, 'ok');
  assert.deepEqual(result.manifest, sourceBefore);
  assert.deepEqual(JSON.parse(JSON.stringify(adapter.manifest())), sourceBefore, 'backup leaves source state intact');
  assert.throws(() => createVerifiedRecoveryCopy(sourcePath, copyPath), /destination already exists/);

  adapter.close();
  const recovered = new SqlitePersistenceTestAdapter(copyPath);
  const recoveredScenario = new UnifiedImportScenario({ allocateId: randomUUID, importTransactions: recovered, statisticsTransactions: recovered, autoProjectStatistics: false });
  assert.equal((await recoveredScenario.ingest(unifiedInput())).status, 'replay');
  const canonical = (await recovered.snapshot()).canonical.get(accepted.canonicalMatchId);
  assert.equal(canonical.revision, accepted.canonicalRevision);
  assert.deepEqual(recovered.outboxState().map(row => row.state), ['delivered']);
  await recovered.run(async transaction => transaction.replaceContributionsForMatch(
    accepted.canonicalMatchId, canonical.revision, contributionsForCanonical(accepted.canonicalMatchId, canonical),
  ));
  assert.equal(recovered.allContributions(accepted.canonicalMatchId).length, 9);
  assert.equal(recovered.allContributions(accepted.canonicalMatchId).some(row => row.personId === 'person-a'), false);
  const correction = unifiedInput({ version: 'upstream-r2', digest: 'sha256:synthetic-content-r2', revision: 'match-r2', expectedRevision: accepted.canonicalRevision, kills: 21, associationEvidence: 'evidence:confirmed-correction' });
  const corrected = await recoveredScenario.ingest(correction);
  assert.equal(corrected.status, 'accepted');
  await recovered.drainOutbox('synthetic-recovery-handler', contributionsForCanonical);
  assert.equal((await recovered.snapshot()).canonical.get(accepted.canonicalMatchId).revision, 'match-r2');
  const afterCorrection = recovered.allContributions(accepted.canonicalMatchId);
  assert.equal(afterCorrection.length, 9);
  assert.equal(afterCorrection.some(row => row.personId === 'person-a'), false, 'a newer canonical revision cannot revive a suppressed contribution');
  assert.equal(afterCorrection.find(row => row.personId === 'person-b')?.revision, 'match-r2', 'the remaining contribution references the corrected canonical revision');
  const conflictingDelivery = await recoveredScenario.ingest(unifiedInput({ version: 'upstream-r2', digest: 'sha256:synthetic-content-conflict', revision: 'match-conflict', expectedRevision: 'match-r2', kills: 99, associationEvidence: 'evidence:confirmed-correction' }));
  assert.equal(conflictingDelivery.status, 'receipt-conflict');
  assert.equal((await recovered.snapshot()).canonical.get(accepted.canonicalMatchId).revision, 'match-r2', 'a conflicting delivery cannot change the restored canonical revision');
  assert.equal(recovered.allContributions(accepted.canonicalMatchId).find(row => row.personId === 'person-a'), undefined);
  recovered.close();
});
