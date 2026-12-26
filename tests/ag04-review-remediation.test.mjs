import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import workerEntry, {
  createCloudflareApiWorker,
  createD1SteamAccessComposition,
} from '../apps/api/src/index.ts';
import {
  backupD1Database,
  inspectD1Database,
  reconcileRestoredD1Database,
  restoreD1Backup,
  signReconciliationAuthorityAttestation,
  signReconciliationLedger,
} from '../tools/d1-operational-recovery.mjs';
import { CommunityLobbyGroupApplication } from '../modules/community/src/community-lobby-group.ts';
import {
  createCommunityLobbyGroupD1Store,
  opaqueLobbyMemberRef,
} from '../apps/api/src/community-lobby-group-d1-store.ts';
import { createCommunityLobbyGroupHttpAdapter } from '../apps/api/src/community-lobby-group-http-adapter.ts';
import { createCommunityLobbyD1Store } from '../apps/api/src/community-lobby-d1-store.ts';
import { createCommunityChronicleD1Store } from '../apps/api/src/community-chronicle-d1-store.ts';
import {
  createCommunityAdminD1Store,
  opaqueAdminMemberRef,
} from '../apps/api/src/community-admin-d1-store.ts';
import { createCommunityAchievementsD1Store } from '../apps/api/src/community-achievements-d1-store.ts';
import { createCommunityMediaD1Store } from '../apps/api/src/community-media-d1-store.ts';
import { createCommunityAssemblyD1Store } from '../apps/api/src/community-assembly-d1-store.ts';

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

async function applyAllMigrations(sqlite) {
  for (const file of MIGRATION_FILES) {
    sqlite.exec(await readFile(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
}

function seedMember(sqlite, { personRef, steamId, role, nickname }) {
  sqlite.prepare(`
    INSERT INTO community_roster_members (person_ref, revision, identity_status, membership_status, role_status, role_value)
    VALUES (?, 'rev-1', 'confirmed', 'active', 'confirmed', ?)
  `).run(personRef, role);
  if (steamId) {
    sqlite.prepare(`
      INSERT INTO community_external_account_links (
        account_link_id, provider, subject, person_ref, status, evidence_ref, confirmed_by, valid_from, valid_until
      ) VALUES (?, 'steam', ?, ?, 'confirmed', 'ev-link', 'person:mad-dad', '2026-12-01T00:00:00.000Z', NULL)
    `).run(`link-${personRef}`, steamId, personRef);
  }
  sqlite.prepare(`
    INSERT INTO community_nickname_periods (
      nickname_period_id, person_ref, nickname, status, source_kind, start_status, effective_from,
      effective_from_evidence_ref, end_status, effective_until, end_evidence_ref, evidence_ref,
      identity_link_evidence_ref, confirmed_by, confirmed_at
    ) VALUES (?, ?, ?, 'confirmed', 'roster-entry', 'unknown', NULL, NULL, 'open', NULL, NULL, 'ev-nick', 'link-nick', 'person:mad-dad', '2026-12-01T00:00:00.000Z')
  `).run(`nick-${personRef}`, personRef, nickname);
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

function makeSteamWorker(db, nowMs) {
  return createCloudflareApiWorker(workerBindings => createD1SteamAccessComposition(workerBindings.DB, {
    publicOrigin: 'https://mad.example',
    startPath: '/auth/steam/start',
    callbackPath: '/auth/steam/callback',
    successPath: '/',
    sessionCookieName: '__Host-mad_session',
    now: () => nowMs,
    fetchProvider: async () => new Response('ns:http://specs.openid.net/auth/2.0\nis_valid:true\n', { status: 200 }),
  }).dependencies);
}

const HEX_DIGEST_1 = '1'.repeat(64);
const HEX_DIGEST_2 = '2'.repeat(64);
const HEX_DIGEST_3 = '3'.repeat(64);
const HEX_DIGEST_4 = '4'.repeat(64);
const HEX_DIGEST_5 = '5'.repeat(64);

async function steamSignIn(worker, bindings, steamId) {
  const startRes = await worker.fetch(new Request('https://mad.example/auth/steam/start'), bindings);
  assert.equal(startRes.status, 303);
  const startCookie = startRes.headers.get('set-cookie')?.split(';')[0] ?? '';
  const location = new URL(startRes.headers.get('location'));
  const returnTo = new URL(location.searchParams.get('openid.return_to'));
  const callbackUrl = new URL('https://mad.example/auth/steam/callback');
  for (const [k, v] of returnTo.searchParams.entries()) {
    callbackUrl.searchParams.set(k, v);
  }
  callbackUrl.searchParams.set('openid.ns', 'http://specs.openid.net/auth/2.0');
  callbackUrl.searchParams.set('openid.mode', 'id_res');
  callbackUrl.searchParams.set('openid.op_endpoint', 'https://steamcommunity.com/openid/login');
  callbackUrl.searchParams.set('openid.claimed_id', `https://steamcommunity.com/openid/id/${steamId}`);
  callbackUrl.searchParams.set('openid.identity', `https://steamcommunity.com/openid/id/${steamId}`);
  callbackUrl.searchParams.set('openid.return_to', returnTo.toString());
  callbackUrl.searchParams.set('openid.response_nonce', `2026-12-18T12:00:00Z${steamId.slice(-6)}`);
  callbackUrl.searchParams.set('openid.assoc_handle', '1234567890');
  callbackUrl.searchParams.set('openid.signed', 'signed,op_endpoint,claimed_id,identity,return_to,response_nonce,assoc_handle');
  callbackUrl.searchParams.set('openid.sig', 'c3ludGhldGljLXNpZw==');
  const cbRes = await worker.fetch(
    new Request(callbackUrl.toString(), { headers: startCookie ? { Cookie: startCookie } : {} }),
    bindings,
  );
  const setCookies = typeof cbRes.headers.getSetCookie === 'function'
    ? cbRes.headers.getSetCookie()
    : [cbRes.headers.get('set-cookie')].filter(Boolean);
  const sessionHeader = setCookies.find(h => h.startsWith('__Host-mad_session=') && !h.includes('Max-Age=0') && !h.startsWith('__Host-mad_session=;'));
  return { status: cbRes.status, cookie: sessionHeader ? sessionHeader.split(';')[0] : null };
}

test('AG-04 #1 & #2: FG-05 / DP-07 / ML-19 safe restore locks internal access until leadership reconciliation across 3 independent restores and forbids disabling session revocation', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'mad-ag04-fg05-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const now = Date.parse('2026-12-18T12:00:00.000Z');
  const sourcePath = join(dir, 'source.sqlite');
  const sourceSqlite = new DatabaseSync(sourcePath);
  let preBackupDadCookie = '';

  try {
    await applyAllMigrations(sourceSqlite);
    seedMember(sourceSqlite, { personRef: 'person:mad-dad', steamId: '76561198000001001', role: 'MAD DAD', nickname: 'EnTonyMad' });
    seedMember(sourceSqlite, { personRef: 'person:revoked-member', steamId: '76561198000001002', role: 'Member', nickname: 'ExMember' });
    seedMember(sourceSqlite, { personRef: 'person:active-member', steamId: '76561198000001003', role: 'Member', nickname: 'StillActive' });

    // Pre-backup active grant, lobby intent, pending invitation, approved media, published chronicle
    sourceSqlite.prepare(`
      INSERT INTO community_technical_grants (person_ref, grant_key, status, granted_by_ref, granted_at, note, idempotency_key)
      VALUES ('person:revoked-member', 'site_administrator', 'active', 'person:mad-dad', ?, 'pre-backup grant', 'grant-pre-01')
    `).run(now);
    sourceSqlite.prepare(`
      INSERT INTO community_lobby_play_intents (person_ref, created_at, expires_at, withdrawn_at)
      VALUES ('person:revoked-member', ?, ?, NULL), ('person:active-member', ?, ?, NULL)
    `).run(now, now + 7_200_000, now, now + 7_200_000);
    sourceSqlite.prepare(`
      INSERT INTO community_lobby_invitations (
        invitation_id, sender_person_ref, recipient_person_ref, note, request_digest, status,
        revision, idempotency_key, created_at, expires_at, responded_at
      ) VALUES ('lobby-inv-pre01', 'person:revoked-member', 'person:active-member', 'Stack', ?, 'pending', 1, 'idem-pre-01', ?, ?, NULL)
    `).run(HEX_DIGEST_1, now, now + 1_800_000);
    sourceSqlite.prepare(`
      INSERT INTO community_media_items (
        media_id, command_key, request_digest, category, title, description, source_kind, source_url,
        audience, moderation_status, submitted_by, submitted_at, moderated_by, moderated_at, moderation_reason, revision
      ) VALUES (
        'media-to-remove', 'cmd-media-01', ?, 'highlight', 'Clip', 'Pre-removal clip', 'member-submission',
        'https://youtu.be/dQw4w9WgXcQ', 'internal', 'approved', 'person:active-member', '2026-12-18T11:00:00.000Z',
        'person:mad-dad', '2026-12-18T11:05:00.000Z', NULL, 2
      )
    `).run(HEX_DIGEST_2);
    sourceSqlite.prepare(`
      INSERT INTO community_chronicle_entries (
        entry_id, event_date, date_precision, title_ru, title_uk, title_en, summary_ru, summary_uk, summary_en,
        source_note, status, revision, idempotency_key, created_by_ref, created_at, updated_by_ref, updated_at
      ) VALUES (
        'chron-to-archive', '2026-12-18', 'day', 'Черновик', 'Чернетка', 'Draft', 'Текст', 'Текст', 'Text',
        NULL, 'published', 1, 'idem-ch-01', 'person:mad-dad', ?, 'person:mad-dad', ?
      )
    `).run(now, now);

    // Establish real Steam sessions before taking the backup
    const sourceDb = sqliteD1(sourceSqlite);
    const sourceBindings = makeWorkerBindings(sourceDb);
    const sourceWorker = makeSteamWorker(sourceDb, now);
    const dadLogin = await steamSignIn(sourceWorker, sourceBindings, '76561198000001001');
    const revokedLogin = await steamSignIn(sourceWorker, sourceBindings, '76561198000001002');
    assert.equal(dadLogin.status, 303);
    assert.ok(dadLogin.cookie);
    preBackupDadCookie = dadLogin.cookie;
    assert.equal(revokedLogin.status, 303);
    assert.ok(revokedLogin.cookie);
  } finally {
    sourceSqlite.close();
  }

  const backupPath = join(dir, 'backup.sqlite');
  const manifestPath = join(dir, 'backup.manifest.json');
  const backupManifest = backupD1Database(sourcePath, backupPath, manifestPath, { now });
  assert.equal(backupManifest.integrity, 'ok');
  assert.equal(backupManifest.recoveryGateState, 'open');
  assert.equal(backupManifest.mandatoryGuardsEnforced, true);
  assert.equal(backupManifest.tableRowCounts.access_sessions, 2);

  // Defect #2: attempting to disable mandatory session revocation MUST throw and not write target file
  for (const invalidOption of [false, 0, null, 'no']) {
    const forbiddenTarget = join(dir, `forbidden-${String(invalidOption)}.sqlite`);
    assert.throws(
      () => restoreD1Backup(backupPath, forbiddenTarget, { manifestPath, revokeSessions: invalidOption }),
      /mandatory_session_revocation_cannot_be_disabled/,
      `revokeSessions=${String(invalidOption)} must be rejected`,
    );
    assert.equal(existsSync(forbiddenTarget), false, 'rejected restore must not create target file');
  }

  const ledgerKeys = generateKeyPairSync('ed25519');
  const authorityKeys = generateKeyPairSync('ed25519');
  const trustedLedgerPublicKeyPem = ledgerKeys.publicKey.export({ type: 'spki', format: 'pem' });
  const trustedAuthorityPublicKeyPem = authorityKeys.publicKey.export({ type: 'spki', format: 'pem' });
  const ledgerPrivateKeyPem = ledgerKeys.privateKey.export({ type: 'pkcs8', format: 'pem' });
  const authorityPrivateKeyPem = authorityKeys.privateKey.export({ type: 'pkcs8', format: 'pem' });

  const reconcileNow = now + 120_000;
  // Post-backup signed complete reconciliation ledger
  const signedLedger = signReconciliationLedger({
    schemaVersion: 'mad-reconciliation-ledger-v1',
    sourceId: 'mad-core-audit-ledger',
    backupSha256: backupManifest.backupSha256,
    backupCreatedAt: backupManifest.createdAt,
    coverageFrom: backupManifest.createdAt,
    coverageThrough: new Date(reconcileNow).toISOString(),
    completenessAttested: true,
    entries: {
      membershipRevocations: [{ personRef: 'person:revoked-member', reason: 'left_community_post_backup' }],
      technicalGrantRevocations: [],
      mediaRemovals: [{ mediaId: 'media-to-remove', reason: 'dp07_lawful_removal_post_backup' }],
      chronicleArchives: [{ entryId: 'chron-to-archive', reason: 'post_backup_archive' }],
      achievementArchives: [],
      automationPolicies: [{ controlKey: 'cs2_daily_reports', enabled: false, mode: 'disabled', reason: 'post_backup_policy' }],
      processingRestrictions: [],
      pendingExternalObligations: [],
      rosterImportSuppressions: [],
    },
  }, ledgerPrivateKeyPem);

  const validAuthorityAttestation = signReconciliationAuthorityAttestation({
    schemaVersion: 'mad-reconciliation-authority-v1',
    backupSha256: backupManifest.backupSha256,
    ledgerSha256: signedLedger.ledgerSha256,
    confirmedByRef: 'person:mad-dad',
    confirmedRole: 'MAD DAD',
    membershipStatus: 'active',
    issuedAt: new Date(reconcileNow).toISOString(),
    expiresAt: new Date(reconcileNow + 10 * 60_000).toISOString(),
  }, authorityPrivateKeyPem);

  const nonLeaderAttestation = signReconciliationAuthorityAttestation({
    schemaVersion: 'mad-reconciliation-authority-v1',
    backupSha256: backupManifest.backupSha256,
    ledgerSha256: signedLedger.ledgerSha256,
    confirmedByRef: 'person:active-member',
    confirmedRole: 'Member',
    membershipStatus: 'active',
    issuedAt: new Date(reconcileNow).toISOString(),
    expiresAt: new Date(reconcileNow + 10 * 60_000).toISOString(),
  }, authorityPrivateKeyPem);

  const disableMandatoryLedger = signReconciliationLedger({
    schemaVersion: 'mad-reconciliation-ledger-v1',
    sourceId: 'mad-core-audit-ledger',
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
      automationPolicies: [{ controlKey: 'security_access_revocation_guard', enabled: false, mode: 'disabled', reason: 'attempt_disable' }],
      processingRestrictions: [],
      pendingExternalObligations: [],
      rosterImportSuppressions: [],
    },
  }, ledgerPrivateKeyPem);
  const disableMandatoryAttestation = signReconciliationAuthorityAttestation({
    schemaVersion: 'mad-reconciliation-authority-v1',
    backupSha256: backupManifest.backupSha256,
    ledgerSha256: disableMandatoryLedger.ledgerSha256,
    confirmedByRef: 'person:mad-dad',
    confirmedRole: 'MAD DAD',
    membershipStatus: 'active',
    issuedAt: new Date(reconcileNow).toISOString(),
    expiresAt: new Date(reconcileNow + 10 * 60_000).toISOString(),
  }, authorityPrivateKeyPem);

  // ML-19 / FG-05: verify 3 independent restores
  for (let i = 1; i <= 3; i += 1) {
    const restoredPath = join(dir, `restored-${i}.sqlite`);
    const restored = restoreD1Backup(backupPath, restoredPath, { manifestPath, now: now + 30_000 });
    assert.equal(restored.status, 'restored_locked_pending_reconciliation');
    assert.equal(restored.recoveryGateState, 'locked_pending_reconciliation');
    assert.equal(restored.revokedSessions, 2);

    const lockedInspection = inspectD1Database(restoredPath);
    assert.equal(lockedInspection.recoveryGateState, 'locked_pending_reconciliation');
    assert.equal(lockedInspection.mandatoryGuardsEnforced, false);
    assert.equal(lockedInspection.tableRowCounts.access_sessions, 0);
    assert.equal(lockedInspection.tableRowCounts.steam_sign_in_states, 0);

    // While recovery gate is locked: /ready is 503 and even a fresh Steam sign-in is denied (fail-closed!)
    const lockedSqlite = new DatabaseSync(restoredPath);
    try {
      const lockedDb = sqliteD1(lockedSqlite);
      const lockedBindings = makeWorkerBindings(lockedDb);
      const readyRes = await workerEntry.fetch(new Request('https://mad.example/ready'), lockedBindings);
      assert.equal(readyRes.status, 503, `Restore #${i}: /ready must return 503 while recovery gate is locked`);

      const lockedWorker = makeSteamWorker(lockedDb, now + 60_000);
      const blockedSignIn = await steamSignIn(lockedWorker, lockedBindings, '76561198000001002');
      assert.equal(blockedSignIn.cookie, null, `Restore #${i}: no session cookie may be issued while gate is locked`);

      // Pre-backup session cookies and unauthenticated calls MUST all be denied (401/403) while locked
      for (const path of ['/api/matches?limit=5', '/api/roster', '/api/community-life/charter', '/api/community-life/media', '/api/community-life/chronicle', '/api/admin/overview', '/api/community-life/lobby/active', '/api/community-life/achievements']) {
        const res = await lockedWorker.fetch(new Request(`https://mad.example${path}`, { headers: { Cookie: preBackupDadCookie } }), lockedBindings);
        assert.ok(res.status === 401 || res.status === 403, `Restore #${i}: ${path} must deny access while locked, got ${res.status}`);
      }
    } finally {
      lockedSqlite.close();
    }

    // Non-leadership reconciliation MUST fail
    assert.throws(
      () => reconcileRestoredD1Database(restoredPath, {
        confirmedByRef: 'person:active-member',
        ledger: signedLedger,
        authorityAttestation: nonLeaderAttestation,
        trustedLedgerPublicKeyPem,
        trustedAuthorityPublicKeyPem,
        now: reconcileNow,
      }),
      /authority_confirmer_not_active_leadership/,
    );
    // Attempting to disable a mandatory MAC-06 guard during reconciliation MUST fail
    assert.throws(
      () => reconcileRestoredD1Database(restoredPath, {
        confirmedByRef: 'person:mad-dad',
        ledger: disableMandatoryLedger,
        authorityAttestation: disableMandatoryAttestation,
        trustedLedgerPublicKeyPem,
        trustedAuthorityPublicKeyPem,
        now: reconcileNow,
      }),
      /cannot_disable_mandatory_guard/,
    );
    // Gate must STILL be locked after failed reconciliation attempts
    assert.equal(inspectD1Database(restoredPath).recoveryGateState, 'locked_pending_reconciliation');

    // Authorized active leadership confirms reconciliation with signed post-backup ledger & independent authority
    const reconciled = reconcileRestoredD1Database(restoredPath, {
      confirmedByRef: 'person:mad-dad',
      ledger: signedLedger,
      authorityAttestation: validAuthorityAttestation,
      trustedLedgerPublicKeyPem,
      trustedAuthorityPublicKeyPem,
      now: reconcileNow,
    });
    assert.equal(reconciled.status, 'reconciled_open');
    assert.equal(reconciled.appliedRevocations, 1);
    assert.equal(reconciled.appliedMediaRemovals, 1);
    assert.equal(reconciled.appliedChronicleArchives, 1);
    assert.equal(reconciled.appliedPolicies, 1);

    const openSqlite = new DatabaseSync(restoredPath);
    try {
      // Zero resurrected privileges
      const revokedRow = openSqlite.prepare(`SELECT membership_status FROM community_roster_members WHERE person_ref = 'person:revoked-member'`).get();
      assert.equal(revokedRow.membership_status, 'former');
      assert.equal(openSqlite.prepare(`SELECT COUNT(*) AS c FROM community_technical_grants WHERE person_ref = 'person:revoked-member' AND status = 'active'`).get().c, 0);
      assert.equal(openSqlite.prepare(`SELECT COUNT(*) AS c FROM community_lobby_play_intents WHERE person_ref = 'person:revoked-member'`).get().c, 0);
      assert.equal(openSqlite.prepare(`SELECT status FROM community_lobby_invitations WHERE invitation_id = 'lobby-inv-pre01'`).get().status, 'cancelled');

      // Zero resurrected deleted data
      const removedMedia = openSqlite.prepare(`SELECT moderation_status, source_url FROM community_media_items WHERE media_id = 'media-to-remove'`).get();
      assert.equal(removedMedia.moderation_status, 'removed');
      assert.equal(removedMedia.source_url, null);
      assert.equal(openSqlite.prepare(`SELECT status FROM community_chronicle_entries WHERE entry_id = 'chron-to-archive'`).get().status, 'archived');

      // Policy replayed & reconciliation audit recorded
      const policy = openSqlite.prepare(`SELECT enabled, mode FROM community_automation_controls WHERE control_key = 'cs2_daily_reports'`).get();
      assert.equal(policy.enabled, 0);
      assert.equal(policy.mode, 'disabled');
      assert.ok(openSqlite.prepare(`SELECT COUNT(*) AS c FROM community_admin_audit WHERE action = 'reconcile_restore'`).get().c >= 1);

      // Worker is now ready, active MAD DAD can sign in, and revoked member CANNOT sign in
      const openDb = sqliteD1(openSqlite);
      const openBindings = makeWorkerBindings(openDb);
      assert.equal((await workerEntry.fetch(new Request('https://mad.example/ready'), openBindings)).status, 200);

      const openWorker = makeSteamWorker(openDb, now + 180_000);
      const revokedRetry = await steamSignIn(openWorker, openBindings, '76561198000001002');
      assert.equal(revokedRetry.cookie, null, `Restore #${i}: revoked member must not regain access after reconciliation`);

      const dadAfter = await steamSignIn(openWorker, openBindings, '76561198000001001');
      assert.equal(dadAfter.status, 303);
      assert.ok(dadAfter.cookie);
      const readinessRes = await openWorker.fetch(
        new Request('https://mad.example/api/admin/readiness', { headers: { Cookie: dadAfter.cookie } }),
        openBindings,
      );
      assert.equal(readinessRes.status, 200);
      const readiness = await readinessRes.json();
      assert.equal(readiness.status, 'ready');
      assert.equal(readiness.mandatoryGuardsEnforced, true);
    } finally {
      openSqlite.close();
    }
  }
});

test('AG-04 #3: F13 readiness dynamically detects tampered MAC-06 mandatory guards and locked recovery gate (never hardcoded true)', async () => {
  const sqlite = new DatabaseSync(':memory:');
  try {
    await applyAllMigrations(sqlite);
    const now = Date.parse('2026-12-18T12:00:00.000Z');
    seedMember(sqlite, { personRef: 'person:mad-dad', steamId: '76561198000002001', role: 'MAD DAD', nickname: 'EnTonyMad' });

    const db = sqliteD1(sqlite);
    const bindings = makeWorkerBindings(db);
    const worker = makeSteamWorker(db, now);
    const login = await steamSignIn(worker, bindings, '76561198000002001');
    assert.ok(login.cookie);

    // Baseline healthy readiness
    const okRes = await worker.fetch(new Request('https://mad.example/api/admin/readiness', { headers: { Cookie: login.cookie } }), bindings);
    assert.equal(okRes.status, 200);
    const okBody = await okRes.json();
    assert.equal(okBody.status, 'ready');
    assert.equal(okBody.mandatoryGuardsEnforced, true);

    // Tamper mandatory MAC-06 control in D1 -> MUST immediately report degraded & mandatoryGuardsEnforced: false
    sqlite.prepare(`
      UPDATE community_automation_controls
      SET enabled = 0, mode = 'disabled', revision = 2, updated_by_ref = 'tamper', updated_at = ?
      WHERE control_key = 'security_access_revocation_guard'
    `).run(now);
    const tamperedRes = await worker.fetch(new Request('https://mad.example/api/admin/readiness', { headers: { Cookie: login.cookie } }), bindings);
    assert.equal(tamperedRes.status, 200);
    const tamperedBody = await tamperedRes.json();
    assert.equal(tamperedBody.status, 'degraded');
    assert.equal(tamperedBody.mandatoryGuardsEnforced, false);

    // Restore control to enforced -> readiness recovers to ready
    sqlite.prepare(`UPDATE community_automation_controls SET enabled = 1, mode = 'enforced' WHERE control_key = 'security_access_revocation_guard'`).run();
    const recoveredBody = await (await worker.fetch(new Request('https://mad.example/api/admin/readiness', { headers: { Cookie: login.cookie } }), bindings)).json();
    assert.equal(recoveredBody.status, 'ready');
    assert.equal(recoveredBody.mandatoryGuardsEnforced, true);

    // Lock recovery gate -> store readOperationalReadiness MUST report degraded & mandatoryGuardsEnforced: false
    sqlite.prepare(`UPDATE community_recovery_gate SET state = 'locked_pending_reconciliation' WHERE gate_id = 'primary'`).run();
    const adminStore = createCommunityAdminD1Store(db);
    const lockedReadiness = await adminStore.readOperationalReadiness(now);
    assert.equal(lockedReadiness.status, 'degraded');
    assert.equal(lockedReadiness.mandatoryGuardsEnforced, false);
  } finally {
    sqlite.close();
  }
});

test('AG-04 #4: Lobby invitation Idempotency-Key replays on identical payload and returns 409 Conflict on different target or note', async () => {
  const sqlite = new DatabaseSync(':memory:');
  try {
    await applyAllMigrations(sqlite);
    const now = 1_765_000_000_000;
    seedMember(sqlite, { personRef: 'person:alpha', role: 'Member', nickname: 'Alpha' });
    seedMember(sqlite, { personRef: 'person:bravo', role: 'Member', nickname: 'Bravo' });
    seedMember(sqlite, { personRef: 'person:charlie', role: 'Member', nickname: 'Charlie' });

    const db = sqliteD1(sqlite);
    const intentStore = createCommunityLobbyD1Store(db);
    await intentStore.wantToPlay('person:alpha', now, async () => true);
    await intentStore.wantToPlay('person:bravo', now, async () => true);
    await intentStore.wantToPlay('person:charlie', now, async () => true);

    const groupStore = createCommunityLobbyGroupD1Store(db);
    const app = new CommunityLobbyGroupApplication({
      async authorizeMember(ctx) {
        return { allowed: true, accessRevision: `rev-${ctx.principalId}` };
      },
    }, groupStore, () => now);
    const http = createCommunityLobbyGroupHttpAdapter(app, async req => {
      const id = req.headers.get('x-test-principal');
      return id ? { principalId: id, sessionId: `sess-${id}` } : null;
    });

    const bravoRef = await opaqueLobbyMemberRef('person:bravo');
    const charlieRef = await opaqueLobbyMemberRef('person:charlie');

    // Initial invite
    const createRes = await http.request('/community-life/lobby/invitations', {
      method: 'POST',
      headers: { 'x-test-principal': 'person:alpha', 'Content-Type': 'application/json', 'Idempotency-Key': 'lobby-idem-conflict-01' },
      body: JSON.stringify({ targetMemberRef: bravoRef, note: 'Premier 5-stack' }),
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();

    // Identical replay -> 201 with exact same invitation ID
    const replayRes = await http.request('/community-life/lobby/invitations', {
      method: 'POST',
      headers: { 'x-test-principal': 'person:alpha', 'Content-Type': 'application/json', 'Idempotency-Key': 'lobby-idem-conflict-01' },
      body: JSON.stringify({ targetMemberRef: bravoRef, note: 'Premier 5-stack' }),
    });
    assert.equal(replayRes.status, 201);
    assert.equal((await replayRes.json()).invitation.id, created.invitation.id);

    // Same Idempotency-Key with DIFFERENT targetMemberRef -> 409 idempotency_conflict
    const diffTargetRes = await http.request('/community-life/lobby/invitations', {
      method: 'POST',
      headers: { 'x-test-principal': 'person:alpha', 'Content-Type': 'application/json', 'Idempotency-Key': 'lobby-idem-conflict-01' },
      body: JSON.stringify({ targetMemberRef: charlieRef, note: 'Premier 5-stack' }),
    });
    assert.equal(diffTargetRes.status, 409);
    assert.deepEqual(await diffTargetRes.json(), { status: 'conflict', error: 'idempotency_conflict' });

    // Same Idempotency-Key with DIFFERENT note -> 409 idempotency_conflict
    const diffNoteRes = await http.request('/community-life/lobby/invitations', {
      method: 'POST',
      headers: { 'x-test-principal': 'person:alpha', 'Content-Type': 'application/json', 'Idempotency-Key': 'lobby-idem-conflict-01' },
      body: JSON.stringify({ targetMemberRef: bravoRef, note: 'Different note' }),
    });
    assert.equal(diffNoteRes.status, 409);
    assert.deepEqual(await diffNoteRes.json(), { status: 'conflict', error: 'idempotency_conflict' });

    // Exactly 1 invitation row exists and remains unaltered
    const rows = sqlite.prepare(`SELECT recipient_person_ref, note FROM community_lobby_invitations`).all();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].recipient_person_ref, 'person:bravo');
    assert.equal(rows[0].note, 'Premier 5-stack');
  } finally {
    sqlite.close();
  }
});

test('AG-04 #5: Atomic SQL active-privilege verification aborts D1 writes across Chronicle, Admin, Lobby, Achievements, Media, and Assembly when privileges are revoked between canCommit() and SQL execution', async () => {
  const sqlite = new DatabaseSync(':memory:');
  try {
    await applyAllMigrations(sqlite);
    const now = 1_765_000_000_000;
    const nowIso = new Date(now).toISOString();

    seedMember(sqlite, { personRef: 'person:pres', role: 'President', nickname: 'Pres' });
    seedMember(sqlite, { personRef: 'person:vp', role: 'Vice-President', nickname: 'VP' });
    seedMember(sqlite, { personRef: 'person:warden', role: 'Warden', nickname: 'Warden' });
    seedMember(sqlite, { personRef: 'person:member', role: 'Member', nickname: 'Member' });
    seedMember(sqlite, { personRef: 'person:site-admin', role: 'Member', nickname: 'SiteAdmin' });

    sqlite.prepare(`
      INSERT INTO community_technical_grants (person_ref, grant_key, status, granted_by_ref, granted_at, note, idempotency_key)
      VALUES ('person:site-admin', 'site_administrator', 'active', 'person:pres', ?, 'seed', 'seed-sa-01')
    `).run(now);

    const db = sqliteD1(sqlite);
    const chronicleStore = createCommunityChronicleD1Store(db);
    const adminStore = createCommunityAdminD1Store(db);
    const lobbyIntentStore = createCommunityLobbyD1Store(db);
    const lobbyGroupStore = createCommunityLobbyGroupD1Store(db);
    const achievementsStore = createCommunityAchievementsD1Store(db);
    const mediaStore = createCommunityMediaD1Store(db);
    const assemblyStore = createCommunityAssemblyD1Store(db);

    // 1. Chronicle createEntry: revoke site_administrator grant inside canCommit() just before SQL INSERT
    const chCreateAborted = await chronicleStore.createEntry('person:site-admin', 'toctou-ch-01', {
      eventDate: '2026-12-18',
      datePrecision: 'day',
      title: { ru: 'A', uk: 'A', en: 'A' },
      summary: { ru: 'B', uk: 'B', en: 'B' },
      sourceNote: null,
    }, now, async () => {
      sqlite.prepare(`DELETE FROM community_technical_grants WHERE person_ref = 'person:site-admin'`).run();
      return true; // stale canCommit passed!
    });
    assert.equal(chCreateAborted, null, 'Chronicle create must fail atomically when grant is revoked mid-flight');
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM community_chronicle_entries`).get().c, 0);
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM community_chronicle_audit`).get().c, 0);

    // Seed a valid chronicle entry as President, then test updateEntry TOCTOU
    const chValid = await chronicleStore.createEntry('person:pres', 'valid-ch-01', {
      eventDate: '2026-12-18',
      datePrecision: 'day',
      title: { ru: 'Valid', uk: 'Valid', en: 'Valid' },
      summary: { ru: 'Body', uk: 'Body', en: 'Body' },
      sourceNote: null,
    }, now, async () => true);
    assert.ok(chValid);
    const chAuditBefore = sqlite.prepare(`SELECT COUNT(*) AS c FROM community_chronicle_audit`).get().c;
    const chUpdateAborted = await chronicleStore.updateEntry(chValid.id, 'person:pres', {
      expectedRevision: 1,
      status: 'archived',
      reason: 'toctou',
    }, now + 1000, async () => {
      sqlite.prepare(`UPDATE community_roster_members SET membership_status = 'former' WHERE person_ref = 'person:pres'`).run();
      return true;
    });
    assert.deepEqual(chUpdateAborted, { outcome: 'aborted' });
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM community_chronicle_audit`).get().c, chAuditBefore);

    // Restore President for remaining tests
    sqlite.prepare(`UPDATE community_roster_members SET membership_status = 'active' WHERE person_ref = 'person:pres'`).run();

    // 2. Admin updateAutomationControl + rollbackAutomationControl TOCTOU
    const autoInsertAborted = await adminStore.updateAutomationControl('cs2_daily_reports', 'person:pres', {
      expectedRevision: 1,
      enabled: false,
      mode: 'disabled',
      reason: 'toctou',
    }, now, async () => {
      sqlite.prepare(`UPDATE community_roster_members SET role_value = 'Member' WHERE person_ref = 'person:pres'`).run();
      return true;
    });
    assert.deepEqual(autoInsertAborted, { outcome: 'aborted' });
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM community_automation_controls WHERE control_key = 'cs2_daily_reports'`).get().c, 0);
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM community_admin_audit`).get().c, 0);

    // Restore President, perform valid update, then test rollback TOCTOU
    sqlite.prepare(`UPDATE community_roster_members SET role_value = 'President' WHERE person_ref = 'person:pres'`).run();
    const autoValid = await adminStore.updateAutomationControl('cs2_daily_reports', 'person:pres', {
      expectedRevision: 1,
      enabled: false,
      mode: 'disabled',
      reason: 'valid',
    }, now, async () => true);
    assert.equal(autoValid.outcome, 'updated');
    const adminAuditBeforeRollback = sqlite.prepare(`SELECT COUNT(*) AS c FROM community_admin_audit`).get().c;
    const rollbackAborted = await adminStore.rollbackAutomationControl('cs2_daily_reports', 'person:pres', 2, 'toctou', now + 1000, async () => {
      sqlite.prepare(`UPDATE community_roster_members SET membership_status = 'former' WHERE person_ref = 'person:pres'`).run();
      return true;
    });
    assert.deepEqual(rollbackAborted, { outcome: 'aborted' });
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM community_admin_audit`).get().c, adminAuditBeforeRollback);
    sqlite.prepare(`UPDATE community_roster_members SET membership_status = 'active' WHERE person_ref = 'person:pres'`).run();

    // 3. Admin grantSiteAdministrator TOCTOU (Vice-President demoted mid-flight)
    const memberAdminRef = await opaqueAdminMemberRef('person:member');
    const grantAuditBefore = sqlite.prepare(`SELECT COUNT(*) AS c FROM community_admin_audit`).get().c;
    const grantAborted = await adminStore.grantSiteAdministrator('person:vp', memberAdminRef, 'toctou-grant-01', 'note', now, async () => {
      sqlite.prepare(`UPDATE community_roster_members SET role_value = 'Member' WHERE person_ref = 'person:vp'`).run();
      return true;
    });
    assert.deepEqual(grantAborted, { outcome: 'aborted' });
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM community_technical_grants WHERE person_ref = 'person:member'`).get().c, 0);
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM community_admin_audit`).get().c, grantAuditBefore);

    // 4. Lobby createInvitation & respondInvitation TOCTOU
    await lobbyIntentStore.wantToPlay('person:member', now, async () => true);
    await lobbyIntentStore.wantToPlay('person:warden', now, async () => true);
    const wardenLobbyRef = await opaqueLobbyMemberRef('person:warden');

    const inviteAborted = await lobbyGroupStore.createInvitation('person:member', wardenLobbyRef, 'Go', 'toctou-inv-01', now, async () => {
      sqlite.prepare(`UPDATE community_roster_members SET membership_status = 'former' WHERE person_ref = 'person:member'`).run();
      return true;
    });
    assert.deepEqual(inviteAborted, { outcome: 'aborted' });
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM community_lobby_invitations`).get().c, 0);

    // Restore member, create valid invitation, then revoke sender mid-flight on recipient accept
    sqlite.prepare(`UPDATE community_roster_members SET membership_status = 'active' WHERE person_ref = 'person:member'`).run();
    const validInv = await lobbyGroupStore.createInvitation('person:member', wardenLobbyRef, 'Go', 'valid-inv-01', now, async () => true);
    assert.equal(validInv.outcome, 'created');
    const respondAborted = await lobbyGroupStore.respondInvitation(validInv.invitation.id, 'person:warden', 'accept', 1, now + 1000, async () => {
      sqlite.prepare(`UPDATE community_roster_members SET membership_status = 'former' WHERE person_ref = 'person:member'`).run();
      return true;
    });
    assert.deepEqual(respondAborted, { outcome: 'aborted' });
    assert.equal(sqlite.prepare(`SELECT status FROM community_lobby_invitations WHERE invitation_id = ?`).get(validInv.invitation.id).status, 'pending');
    sqlite.prepare(`UPDATE community_roster_members SET membership_status = 'active' WHERE person_ref = 'person:member'`).run();

    // 5. Achievements createAchievement & updateAchievement TOCTOU
    const achAborted = await achievementsStore.createAchievement('person:pres', 'toctou-ach-01', {
      category: 'milestone',
      title: { ru: 'T', uk: 'T', en: 'T' },
      description: { ru: 'D', uk: 'D', en: 'D' },
      holderMemberRef: null,
      metricValue: null,
      evidenceNote: 'Evidence',
      achievedDate: '2026',
      datePrecision: 'year',
    }, now, async () => {
      sqlite.prepare(`UPDATE community_roster_members SET role_value = 'Member' WHERE person_ref = 'person:pres'`).run();
      return true;
    });
    assert.deepEqual(achAborted, { outcome: 'aborted' });
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM community_achievements`).get().c, 0);
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM community_achievements_audit`).get().c, 0);

    sqlite.prepare(`UPDATE community_roster_members SET role_value = 'President' WHERE person_ref = 'person:pres'`).run();
    const achValid = await achievementsStore.createAchievement('person:pres', 'valid-ach-01', {
      category: 'milestone',
      title: { ru: 'T', uk: 'T', en: 'T' },
      description: { ru: 'D', uk: 'D', en: 'D' },
      holderMemberRef: null,
      metricValue: null,
      evidenceNote: 'Evidence',
      achievedDate: '2026',
      datePrecision: 'year',
    }, now, async () => true);
    assert.equal(achValid.outcome, 'created');
    const achAuditBefore = sqlite.prepare(`SELECT COUNT(*) AS c FROM community_achievements_audit`).get().c;
    const achUpdAborted = await achievementsStore.updateAchievement(achValid.item.id, 'person:pres', {
      expectedRevision: 1,
      status: 'archived',
      reason: 'toctou',
    }, now + 1000, async () => {
      sqlite.prepare(`UPDATE community_roster_members SET membership_status = 'former' WHERE person_ref = 'person:pres'`).run();
      return true;
    });
    assert.deepEqual(achUpdAborted, { outcome: 'aborted' });
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM community_achievements_audit`).get().c, achAuditBefore);
    sqlite.prepare(`UPDATE community_roster_members SET membership_status = 'active' WHERE person_ref = 'person:pres'`).run();

    // 6. Media submitMedia & moderateMedia TOCTOU
    const mediaSubmitAborted = await mediaStore.submitMedia({
      commandKey: 'toctou-media-01',
      requestDigest: HEX_DIGEST_1,
      actorRef: 'person:member',
      accessRevision: 'rev-1',
      category: 'highlight',
      title: 'Clip',
      description: 'Desc',
      sourceUrl: 'https://youtu.be/dQw4w9WgXcQ',
      submittedAt: nowIso,
    }, async () => {
      sqlite.prepare(`UPDATE community_roster_members SET membership_status = 'former' WHERE person_ref = 'person:member'`).run();
      return true;
    });
    assert.deepEqual(mediaSubmitAborted, { status: 'denied' });
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM community_media_items`).get().c, 0);

    sqlite.prepare(`UPDATE community_roster_members SET membership_status = 'active' WHERE person_ref = 'person:member'`).run();
    const mediaValid = await mediaStore.submitMedia({
      commandKey: 'valid-media-01',
      requestDigest: HEX_DIGEST_2,
      actorRef: 'person:member',
      accessRevision: 'rev-1',
      category: 'highlight',
      title: 'Clip',
      description: 'Desc',
      sourceUrl: 'https://youtu.be/dQw4w9WgXcQ',
      submittedAt: nowIso,
    }, async () => true);
    assert.equal(mediaValid.status, 'submitted');
    const mediaAuditBefore = sqlite.prepare(`SELECT COUNT(*) AS c FROM community_media_audit`).get().c;
    const mediaModAborted = await mediaStore.moderateMedia({
      mediaId: mediaValid.item.mediaId,
      action: 'approve',
      expectedRevision: 1,
      reason: 'toctou',
      actorRef: 'person:warden',
      accessRevision: 'rev-1',
      moderatedAt: nowIso,
    }, async () => {
      sqlite.prepare(`UPDATE community_roster_members SET role_value = 'Member' WHERE person_ref = 'person:warden'`).run();
      return true;
    });
    assert.deepEqual(mediaModAborted, { status: 'denied' });
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM community_media_audit`).get().c, mediaAuditBefore);
    sqlite.prepare(`UPDATE community_roster_members SET role_value = 'Warden' WHERE person_ref = 'person:warden'`).run();

    // 7. Assembly createThread, createReply & updateThreadStatus TOCTOU
    const threadAborted = await assemblyStore.createThread({
      commandKey: 'toctou-thr-01',
      requestDigest: HEX_DIGEST_3,
      actorRef: 'person:member',
      title: 'Proposal',
      summary: 'Summary',
      createdAt: nowIso,
    }, async () => {
      sqlite.prepare(`UPDATE community_roster_members SET membership_status = 'former' WHERE person_ref = 'person:member'`).run();
      return true;
    });
    assert.deepEqual(threadAborted, { status: 'denied' });
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM community_assembly_threads`).get().c, 0);

    sqlite.prepare(`UPDATE community_roster_members SET membership_status = 'active' WHERE person_ref = 'person:member'`).run();
    const threadValid = await assemblyStore.createThread({
      commandKey: 'valid-thr-01',
      requestDigest: HEX_DIGEST_4,
      actorRef: 'person:member',
      title: 'Proposal',
      summary: 'Summary',
      createdAt: nowIso,
    }, async () => true);
    assert.equal(threadValid.status, 'created');

    const replyAborted = await assemblyStore.createReply({
      commandKey: 'toctou-rep-01',
      requestDigest: HEX_DIGEST_5,
      actorRef: 'person:member',
      threadId: threadValid.thread.threadId,
      body: 'Reply',
      createdAt: nowIso,
    }, async () => {
      sqlite.prepare(`UPDATE community_roster_members SET membership_status = 'former' WHERE person_ref = 'person:member'`).run();
      return true;
    });
    assert.deepEqual(replyAborted, { status: 'denied' });
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM community_assembly_replies`).get().c, 0);

    const statusAborted = await assemblyStore.updateThreadStatus({
      threadId: threadValid.thread.threadId,
      status: 'archived',
      expectedRevision: 1,
      updatedAt: nowIso,
      actorRef: 'person:warden',
    }, async () => {
      sqlite.prepare(`UPDATE community_roster_members SET role_value = 'Member' WHERE person_ref = 'person:warden'`).run();
      return true;
    });
    assert.deepEqual(statusAborted, { status: 'denied' });
    assert.equal(sqlite.prepare(`SELECT status FROM community_assembly_threads WHERE thread_id = ?`).get(threadValid.thread.threadId).status, 'open');
  } finally {
    sqlite.close();
  }
});
