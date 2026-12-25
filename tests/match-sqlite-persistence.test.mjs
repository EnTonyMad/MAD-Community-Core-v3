import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { SqlitePersistenceTestAdapter } from './support/persistence/sqlite-reference-adapter.mjs';
import { UnifiedImportScenario, contributionsForCanonical } from './support/persistence/unified-import-scenario.mjs';
import { unifiedInput, UNIFIED_EXPECTED } from './support/persistence/unified-import-fixtures.mjs';
import { assessMatch } from '../modules/matches/src/domain.ts';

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

function startWorker(source, args = []) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', source, ...args], { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const exited = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })));
  return {
    child,
    get stdout() { return stdout; },
    get stderr() { return stderr; },
    exited,
    waitFor(text) {
      if (stdout.includes(text)) return Promise.resolve();
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`worker did not emit ${text}; stderr=${stderr}`)), 5000);
        const onData = chunk => {
          if (!stdout.includes(text)) return;
          clearTimeout(timer);
          child.stdout.off('data', onData);
          resolve();
        };
        child.stdout.on('data', onData);
        child.once('exit', result => {
          clearTimeout(timer);
          child.stdout.off('data', onData);
          reject(new Error(`worker exited before ${text}: ${JSON.stringify(result)} ${stderr}`));
        });
      });
    },
  };
}

function outputJson(worker) {
  const line = worker.stdout.trim().split('\n').findLast(value => value.startsWith('{') || value.startsWith('['));
  assert.ok(line, `worker returned no JSON: ${worker.stdout}; stderr=${worker.stderr}`);
  return JSON.parse(line);
}

function killWorkersAfterTest(t, ...workers) {
  t.after(() => {
    for (const worker of workers) {
      if (worker.child.exitCode === null && worker.child.signalCode === null) worker.child.kill('SIGKILL');
    }
  });
}

async function deliver(adapter, options = {}) {
  return adapter.drainOutbox(HANDLER, contributionsForCanonical, options);
}

test('synthetic persistent import survives rollback, process restart and receipt replay', async t => {
  const { database } = scratch(t);
  let { adapter, scenario } = openScenario(database);
  adapter.failBeforeCommitOnce();
  await assert.rejects(scenario.ingest(unifiedInput()), /synthetic interruption before commit/);
  assert.deepEqual(adapter.manifest(), { receipts: 0, canonical: 0, outbox: 0, contributions: 0, suppressedContributions: 0, revisions: [] });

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

test('portable restore retains a suppressed contribution and rejects a source conflict without canonical changes', async t => {
  const { directory, database } = scratch(t);
  const { adapter, scenario } = openScenario(database);
  const first = await scenario.ingest(unifiedInput());
  await deliver(adapter);
  assert.equal(adapter.allContributions('match-stable-opaque-unified').length, 10);
  await adapter.suppressContribution({ personId: 'person-a', matchId: 'match-stable-opaque-unified', reason: 'synthetic-dp06-request' });
  assert.equal(adapter.allContributions('match-stable-opaque-unified').some(row => row.personId === 'person-a'), false);

  const beforeConflict = await adapter.snapshot();
  const conflict = await scenario.ingest(unifiedInput({
    digest: 'sha256:conflicting-synthetic-bytes',
    version: 'upstream-r1',
  }));
  assert.equal(conflict.status, 'receipt-conflict');
  assert.deepEqual(await adapter.snapshot(), beforeConflict, 'conflict records no receipt and changes no canonical row');

  const backupPath = join(directory, 'restore.sqlite');
  const backup = adapter.backupTo(backupPath);
  assert.equal(SqlitePersistenceTestAdapter.verifyBackup(backupPath, backup).status, 'verified');
  adapter.close();

  const restored = new SqlitePersistenceTestAdapter(backupPath);
  const restoredScenario = new UnifiedImportScenario({
    allocateId: randomUUID,
    importTransactions: restored,
    statisticsTransactions: restored,
    autoProjectStatistics: false,
  });
  assert.deepEqual(restored.suppressionState().map(row => ({ ...row })), [{
    personId: 'person-a', matchId: 'match-stable-opaque-unified', reason: 'synthetic-dp06-request',
  }]);
  const replay = await restoredScenario.ingest(unifiedInput());
  assert.equal(replay.status, 'replay');
  assert.deepEqual(await deliver(restored), [], 'delivered outbox task is not replayed after restore');
  assert.equal(restored.allContributions('match-stable-opaque-unified').length, 9);
  assert.equal(restored.allContributions('match-stable-opaque-unified').some(row => row.personId === 'person-a'), false);
  const canonical = (await restored.snapshot()).canonical.get('match-stable-opaque-unified');
  const repeatedProjection = await restored.run(async transaction => transaction.replaceContributionsForMatch(
    'match-stable-opaque-unified', canonical.revision,
    contributionsForCanonical('match-stable-opaque-unified', canonical),
  ));
  assert.equal(repeatedProjection, 'replaced', 'a repeated projection attempt uses the existing transaction contract');
  assert.equal(restored.allContributions('match-stable-opaque-unified').length, 9);
  assert.equal(restored.allContributions('match-stable-opaque-unified').some(row => row.personId === 'person-a'), false,
    'reprojection after restore does not revive suppressed contributions');
  assert.equal((await restored.snapshot()).canonical.get('match-stable-opaque-unified').revision, first.canonicalRevision);
  restored.close();
});

test('positioned import commits receipt and source position together and resumes only across contiguous dispositions', async t => {
  const { database } = scratch(t);
  let { adapter, scenario } = openScenario(database);
  adapter.failBeforeCommitOnce();
  await assert.rejects(scenario.ingest(unifiedInput({ sourcePosition: { sourceId: 'source-approved-synthetic', sequence: 1 } })), /synthetic interruption before commit/);
  assert.equal(adapter.sourcePosition('source-approved-synthetic'), 0);
  assert.equal(adapter.manifest().receipts, 0);

  const first = await scenario.ingest(unifiedInput({ sourcePosition: { sourceId: 'source-approved-synthetic', sequence: 1 } }));
  assert.equal(first.status, 'accepted');
  assert.equal(adapter.sourcePosition('source-approved-synthetic'), 1, JSON.stringify(adapter.sourcePositionRows('source-approved-synthetic')));
  const occupiedPosition = unifiedInput({
    recordId: 'different-at-position-1', matchId: 'match-position-conflict', revision: 'revision-conflict',
    sourcePosition: { sourceId: 'source-approved-synthetic', sequence: 1 },
  });
  await assert.rejects(scenario.ingest(occupiedPosition), /source position already has a different receipt/);
  assert.equal(adapter.manifest().canonical, 1, 'position collision rolls back canonical and receipt writes');
  const secondInput = unifiedInput({
    recordId: 'historic-record-2', version: 'upstream-r1', digest: 'sha256:synthetic-content-2',
    revision: 'match-r2', matchId: 'match-position-2', expectedRevision: null,
    associationEvidence: 'evidence:confirmed-association-2',
    sourcePosition: { sourceId: 'source-approved-synthetic', sequence: 3 },
  });
  adapter.failAfterCommitOnce();
  await assert.rejects(scenario.ingest(secondInput), /synthetic lost acknowledgement after commit/);
  assert.equal(adapter.sourcePosition('source-approved-synthetic'), 1, 'gap at sequence 2 prevents cursor advancement');
  assert.equal(adapter.manifest().canonical, 2);
  assert.equal(adapter.outboxState().length, 2);
  adapter.close();

  ({ adapter, scenario } = openScenario(database));
  assert.equal((await scenario.ingest(unifiedInput({ sourcePosition: { sourceId: 'source-approved-synthetic', sequence: 1 } }))).status, 'replay');
  assert.equal((await scenario.ingest(secondInput)).status, 'replay', 'restart resolves unknown commit outcome from the durable receipt');
  assert.equal(adapter.sourcePosition('source-approved-synthetic'), 1);
  assert.equal(adapter.manifest().canonical, 2);
  assert.equal(adapter.outboxState().length, 2, 'replay does not create a second outbox task');
  const gap = unifiedInput({
    recordId: 'historic-record-gap', version: 'upstream-r1', digest: 'sha256:synthetic-gap',
    revision: 'match-gap', matchId: 'match-position-gap', expectedRevision: null,
    associationEvidence: 'evidence:confirmed-gap',
    sourcePosition: { sourceId: 'source-approved-synthetic', sequence: 2 },
  });
  assert.equal((await scenario.ingest(gap)).status, 'accepted');
  assert.equal(adapter.sourcePosition('source-approved-synthetic'), 3);
  assert.equal(adapter.manifest().canonical, 3);
  assert.equal(adapter.outboxState().length, 3);
  const sourceConflict = unifiedInput({
    digest: 'sha256:positioned-source-conflict',
    sourcePosition: { sourceId: 'source-approved-synthetic', sequence: 4 },
  });
  assert.equal((await scenario.ingest(sourceConflict)).status, 'receipt-conflict');
  assert.equal(adapter.sourcePosition('source-approved-synthetic'), 4);
  assert.equal(adapter.manifest().canonical, 3, 'conflict is durably positioned without changing canonical state');
  assert.equal(adapter.outboxState().length, 3);
  adapter.close();

  ({ adapter } = openScenario(database));
  assert.equal(adapter.sourcePosition('source-approved-synthetic'), 4, 'contiguous source position survives SQLite restart');
  assert.equal(adapter.manifest().canonical, 3);
  adapter.close();
});

test('replay at a new source position advances once without repeating canonical or outbox effects', async t => {
  const { database } = scratch(t);
  let { adapter, scenario } = openScenario(database);
  const original = unifiedInput({ sourcePosition: { sourceId: 'source-approved-synthetic', sequence: 1 } });
  assert.equal((await scenario.ingest(original)).status, 'accepted');
  const canonicalBefore = await adapter.snapshot();
  const outboxBefore = adapter.outboxState();

  const replayAtTwo = unifiedInput({ sourcePosition: { sourceId: 'source-approved-synthetic', sequence: 2 } });
  assert.equal((await scenario.ingest(replayAtTwo)).status, 'replay');
  assert.equal(adapter.sourcePosition('source-approved-synthetic'), 2);
  assert.deepEqual(await adapter.snapshot(), canonicalBefore, 'replay position does not rewrite receipt or canonical state');
  assert.deepEqual(adapter.outboxState(), outboxBefore, 'replay position does not add outbox work');
  assert.equal((await scenario.ingest(replayAtTwo)).status, 'replay');
  assert.equal(adapter.sourcePosition('source-approved-synthetic'), 2, 'same source position is idempotent');

  const replayAtThree = unifiedInput({ sourcePosition: { sourceId: 'source-approved-synthetic', sequence: 3 } });
  adapter.failBeforeCommitOnce();
  await assert.rejects(scenario.ingest(replayAtThree), /synthetic interruption before commit/);
  assert.equal(adapter.sourcePosition('source-approved-synthetic'), 2, 'rollback does not advance a replay position');
  adapter.close();

  ({ adapter, scenario } = openScenario(database));
  assert.equal(adapter.sourcePosition('source-approved-synthetic'), 2, 'restart resumes at last contiguous terminal disposition');
  assert.equal((await scenario.ingest(replayAtThree)).status, 'replay');
  assert.equal(adapter.sourcePosition('source-approved-synthetic'), 3);
  assert.equal(adapter.manifest().canonical, 1);
  assert.equal(adapter.outboxState().length, 1);
  assert.equal(adapter.manifest().receipts, 1);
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
  const afterReplay = await adapter.snapshot();
  assert.equal(adapter.manifest().receipts, 3, 'the stale correction has a durable quarantine receipt');
  const stableRecordReceipts = afterReplay.receipts
    .map(receipt => ({ ...receipt, identity: JSON.parse(receipt.key) }))
    .filter(receipt => receipt.identity[0] === 'source-approved-synthetic' && receipt.identity[1] === 'historic-record-1');
  assert.deepEqual(stableRecordReceipts.map(receipt => [receipt.identity[3], receipt.payloadDigest, receipt.disposition]).sort(), [
    ['upstream-r1', 'sha256:synthetic-content-r1', 'accepted'],
    ['upstream-r2', 'sha256:synthetic-content-r2', 'accepted'],
    ['upstream-r3', 'sha256:synthetic-content-r3', 'quarantined'],
  ], 'revisions retain separate source-version/digest receipts and the stale claim remains quarantined');
  const latest = afterReplay.canonical.get('match-stable-opaque-unified');
  assert.equal(latest.revision, 'match-r2');
  assert.equal(latest.archiveReference, 'archive:historic-record-1:upstream-r2');
  assert.equal(latest.archiveDigest, 'sha256:synthetic-content-r2');
  assert.deepEqual(latest.sourceAssociations.map(({ sourceId, sourceRecordId }) => [sourceId, sourceRecordId]), [['source-approved-synthetic', 'historic-record-1']], 'stable source association is retained once across source revisions');
  assert.deepEqual(latest.revisionEvidence, [
    { revision: 'match-r1', evidenceRef: 'evidence:confirmed-association' },
    { revision: 'match-r2', evidenceRef: 'evidence:confirmed-correction' },
  ]);
  assert.deepEqual(adapter.outboxState().map(row => [row.revision, row.state]), [['match-r1', 'delivered'], ['match-r2', 'delivered']]);
  const currentContributions = adapter.allContributions('match-stable-opaque-unified');
  assert.equal(currentContributions.length, 10, 'replacement plus replay leaves one current contribution per identified player');
  assert.ok(currentContributions.every(row => row.revision === 'match-r2'));
  assert.equal(currentContributions.find(row => row.personId === 'person-a').statistics.kills, 21);
  const finalProfile = await scenario.readProfile('person-a');
  assert.equal(finalProfile.status, 'found');
  if (finalProfile.status === 'found') {
    assert.equal(finalProfile.fields.statistics?.matches, 1);
    assert.equal(finalProfile.fields.statistics?.kills, 21, 'read snapshot stays at one current match after replay');
  }
  adapter.close();
});

test('SQLite import preserves confirmed MAD membership with unknown outcome and records an ineligible current contribution', async t => {
  const { database } = scratch(t);
  const { adapter, scenario } = openScenario(database);
  const input = unifiedInput({ recordId: 'unknown-outcome-record', version: 'unknown-v1', digest: 'sha256:unknown-outcome', revision: 'unknown-match-r1', outcome: { status: 'unknown' } });
  input.association = { status: 'accepted', canonicalMatchId: 'match-unknown-outcome', expectedRevision: null, evidenceRef: 'evidence:confirmed-association' };

  const imported = await scenario.ingest(input);
  assert.equal(imported.status, 'incomplete', 'SQLite boundary matches the existing import transaction boundary');
  const canonical = (await adapter.snapshot()).canonical.get('match-unknown-outcome');
  assert.equal(canonical.revision, 'unknown-match-r1');
  const observation = canonical.observation;
  const assessment = assessMatch({
    format: { status: 'confirmed', value: 'CS2', evidenceRef: 'evidence:format' },
    teams: { status: 'confirmed', value: [{ teamId: 'mad', rosterSize: 5 }, { teamId: 'opponent', rosterSize: 5 }], evidenceRef: 'evidence:teams' },
    participants: observation.participants.map(person => ({
      personId: person.personId, identityStatus: person.identity, identityEvidenceRef: person.identityEvidenceRef ?? null,
      teamId: person.teamId ?? null, teamAssignment: person.teamId ? 'confirmed' : 'unknown', teamEvidenceRef: person.teamEvidenceRef ?? null,
      membershipAtMatch: person.membershipAtMatch ?? 'unknown', membershipEvidenceRef: person.membershipEvidenceRef ?? null,
    })),
    outcome: 'unknown', completeness: 'complete', concession: false,
  });
  assert.equal(assessment.madMatch, 'confirmed');
  assert.equal(assessment.statistics, 'unknown');
  assert.ok(assessment.reasons.includes('outcome-unknown'));

  await deliver(adapter);
  const contribution = adapter.allContributions('match-unknown-outcome').find(row => row.personId === 'person-a');
  assert.equal(contribution.revision, 'unknown-match-r1');
  assert.equal(contribution.outcome, 'unknown');
  assert.equal(contribution.eligible, false);
  assert.equal(contribution.statistics.kills, 18, 'observed player value stays preserved without becoming an eligible aggregate');
  await scenario.reloadReadPort();
  const match = await scenario.readMatch('match-unknown-outcome');
  assert.equal(match.revision, 'unknown-match-r1');
  assert.equal(match.outcome, 'unknown');
  assert.equal(match.statistics, 'unknown');
  assert.equal(match.participants.find(row => row.personId === 'person-a').statistics.kills, 18);
  const profile = await scenario.readProfile('person-a');
  assert.equal(profile.status, 'found');
  if (profile.status === 'found') {
    assert.equal(profile.fields.history?.[0]?.result, 'unknown');
    assert.equal(profile.fields.statistics?.matches, 0);
    assert.equal(profile.fields.statistics?.kills, null);
  }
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
  assert.deepEqual({ ...backup.manifest, revisions: backup.manifest.revisions.map(row => ({ ...row })) }, { receipts: 1, canonical: 1, outbox: 1, contributions: 10, suppressedContributions: 0, revisions: [{ match_id: 'match-stable-opaque-unified', revision: 'match-r1' }] });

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

test('failed BEGIN on a competing SQLite connection releases the adapter queue for retry', async t => {
  const { database } = scratch(t);
  const schema = new SqlitePersistenceTestAdapter(database, { busyTimeoutMs: 100 });
  schema.close();
  const lockerScript = `
    import { DatabaseSync } from 'node:sqlite';
    const db = new DatabaseSync(process.argv[1]);
    db.exec('BEGIN IMMEDIATE');
    console.log('LOCKED');
    setTimeout(() => { db.exec('ROLLBACK'); db.close(); }, 500);
  `;
  const locker = startWorker(lockerScript, [database]);
  killWorkersAfterTest(t, locker);
  await locker.waitFor('LOCKED');
  const clientScript = `
    import { SqlitePersistenceTestAdapter } from './tests/support/persistence/sqlite-reference-adapter.mjs';
    const adapter = new SqlitePersistenceTestAdapter(process.argv[1], { busyTimeoutMs: 100 });
    try { await adapter.run(async () => 'unreachable'); } catch (error) {
      if (!/locked|busy/i.test(error.message)) throw error;
      console.log('BEGIN_FAILED');
    }
    await new Promise(resolve => setTimeout(resolve, 700));
    const result = await adapter.run(async tx => tx.canonicalRevision('absent-match'));
    console.log(JSON.stringify({ status: 'retried', result }));
    adapter.close();
  `;
  const client = startWorker(clientScript, [database]);
  killWorkersAfterTest(t, client);
  await client.waitFor('BEGIN_FAILED');
  assert.deepEqual(await Promise.all([locker.exited, client.exited]), [{ code: 0, signal: null }, { code: 0, signal: null }]);
  assert.deepEqual(outputJson(client), { status: 'retried', result: null }, 'a later operation is not stuck behind the failed BEGIN');
});

test('two independent processes racing the same expected correction revision have one winner', async t => {
  const { database } = scratch(t);
  const seed = openScenario(database);
  await seed.scenario.ingest(unifiedInput());
  await deliver(seed.adapter);
  seed.adapter.close();

  const workerScript = `
    import { randomUUID } from 'node:crypto';
    import { SqlitePersistenceTestAdapter } from './tests/support/persistence/sqlite-reference-adapter.mjs';
    import { UnifiedImportScenario } from './tests/support/persistence/unified-import-scenario.mjs';
    import { unifiedInput } from './tests/support/persistence/unified-import-fixtures.mjs';
    const [database, version, revision, kills] = process.argv.slice(1);
    const adapter = new SqlitePersistenceTestAdapter(database);
    const scenario = new UnifiedImportScenario({ allocateId: randomUUID, importTransactions: adapter, statisticsTransactions: adapter, autoProjectStatistics: false });
    process.on('message', async message => {
      if (message !== 'go') return;
      const result = await scenario.ingest(unifiedInput({ version, digest: 'sha256:' + version, revision, expectedRevision: 'match-r1', kills: Number(kills), associationEvidence: 'evidence:confirmed-correction' }));
      console.log(JSON.stringify({ status: result.status, reason: result.reason ?? null }));
      adapter.close();
      process.disconnect();
    });
    console.log('READY');
  `;
  const left = startWorker(workerScript, [database, 'upstream-r2-a', 'match-r2-a', '22']);
  const right = startWorker(workerScript, [database, 'upstream-r2-b', 'match-r2-b', '23']);
  killWorkersAfterTest(t, left, right);
  await Promise.all([left.waitFor('READY'), right.waitFor('READY')]);
  left.child.send('go');
  right.child.send('go');
  assert.deepEqual(await Promise.all([left.exited, right.exited]), [{ code: 0, signal: null }, { code: 0, signal: null }]);
  const results = [outputJson(left), outputJson(right)];
  assert.deepEqual(results.map(row => row.status).sort(), ['accepted', 'quarantined']);
  assert.equal(results.find(row => row.status === 'quarantined').reason, 'revision-conflict');

  const check = openScenario(database);
  const snapshot = await check.adapter.snapshot();
  const current = snapshot.canonical.get('match-stable-opaque-unified');
  assert.ok(['match-r2-a', 'match-r2-b'].includes(current.revision));
  assert.equal(snapshot.canonical.size, 1);
  assert.equal(check.adapter.outboxState().filter(row => row.state === 'pending').length, 1, 'only the winning revision creates a projection task');
  check.adapter.close();
});

test('independent outbox workers deliver a pending revision once under concurrent claims', async t => {
  const { database } = scratch(t);
  const seed = openScenario(database);
  await seed.scenario.ingest(unifiedInput());
  seed.adapter.close();

  const workerScript = `
    import { SqlitePersistenceTestAdapter } from './tests/support/persistence/sqlite-reference-adapter.mjs';
    import { contributionsForCanonical } from './tests/support/persistence/unified-import-scenario.mjs';
    const adapter = new SqlitePersistenceTestAdapter(process.argv[1]);
    process.on('message', async message => {
      if (message !== 'go') return;
      const results = await adapter.drainOutbox('synthetic-statistics-projector-v1', async (matchId, row) => {
        console.log('PROJECTING');
        await new Promise(resolve => setTimeout(resolve, 300));
        return contributionsForCanonical(matchId, row);
      });
      console.log(JSON.stringify(results.map(item => item.outcome)));
      adapter.close();
      process.disconnect();
    });
    console.log('READY');
  `;
  const first = startWorker(workerScript, [database]);
  const second = startWorker(workerScript, [database]);
  killWorkersAfterTest(t, first, second);
  await Promise.all([first.waitFor('READY'), second.waitFor('READY')]);
  first.child.send('go');
  await first.waitFor('PROJECTING');
  second.child.send('go');
  assert.deepEqual(await Promise.all([first.exited, second.exited]), [{ code: 0, signal: null }, { code: 0, signal: null }]);
  const outcomes = [outputJson(first), outputJson(second)].flat();
  assert.equal(outcomes.filter(value => value === 'delivered').length, 1);
  assert.ok(outcomes.every(value => value === 'delivered' || value === 'already-delivered'));

  const check = openScenario(database);
  assert.deepEqual(check.adapter.outboxState().map(row => row.state), ['delivered']);
  assert.equal(check.adapter.allContributions('match-stable-opaque-unified').length, 10);
  check.adapter.close();
});

test('killed projector process rolls back staged writes and restart redelivers the durable task', async t => {
  const { database } = scratch(t);
  const seed = openScenario(database);
  await seed.scenario.ingest(unifiedInput());
  seed.adapter.close();

  const crashScript = `
    import { SqlitePersistenceTestAdapter } from './tests/support/persistence/sqlite-reference-adapter.mjs';
    import { contributionsForCanonical } from './tests/support/persistence/unified-import-scenario.mjs';
    const adapter = new SqlitePersistenceTestAdapter(process.argv[1]);
    adapter.holdBeforeCommitOnce(async () => {
      console.log('WRITES_STAGED');
      return new Promise(() => {});
    });
    await adapter.drainOutbox('synthetic-statistics-projector-v1', contributionsForCanonical);
  `;
  const crashing = startWorker(crashScript, [database]);
  await crashing.waitFor('WRITES_STAGED');
  crashing.child.kill('SIGKILL');
  assert.deepEqual(await crashing.exited, { code: null, signal: 'SIGKILL' }, `worker stderr: ${crashing.stderr}`);

  const restarted = openScenario(database);
  assert.deepEqual(restarted.adapter.outboxState().map(row => row.state), ['pending'], 'process death left the committed queue item available');
  assert.equal(restarted.adapter.allContributions('match-stable-opaque-unified').length, 0, 'staged contribution replacement did not survive process death before commit');
  assert.deepEqual((await deliver(restarted.adapter)).map(item => item.outcome), ['delivered']);
  assert.equal(restarted.adapter.allContributions('match-stable-opaque-unified').length, 10);
  assert.deepEqual(restarted.adapter.outboxState().map(row => row.state), ['delivered']);
  restarted.adapter.close();
});
