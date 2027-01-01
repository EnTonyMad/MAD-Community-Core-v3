import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { preflightHistoricalImport } from '../modules/matches/src/persistence/historical-import-repository.ts';
import { D1MatchReadRepository } from '../modules/matches/src/persistence/d1-match-read-repository.ts';
import { createD1HistoricalArchiveRunner } from '../apps/api/src/ops/d1-historical-archive-runner.ts';
import { importInput } from './support/persistence/historical-import-fixtures.mjs';

async function openDatabase(path) {
  const miniflare = new Miniflare(convertV4MiniflareOptions({
    workers: [{ name: 'historical-recovery-fixture', modules: true,
      script: 'export default { fetch() { return new Response("fixture"); } };',
      d1Databases: { DB: 'historical-recovery-fixture' } }],
    resourcePersistencePath: path,
  }));
  return { miniflare, db: await miniflare.getD1Database('DB') };
}

async function applyMigration(db, name) {
  const sql = await readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8');
  const statements = sql.trim().split(/;(?=\s*(?:CREATE|INSERT|ALTER|UPDATE|DROP)\b)/i).map(value => value.trim()).filter(Boolean);
  for (const statement of statements) await db.prepare(statement).run();
}

test('historical recovery requires exact prior quarantine and atomic gate/suppression guard; replay is idempotent', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'mad-historical-recovery-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let opened = await openDatabase(dir);
  let { db } = opened;
  t.after(async () => { await opened.miniflare.dispose(); });
  for (const name of ['0001_foundation_event_receipts.sql', '0002_matches_d1_core.sql',
    '0003_matches_read_view_revision.sql', '0004_identity_sessions.sql', '0009_match_read_cursor_boundary.sql',
    '0016_community_admin_controls.sql', '0017_community_lobby_invitations.sql',
    '0019_community_remediation_guards.sql', '0020_community_ag05_security_remediation.sql',
    '0021_match_read_cursor_filter_scope.sql']) await applyMigration(db, name);
  await db.prepare(`ALTER TABLE match_canonical_records ADD COLUMN completeness TEXT NOT NULL DEFAULT 'incomplete'`).run();
  await db.prepare(`ALTER TABLE match_canonical_records ADD COLUMN statistical_scope TEXT NOT NULL DEFAULT 'unknown'`).run();
  await db.prepare(`ALTER TABLE match_canonical_records ADD COLUMN historical_eligibility TEXT NOT NULL DEFAULT 'unknown'`).run();
  await db.prepare(`CREATE TABLE community_roster_import_suppressions (
    suppression_ref TEXT PRIMARY KEY, digest_kind TEXT NOT NULL, subject_digest TEXT NOT NULL UNIQUE,
    source_ref TEXT NOT NULL, evidence_ref TEXT NOT NULL, recorded_by TEXT NOT NULL, recorded_at TEXT NOT NULL
  )`).run();
  const suppressions = [['legacy-source-id', 'a'.repeat(64)], ['steam-id64', 'b'.repeat(64)]];
  await db.batch(suppressions.map(([kind, digest], index) => db.prepare(`INSERT INTO community_roster_import_suppressions
    (suppression_ref,digest_kind,subject_digest,source_ref,evidence_ref,recorded_by,recorded_at) VALUES(?,?,?,?,?,?,?)`)
    .bind(`synthetic-suppression-${index}`, kind, digest, 'synthetic-source', 'synthetic-evidence', 'synthetic-owner', '2026-01-01T00:00:00Z')));

  const sourceId = 'synthetic-recovery-source';
  const sourceRecordId = 'synthetic-recovered-record';
  const oldPayload = 'sha256:' + 'c'.repeat(64);
  const oldVersion = 'source-r1';
  await db.prepare(`INSERT INTO match_import_receipts
    (receipt_key,source_key,receipt_id,source_id,source_record_id,source_record_version,reliable_version,payload_digest,processing_key,disposition,result_json,source_position)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,NULL)`)
    .bind(JSON.stringify([sourceId, sourceRecordId, 'version', oldVersion]), JSON.stringify([sourceId, sourceRecordId]),
      'synthetic-old-quarantine', sourceId, sourceRecordId, oldVersion, 1, oldPayload, 'synthetic-old-process', 'quarantined',
      JSON.stringify({ status: 'quarantined', reason: 'insufficient-match-evidence' })).run();
  await db.prepare(`INSERT INTO match_import_receipts
    (receipt_key,source_key,receipt_id,source_id,source_record_id,source_record_version,reliable_version,payload_digest,processing_key,disposition,result_json,source_position)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,NULL)`)
    .bind(JSON.stringify([sourceId, 'synthetic-unresolved-record', 'version', oldVersion]), JSON.stringify([sourceId, 'synthetic-unresolved-record']),
      'synthetic-unresolved-quarantine', sourceId, 'synthetic-unresolved-record', oldVersion, 1, oldPayload, 'synthetic-unresolved-process', 'quarantined',
      JSON.stringify({ status: 'quarantined', reason: 'insufficient-match-evidence' })).run();

  let nextId = 0;
  let legacyAdmissionCalls = 0;
  const runner = createD1HistoricalArchiveRunner(db, { async readAdmission(id) {
    legacyAdmissionCalls += 1;
    return id === sourceId ? { ...importInput().admission, sourceId: id } : null;
  }, async readRecoveryAdmission(candidate) {
    return candidate.sourceId === sourceId && candidate.scopeDigest === scopeDigest
      && candidate.sourceRecordId === sourceRecordId && candidate.payloadDigest === base.identity.payloadDigest
      && candidate.canonicalMatchId === 'synthetic-new-canonical'
      ? { ...importInput().admission, sourceId: candidate.sourceId } : null;
  } }, () => `synthetic-recovery-${++nextId}`);
  const scopeDigest = 'sha256:' + 'd'.repeat(64);
  const base = importInput({
    identity: { sourceId, sourceRecordId, sourceRecordVersion: `recovery-v1:${scopeDigest}`, reliableVersion: true, payloadDigest: 'sha256:' + 'e'.repeat(64) },
    admission: { ...importInput().admission, sourceId },
    observed: { ...importInput().observed, source: { sourceId, sourceRecordId } },
    association: { status: 'accepted', canonicalMatchId: 'synthetic-new-canonical', expectedRevision: null, evidenceRef: 'synthetic-reviewed-association' },
    canonicalRevision: 'sha256:' + 'e'.repeat(64), archiveDigest: 'sha256:' + 'f'.repeat(64),
  });
  const canonicalReadRecord = preflightHistoricalImport(base).canonicalReadRecord;
  const guarded = priorDigest => ({ ...base, canonicalReadRecord, recoveryGuard: {
    scopeDigest, priorQuarantinedPayloadDigest: priorDigest, expectedSuppressionPairs: suppressions,
  } });
  const unapprovedScope = guarded(oldPayload);
  unapprovedScope.identity = { ...unapprovedScope.identity, sourceRecordVersion: `recovery-v1:sha256:${'0'.repeat(64)}` };
  unapprovedScope.recoveryGuard = { ...unapprovedScope.recoveryGuard, scopeDigest: `sha256:${'0'.repeat(64)}` };
  await assert.rejects(runner.ingestRecovery([unapprovedScope]), /scope admission is unavailable/);
  const unapprovedRecord = { ...guarded(oldPayload), identity: { ...base.identity, sourceRecordId: 'synthetic-out-of-scope' },
    observed: { ...base.observed, source: { sourceId, sourceRecordId: 'synthetic-out-of-scope' } } };
  await assert.rejects(runner.ingestRecovery([unapprovedRecord]), /scope admission is unavailable/);

  const rejectWithoutMutation = async input => {
    await assert.rejects(runner.ingestRecovery([input]), /CHECK constraint failed/);
    assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM match_import_receipts').first()).count, 2, 'both original quarantine receipts remain; rejected recovery adds no receipt');
    assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM match_canonical_records').first()).count, 0);
    assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM match_source_associations').first()).count, 0);
  };
  await rejectWithoutMutation(guarded('sha256:' + '0'.repeat(64)));
  await db.prepare("UPDATE community_recovery_gate SET state = 'locked_pending_reconciliation' WHERE gate_id = 'primary'").run();
  await rejectWithoutMutation(guarded(oldPayload));
  await db.prepare("UPDATE community_recovery_gate SET state = 'open' WHERE gate_id = 'primary'").run();
  await db.prepare(`INSERT INTO community_roster_import_suppressions
    (suppression_ref,digest_kind,subject_digest,source_ref,evidence_ref,recorded_by,recorded_at) VALUES(?,?,?,?,?,?,?)`)
    .bind('synthetic-late-suppression', 'steam-id64', 'c'.repeat(64), 'synthetic-source', 'synthetic-evidence', 'synthetic-owner', '2026-01-01T00:00:00Z').run();
  await rejectWithoutMutation(guarded(oldPayload));
  await db.prepare('DELETE FROM community_roster_import_suppressions WHERE suppression_ref = ?').bind('synthetic-late-suppression').run();

  const first = await runner.ingestRecovery([guarded(oldPayload)]);
  assert.equal(legacyAdmissionCalls, 0, 'recovery uses only the per-record admission path');
  assert.deepEqual(first, ['incomplete'], 'unknown historical classification stays incomplete');
  const replay = await runner.ingestRecovery([guarded(oldPayload)]);
  assert.deepEqual(replay, ['replay']);
  assert.equal(legacyAdmissionCalls, 0, 'recovery replay still never asks for source-wide legacy admission');
  assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM match_import_receipts WHERE source_id = ? AND source_record_id = ?')
    .bind(sourceId, sourceRecordId).first()).count, 2, 'the old quarantine receipt is retained beside one recovery receipt');
  assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM match_canonical_revisions WHERE match_id = ?')
    .bind('synthetic-new-canonical').first()).count, 1, 'replay creates no extra canonical revision');
  assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM match_source_associations WHERE source_id = ? AND source_record_id = ?')
    .bind(sourceId, sourceRecordId).first()).count, 1);
  const projection = await db.prepare('SELECT statistical_scope, historical_eligibility FROM match_canonical_records WHERE match_id = ?')
    .bind('synthetic-new-canonical').first();
  assert.deepEqual([projection.statistical_scope, projection.historical_eligibility], ['unknown', 'unknown'],
    'recovery does not infer statistical or historical eligibility');
  const coverage = await new D1MatchReadRepository(db).readArchiveCoverage();
  assert.equal(coverage.quarantinedMatches, 1, 'only the unrelated unresolved quarantine remains in effective coverage');
  assert.equal((await db.prepare("SELECT COUNT(*) AS count FROM match_import_receipts WHERE disposition = 'quarantined'").first()).count, 2,
    'the original physical quarantine receipts remain append-only');
});
