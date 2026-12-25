import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createD1HistoricalArchiveRunner, D1HistoricalImportPositionReader } from '../tools/trusted-historical-runner/entry.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function input(recordId, matchId, payloadDigest) {
  const sourceId = 'synthetic-operator-bundle-smoke';
  const evidence = `synthetic:${recordId}`;
  return {
    admission: { sourceId, descriptorRevision: 'untrusted-synthetic-claim', allowed: false,
      archiveRights: 'denied', purpose: 'synthetic test', retentionClass: 'other-source' },
    identity: { sourceId, sourceRecordId: recordId, sourceRecordVersion: 'synthetic-v1', reliableVersion: true, payloadDigest },
    versions: { formatVersion: 'synthetic-v1', schemaVersion: 'synthetic-v1', parserVersion: 'synthetic-v1', normalizerVersion: 'synthetic-v1', semanticInputsVersion: 'synthetic-v1' },
    observed: {
      source: { sourceId, sourceRecordId: recordId },
      map: { status: 'confirmed', value: 'de_mirage', evidenceRef: evidence },
      playedAt: { status: 'confirmed', value: { value: '2024-01-02T03:04:05Z', precision: 'instant' }, evidenceRef: evidence },
      outcome: { status: 'unknown' },
      participants: [{ personId: `synthetic-person-${recordId}`, identity: 'confirmed', identityEvidenceRef: evidence, membershipAtMatch: 'unknown' }],
    },
    association: { status: 'accepted', canonicalMatchId: matchId, expectedRevision: null, evidenceRef: evidence },
    canonicalRevision: `revision-${recordId}`, archiveReference: `synthetic-archive:${recordId}`, archiveDigest: 'sha256:synthetic-snapshot',
  };
}

function source(rows) {
  return { id: 'synthetic-operator-bundle-smoke', async readAfter(cursor) {
    return rows.filter(row => Number(row.cursor) > Number(cursor ?? 0));
  } };
}

test('trusted bundle runner resumes an interrupted local D1 batch and replays without duplicates', async t => {
  assert.equal(typeof createD1HistoricalArchiveRunner, 'function');
  assert.equal(typeof D1HistoricalImportPositionReader, 'function');
  const directory = mkdtempSync(path.join(tmpdir(), 'mad-trusted-bundle-smoke-'));
  const persistPath = path.join(directory, 'persist');
  const configPath = path.join(directory, 'wrangler.toml');
  const dbName = `trusted-bundle-${process.pid}`;
  writeFileSync(path.join(directory, 'worker.mjs'), "export default { fetch() { return new Response('local synthetic test'); } };\n");
  writeFileSync(configPath, `name = "${dbName}"\nmain = "worker.mjs"\ncompatibility_date = "2026-12-01"\n[[d1_databases]]\nbinding = "DB"\ndatabase_name = "${dbName}"\ndatabase_id = "${dbName}"\n`);
  process.env.XDG_CONFIG_HOME ??= path.join(directory, 'wrangler-config');
  process.env.WRANGLER_SEND_METRICS = 'false';
  const require = createRequire(new URL('../package.json', import.meta.url));
  const { getPlatformProxy, unstable_splitSqlQuery } = require('wrangler');
  const platform = await getPlatformProxy({ configPath, persist: { path: persistPath }, remoteBindings: false, envFiles: [] });
  const database = platform.env.DB;
  t.after(async () => { await platform.dispose(); rmSync(directory, { recursive: true, force: true }); });

  for (const migrationName of ['0002_matches_d1_core.sql', '0016_community_admin_controls.sql', '0017_community_lobby_invitations.sql', '0019_community_remediation_guards.sql', '0020_community_ag05_security_remediation.sql']) {
    const sql = readFileSync(path.join(root, 'tools/trusted-historical-runner/bundle/migrations', migrationName), 'utf8');
    for (const statement of unstable_splitSqlQuery(sql)) await database.prepare(statement).run();
  }
  const admissionPort = { async readAdmission(sourceId) {
    return sourceId === 'synthetic-operator-bundle-smoke'
      ? { sourceId, descriptorRevision: 'synthetic-trusted-admission', allowed: true, archiveRights: 'confirmed', purpose: 'local synthetic archive', retentionClass: 'permitted-match-archive' }
      : null;
  } };
  let id = 0;
  const runner = createD1HistoricalArchiveRunner(database, admissionPort, () => `synthetic-id-${++id}`);
  const positions = new D1HistoricalImportPositionReader(database);
  const first = { cursor: '1', input: input('record-1', 'match-1', 'sha256:synthetic-one') };
  const second = { cursor: '2', input: input('record-2', 'match-2', 'sha256:synthetic-two') };

  await database.exec(`CREATE TRIGGER synthetic_fail_sequence_two BEFORE INSERT ON match_source_positions WHEN NEW.sequence = 2 BEGIN SELECT RAISE(ABORT, 'synthetic retry'); END;`);
  assert.deepEqual((await runner.run([source([first, second])])).map(run => run.status), ['pending']);
  assert.equal(await positions.readContiguousPosition('synthetic-operator-bundle-smoke'), 1);
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_import_receipts').first()).count, 1);
  await database.exec('DROP TRIGGER synthetic_fail_sequence_two;');

  assert.deepEqual((await runner.run([source([first, second])])).map(run => run.status), ['complete']);
  assert.equal(await positions.readContiguousPosition('synthetic-operator-bundle-smoke'), 2);
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_import_receipts').first()).count, 2);
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_canonical_records').first()).count, 2);
  assert.deepEqual((await runner.run([source([first, second])])).map(run => run.status), ['complete']);
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_import_receipts').first()).count, 2);
  assert.equal(await positions.readContiguousPosition('synthetic-operator-bundle-smoke'), 2);
});
