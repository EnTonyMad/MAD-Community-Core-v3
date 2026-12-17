import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { runCollector } from '../modules/integrations/src/collector.ts';
import { D1HistoricalImportPositionReader } from '../modules/matches/src/persistence/d1-historical-import-position-reader.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeInput(recordId, matchId, outcome, digest) {
  const sourceId = 'local-d1-approved-synthetic';
  const evidence = `synthetic-evidence:${recordId}`;
  return {
    identity: { sourceId, sourceRecordId: recordId, sourceRecordVersion: 'synthetic-r1', reliableVersion: true, payloadDigest: digest },
    versions: { formatVersion: 'local-test-v1', schemaVersion: 'local-test-v1', parserVersion: 'local-test-v1', normalizerVersion: 'local-test-v1', semanticInputsVersion: 'local-test-v1' },
    admission: { sourceId, descriptorRevision: 'local-test-r1', allowed: true, archiveRights: 'confirmed', purpose: 'local collector resume test', retentionClass: 'permitted-match-archive' },
    observed: {
      source: { sourceId, sourceRecordId: recordId },
      map: { status: 'confirmed', value: 'de_mirage', evidenceRef: evidence },
      playedAt: { status: 'confirmed', value: { value: '2024-02-20T18:00:00Z', precision: 'instant' }, evidenceRef: evidence },
      outcome: outcome === 'unknown' ? { status: 'unknown' } : { status: 'confirmed', value: outcome, evidenceRef: evidence },
      participants: [
        { personId: `synthetic-person-a-${recordId}`, identity: 'confirmed', nicknameEvidence: 'Synthetic A', identityEvidenceRef: evidence, teamId: 'synthetic-mad', teamEvidenceRef: evidence, membershipAtMatch: 'confirmed', membershipEvidenceRef: evidence, statistics: { kills: 17, deaths: 11, assists: 3, damage: 1400, roundsPlayed: 24, headshotKills: 7 } },
      ],
    },
    association: { status: 'accepted', canonicalMatchId: matchId, expectedRevision: null, evidenceRef: evidence },
    canonicalRevision: `revision-${recordId}`,
    archiveReference: `local-archive:${recordId}`,
    archiveDigest: digest,
  };
}

function source(records) {
  return {
    id: 'local-d1-approved-synthetic',
    async readAfter(cursor) { return records.filter(record => Number(record.cursor) > Number(cursor ?? 0)); },
  };
}

test('positioned Collector reads the D1 terminal prefix, resumes after restart, replays without duplicates, and rolls back failed writes', async t => {
  const writerPath = path.join(root, 'modules/matches/src/persistence/d1-historical-import-transaction.ts');
  const repositoryPath = path.join(root, 'modules/matches/src/persistence/historical-import-repository.ts');
  if (!existsSync(path.join(root, 'migrations/0002_matches_d1_core.sql')) || !existsSync(writerPath) || !('positionedCollectorIngestion' in await import('../modules/integrations/src/collector.ts'))) {
    t.skip('requires the already-integrated D1 import writer and positioned Collector from the selected integration base');
    return;
  }
  const [{ HistoricalImportRepository }, { D1HistoricalImportTransactionBoundary }, collectorModule] = await Promise.all([import(repositoryPath), import(writerPath), import('../modules/integrations/src/collector.ts')]);
  const positionedCollectorIngestion = collectorModule.positionedCollectorIngestion;
  const directory = mkdtempSync(path.join(tmpdir(), 'mad-collector-local-d1-'));
  const persistPath = path.join(directory, 'persist');
  const configPath = path.join(directory, 'wrangler.toml');
  const dbName = `collector-local-${process.pid}`;
  const workerPath = path.join(directory, 'worker.mjs');
  writeFileSync(workerPath, `export default { fetch() { return new Response('local D1 test'); } };`);
  writeFileSync(configPath, `name = "${dbName}"\nmain = "worker.mjs"\ncompatibility_date = "2026-12-01"\n[[d1_databases]]\nbinding = "DB"\ndatabase_name = "${dbName}"\ndatabase_id = "${dbName}"\n`);
  process.env.XDG_CONFIG_HOME ??= path.join(directory, 'wrangler-config');
  process.env.WRANGLER_SEND_METRICS = 'false';
  const require = createRequire(import.meta.url);
  const { getPlatformProxy, unstable_splitSqlQuery } = require('wrangler');
  const platforms = new Set();
  const open = async () => {
    const platform = await getPlatformProxy({ configPath, persist: { path: persistPath }, remoteBindings: false, envFiles: [] });
    platforms.add(platform);
    return { platform, database: platform.env.DB };
  };
  t.after(async () => { for (const platform of platforms) await platform.dispose(); rmSync(directory, { recursive: true, force: true }); });
  const bootstrap = await open();
  try {
    const migration = readFileSync(path.join(root, 'migrations/0002_matches_d1_core.sql'), 'utf8');
    for (const statement of unstable_splitSqlQuery(migration)) await bootstrap.database.prepare(statement).run();
  } finally { await bootstrap.platform.dispose(); platforms.delete(bootstrap.platform); }

  const firstUnknown = { cursor: '1', input: makeInput('record-1', 'match-1', 'unknown', 'sha256:synthetic-one') };
  const secondKnown = { cursor: '2', input: makeInput('record-2', 'match-2', 'win', 'sha256:synthetic-two') };
  const repeatSecond = { cursor: '3', input: makeInput('record-2', 'match-2', 'win', 'sha256:synthetic-two') };
  const third = { cursor: '4', input: makeInput('record-3', 'match-3', 'draw', 'sha256:synthetic-three') };
  const failing = { cursor: '5', input: makeInput('record-4', 'match-4', 'loss', 'sha256:synthetic-four') };
  let { platform, database } = await open();
  let ids = 0;
  const reader = new D1HistoricalImportPositionReader(database);
  const repository = new HistoricalImportRepository(new D1HistoricalImportTransactionBoundary(database), () => `local-id-${++ids}`);
  const allow = async sourceId => sourceId === 'local-d1-approved-synthetic';
  const connect = ingest => positionedCollectorIngestion({ readContiguousPosition: sourceId => reader.readContiguousPosition(sourceId), ingest }, allow);

  assert.deepEqual((await runCollector([source([firstUnknown, secondKnown])], connect(input => repository.ingest(input)))).map(run => run.status), ['complete']);
  assert.equal(await reader.readContiguousPosition('local-d1-approved-synthetic'), 2);
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_canonical_records').first()).count, 2);
  const firstStored = await database.prepare('SELECT record_json FROM match_canonical_records WHERE match_id = ?').bind('match-1').first();
  assert.equal(JSON.parse(firstStored.record_json).outcome, 'unknown', 'unknown remains unknown rather than becoming a loss or zero');
  await platform.dispose();
  platforms.delete(platform);

  ({ platform, database } = await open());
  const resumedReader = new D1HistoricalImportPositionReader(database);
  const resumedRepository = new HistoricalImportRepository(new D1HistoricalImportTransactionBoundary(database), () => `local-id-${++ids}`);
  assert.deepEqual((await runCollector([source([firstUnknown, secondKnown])], positionedCollectorIngestion({ readContiguousPosition: sourceId => resumedReader.readContiguousPosition(sourceId), ingest: input => resumedRepository.ingest(input) }, allow))).map(run => run.status), ['complete']);
  assert.equal(await resumedReader.readContiguousPosition('local-d1-approved-synthetic'), 2, 'restart reads the saved D1 source position');

  await database.exec(`CREATE TRIGGER fail_position_five BEFORE INSERT ON match_source_positions WHEN NEW.sequence = 5 BEGIN SELECT RAISE(ABORT, 'synthetic atomic-write failure'); END;`);
  assert.deepEqual((await runCollector([source([repeatSecond, third, failing])], positionedCollectorIngestion({ readContiguousPosition: sourceId => resumedReader.readContiguousPosition(sourceId), ingest: input => resumedRepository.ingest(input) }, allow))).map(run => run.status), ['pending']);
  const afterRollback = await resumedReader.readContiguousPosition('local-d1-approved-synthetic');
  assert.equal(afterRollback, 4, 'failed D1 batch does not advance the prefix');
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_canonical_records').first()).count, 3, 'failed batch rolls back its canonical row');
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_import_receipts WHERE source_record_id = ?').bind('record-4').first()).count, 0, 'failed batch rolls back the receipt');
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_source_positions WHERE source_id = ? AND sequence = 5').bind('local-d1-approved-synthetic').first()).count, 0);
  await database.exec('DROP TRIGGER fail_position_five;');

  assert.deepEqual((await runCollector([source([failing])], positionedCollectorIngestion({ readContiguousPosition: sourceId => resumedReader.readContiguousPosition(sourceId), ingest: input => resumedRepository.ingest(input) }, allow))).map(run => run.status), ['complete']);
  assert.equal(await resumedReader.readContiguousPosition('local-d1-approved-synthetic'), 5);
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_canonical_records').first()).count, 4);
  assert.equal((await database.prepare('SELECT disposition FROM match_source_positions WHERE source_id = ? AND sequence = 3').bind('local-d1-approved-synthetic').first()).disposition, 'replay');
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_canonical_records WHERE match_id = ?').bind('match-2').first()).count, 1, 'repeat delivery is recorded as a position but creates no duplicate match');
  await database.prepare(`INSERT INTO match_source_positions (source_id, sequence, receipt_key, disposition, result_json) VALUES (?, 7, 'synthetic-gap', 'accepted', '{}')`).bind('local-d1-approved-synthetic').run();
  assert.equal(await resumedReader.readContiguousPosition('local-d1-approved-synthetic'), 5, 'a later terminal row cannot jump a missing sequence');
  await platform.dispose();
  platforms.delete(platform);
});
