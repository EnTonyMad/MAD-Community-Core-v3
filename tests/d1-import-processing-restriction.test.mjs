import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { HistoricalImportRepository, preflightHistoricalImport } from '../modules/matches/src/persistence/historical-import-repository.ts';
import { D1HistoricalImportTransactionBoundary } from '../modules/matches/src/persistence/d1-historical-import-transaction.ts';
import { importInput } from './support/persistence/historical-import-fixtures.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('local Wrangler D1 atomically blocks imports for active all-non-essential restrictions', async t => {
  const persistencePath = await mkdtemp(path.join(tmpdir(), 'mad-import-processing-restriction-'));
  t.after(() => rm(persistencePath, { recursive: true, force: true }));
  process.env.XDG_CONFIG_HOME ??= path.join(root, '.wrangler-xdg');
  process.env.WRANGLER_SEND_METRICS = 'false';
  const require = createRequire(path.join(root, 'package.json'));
  const { getPlatformProxy } = require('wrangler');
  const platform = await getPlatformProxy({
    configPath: path.join(root, 'wrangler.isolated.toml'),
    persist: { path: persistencePath },
    remoteBindings: false,
    envFiles: [],
  });
  const db = platform.env.DB;
  // This test owns a fresh local-only D1. Apply only the schema dependencies for
  // the importer and the canonical processing-restriction table; no remote binding.
  for (const name of [
    '0001_foundation_event_receipts.sql', '0002_matches_d1_core.sql',
    '0010_community_lobby_play_intents.sql', '0016_community_admin_controls.sql',
    '0017_community_lobby_invitations.sql', '0019_community_remediation_guards.sql',
    '0020_community_ag05_security_remediation.sql',
  ]) {
    const sql = await readFile(path.join(root, 'migrations', name), 'utf8');
    const statements = sql.trim().split(/;(?=\s*(?:CREATE|INSERT|ALTER)\b)/i).map(statement => statement.trim()).filter(Boolean);
    for (const statement of statements) await db.prepare(statement).run();
  }
  const suffix = randomUUID();
  const sourceId = `source:local-restriction-test:${suffix}`;
  const personRef = `person:local-restriction-test:${suffix}`;
  const allowedMatchId = `match:local-restriction-allowed:${suffix}`;
  const blockedMatchId = `match:local-restriction-blocked:${suffix}`;
  const restrictionId = `restriction:local-restriction-test:${suffix}`;
  const makeInput = (recordId, matchId, sequence) => {
    const base = importInput();
    const material = {
      ...base,
      identity: { ...base.identity, sourceId, sourceRecordId: recordId, payloadDigest: `sha256:${recordId}` },
      admission: { ...base.admission, sourceId },
      observed: {
        ...base.observed,
        source: { sourceId, sourceRecordId: recordId },
        participants: [{ personId: personRef, identity: 'confirmed' }],
      },
      association: { ...base.association, canonicalMatchId: matchId },
      sourcePosition: { sourceId, sequence },
    };
    return { ...material, canonicalReadRecord: preflightHistoricalImport(material).canonicalReadRecord };
  };
  const repository = new HistoricalImportRepository(new D1HistoricalImportTransactionBoundary(db), () => `receipt:local-restriction:${randomUUID()}`);
  const cleanup = async () => {
    for (const matchId of [allowedMatchId, blockedMatchId]) {
      await db.prepare('DELETE FROM match_outbox WHERE match_id = ?').bind(matchId).run();
      await db.prepare('DELETE FROM match_participations WHERE match_id = ?').bind(matchId).run();
      await db.prepare('DELETE FROM match_opaque_references WHERE entity_id = ?').bind(matchId).run();
      await db.prepare('DELETE FROM match_canonical_records WHERE match_id = ?').bind(matchId).run();
      await db.prepare('DELETE FROM match_canonical_revisions WHERE match_id = ?').bind(matchId).run();
      await db.prepare('DELETE FROM match_source_associations WHERE source_id = ? AND source_record_id = ?')
        .bind(sourceId, matchId === allowedMatchId ? 'record-allowed' : 'record-blocked').run();
    }
    await db.prepare('DELETE FROM match_source_positions WHERE source_id = ?').bind(sourceId).run();
    await db.prepare('DELETE FROM match_import_receipts WHERE source_id = ?').bind(sourceId).run();
    await db.prepare('DELETE FROM community_processing_restrictions WHERE restriction_id = ?').bind(restrictionId).run();
  };
  t.after(async () => { await cleanup(); await platform.dispose(); });

  const allowed = await repository.ingest(makeInput('record-allowed', allowedMatchId, 1));
  assert.ok(allowed.status === 'accepted' || allowed.status === 'incomplete', JSON.stringify(allowed));
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM match_import_receipts WHERE source_id = ?').bind(sourceId).first()).n, 1);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM match_source_positions WHERE source_id = ?').bind(sourceId).first()).n, 1);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM match_outbox WHERE match_id = ?').bind(allowedMatchId).first()).n, 1);

  await db.prepare(`INSERT INTO community_processing_restrictions
    (restriction_id, subject_ref, scope, status, reason, recorded_by_ref, recorded_at)
    VALUES (?, ?, 'all_non_essential', 'active', 'synthetic test restriction', 'system:synthetic-test', ?)`)
    .bind(restrictionId, personRef, Date.now()).run();
  await assert.rejects(repository.ingest(makeInput('record-blocked', blockedMatchId, 2)), /CHECK constraint failed/);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM match_import_receipts WHERE source_id = ?').bind(sourceId).first()).n, 1,
    'blocked write leaves no receipt');
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM match_source_positions WHERE source_id = ? AND sequence = 2').bind(sourceId).first()).n, 0,
    'blocked write does not advance the source position');
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM match_canonical_records WHERE match_id = ?').bind(blockedMatchId).first()).n, 0,
    'blocked write leaves no canonical projection');
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM match_outbox WHERE match_id = ?').bind(blockedMatchId).first()).n, 0,
    'blocked write leaves no outbox task');
});
