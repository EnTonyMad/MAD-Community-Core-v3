import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import workerEntry, {
  createCloudflareApiWorker,
  createD1SteamAccessComposition,
} from '../apps/api/src/index.ts';
import { createD1SteamCommunityReaders } from '../modules/community/src/persistence/d1-steam-readers.ts';
import {
  backupD1Database,
  inspectD1Database,
  reconcileRestoredD1Database,
  restoreD1Backup,
  signReconciliationAuthorityAttestation,
  signReconciliationLedger,
  verifyD1Backup,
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

const ORIGIN = 'https://mad.example';
const COOKIE = '__Host-mad_session';
const NOW = Date.UTC(2026, 11, 18, 6, 0, 0);

const ALL_ROLES = [
  ['mad-dad', 'MAD DAD', 'MAD_Dad'],
  ['president', 'President', 'MAD_President'],
  ['vp', 'Vice-President', 'MAD_VP'],
  ['main-warden', 'Main Warden', 'MAD_MainWarden'],
  ['warden', 'Warden', 'MAD_Warden'],
  ['game-warden', 'Game Warden', 'MAD_GameWarden'],
  ['ancient', 'Ancient', 'MAD_Ancient'],
  ['legend', 'Legend', 'MAD_Legend'],
  ['member', 'Member', 'MAD_Member'],
  ['member-sa', 'Member', 'MAD_SiteAdmin'],
  ['junior', 'MAD Junior', 'MAD_Junior'],
  ['candidate', 'Candidate', 'MAD_Candidate'],
  ['visa', 'MAD VISA', 'MAD_Visa'],
  ['guest', 'Guest', 'MAD_Guest'],
];

const INTERNAL_KEYS = new Set([
  'mad-dad', 'president', 'vp', 'main-warden', 'warden', 'game-warden',
  'ancient', 'legend', 'member', 'member-sa', 'junior',
]);
const MODERATOR_KEYS = new Set(['mad-dad', 'president', 'vp', 'main-warden', 'warden']);
const CHRONICLE_EDITOR_KEYS = new Set(['mad-dad', 'president', 'member-sa']);
const ADMIN_OVERVIEW_KEYS = new Set(['mad-dad', 'president', 'vp', 'member-sa']);
const AUTOMATION_KEYS = new Set(['mad-dad', 'president']);
const SITE_ADMIN_GRANTOR_KEYS = new Set(['mad-dad', 'president', 'vp']);
const AUDIT_AND_READINESS_KEYS = new Set(['mad-dad', 'president', 'member-sa']);
const ACHIEVEMENTS_MANAGER_KEYS = new Set(['mad-dad', 'president']);

test('AG-03 convergence: sequential migrations, full role matrix, and F13 backup/restore reconciliation', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'mad-ag03-convergence-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const dbPath = join(dir, 'mad-core.sqlite');
  const sqlite = new DatabaseSync(dbPath);

  try {
    for (const file of MIGRATION_FILES) {
      sqlite.exec(await readFile(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
    }

    const completeSchema = inspectD1Database(dbPath);
    assert.deepEqual(completeSchema.missingTables, [], 'the current canonical schema passes recovery completeness');
    for (const missingTable of ['match_canonical_revisions', 'community_roster_import_suppressions']) {
      const incompletePath = join(dir, `missing-${missingTable}.sqlite`);
      await copyFile(dbPath, incompletePath);
      const incomplete = new DatabaseSync(incompletePath);
      try {
        incomplete.exec(`DROP TABLE ${missingTable}`);
      } finally {
        incomplete.close();
      }
      const inspection = inspectD1Database(incompletePath);
      assert.deepEqual(inspection.missingTables, [missingTable], `missing ${missingTable} fails recovery completeness`);
      assert.equal(inspection.mandatoryGuardsEnforced, false, `missing ${missingTable} cannot report mandatory recovery guards as enforced`);
    }

    const db = sqliteD1(sqlite);
    const workerBindings = {
      DB: db,
      MAD_PUBLIC_ORIGIN: ORIGIN,
      MAD_STEAM_START_PATH: '/_internal/auth/steam/start',
      MAD_STEAM_CALLBACK_PATH: '/_internal/auth/steam/callback',
      MAD_STEAM_SUCCESS_PATH: '/',
      MAD_SESSION_COOKIE_NAME: COOKIE,
    };

    // 1. Verify production Worker /ready passes after sequential 0001-0018 migrations
    const readyRes = await workerEntry.fetch(new Request(`${ORIGIN}/ready`), workerBindings);
    assert.equal(readyRes.status, 200, 'default Worker /ready must be 200 after migrations 0001-0018');
    assert.deepEqual(await readyRes.json(), { status: 'ready' });

    // Seed all official roles + canonical nicknames + 1 active Site Administrator technical grant
    for (let i = 0; i < ALL_ROLES.length; i++) {
      const [key, role, nickname] = ALL_ROLES[i];
      const personRef = `person:${key}`;
      const steamId = `76561198000000${String(100 + i)}`;
      sqlite.prepare(`
        INSERT INTO community_external_account_links (
          account_link_id, provider, subject, person_ref, status, evidence_ref, confirmed_by, valid_from, valid_until
        ) VALUES (?, 'steam', ?, ?, 'confirmed', ?, 'person:mad-dad', '2026-12-01T00:00:00.000Z', NULL)
      `).run(`link:${key}`, steamId, personRef, `ev:link:${key}`);
      sqlite.prepare(`
        INSERT INTO community_roster_members (person_ref, revision, identity_status, membership_status, role_status, role_value)
        VALUES (?, 'rev-1', 'confirmed', 'active', 'confirmed', ?)
      `).run(personRef, role);
      sqlite.prepare(`
        INSERT INTO community_nickname_periods (
          nickname_period_id, person_ref, nickname, status, source_kind, start_status, effective_from,
          effective_from_evidence_ref, end_status, effective_until, end_evidence_ref, evidence_ref,
          identity_link_evidence_ref, confirmed_by, confirmed_at
        ) VALUES (?, ?, ?, 'confirmed', 'roster-entry', 'unknown', NULL, NULL, 'open', NULL, NULL, ?, ?, 'person:mad-dad', '2026-12-01T00:00:00.000Z')
      `).run(`np:${key}`, personRef, nickname, `ev:np:${key}`, `ev:link:${key}`);
    }
    sqlite.prepare(`
      INSERT INTO community_technical_grants (person_ref, grant_key, status, granted_by_ref, granted_at, note, idempotency_key)
      VALUES ('person:member-sa', 'site_administrator', 'active', 'person:president', ?, 'Initial technical admin', 'seed-sa-1')
    `).run(NOW);

    const composition = createD1SteamAccessComposition(db, {
      publicOrigin: ORIGIN,
      startPath: '/_internal/auth/steam/start',
      callbackPath: '/_internal/auth/steam/callback',
      successPath: '/',
      sessionCookieName: COOKIE,
      now: () => NOW,
    });
    const worker = createCloudflareApiWorker(() => composition.dependencies);

    const community = createD1SteamCommunityReaders(db);
    const cookies = new Map();
    for (let i = 0; i < ALL_ROLES.length; i++) {
      const [key] = ALL_ROLES[i];
      const steamId = `76561198000000${String(100 + i)}`;
      const link = await community.accountLinks.resolveConfirmed({ provider: 'steam', subject: steamId, at: NOW });
      assert.equal(link.status, 'confirmed', `link confirmed for ${key}`);
      const issued = await composition.access.binding.sessions.issueSession({
        personRef: `person:${key}`,
        provider: 'steam',
        subject: steamId,
        authenticationMethod: 'steam-openid-2.0',
        identityRevision: link.identityRevision,
        expectedCommunityRevision: 'rev-1',
        notAfter: NOW + 24 * 60 * 60_000,
      });
      assert.equal(issued.status, 'issued', `session issued for ${key}`);
      cookies.set(key, `${COOKIE}=${issued.token}`);
    }

    const call = (roleKey, path, { method = 'GET', body, idempotencyKey } = {}) => worker.fetch(
      new Request(`${ORIGIN}${path}`, {
        method,
        headers: {
          cookie: cookies.get(roleKey),
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      }),
      { DB: db },
    );

    // Seed one media item & one assembly thread so moderation/archive endpoints have concrete targets
    const seedMediaRes = await call('member', '/api/community-life/media', {
      method: 'POST',
      idempotencyKey: 'matrix-media-seed-01',
      body: {
        category: 'highlight',
        title: 'Matrix Highlight',
        description: 'Official clip',
        sourceUrl: 'https://youtu.be/testclip123',
      },
    });
    assert.equal(seedMediaRes.status, 201);
    const seedMedia = (await seedMediaRes.json()).item;

    const seedThreadRes = await call('member', '/api/community-life/assembly/threads', {
      method: 'POST',
      idempotencyKey: 'matrix-thread-seed-01',
      body: { title: 'Matrix Assembly Topic', summary: 'Discussion summary' },
    });
    assert.equal(seedThreadRes.status, 201);
    const seedThread = (await seedThreadRes.json()).thread;

    // 2. Verify FULL authorization matrix across all 14 principals!
    for (const [key] of ALL_ROLES) {
      const isInternal = INTERNAL_KEYS.has(key);

      // F15 Charter GET
      assert.equal((await call(key, '/api/community-life/charter')).status, isInternal ? 200 : 403, `Charter GET for ${key}`);

      // F16 Media GET
      assert.equal((await call(key, '/api/community-life/media')).status, isInternal ? 200 : 403, `Media GET for ${key}`);

      // F16 Media Moderate (check non-moderators get 403; moderators get 409 on mismatched revision, never 403)
      const modRes = await call(key, `/api/community-life/media/${seedMedia.mediaId}/moderation`, {
        method: 'POST',
        body: { expectedRevision: 99, action: 'approve' },
      });
      assert.equal(modRes.status, MODERATOR_KEYS.has(key) ? 409 : 403, `Media moderate for ${key}`);

      // F19 Assembly GET & archive check
      assert.equal((await call(key, '/api/community-life/assembly')).status, isInternal ? 200 : 403, `Assembly GET for ${key}`);
      const arcRes = await call(key, `/api/community-life/assembly/threads/${seedThread.threadId}/status`, {
        method: 'POST',
        body: { expectedRevision: 99, status: 'archived' },
      });
      assert.equal(arcRes.status, MODERATOR_KEYS.has(key) ? 409 : 403, `Assembly status for ${key}`);

      // F07 Chronicle GET & POST
      assert.equal((await call(key, '/api/community-life/chronicle')).status, isInternal ? 200 : 403, `Chronicle GET for ${key}`);
      const chrPost = await call(key, '/api/community-life/chronicle', {
        method: 'POST',
        idempotencyKey: `matrix-chron-${key}-01`,
        body: {
          eventDate: '2026-12-18',
          datePrecision: 'day',
          title: { ru: `Веха ${key}`, uk: `Віха ${key}`, en: `Milestone ${key}` },
          summary: { ru: 'Подтверждено', uk: 'Підтверджено', en: 'Confirmed' },
        },
      });
      assert.equal(chrPost.status, CHRONICLE_EDITOR_KEYS.has(key) ? 201 : 403, `Chronicle POST for ${key}`);

      // F11 Admin Overview, Automation Control, Site Admin Grant, Audit, and F13 Readiness
      assert.equal((await call(key, '/api/admin/overview')).status, ADMIN_OVERVIEW_KEYS.has(key) ? 200 : 403, `Admin overview for ${key}`);
      const autoRes = await call(key, '/api/admin/automation/cs2_daily_reports', {
        method: 'PATCH',
        body: { expectedRevision: 99, enabled: false, mode: 'disabled' },
      });
      assert.equal(autoRes.status, AUTOMATION_KEYS.has(key) ? 409 : 403, `Automation PATCH for ${key}`);
      const grantRes = await call(key, '/api/admin/technical-grants/site-administrator', {
        method: 'POST',
        idempotencyKey: `matrix-grant-${key}-01`,
        body: { memberRef: 'adm-member-0000000000000000', confirmCritical: true },
      });
      assert.equal(grantRes.status, SITE_ADMIN_GRANTOR_KEYS.has(key) ? 404 : 403, `Site Admin grant for ${key}`);
      assert.equal((await call(key, '/api/admin/audit')).status, AUDIT_AND_READINESS_KEYS.has(key) ? 200 : 403, `Admin audit for ${key}`);
      assert.equal((await call(key, '/api/admin/readiness')).status, AUDIT_AND_READINESS_KEYS.has(key) ? 200 : 403, `F13 readiness for ${key}`);

      // F20 Lobby Group GET
      assert.equal((await call(key, '/api/community-life/lobby/active')).status, isInternal ? 200 : 403, `Lobby active for ${key}`);

      // F06 Achievements GET & POST
      assert.equal((await call(key, '/api/community-life/achievements')).status, isInternal ? 200 : 403, `Achievements GET for ${key}`);
      const achPost = await call(key, '/api/community-life/achievements', {
        method: 'POST',
        idempotencyKey: `matrix-ach-${key}-01`,
        body: {
          category: 'milestone',
          title: { ru: `Веха ${key}`, uk: `Віха ${key}`, en: `Milestone ${key}` },
          description: { ru: 'Описание', uk: 'Опис', en: 'Description' },
          evidenceNote: 'Подтверждённый протокол MAD',
          datePrecision: 'year',
          achievedDate: '2026',
        },
      });
      assert.equal(achPost.status, ACHIEVEMENTS_MANAGER_KEYS.has(key) ? 201 : 403, `Achievements POST for ${key}`);
    }

    // Verify F13 readiness payload reports 24/24 tables and accurate domain counts
    const readinessBody = await (await call('member-sa', '/api/admin/readiness')).json();
    assert.equal(readinessBody.status, 'ready');
    assert.equal(readinessBody.schemaComplete, true);
    assert.equal(readinessBody.presentTablesCount, readinessBody.expectedTablesCount);
    assert.equal(readinessBody.domainCounts.chronicleEntries, 3);
    assert.equal(readinessBody.domainCounts.achievements, 2);
    assert.equal(readinessBody.domainCounts.activeSiteAdministrators, 1);

    // AUTH-03: revoking a President immediately denies ALL endpoints even with an unrevoked cookie
    sqlite.prepare(`UPDATE community_roster_members SET membership_status = 'former', revision = 'rev-2' WHERE person_ref = 'person:president'`).run();
    for (const path of [
      '/api/community-life/charter',
      '/api/community-life/media',
      '/api/community-life/assembly',
      '/api/community-life/chronicle',
      '/api/admin/overview',
      '/api/admin/readiness',
      '/api/community-life/lobby/active',
      '/api/community-life/achievements',
    ]) {
      const revokedRes = await call('president', path);
      assert.ok(revokedRes.status === 401 || revokedRes.status === 403, `Former member must be immediately denied on ${path}, got ${revokedRes.status}`);
    }

    // 3. F13 full-schema backup, verify, tamper detection, and safe session-revoking restore
    sqlite.close();
    const backupPath = join(dir, 'backup.sqlite');
    const manifestPath = join(dir, 'backup.manifest.json');
    const backupManifest = backupD1Database(dbPath, backupPath, manifestPath);
    assert.equal(backupManifest.integrity, 'ok');
    assert.equal(backupManifest.foreignKeyViolations, 0);
    assert.deepEqual(backupManifest.missingTables, []);
    assert.equal(backupManifest.tableRowCounts.community_chronicle_entries, 3);
    assert.equal(backupManifest.tableRowCounts.community_achievements, 2);
    assert.ok(backupManifest.tableRowCounts.access_sessions >= ALL_ROLES.length);

    const verified = verifyD1Backup(backupPath, manifestPath);
    assert.equal(verified.status, 'verified');

    // Tamper check
    const tamperedPath = join(dir, 'tampered.sqlite');
    await writeFile(tamperedPath, Buffer.concat([await readFile(backupPath), Buffer.from('corrupt')]));
    assert.equal(verifyD1Backup(tamperedPath, manifestPath).reason, 'sha256_mismatch');

    // Safe restore revokes all stored access_sessions (AUTH-03 / DP-07) and locks recovery gate (FG-05 / ML-19)
    const restoredPath = join(dir, 'restored.sqlite');
    const restored = restoreD1Backup(backupPath, restoredPath, { manifestPath });
    assert.equal(restored.status, 'restored_locked_pending_reconciliation');
    assert.equal(restored.recoveryGateState, 'locked_pending_reconciliation');
    assert.ok(restored.revokedSessions >= ALL_ROLES.length);
    const inspectedRestored = inspectD1Database(restoredPath);
    assert.equal(inspectedRestored.integrity, 'ok');
    assert.equal(inspectedRestored.recoveryGateState, 'locked_pending_reconciliation');
    assert.equal(inspectedRestored.mandatoryGuardsEnforced, false, 'locked recovery gate keeps operational readiness degraded');
    assert.equal(inspectedRestored.tableRowCounts.access_sessions, 0, 'safe restore revokes all sessions');
    assert.equal(inspectedRestored.tableRowCounts.community_chronicle_entries, 3);
    assert.equal(inspectedRestored.tableRowCounts.community_media_items, 1);
    assert.equal(inspectedRestored.tableRowCounts.community_assembly_threads, 1);
    assert.equal(inspectedRestored.tableRowCounts.community_achievements, 2);
    assert.equal(inspectedRestored.tableRowCounts.community_technical_grants, 1);

    // A valid backup whose session invalidation aborts must never publish a final target.
    const failureSourcePath = join(dir, 'restore-failure-source.sqlite');
    await copyFile(backupPath, failureSourcePath);
    const failureSource = new DatabaseSync(failureSourcePath);
    failureSource.exec(`CREATE TRIGGER abort_restore_session_delete
      BEFORE DELETE ON access_sessions BEGIN SELECT RAISE(ABORT, 'synthetic restore failure'); END`);
    failureSource.close();
    const failureBackupPath = join(dir, 'restore-failure-backup.sqlite');
    const failureManifestPath = join(dir, 'restore-failure.manifest.json');
    const failureManifest = backupD1Database(failureSourcePath, failureBackupPath, failureManifestPath);
    assert.equal(failureManifest.integrity, 'ok');
    const failedRestorePath = join(dir, 'failed-restore.sqlite');
    assert.throws(() => restoreD1Backup(failureBackupPath, failedRestorePath, { manifestPath: failureManifestPath }), /synthetic restore failure/);
    await assert.rejects(readFile(failedRestorePath), { code: 'ENOENT' });
    const preservedTargetPath = join(dir, 'preserved-target.sqlite');
    const preservedTargetBytes = Buffer.from('existing target must not be replaced');
    await writeFile(preservedTargetPath, preservedTargetBytes);
    assert.throws(() => restoreD1Backup(backupPath, preservedTargetPath, { manifestPath }), /Restore target already exists/);
    assert.deepEqual(await readFile(preservedTargetPath), preservedTargetBytes);

    const ledgerKeys = generateKeyPairSync('ed25519');
    const authorityKeys = generateKeyPairSync('ed25519');
    const reconcileNow = Date.parse(backupManifest.createdAt) + 60_000;

    // Missing signed suppression scope must fail closed; exact replay is idempotent and keeps
    // recovery locked because the existing path cannot prove local erasure from a backup.
    const suppressionRestoredPath = join(dir, 'suppression-restored.sqlite');
    restoreD1Backup(backupPath, suppressionRestoredPath, { manifestPath });
    const incompleteLedger = signReconciliationLedger({
      schemaVersion: 'mad-reconciliation-ledger-v1',
      sourceId: 'mad-audit-ledger-suppression-fixture',
      backupSha256: backupManifest.backupSha256,
      backupCreatedAt: backupManifest.createdAt,
      coverageFrom: backupManifest.createdAt,
      coverageThrough: new Date(reconcileNow).toISOString(),
      completenessAttested: true,
      entries: {
        membershipRevocations: [], technicalGrantRevocations: [], mediaRemovals: [],
        chronicleArchives: [], achievementArchives: [], automationPolicies: [],
        processingRestrictions: [], pendingExternalObligations: [],
      },
    }, ledgerKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }));
    assert.throws(() => reconcileRestoredD1Database(suppressionRestoredPath, {
      confirmedByRef: 'person:mad-dad', ledger: incompleteLedger,
      authorityAttestation: {},
      trustedLedgerPublicKeyPem: ledgerKeys.publicKey.export({ type: 'spki', format: 'pem' }),
      trustedAuthorityPublicKeyPem: authorityKeys.publicKey.export({ type: 'spki', format: 'pem' }),
      now: reconcileNow,
    }), /reconciliation_ledger_missing_category:rosterImportSuppressions/);
    assert.equal(inspectD1Database(suppressionRestoredPath).recoveryGateState, 'locked_pending_reconciliation');

    const suppressionEntry = {
      suppressionRef: 'suppression:synthetic-f13', digestKind: 'legacy-source-id',
      subjectDigest: 'a'.repeat(64), sourceRef: 'source:synthetic-f13',
      evidenceRef: 'evidence:synthetic-f13', recordedBy: 'person:mad-dad',
      recordedAt: new Date(reconcileNow - 1).toISOString(),
    };
    const suppressionLedger = signReconciliationLedger({
      schemaVersion: 'mad-reconciliation-ledger-v1',
      sourceId: 'mad-audit-ledger-suppression-fixture',
      backupSha256: backupManifest.backupSha256,
      backupCreatedAt: backupManifest.createdAt,
      coverageFrom: backupManifest.createdAt,
      coverageThrough: new Date(reconcileNow).toISOString(),
      completenessAttested: true,
      entries: {
        membershipRevocations: [], technicalGrantRevocations: [], mediaRemovals: [],
        chronicleArchives: [], achievementArchives: [], automationPolicies: [],
        processingRestrictions: [], pendingExternalObligations: [], rosterImportSuppressions: [suppressionEntry],
      },
    }, ledgerKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }));
    const suppressionAuthority = signReconciliationAuthorityAttestation({
      schemaVersion: 'mad-reconciliation-authority-v1',
      backupSha256: backupManifest.backupSha256,
      ledgerSha256: suppressionLedger.ledgerSha256,
      confirmedByRef: 'person:mad-dad', confirmedRole: 'MAD DAD', membershipStatus: 'active',
      issuedAt: new Date(reconcileNow).toISOString(),
      expiresAt: new Date(reconcileNow + 10 * 60_000).toISOString(),
    }, authorityKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }));
    const suppressionOptions = {
      confirmedByRef: 'person:mad-dad', ledger: suppressionLedger,
      authorityAttestation: suppressionAuthority,
      trustedLedgerPublicKeyPem: ledgerKeys.publicKey.export({ type: 'spki', format: 'pem' }),
      trustedAuthorityPublicKeyPem: authorityKeys.publicKey.export({ type: 'spki', format: 'pem' }),
      now: reconcileNow,
    };
    const suppressionFirst = reconcileRestoredD1Database(suppressionRestoredPath, suppressionOptions);
    assert.equal(suppressionFirst.status, 'locked_pending_suppression_erasure');
    assert.equal(suppressionFirst.appliedRosterImportSuppressions, 1);
    assert.equal(suppressionFirst.pendingSuppressionErasures, 1);
    const suppressionRetry = reconcileRestoredD1Database(suppressionRestoredPath, suppressionOptions);
    assert.equal(suppressionRetry.status, 'locked_pending_suppression_erasure');
    assert.equal(suppressionRetry.appliedRosterImportSuppressions, 0);

    const conflictEntry = { ...suppressionEntry, evidenceRef: 'evidence:conflicting-f13' };
    const conflictLedger = signReconciliationLedger({
      schemaVersion: 'mad-reconciliation-ledger-v1',
      sourceId: 'mad-audit-ledger-suppression-fixture',
      backupSha256: backupManifest.backupSha256,
      backupCreatedAt: backupManifest.createdAt,
      coverageFrom: backupManifest.createdAt,
      coverageThrough: new Date(reconcileNow).toISOString(),
      completenessAttested: true,
      entries: {
        membershipRevocations: [], technicalGrantRevocations: [], mediaRemovals: [],
        chronicleArchives: [], achievementArchives: [], automationPolicies: [],
        processingRestrictions: [], pendingExternalObligations: [], rosterImportSuppressions: [conflictEntry],
      },
    }, ledgerKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }));
    const conflictAuthority = signReconciliationAuthorityAttestation({
      schemaVersion: 'mad-reconciliation-authority-v1', backupSha256: backupManifest.backupSha256,
      ledgerSha256: conflictLedger.ledgerSha256, confirmedByRef: 'person:mad-dad',
      confirmedRole: 'MAD DAD', membershipStatus: 'active',
      issuedAt: new Date(reconcileNow).toISOString(), expiresAt: new Date(reconcileNow + 10 * 60_000).toISOString(),
    }, authorityKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }));
    assert.throws(() => reconcileRestoredD1Database(suppressionRestoredPath, {
      ...suppressionOptions, ledger: conflictLedger, authorityAttestation: conflictAuthority,
    }), /roster_import_suppression_conflict/);
    assert.equal(inspectD1Database(suppressionRestoredPath).recoveryGateState, 'locked_pending_reconciliation');
    const suppressionDb = new DatabaseSync(suppressionRestoredPath, { readOnly: true });
    try {
      assert.equal(suppressionDb.prepare('SELECT COUNT(*) AS count FROM community_roster_import_suppressions').get().count, 1);
    } finally { suppressionDb.close(); }

    // Explicit leadership reconciliation with signed complete ledger & independent trusted authority
    const signedLedger = signReconciliationLedger({
      schemaVersion: 'mad-reconciliation-ledger-v1',
      sourceId: 'mad-audit-ledger-primary',
      backupSha256: backupManifest.backupSha256,
      backupCreatedAt: backupManifest.createdAt,
      coverageFrom: backupManifest.createdAt,
      coverageThrough: new Date(reconcileNow).toISOString(),
      completenessAttested: true,
      entries: {
        membershipRevocations: [],
        technicalGrantRevocations: [],
        mediaRemovals: [],
        chronicleArchives: [],
        achievementArchives: [],
        automationPolicies: [],
        processingRestrictions: [],
        pendingExternalObligations: [],
        rosterImportSuppressions: [],
      },
    }, ledgerKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }));
    const authorityAttestation = signReconciliationAuthorityAttestation({
      schemaVersion: 'mad-reconciliation-authority-v1',
      backupSha256: backupManifest.backupSha256,
      ledgerSha256: signedLedger.ledgerSha256,
      confirmedByRef: 'person:mad-dad',
      confirmedRole: 'MAD DAD',
      membershipStatus: 'active',
      issuedAt: new Date(reconcileNow).toISOString(),
      expiresAt: new Date(reconcileNow + 10 * 60_000).toISOString(),
    }, authorityKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }));

    const reconciled = reconcileRestoredD1Database(restoredPath, {
      confirmedByRef: 'person:mad-dad',
      ledger: signedLedger,
      authorityAttestation,
      trustedLedgerPublicKeyPem: ledgerKeys.publicKey.export({ type: 'spki', format: 'pem' }),
      trustedAuthorityPublicKeyPem: authorityKeys.publicKey.export({ type: 'spki', format: 'pem' }),
      now: reconcileNow,
    });
    assert.equal(reconciled.status, 'reconciled_open');
    const inspectedOpen = inspectD1Database(restoredPath);
    assert.equal(inspectedOpen.recoveryGateState, 'open');
    assert.equal(inspectedOpen.mandatoryGuardsEnforced, true);
  } finally {
    try { sqlite.close(); } catch { /* already closed */ }
  }
});
