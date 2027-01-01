import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import workerEntry from '../apps/api/src/index.ts';
import { createCommunityAdminD1Store } from '../apps/api/src/community-admin-d1-store.ts';
import {
  backupD1Database,
  inspectD1Database,
  reconcileRestoredD1Database,
  restoreD1Backup,
  signReconciliationAuthorityAttestation,
  signReconciliationLedger,
} from '../tools/d1-operational-recovery.mjs';

const MIGRATION_FILES = [
  '0001_foundation_event_receipts.sql',
  '0002_matches_d1_core.sql',
  '0003_matches_read_view_revision.sql',
  '0004_identity_sessions.sql',
  '0005_community_identity_reads.sql',
  '0007_community_calendar_creations.sql',
  '0008_matches_statistics_contributions.sql',
  '0009_match_read_cursor_boundary.sql',
  '0010_community_lobby_play_intents.sql',
  '0011_community_nickname_periods.sql',
  '0012_community_charter_revisions.sql',
  '0013_community_media_items.sql',
  '0014_community_assembly_threads.sql',
  '0015_community_chronicle_entries.sql',
  '0016_community_admin_controls.sql',
  '0017_community_lobby_invitations.sql',
  '0018_community_achievements.sql',
  '0019_community_remediation_guards.sql',
  '0020_community_ag05_security_remediation.sql',
  '0021_match_read_cursor_filter_scope.sql',
  '0022_community_membership_periods_and_roster_import.sql',
  '0023_match_projection_typed_columns.sql',
];

function sqliteD1(sqlite) {
  const statement = (sql, params = []) => ({
    bind: (...next) => statement(sql, next),
    all: async () => ({ success: true, results: sqlite.prepare(sql).all(...params) }),
    first: async () => sqlite.prepare(sql).get(...params) ?? null,
    run: async () => ({ success: true, meta: { changes: Number(sqlite.prepare(sql).run(...params).changes) } }),
    _sql: sql,
    _params: params,
  });
  return {
    prepare: sql => statement(sql),
    batch: async statements => statements.map(st => {
      if (/^\s*SELECT\b/i.test(st._sql)) {
        return { success: true, results: sqlite.prepare(st._sql).all(...st._params) };
      }
      const res = sqlite.prepare(st._sql).run(...st._params);
      return { success: true, meta: { changes: Number(res.changes) } };
    }),
  };
}

function makeWorkerBindings(db) {
  return {
    DB: db,
    MAD_PUBLIC_ORIGIN: 'https://mad.example',
    MAD_STEAM_START_PATH: '/auth/steam/start',
    MAD_STEAM_CALLBACK_PATH: '/auth/steam/callback',
    MAD_STEAM_SUCCESS_PATH: '/',
    MAD_SESSION_COOKIE_NAME: '__Host-mad_session',
  };
}

async function createSeededBackup(dir, now) {
  const sourcePath = join(dir, 'source.sqlite');
  const sqlite = new DatabaseSync(sourcePath);
  try {
    for (const file of MIGRATION_FILES) {
      sqlite.exec(await readFile(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
    }
    sqlite.exec(`
      INSERT INTO community_roster_members (person_ref, revision, identity_status, membership_status, role_status, role_value)
      VALUES
        ('person:mad-dad', 'rev-1', 'confirmed', 'active', 'confirmed', 'MAD DAD'),
        ('person:president', 'rev-1', 'confirmed', 'active', 'confirmed', 'President'),
        ('person:tech-member', 'rev-1', 'confirmed', 'active', 'confirmed', 'Member');
      INSERT INTO community_technical_grants (person_ref, grant_key, status, granted_by_ref, granted_at, note, idempotency_key)
      VALUES ('person:tech-member', 'site_administrator', 'active', 'person:mad-dad', ${now}, 'pre-backup grant', 'grant-ag05-01');
    `);
  } finally {
    sqlite.close();
  }
  const backupPath = join(dir, 'backup.sqlite');
  const manifestPath = join(dir, 'backup.manifest.json');
  const manifest = backupD1Database(sourcePath, backupPath, manifestPath, { now });
  return { backupPath, manifestPath, manifest };
}

function makeEmptyEntries(overrides = {}) {
  return {
    membershipRevocations: [],
    technicalGrantRevocations: [],
    mediaRemovals: [],
    chronicleArchives: [],
    achievementArchives: [],
    automationPolicies: [],
    processingRestrictions: [],
    pendingExternalObligations: [],
    rosterImportSuppressions: [],
    ...overrides,
  };
}

function makeKeyBundle() {
  const ledger = generateKeyPairSync('ed25519');
  const authority = generateKeyPairSync('ed25519');
  const rogue = generateKeyPairSync('ed25519');
  return {
    ledgerPriv: ledger.privateKey.export({ type: 'pkcs8', format: 'pem' }),
    ledgerPub: ledger.publicKey.export({ type: 'spki', format: 'pem' }),
    authPriv: authority.privateKey.export({ type: 'pkcs8', format: 'pem' }),
    authPub: authority.publicKey.export({ type: 'spki', format: 'pem' }),
    roguePriv: rogue.privateKey.export({ type: 'pkcs8', format: 'pem' }),
  };
}

test('AG-05 #1: Reconciliation ledger rejects empty/unsigned/incomplete/stale/mismatched ledgers and reconciles standalone grant revocations, processing restrictions, and pending obligations', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'mad-ag05-ledger-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const now = Date.parse('2026-12-18T12:00:00.000Z');
  const { backupPath, manifestPath, manifest } = await createSeededBackup(dir, now);
  const restoredPath = join(dir, 'restored.sqlite');
  restoreD1Backup(backupPath, restoredPath, { manifestPath, now: now + 30_000 });

  const keys = makeKeyBundle();
  const reconcileNow = now + 120_000;

  const attestFor = (signedLedger, confirmer = 'person:mad-dad', role = 'MAD DAD', status = 'active') =>
    signReconciliationAuthorityAttestation({
      schemaVersion: 'mad-reconciliation-authority-v1',
      backupSha256: manifest.backupSha256,
      ledgerSha256: signedLedger.ledgerSha256,
      confirmedByRef: confirmer,
      confirmedRole: role,
      membershipStatus: status,
      issuedAt: new Date(reconcileNow).toISOString(),
      expiresAt: new Date(reconcileNow + 10 * 60_000).toISOString(),
    }, keys.authPriv);

  // 1a. Empty {} ledger MUST NOT open recovery gate
  assert.throws(
    () => reconcileRestoredD1Database(restoredPath, {
      confirmedByRef: 'person:mad-dad',
      ledger: {},
      authorityAttestation: {},
      trustedLedgerPublicKeyPem: keys.ledgerPub,
      trustedAuthorityPublicKeyPem: keys.authPub,
      now: reconcileNow,
    }),
    /reconciliation_ledger_missing_or_unsigned/,
  );

  // 1b. Missing trusted ledger public key -> explicit fail-closed blocker
  assert.throws(
    () => reconcileRestoredD1Database(restoredPath, {
      confirmedByRef: 'person:mad-dad',
      ledger: {},
      authorityAttestation: {},
      trustedAuthorityPublicKeyPem: keys.authPub,
      now: reconcileNow,
    }),
    /blocker_missing_trusted_ledger_authority/,
  );

  // 1c. Untrusted ledger signature rejected
  const rogueLedger = signReconciliationLedger({
    schemaVersion: 'mad-reconciliation-ledger-v1',
    sourceId: 'rogue',
    backupSha256: manifest.backupSha256,
    backupCreatedAt: manifest.createdAt,
    coverageFrom: manifest.createdAt,
    coverageThrough: new Date(reconcileNow).toISOString(),
    completenessAttested: true,
    entries: makeEmptyEntries(),
  }, keys.roguePriv);
  assert.throws(
    () => reconcileRestoredD1Database(restoredPath, {
      confirmedByRef: 'person:mad-dad',
      ledger: rogueLedger,
      authorityAttestation: attestFor(rogueLedger),
      trustedLedgerPublicKeyPem: keys.ledgerPub,
      trustedAuthorityPublicKeyPem: keys.authPub,
      now: reconcileNow,
    }),
    /reconciliation_ledger_signature_invalid/,
  );

  // 1d. Unattested / partial ledger (`completenessAttested: false`) rejected
  const incompleteLedger = signReconciliationLedger({
    schemaVersion: 'mad-reconciliation-ledger-v1',
    sourceId: 'mad-audit-ledger',
    backupSha256: manifest.backupSha256,
    backupCreatedAt: manifest.createdAt,
    coverageFrom: manifest.createdAt,
    coverageThrough: new Date(reconcileNow).toISOString(),
    completenessAttested: false,
    entries: makeEmptyEntries(),
  }, keys.ledgerPriv);
  assert.throws(
    () => reconcileRestoredD1Database(restoredPath, {
      confirmedByRef: 'person:mad-dad',
      ledger: incompleteLedger,
      authorityAttestation: attestFor(incompleteLedger),
      trustedLedgerPublicKeyPem: keys.ledgerPub,
      trustedAuthorityPublicKeyPem: keys.authPub,
      now: reconcileNow,
    }),
    /reconciliation_ledger_incomplete/,
  );

  // 1e. Omitted mandatory category array rejected
  const missingCategoryEntries = makeEmptyEntries();
  delete missingCategoryEntries.technicalGrantRevocations;
  const missingCatLedger = signReconciliationLedger({
    schemaVersion: 'mad-reconciliation-ledger-v1',
    sourceId: 'mad-audit-ledger',
    backupSha256: manifest.backupSha256,
    backupCreatedAt: manifest.createdAt,
    coverageFrom: manifest.createdAt,
    coverageThrough: new Date(reconcileNow).toISOString(),
    completenessAttested: true,
    entries: missingCategoryEntries,
  }, keys.ledgerPriv);
  assert.throws(
    () => reconcileRestoredD1Database(restoredPath, {
      confirmedByRef: 'person:mad-dad',
      ledger: missingCatLedger,
      authorityAttestation: attestFor(missingCatLedger),
      trustedLedgerPublicKeyPem: keys.ledgerPub,
      trustedAuthorityPublicKeyPem: keys.authPub,
      now: reconcileNow,
    }),
    /reconciliation_ledger_missing_category:technicalGrantRevocations/,
  );

  // 1f. Ledger bound to wrong backup SHA-256 rejected
  const wrongBackupLedger = signReconciliationLedger({
    schemaVersion: 'mad-reconciliation-ledger-v1',
    sourceId: 'mad-audit-ledger',
    backupSha256: 'f'.repeat(64),
    backupCreatedAt: manifest.createdAt,
    coverageFrom: manifest.createdAt,
    coverageThrough: new Date(reconcileNow).toISOString(),
    completenessAttested: true,
    entries: makeEmptyEntries(),
  }, keys.ledgerPriv);
  assert.throws(
    () => reconcileRestoredD1Database(restoredPath, {
      confirmedByRef: 'person:mad-dad',
      ledger: wrongBackupLedger,
      authorityAttestation: attestFor(wrongBackupLedger),
      trustedLedgerPublicKeyPem: keys.ledgerPub,
      trustedAuthorityPublicKeyPem: keys.authPub,
      now: reconcileNow,
    }),
    /reconciliation_ledger_backup_mismatch/,
  );

  // 1g. Coverage gap (`coverageFrom > backupCreatedAt`) rejected
  const gapLedger = signReconciliationLedger({
    schemaVersion: 'mad-reconciliation-ledger-v1',
    sourceId: 'mad-audit-ledger',
    backupSha256: manifest.backupSha256,
    backupCreatedAt: manifest.createdAt,
    coverageFrom: new Date(now + 10_000).toISOString(),
    coverageThrough: new Date(reconcileNow).toISOString(),
    completenessAttested: true,
    entries: makeEmptyEntries(),
  }, keys.ledgerPriv);
  assert.throws(
    () => reconcileRestoredD1Database(restoredPath, {
      confirmedByRef: 'person:mad-dad',
      ledger: gapLedger,
      authorityAttestation: attestFor(gapLedger),
      trustedLedgerPublicKeyPem: keys.ledgerPub,
      trustedAuthorityPublicKeyPem: keys.authPub,
      now: reconcileNow,
    }),
    /reconciliation_ledger_coverage_gap/,
  );

  // 1h. Stale ledger (`now - coverageThrough > maxLedgerAgeMs`) rejected
  const staleLedger = signReconciliationLedger({
    schemaVersion: 'mad-reconciliation-ledger-v1',
    sourceId: 'mad-audit-ledger',
    backupSha256: manifest.backupSha256,
    backupCreatedAt: manifest.createdAt,
    coverageFrom: manifest.createdAt,
    coverageThrough: new Date(now + 1000).toISOString(),
    completenessAttested: true,
    entries: makeEmptyEntries(),
  }, keys.ledgerPriv);
  assert.throws(
    () => reconcileRestoredD1Database(restoredPath, {
      confirmedByRef: 'person:mad-dad',
      ledger: staleLedger,
      authorityAttestation: attestFor(staleLedger),
      trustedLedgerPublicKeyPem: keys.ledgerPub,
      trustedAuthorityPublicKeyPem: keys.authPub,
      now: now + 30 * 60_000,
    }),
    /reconciliation_ledger_stale/,
  );

  // 1i. Valid signed ledger with standalone technical grant revocation, DP-06/DP-07 processing restriction,
  //     AND an UNFINISHED pending external obligation -> persists all 3 cleanly, but KEEPS recovery gate LOCKED!
  const pendingObligationLedger = signReconciliationLedger({
    schemaVersion: 'mad-reconciliation-ledger-v1',
    sourceId: 'mad-audit-ledger-primary',
    backupSha256: manifest.backupSha256,
    backupCreatedAt: manifest.createdAt,
    coverageFrom: manifest.createdAt,
    coverageThrough: new Date(reconcileNow).toISOString(),
    completenessAttested: true,
    entries: makeEmptyEntries({
      technicalGrantRevocations: [
        { personRef: 'person:tech-member', grantKey: 'site_administrator', reason: 'standalone_tech_revocation' },
      ],
      processingRestrictions: [
        {
          restrictionId: 'dp06-res-01',
          subjectRef: 'person:tech-member',
          scope: 'external_publication',
          status: 'active',
          reason: 'dp06_subject_restriction_request',
        },
      ],
      pendingExternalObligations: [
        {
          obligationId: 'cr02-ob-01',
          subjectRef: 'person:tech-member',
          targetSystem: 'telegram',
          action: 'revoke_access',
          status: 'pending',
          reason: 'external_telegram_revocation_unconfirmed',
        },
      ],
    }),
  }, keys.ledgerPriv);

  const pendingResult = reconcileRestoredD1Database(restoredPath, {
    confirmedByRef: 'person:mad-dad',
    ledger: pendingObligationLedger,
    authorityAttestation: attestFor(pendingObligationLedger),
    trustedLedgerPublicKeyPem: keys.ledgerPub,
    trustedAuthorityPublicKeyPem: keys.authPub,
    now: reconcileNow,
  });
  assert.equal(pendingResult.status, 'locked_pending_obligations');
  assert.equal(pendingResult.appliedTechnicalGrantRevocations, 1);
  assert.equal(pendingResult.appliedProcessingRestrictions, 1);
  assert.equal(pendingResult.appliedObligations, 1);
  assert.equal(pendingResult.unresolvedObligations.length, 1);
  assert.equal(inspectD1Database(restoredPath).recoveryGateState, 'locked_pending_reconciliation');

  // Verify standalone technical revocation revoked grant WITHOUT revoking membership, restriction is stored, and /ready is STILL 503
  const checkSqlite = new DatabaseSync(restoredPath);
  try {
    assert.equal(
      checkSqlite.prepare(`SELECT membership_status FROM community_roster_members WHERE person_ref = 'person:tech-member'`).get().membership_status,
      'active',
      'standalone technical grant revocation must preserve active membership',
    );
    assert.equal(
      checkSqlite.prepare(`SELECT COUNT(*) AS c FROM community_technical_grants WHERE person_ref = 'person:tech-member'`).get().c,
      0,
      'standalone technical grant must be revoked',
    );
    assert.equal(
      checkSqlite.prepare(`SELECT status FROM community_processing_restrictions WHERE restriction_id = 'dp06-res-01'`).get().status,
      'active',
    );
    assert.equal(
      checkSqlite.prepare(`SELECT status FROM community_recovery_obligations WHERE obligation_id = 'cr02-ob-01'`).get().status,
      'pending',
    );
    const readyWhilePending = await workerEntry.fetch(new Request('https://mad.example/ready'), makeWorkerBindings(sqliteD1(checkSqlite)));
    assert.equal(readyWhilePending.status, 503, '/ready must remain 503 while pending recovery obligations exist');
  } finally {
    checkSqlite.close();
  }

  // 1j. Fresh signed ledger marking obligation `confirmed_completed` unlocks recovery gate cleanly
  const resolveNow = reconcileNow + 60_000;
  const resolvedLedger = signReconciliationLedger({
    schemaVersion: 'mad-reconciliation-ledger-v1',
    sourceId: 'mad-audit-ledger-primary',
    backupSha256: manifest.backupSha256,
    backupCreatedAt: manifest.createdAt,
    coverageFrom: manifest.createdAt,
    coverageThrough: new Date(resolveNow).toISOString(),
    completenessAttested: true,
    entries: makeEmptyEntries({
      pendingExternalObligations: [
        {
          obligationId: 'cr02-ob-01',
          subjectRef: 'person:tech-member',
          targetSystem: 'telegram',
          action: 'revoke_access',
          status: 'confirmed_completed',
          reason: 'external_telegram_revocation_confirmed',
        },
      ],
    }),
  }, keys.ledgerPriv);
  const resolvedAttestation = signReconciliationAuthorityAttestation({
    schemaVersion: 'mad-reconciliation-authority-v1',
    backupSha256: manifest.backupSha256,
    ledgerSha256: resolvedLedger.ledgerSha256,
    confirmedByRef: 'person:mad-dad',
    confirmedRole: 'MAD DAD',
    membershipStatus: 'active',
    issuedAt: new Date(resolveNow).toISOString(),
    expiresAt: new Date(resolveNow + 10 * 60_000).toISOString(),
  }, keys.authPriv);

  const opened = reconcileRestoredD1Database(restoredPath, {
    confirmedByRef: 'person:mad-dad',
    ledger: resolvedLedger,
    authorityAttestation: resolvedAttestation,
    trustedLedgerPublicKeyPem: keys.ledgerPub,
    trustedAuthorityPublicKeyPem: keys.authPub,
    now: resolveNow,
  });
  assert.equal(opened.status, 'reconciled_open');
  assert.equal(opened.unresolvedObligations.length, 0);
  assert.equal(inspectD1Database(restoredPath).recoveryGateState, 'open');
  assert.equal(inspectD1Database(restoredPath).pendingRecoveryObligations, 0);
});

test('AG-05 #2: Missing mandatory MAC-06 guard row is treated as a violation in operational readiness, inspectD1Database, and reconciliation', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'mad-ag05-guards-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const now = Date.parse('2026-12-18T12:00:00.000Z');
  const { backupPath, manifestPath, manifest } = await createSeededBackup(dir, now);

  // Verify operational readiness detects missing mandatory row (not just tampered row)
  const dbPath = join(dir, 'readiness-check.sqlite');
  restoreD1Backup(backupPath, dbPath, { manifestPath, now: now + 10_000 });
  const sqlite = new DatabaseSync(dbPath);
  try {
    // An open bit without the actual reconciliation evidence is not a confirmed restore.
    sqlite.prepare(`UPDATE community_recovery_gate SET state = 'open' WHERE gate_id = 'primary'`).run();
    const adminStore = createCommunityAdminD1Store(sqliteD1(sqlite));

    const missingReconciliationProof = await adminStore.readOperationalReadiness(now);
    assert.equal(missingReconciliationProof.recoveryEvidence.status, 'unknown');
    sqlite.prepare(`UPDATE community_recovery_gate SET
      reconciled_by_ref = 'person:synthetic-admin', reconciled_at = ?,
      reconciled_ledger_sha256 = ?, authority_key_fingerprint = ? WHERE gate_id = 'primary'`
    ).run(now + 1000, 'a'.repeat(64), 'b'.repeat(64));

    const healthy = await adminStore.readOperationalReadiness(now);
    assert.equal(healthy.status, 'ready');
    assert.equal(healthy.mandatoryGuardsEnforced, true);
    assert.deepEqual(healthy.recoveryEvidence, {
      status: 'verified', backupCreatedAt: new Date(now).toISOString(),
    });

    // A pending gate or incomplete restore-bound proof must not read as a confirmed restore.
    sqlite.prepare(`UPDATE community_recovery_gate SET state = 'locked_pending_reconciliation' WHERE gate_id = 'primary'`).run();
    const noRecordedRestore = await adminStore.readOperationalReadiness(now);
    assert.deepEqual(noRecordedRestore.recoveryEvidence, { status: 'unknown', backupCreatedAt: null });
    sqlite.prepare(`UPDATE community_recovery_gate SET state = 'open', authority_key_fingerprint = NULL WHERE gate_id = 'primary'`).run();
    const incompleteProof = await adminStore.readOperationalReadiness(now);
    assert.deepEqual(incompleteProof.recoveryEvidence, { status: 'unknown', backupCreatedAt: null });
    sqlite.prepare(`UPDATE community_recovery_gate SET authority_key_fingerprint = ? WHERE gate_id = 'primary'`).run('b'.repeat(64));

    // Delete ONE mandatory guard row -> MUST report degraded & mandatoryGuardsEnforced: false!
    sqlite.prepare(`DELETE FROM community_automation_controls WHERE control_key = 'security_access_revocation_guard'`).run();
    const oneMissing = await adminStore.readOperationalReadiness(now);
    assert.equal(oneMissing.status, 'degraded');
    assert.equal(oneMissing.mandatoryGuardsEnforced, false);

    // Delete ALL rows from community_automation_controls -> MUST STILL report degraded & mandatoryGuardsEnforced: false!
    sqlite.prepare(`DELETE FROM community_automation_controls`).run();
    const allMissing = await adminStore.readOperationalReadiness(now);
    assert.equal(allMissing.status, 'degraded');
    assert.equal(allMissing.mandatoryGuardsEnforced, false);
  } finally {
    sqlite.close();
  }

  // inspectD1Database must report both missing mandatory guards
  const inspectedMissing = inspectD1Database(dbPath);
  assert.equal(inspectedMissing.mandatoryGuardsEnforced, false);
  assert.deepEqual(
    inspectedMissing.mandatoryGuardsMissing,
    ['security_access_revocation_guard', 'security_audit_logging_guard'],
  );

  // Reconciliation MUST refuse to open recovery gate if a mandatory guard row is missing in the restored DB!
  const missingRestorePath = join(dir, 'restored-missing-guard.sqlite');
  restoreD1Backup(backupPath, missingRestorePath, { manifestPath, now: now + 20_000 });
  const tamperDb = new DatabaseSync(missingRestorePath);
  try {
    tamperDb.prepare(`DELETE FROM community_automation_controls WHERE control_key = 'security_audit_logging_guard'`).run();
  } finally {
    tamperDb.close();
  }

  const keys = makeKeyBundle();
  const reconcileNow = now + 60_000;
  const ledger = signReconciliationLedger({
    schemaVersion: 'mad-reconciliation-ledger-v1',
    sourceId: 'mad-audit-ledger',
    backupSha256: manifest.backupSha256,
    backupCreatedAt: manifest.createdAt,
    coverageFrom: manifest.createdAt,
    coverageThrough: new Date(reconcileNow).toISOString(),
    completenessAttested: true,
    entries: makeEmptyEntries(),
  }, keys.ledgerPriv);
  const authority = signReconciliationAuthorityAttestation({
    schemaVersion: 'mad-reconciliation-authority-v1',
    backupSha256: manifest.backupSha256,
    ledgerSha256: ledger.ledgerSha256,
    confirmedByRef: 'person:mad-dad',
    confirmedRole: 'MAD DAD',
    membershipStatus: 'active',
    issuedAt: new Date(reconcileNow).toISOString(),
    expiresAt: new Date(reconcileNow + 10 * 60_000).toISOString(),
  }, keys.authPriv);

  assert.throws(
    () => reconcileRestoredD1Database(missingRestorePath, {
      confirmedByRef: 'person:mad-dad',
      ledger,
      authorityAttestation: authority,
      trustedLedgerPublicKeyPem: keys.ledgerPub,
      trustedAuthorityPublicKeyPem: keys.authPub,
      now: reconcileNow,
    }),
    /mandatory_guard_missing:security_audit_logging_guard/,
  );
  assert.equal(inspectD1Database(missingRestorePath).recoveryGateState, 'locked_pending_reconciliation');
});

test('AG-05 #3: Restored DB alone cannot authorize reconciliation; independent out-of-band trusted authority is required and fail-closed on missing/revoked/expired/mismatched attestations', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'mad-ag05-authority-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const now = Date.parse('2026-12-18T12:00:00.000Z');
  const { backupPath, manifestPath, manifest } = await createSeededBackup(dir, now);
  const restoredPath = join(dir, 'restored.sqlite');
  restoreD1Backup(backupPath, restoredPath, { manifestPath, now: now + 15_000 });

  const keys = makeKeyBundle();
  const reconcileNow = now + 90_000;
  const ledger = signReconciliationLedger({
    schemaVersion: 'mad-reconciliation-ledger-v1',
    sourceId: 'mad-audit-ledger',
    backupSha256: manifest.backupSha256,
    backupCreatedAt: manifest.createdAt,
    coverageFrom: manifest.createdAt,
    coverageThrough: new Date(reconcileNow).toISOString(),
    completenessAttested: true,
    entries: makeEmptyEntries(),
  }, keys.ledgerPriv);

  // Notice: in the restored DB, `person:president` is STILL active President (from backup snapshot),
  // but we must NEVER trust the restored DB alone!

  // 3a. Missing independent trusted authority public key -> fail-closed blocker
  assert.throws(
    () => reconcileRestoredD1Database(restoredPath, {
      confirmedByRef: 'person:president',
      ledger,
      trustedLedgerPublicKeyPem: keys.ledgerPub,
      now: reconcileNow,
    }),
    /blocker_missing_trusted_reconciliation_authority/,
  );

  // 3b. Missing authority attestation -> fail-closed blocker
  assert.throws(
    () => reconcileRestoredD1Database(restoredPath, {
      confirmedByRef: 'person:president',
      ledger,
      trustedLedgerPublicKeyPem: keys.ledgerPub,
      trustedAuthorityPublicKeyPem: keys.authPub,
      now: reconcileNow,
    }),
    /blocker_missing_authority_attestation/,
  );

  // 3c. Self-signed / untrusted authority key -> rejected
  const rogueAttestation = signReconciliationAuthorityAttestation({
    schemaVersion: 'mad-reconciliation-authority-v1',
    backupSha256: manifest.backupSha256,
    ledgerSha256: ledger.ledgerSha256,
    confirmedByRef: 'person:president',
    confirmedRole: 'President',
    membershipStatus: 'active',
    issuedAt: new Date(reconcileNow).toISOString(),
    expiresAt: new Date(reconcileNow + 10 * 60_000).toISOString(),
  }, keys.roguePriv);
  assert.throws(
    () => reconcileRestoredD1Database(restoredPath, {
      confirmedByRef: 'person:president',
      ledger,
      authorityAttestation: rogueAttestation,
      trustedLedgerPublicKeyPem: keys.ledgerPub,
      trustedAuthorityPublicKeyPem: keys.authPub,
      now: reconcileNow,
    }),
    /authority_attestation_signature_invalid/,
  );

  // 3d. Independent authority reports `person:president` was revoked post-backup (`former`) -> REJECTED even though restored DB still shows active President!
  const revokedLeaderAttestation = signReconciliationAuthorityAttestation({
    schemaVersion: 'mad-reconciliation-authority-v1',
    backupSha256: manifest.backupSha256,
    ledgerSha256: ledger.ledgerSha256,
    confirmedByRef: 'person:president',
    confirmedRole: 'President',
    membershipStatus: 'former',
    issuedAt: new Date(reconcileNow).toISOString(),
    expiresAt: new Date(reconcileNow + 10 * 60_000).toISOString(),
  }, keys.authPriv);
  assert.throws(
    () => reconcileRestoredD1Database(restoredPath, {
      confirmedByRef: 'person:president',
      ledger,
      authorityAttestation: revokedLeaderAttestation,
      trustedLedgerPublicKeyPem: keys.ledgerPub,
      trustedAuthorityPublicKeyPem: keys.authPub,
      now: reconcileNow,
    }),
    /authority_confirmer_not_active_leadership/,
  );

  // 3e. Expired authority attestation -> rejected
  const expiredAttestation = signReconciliationAuthorityAttestation({
    schemaVersion: 'mad-reconciliation-authority-v1',
    backupSha256: manifest.backupSha256,
    ledgerSha256: ledger.ledgerSha256,
    confirmedByRef: 'person:mad-dad',
    confirmedRole: 'MAD DAD',
    membershipStatus: 'active',
    issuedAt: new Date(reconcileNow - 20 * 60_000).toISOString(),
    expiresAt: new Date(reconcileNow - 1000).toISOString(),
  }, keys.authPriv);
  assert.throws(
    () => reconcileRestoredD1Database(restoredPath, {
      confirmedByRef: 'person:mad-dad',
      ledger,
      authorityAttestation: expiredAttestation,
      trustedLedgerPublicKeyPem: keys.ledgerPub,
      trustedAuthorityPublicKeyPem: keys.authPub,
      now: reconcileNow,
    }),
    /authority_attestation_expired/,
  );

  // 3f. Authority attestation bound to a DIFFERENT ledger digest -> rejected
  const mismatchedLedgerAttestation = signReconciliationAuthorityAttestation({
    schemaVersion: 'mad-reconciliation-authority-v1',
    backupSha256: manifest.backupSha256,
    ledgerSha256: '0'.repeat(64),
    confirmedByRef: 'person:mad-dad',
    confirmedRole: 'MAD DAD',
    membershipStatus: 'active',
    issuedAt: new Date(reconcileNow).toISOString(),
    expiresAt: new Date(reconcileNow + 10 * 60_000).toISOString(),
  }, keys.authPriv);
  assert.throws(
    () => reconcileRestoredD1Database(restoredPath, {
      confirmedByRef: 'person:mad-dad',
      ledger,
      authorityAttestation: mismatchedLedgerAttestation,
      trustedLedgerPublicKeyPem: keys.ledgerPub,
      trustedAuthorityPublicKeyPem: keys.authPub,
      now: reconcileNow,
    }),
    /authority_attestation_ledger_mismatch/,
  );

  // 3g. Defense-in-depth: if the signed ledger itself revokes `person:president`, reconciled DB check ALSO rejects
  const selfRevokingLedger = signReconciliationLedger({
    schemaVersion: 'mad-reconciliation-ledger-v1',
    sourceId: 'mad-audit-ledger',
    backupSha256: manifest.backupSha256,
    backupCreatedAt: manifest.createdAt,
    coverageFrom: manifest.createdAt,
    coverageThrough: new Date(reconcileNow).toISOString(),
    completenessAttested: true,
    entries: makeEmptyEntries({
      membershipRevocations: [{ personRef: 'person:president', reason: 'post_backup_removal' }],
    }),
  }, keys.ledgerPriv);
  const stalePresidentAttestation = signReconciliationAuthorityAttestation({
    schemaVersion: 'mad-reconciliation-authority-v1',
    backupSha256: manifest.backupSha256,
    ledgerSha256: selfRevokingLedger.ledgerSha256,
    confirmedByRef: 'person:president',
    confirmedRole: 'President',
    membershipStatus: 'active',
    issuedAt: new Date(reconcileNow).toISOString(),
    expiresAt: new Date(reconcileNow + 10 * 60_000).toISOString(),
  }, keys.authPriv);
  assert.throws(
    () => reconcileRestoredD1Database(restoredPath, {
      confirmedByRef: 'person:president',
      ledger: selfRevokingLedger,
      authorityAttestation: stalePresidentAttestation,
      trustedLedgerPublicKeyPem: keys.ledgerPub,
      trustedAuthorityPublicKeyPem: keys.authPub,
      now: reconcileNow,
    }),
    /reconciliation_confirmer_not_authorized/,
  );

  // Recovery gate MUST still be locked after ALL 7 rejected attempts!
  assert.equal(inspectD1Database(restoredPath).recoveryGateState, 'locked_pending_reconciliation');

  // 3h. Valid independent trusted authority attestation for active `MAD DAD` + valid signed ledger succeeds and records provenance
  const validAttestation = signReconciliationAuthorityAttestation({
    schemaVersion: 'mad-reconciliation-authority-v1',
    backupSha256: manifest.backupSha256,
    ledgerSha256: selfRevokingLedger.ledgerSha256,
    confirmedByRef: 'person:mad-dad',
    confirmedRole: 'MAD DAD',
    membershipStatus: 'active',
    issuedAt: new Date(reconcileNow).toISOString(),
    expiresAt: new Date(reconcileNow + 10 * 60_000).toISOString(),
  }, keys.authPriv);
  const unlocked = reconcileRestoredD1Database(restoredPath, {
    confirmedByRef: 'person:mad-dad',
    ledger: selfRevokingLedger,
    authorityAttestation: validAttestation,
    trustedLedgerPublicKeyPem: keys.ledgerPub,
    trustedAuthorityPublicKeyPem: keys.authPub,
    now: reconcileNow,
  });
  assert.equal(unlocked.status, 'reconciled_open');
  assert.equal(unlocked.ledgerSha256, selfRevokingLedger.ledgerSha256);
  assert.ok(unlocked.authorityKeyFingerprint.length === 64);

  const finalDb = new DatabaseSync(restoredPath, { readOnly: true });
  try {
    const gate = finalDb.prepare(`
      SELECT state, reconciled_by_ref, reconciled_ledger_sha256, authority_key_fingerprint
      FROM community_recovery_gate WHERE gate_id = 'primary'
    `).get();
    assert.equal(gate.state, 'open');
    assert.equal(gate.reconciled_by_ref, 'person:mad-dad');
    assert.equal(gate.reconciled_ledger_sha256, selfRevokingLedger.ledgerSha256);
    assert.equal(gate.authority_key_fingerprint, unlocked.authorityKeyFingerprint);
  } finally {
    finalDb.close();
  }
});
