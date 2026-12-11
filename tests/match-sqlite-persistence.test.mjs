import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { SqlitePersistenceTestAdapter } from './support/persistence/sqlite-reference-adapter.mjs';
import { UnifiedImportScenario, contributionsForCanonical } from './support/persistence/unified-import-scenario.mjs';
import { unifiedInput, UNIFIED_EXPECTED } from './support/persistence/unified-import-fixtures.mjs';

const HANDLER = 'synthetic-statistics-projector-v1';

function openScenario(path) {
  const adapter = new SqlitePersistenceTestAdapter(path);
  const scenario = new UnifiedImportScenario({
    allocateId: randomUUID,
    importTransactions: adapter,
    statisticsTransactions: adapter,
    autoProjectStatistics: false,
  });
  return { adapter, scenario };
}

function scratch(t) {
  const directory = mkdtempSync(join(tmpdir(), 'mad-persistence-contract-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return { directory, database: join(directory, 'synthetic.sqlite') };
}

async function deliver(adapter, options = {}) {
  return adapter.drainOutbox(HANDLER, contributionsForCanonical, options);
}

test('synthetic persistent import survives rollback, process restart and receipt replay', async t => {
  const { database } = scratch(t);
  let { adapter, scenario } = openScenario(database);
  adapter.failBeforeCommitOnce();
  await assert.rejects(scenario.ingest(unifiedInput()), /synthetic interruption before commit/);
  assert.deepEqual(adapter.manifest(), { receipts: 0, canonical: 0, outbox: 0, contributions: 0, revisions: [] });

  const first = await scenario.ingest(unifiedInput());
  assert.equal(first.status, UNIFIED_EXPECTED.first.status);
  assert.equal((await scenario.snapshot()).canonical.get('match-stable-opaque-unified').revision, UNIFIED_EXPECTED.first.revision);
  const pendingRead = await scenario.readMatch('match-stable-opaque-unified');
  assert.equal(pendingRead.statistics, 'unknown', 'read view does not claim a current projection before outbox delivery');
  assert.deepEqual((await deliver(adapter)).map(item => item.outcome), ['delivered']);
  assert.equal(adapter.allContributions('match-stable-opaque-unified').length, 10);
  adapter.close();

  const childScript = `
    import { SqlitePersistenceTestAdapter } from './tests/support/persistence/sqlite-reference-adapter.mjs';
    import { UnifiedImportScenario } from './tests/support/persistence/unified-import-scenario.mjs';
    const adapter = new SqlitePersistenceTestAdapter(${JSON.stringify(database)});
    const scenario = new UnifiedImportScenario({ importTransactions: adapter, statisticsTransactions: adapter, autoProjectStatistics: false });
    await scenario.reloadReadPort();
    const profile = await scenario.readProfile('person-a');
    const snapshot = await adapter.snapshot();
    console.log(JSON.stringify({ revision: snapshot.canonical.get('match-stable-opaque-unified').revision, receipts: snapshot.results.length, profile: profile.status === 'found' ? { matches: profile.fields.statistics.matches, kills: profile.fields.statistics.kills } : profile.status }));
    adapter.close();
  `;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', childScript], { cwd: process.cwd(), encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(JSON.parse(child.stdout.trim()), { revision: 'match-r1', receipts: 1, profile: { matches: 1, kills: 18 } });

  ({ adapter, scenario } = openScenario(database));
  assert.equal((await scenario.ingest(unifiedInput())).status, UNIFIED_EXPECTED.replay.status);
  assert.equal(adapter.manifest().receipts, 1);
  assert.equal(adapter.outboxState().length, 1);
  assert.equal(adapter.allContributions('match-stable-opaque-unified').length, 10);
  adapter.close();
});

test('durable correction outbox retries idempotently and rejects stale revision writes', async t => {
  const { database } = scratch(t);
  let { adapter, scenario } = openScenario(database);
  await scenario.ingest(unifiedInput());
  await deliver(adapter);
  const correction = unifiedInput({ version: 'upstream-r2', digest: 'sha256:synthetic-content-r2', revision: 'match-r2', expectedRevision: 'match-r1', kills: 21, associationEvidence: 'evidence:confirmed-correction' });

  adapter.failAfterCommitOnce();
  await assert.rejects(scenario.ingest(correction), /synthetic lost acknowledgement after commit/);
  assert.equal((await adapter.snapshot()).canonical.get('match-stable-opaque-unified').revision, 'match-r2');
  adapter.close();

  ({ adapter, scenario } = openScenario(database));
  assert.equal((await scenario.ingest(correction)).status, 'replay', 'retry reads the committed receipt instead of applying a second revision');
  assert.deepEqual(adapter.outboxState().map(row => [row.revision, row.state]), [['match-r1', 'delivered'], ['match-r2', 'pending']]);
  await scenario.reloadReadPort();
  const guarded = await scenario.readProfile('person-a');
  assert.equal(guarded.status, 'found');
  if (guarded.status === 'found') assert.equal(guarded.fields.statistics?.matches, 0, 'old contributions are not read against a newer canonical revision');

  adapter.failBeforeCommitOnce();
  assert.equal((await deliver(adapter))[0].outcome, 'interrupted');
  assert.equal(adapter.allContributions('match-stable-opaque-unified')[0].revision, 'match-r1', 'failed projection transaction rolls back');
  adapter.close();

  ({ adapter, scenario } = openScenario(database));
  assert.deepEqual((await deliver(adapter)).map(item => item.outcome), ['delivered']);
  assert.equal(adapter.outboxState().at(-1).state, 'delivered');
  assert.equal(adapter.allContributions('match-stable-opaque-unified').length, 10);
  assert.equal(adapter.allContributions('match-stable-opaque-unified').find(row => row.personId === 'person-a').statistics.kills, 21);
  await scenario.reloadReadPort();
  const current = await scenario.readProfile('person-a');
  assert.equal(current.status, 'found');
  if (current.status === 'found') assert.equal(current.fields.statistics?.kills, 21);

  const stale = unifiedInput({ version: 'upstream-r3', digest: 'sha256:synthetic-content-r3', revision: 'match-r3', expectedRevision: 'match-r1', kills: 99, associationEvidence: 'evidence:confirmed-correction' });
  assert.equal((await scenario.ingest(stale)).status, 'quarantined');
  assert.equal((await scenario.snapshot()).canonical.get('match-stable-opaque-unified').revision, 'match-r2');
  assert.equal(adapter.outboxState().length, 2);
  assert.equal((await scenario.ingest(correction)).status, 'replay');
  assert.equal(adapter.manifest().receipts, 3, 'the stale correction has a durable quarantine receipt');
  adapter.close();
});

test('SQLite test backup captures a consistent synthetic receipt, canonical and projection point', async t => {
  const { directory, database } = scratch(t);
  const backupPath = join(directory, 'synthetic-backup.sqlite');
  const { adapter, scenario } = openScenario(database);
  await scenario.ingest(unifiedInput());
  await deliver(adapter);
  const backup = adapter.backupTo(backupPath);
  assert.equal(SqlitePersistenceTestAdapter.verifyBackup(backupPath, backup).status, 'verified');
  assert.deepEqual({ ...backup.manifest, revisions: backup.manifest.revisions.map(row => ({ ...row })) }, { receipts: 1, canonical: 1, outbox: 1, contributions: 10, revisions: [{ match_id: 'match-stable-opaque-unified', revision: 'match-r1' }] });

  const restored = openScenario(backupPath);
  await restored.scenario.reloadReadPort();
  const profile = await restored.scenario.readProfile('person-a');
  assert.equal(profile.status, 'found');
  if (profile.status === 'found') assert.equal(profile.fields.statistics?.kills, 18);
  await scenario.ingest(unifiedInput({ version: 'upstream-r2', digest: 'sha256:synthetic-content-r2', revision: 'match-r2', expectedRevision: 'match-r1', kills: 21, associationEvidence: 'evidence:confirmed-correction' }));
  assert.equal((await restored.scenario.snapshot()).canonical.get('match-stable-opaque-unified').revision, 'match-r1', 'restored point is isolated from later source writes');
  restored.adapter.close();
  adapter.close();
});
