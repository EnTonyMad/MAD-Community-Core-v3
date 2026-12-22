import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { D1HistoricalImportPositionReader } from '../modules/matches/src/persistence/d1-historical-import-position-reader.ts';
import { D1MatchReadRepository } from '../modules/matches/src/persistence/d1-match-read-repository.ts';
import { createD1HistoricalArchiveRunner } from '../apps/api/src/ops/d1-historical-archive-runner.ts';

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

function countedPositionReader(database) {
  let d1Requests = 0;
  const countedDatabase = {
    prepare(sql) {
      const statement = database.prepare(sql);
      if (!sql.includes('WITH RECURSIVE contiguous')) return statement;
      return {
        bind(...values) {
          const bound = statement.bind(...values);
          return { first(...args) { d1Requests += 1; return bound.first(...args); } };
        },
      };
    },
  };
  return { reader: new D1HistoricalImportPositionReader(countedDatabase), get d1Requests() { return d1Requests; } };
}

test('positioned Collector reads the D1 terminal prefix, resumes after restart, replays without duplicates, and rolls back failed writes', async t => {
  if (!existsSync(path.join(root, 'migrations/0002_matches_d1_core.sql'))) {
    t.skip('requires the existing canonical D1 match schema');
    return;
  }
  assert.equal(typeof createD1HistoricalArchiveRunner, 'function');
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
    for (const name of ['0016_community_admin_controls.sql', '0017_community_lobby_invitations.sql', '0019_community_remediation_guards.sql', '0020_community_ag05_security_remediation.sql']) {
      const source = readFileSync(path.join(root, 'migrations', name), 'utf8');
      for (const statement of unstable_splitSqlQuery(source)) await bootstrap.database.prepare(statement).run();
    }
  } finally { await bootstrap.platform.dispose(); platforms.delete(bootstrap.platform); }

  const firstUnknown = { cursor: '1', input: makeInput('record-1', 'match-1', 'unknown', 'sha256:synthetic-one') };
  firstUnknown.input.admission = { sourceId: 'local-d1-approved-synthetic', descriptorRevision: 'untrusted-row-claim', allowed: false, archiveRights: 'denied', purpose: 'synthetic untrusted input claim', retentionClass: 'other-source' };
  const secondKnown = { cursor: '2', input: makeInput('record-2', 'match-2', 'win', 'sha256:synthetic-two') };
  const repeatSecond = { cursor: '3', input: makeInput('record-2', 'match-2', 'win', 'sha256:synthetic-two') };
  const third = { cursor: '4', input: makeInput('record-3', 'match-3', 'draw', 'sha256:synthetic-three') };
  const failing = { cursor: '5', input: makeInput('record-4', 'match-4', 'loss', 'sha256:synthetic-four') };
  let { platform, database } = await open();
  let ids = 0;
  const reader = new D1HistoricalImportPositionReader(database);
  const runner = createD1HistoricalArchiveRunner(database, {
    async readAdmission(sourceId) {
      return sourceId === 'local-d1-approved-synthetic'
        ? { sourceId, descriptorRevision: 'synthetic-trusted-r1', allowed: true, archiveRights: 'confirmed', purpose: 'synthetic archive test', retentionClass: 'permitted-match-archive' }
        : null;
    },
  }, () => `local-id-${++ids}`);
  assert.deepEqual((await runner.run([source([firstUnknown, secondKnown])])).map(run => run.status), ['complete']);
  assert.equal(await reader.readContiguousPosition('local-d1-approved-synthetic'), 2);
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_canonical_records').first()).count, 2);
  const firstStored = await database.prepare('SELECT record_json FROM match_canonical_records WHERE match_id = ?').bind('match-1').first();
  assert.equal(JSON.parse(firstStored.record_json).outcome, 'unknown', 'unknown remains unknown rather than becoming a loss or zero');
  const apiSnapshot = await new D1MatchReadRepository(database).readCanonicalSnapshot();
  assert.equal(apiSnapshot.items.length, 2, 'the existing D1 match read repository sees the imported archive rows');
  assert.equal(apiSnapshot.items.find(item => item.matchId === 'match-1')?.outcome, 'unknown');
  assert.deepEqual(await runner.run([{ id: 'unapproved-synthetic-source', async readAfter() { return [firstUnknown]; } }]),
    [{ sourceId: 'unapproved-synthetic-source', status: 'blocked' }]);
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_canonical_records').first()).count, 2,
    'a source without a trusted admission cannot create an archive row');
  await platform.dispose();
  platforms.delete(platform);

  ({ platform, database } = await open());
  const resumedReader = new D1HistoricalImportPositionReader(database);
  const resumedRunner = createD1HistoricalArchiveRunner(database, {
    async readAdmission(sourceId) {
      return sourceId === 'local-d1-approved-synthetic'
        ? { sourceId, descriptorRevision: 'synthetic-trusted-r1', allowed: true, archiveRights: 'confirmed', purpose: 'synthetic archive test', retentionClass: 'permitted-match-archive' }
        : null;
    },
  }, () => `local-id-${++ids}`);
  assert.deepEqual((await resumedRunner.run([source([firstUnknown, secondKnown])])).map(run => run.status), ['complete']);
  assert.equal(await resumedReader.readContiguousPosition('local-d1-approved-synthetic'), 2, 'restart reads the saved D1 source position');

  await database.exec(`CREATE TRIGGER fail_position_five BEFORE INSERT ON match_source_positions WHEN NEW.sequence = 5 BEGIN SELECT RAISE(ABORT, 'synthetic atomic-write failure'); END;`);
  assert.deepEqual((await resumedRunner.run([source([repeatSecond, third, failing])])).map(run => run.status), ['pending']);
  const afterRollback = await resumedReader.readContiguousPosition('local-d1-approved-synthetic');
  assert.equal(afterRollback, 4, 'failed D1 batch does not advance the prefix');
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_canonical_records').first()).count, 3, 'failed batch rolls back its canonical row');
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_import_receipts WHERE source_record_id = ?').bind('record-4').first()).count, 0, 'failed batch rolls back the receipt');
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_source_positions WHERE source_id = ? AND sequence = 5').bind('local-d1-approved-synthetic').first()).count, 0);
  await database.exec('DROP TRIGGER fail_position_five;');

  assert.deepEqual((await resumedRunner.run([source([failing])])).map(run => run.status), ['complete']);
  assert.equal(await resumedReader.readContiguousPosition('local-d1-approved-synthetic'), 5);
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_canonical_records').first()).count, 4);
  assert.equal((await database.prepare('SELECT disposition FROM match_source_positions WHERE source_id = ? AND sequence = 3').bind('local-d1-approved-synthetic').first()).disposition, 'replay');
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_canonical_records WHERE match_id = ?').bind('match-2').first()).count, 1, 'repeat delivery is recorded as a position but creates no duplicate match');
  await database.prepare(`INSERT INTO match_source_positions (source_id, sequence, receipt_key, disposition, result_json) VALUES (?, 7, 'synthetic-gap', 'accepted', '{}')`).bind('local-d1-approved-synthetic').run();
  assert.equal(await resumedReader.readContiguousPosition('local-d1-approved-synthetic'), 5, 'a later terminal row cannot jump a missing sequence');

  await database.prepare(`
    WITH RECURSIVE sequence(value) AS (
      SELECT 1 UNION ALL SELECT value + 1 FROM sequence WHERE value < 2433
    )
    INSERT INTO match_source_positions (source_id, sequence, receipt_key, disposition, result_json)
    SELECT 'local-d1-long-history', value, 'synthetic-long-' || value, 'accepted', '{}'
    FROM sequence`).run();
  await database.prepare(`
    INSERT INTO match_source_positions (source_id, sequence, receipt_key, disposition, result_json)
    VALUES ('local-d1-gapped-source', 1, 'synthetic-gap-1', 'accepted', '{}'),
           ('local-d1-gapped-source', 3, 'synthetic-gap-3', 'accepted', '{}'),
           ('local-d1-independent-source', 1, 'synthetic-independent-1', 'accepted', '{}'),
           ('local-d1-independent-source', 2, 'synthetic-independent-2', 'accepted', '{}')`).run();
  const measured = countedPositionReader(database);
  assert.equal(await measured.reader.readContiguousPosition('local-d1-long-history'), 2433, 'reads the full long contiguous prefix');
  assert.equal(measured.d1Requests, 1, 'one checkpoint requires exactly one D1 query regardless of prefix length');
  assert.equal(await measured.reader.readContiguousPosition('local-d1-gapped-source'), 1, 'stops at the first gap although a later terminal position exists');
  assert.equal(await measured.reader.readContiguousPosition('local-d1-independent-source'), 2, 'another source has an independent prefix');
  await platform.dispose();
  platforms.delete(platform);
});
