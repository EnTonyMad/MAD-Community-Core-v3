import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  AUTOMATION_MANAGER_ROLES,
  AUDIT_VIEWER_ROLES,
  CommunityAdminApplication,
  SITE_ADMIN_GRANTOR_ROLES,
  isCommunityAdminAuditResponse,
  isCommunityAdminOverviewResponse,
} from '../modules/community/src/community-admin.ts';
import {
  createCommunityAdminD1Store,
  hasActiveSiteAdministratorGrant,
} from '../apps/api/src/community-admin-d1-store.ts';
import { createCommunityAdminHttpAdapter } from '../apps/api/src/community-admin-http-adapter.ts';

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

function createAdminDb() {
  const sqlite = new DatabaseSync(':memory:');
  for (const file of [
    '../migrations/0005_community_identity_reads.sql',
    '../migrations/0011_community_nickname_periods.sql',
    '../migrations/0013_community_media_items.sql',
    '../migrations/0015_community_chronicle_entries.sql',
    '../migrations/0016_community_admin_controls.sql',
    '../migrations/0017_community_lobby_invitations.sql',
    '../migrations/0019_community_remediation_guards.sql',
    '../migrations/0020_community_ag05_security_remediation.sql',
    '../migrations/0024_community_technical_grant_revocation.sql',
  ]) {
    sqlite.exec(fs.readFileSync(new URL(file, import.meta.url), 'utf8'));
  }
  sqlite.exec(`
    INSERT INTO community_roster_members (person_ref, revision, identity_status, membership_status, role_status, role_value)
    VALUES
      ('person:president', 'rev-1', 'confirmed', 'active', 'confirmed', 'President'),
      ('person:vp', 'rev-1', 'confirmed', 'active', 'confirmed', 'Vice-President'),
      ('person:member', 'rev-1', 'confirmed', 'active', 'confirmed', 'Member');
    INSERT INTO community_nickname_periods (
      nickname_period_id, person_ref, nickname, status, source_kind, start_status, effective_from,
      effective_from_evidence_ref, end_status, effective_until, end_evidence_ref, evidence_ref,
      identity_link_evidence_ref, confirmed_by, confirmed_at
    ) VALUES
      ('np-pres', 'person:president', 'MAD_President', 'confirmed', 'roster-entry', 'unknown', NULL, NULL, 'open', NULL, NULL, 'ev-1', 'link-1', 'admin', '2026-12-01T00:00:00Z'),
      ('np-vp', 'person:vp', 'MAD_VP', 'confirmed', 'roster-entry', 'unknown', NULL, NULL, 'open', NULL, NULL, 'ev-2', 'link-2', 'admin', '2026-12-01T00:00:00Z'),
      ('np-mem', 'person:member', 'MAD_Member', 'confirmed', 'roster-entry', 'unknown', NULL, NULL, 'open', NULL, NULL, 'ev-3', 'link-3', 'admin', '2026-12-01T00:00:00Z');
  `);
  return { sqlite, db: sqliteD1(sqlite) };
}

test('F11 Admin Panel enforces MAC-06 mandatory security, MAC-08 dependencies, MAC-09 critical confirm, MAC-11 rollback, AUTH-05 grants, and AUTH-07 audit', async () => {
  const { db } = createAdminDb();
  const store = createCommunityAdminD1Store(db);

  const roles = new Map([
    ['person:president', 'President'],
    ['person:vp', 'Vice-President'],
    ['person:member', 'Member'],
  ]);

  const app = new CommunityAdminApplication({
    async authorizeAdmin(ctx) {
      const role = roles.get(ctx.principalId);
      if (!role) return { allowed: false };
      const isSiteAdministrator = await hasActiveSiteAdministratorGrant(db, ctx.principalId);
      const canManageAutomation = AUTOMATION_MANAGER_ROLES.has(role);
      const canGrantSiteAdmin = SITE_ADMIN_GRANTOR_ROLES.has(role);
      const canViewAudit = AUDIT_VIEWER_ROLES.has(role) || isSiteAdministrator;
      if (!canManageAutomation && !canGrantSiteAdmin && !canViewAudit) return { allowed: false };
      return {
        allowed: true,
        accessRevision: `rev-${ctx.principalId}-${isSiteAdministrator}`,
        actorRole: role,
        isSiteAdministrator,
        canManageAutomation,
        canGrantSiteAdmin,
        canViewAudit,
      };
    },
  }, store, () => 1_765_000_000_000);

  const http = createCommunityAdminHttpAdapter(app, async req => {
    const id = req.headers.get('x-test-principal');
    return id ? { principalId: id, sessionId: `sess-${id}` } : null;
  });

  // Regular member without Site Admin grant is denied
  const memberDenied = await http.request('/admin/overview', { headers: { 'x-test-principal': 'person:member' } });
  assert.equal(memberDenied.status, 403);

  // President sees overview with 8 approved MAC controls and opaque memberRefs
  const ovRes = await http.request('/admin/overview', { headers: { 'x-test-principal': 'person:president' } });
  assert.equal(ovRes.status, 200);
  const ovBody = await ovRes.json();
  assert.equal(isCommunityAdminOverviewResponse(ovBody), true);
  assert.equal(ovBody.controls.length, 8);
  assert.equal(ovBody.technicalGrants.every(m => m.memberRef.startsWith('adm-member-') && !m.memberRef.includes('person:')), true);

  // MAC-06: mandatory security control cannot be disabled
  const mandatoryAttempt = await http.request('/admin/automation/security_access_revocation_guard', {
    method: 'PATCH',
    headers: { 'x-test-principal': 'person:president', 'Content-Type': 'application/json' },
    body: JSON.stringify({ expectedRevision: 1, enabled: false, mode: 'disabled', confirmCritical: true }),
  });
  assert.equal(mandatoryAttempt.status, 403);

  // MAC-08: cannot disable cs2_match_publications while cs2_daily_reports depends on it and is enabled
  const depBlocked = await http.request('/admin/automation/cs2_match_publications', {
    method: 'PATCH',
    headers: { 'x-test-principal': 'person:president', 'Content-Type': 'application/json' },
    body: JSON.stringify({ expectedRevision: 1, enabled: false, mode: 'disabled' }),
  });
  assert.equal(depBlocked.status, 400);
  assert.equal((await depBlocked.json()).error, 'dependent_control_active:cs2_daily_reports');

  // Disable cs2_daily_reports first, then disable cs2_match_publications, then test rollback
  const disableDaily = await http.request('/admin/automation/cs2_daily_reports', {
    method: 'PATCH',
    headers: { 'x-test-principal': 'person:president', 'Content-Type': 'application/json' },
    body: JSON.stringify({ expectedRevision: 1, enabled: false, mode: 'disabled', reason: 'Пауза отчётов' }),
  });
  assert.equal(disableDaily.status, 200);
  const dailyUpdated = await disableDaily.json();
  assert.equal(dailyUpdated.control.revision, 2);
  assert.equal(dailyUpdated.control.canRollback, true);

  // MAC-19: stale expectedRevision rejected with 409
  const stale = await http.request('/admin/automation/cs2_daily_reports', {
    method: 'PATCH',
    headers: { 'x-test-principal': 'person:president', 'Content-Type': 'application/json' },
    body: JSON.stringify({ expectedRevision: 1, enabled: true, mode: 'automatic' }),
  });
  assert.equal(stale.status, 409);

  // MAC-11: safe rollback restores previous valid configuration
  const rollback = await http.request('/admin/automation/cs2_daily_reports/rollback', {
    method: 'POST',
    headers: { 'x-test-principal': 'person:president', 'Content-Type': 'application/json' },
    body: JSON.stringify({ expectedRevision: 2, reason: 'Возврат автоотчётов' }),
  });
  assert.equal(rollback.status, 200);
  const rolledBody = await rollback.json();
  assert.equal(rolledBody.status, 'rolled_back');
  assert.equal(rolledBody.control.enabled, true);
  assert.equal(rolledBody.control.revision, 3);

  // MAC-09 / AUTH-06: critical setting requires confirmCritical === true
  const criticalNoConfirm = await http.request('/admin/automation/membership_external_revocation_sync', {
    method: 'PATCH',
    headers: { 'x-test-principal': 'person:president', 'Content-Type': 'application/json' },
    body: JSON.stringify({ expectedRevision: 1, enabled: true, mode: 'manual_verified' }),
  });
  assert.equal(criticalNoConfirm.status, 400);
  assert.equal((await criticalNoConfirm.json()).error, 'critical_confirmation_required');

  const criticalOk = await http.request('/admin/automation/membership_external_revocation_sync', {
    method: 'PATCH',
    headers: { 'x-test-principal': 'person:president', 'Content-Type': 'application/json' },
    body: JSON.stringify({ expectedRevision: 1, enabled: true, mode: 'manual_verified', confirmCritical: true }),
  });
  assert.equal(criticalOk.status, 200);

  // Vice-President may grant Site Administrator under AUTH-05, but cannot manage automation.
  const vpBlockedAuto = await http.request('/admin/automation/cs2_daily_reports', {
    method: 'PATCH',
    headers: { 'x-test-principal': 'person:vp', 'Content-Type': 'application/json' },
    body: JSON.stringify({ expectedRevision: 3, enabled: false, mode: 'disabled' }),
  });
  assert.equal(vpBlockedAuto.status, 403);

  const memberGrantRow = ovBody.technicalGrants.find(m => m.nickname === 'MAD_Member');
  assert.ok(memberGrantRow);
  const vpGrantRequest = {
    method: 'POST',
    headers: {
      'x-test-principal': 'person:vp',
      'Content-Type': 'application/json',
      'Idempotency-Key': 'grant-site-admin-001',
    },
    body: JSON.stringify({ memberRef: memberGrantRow.memberRef, confirmCritical: true, note: 'Техподдержка сайта' }),
  };
  const vpGrant = await http.request('/admin/technical-grants/site-administrator', vpGrantRequest);
  assert.equal(vpGrant.status, 200);
  const vpGrantReplay = await http.request('/admin/technical-grants/site-administrator', vpGrantRequest);
  assert.equal(vpGrantReplay.status, 200);
  const presidentGrant = await http.request('/admin/technical-grants/site-administrator', {
    method: 'POST',
    headers: { 'x-test-principal': 'person:president', 'Content-Type': 'application/json', 'Idempotency-Key': 'grant-site-admin-002' },
    body: JSON.stringify({ memberRef: memberGrantRow.memberRef, confirmCritical: true, note: 'Техподдержка сайта' }),
  });
  assert.equal(presidentGrant.status, 200);
  assert.equal(await hasActiveSiteAdministratorGrant(db, 'person:member'), true);
  for (const path of ['/admin/overview', '/admin/audit']) {
    const secure = await http.request(path, { headers: { 'x-test-principal': 'person:vp' } });
    assert.equal(secure.headers.get('cache-control'), 'private, no-store, no-cache, max-age=0, must-revalidate');
    assert.equal(secure.headers.get('vary'), 'authorization, cookie');
    assert.equal(secure.headers.get('x-content-type-options'), 'nosniff');
  }

  const revokeRequest = { method: 'POST', headers: { 'x-test-principal': 'person:president', 'Content-Type': 'application/json', 'Idempotency-Key': 'revoke-site-admin-001' }, body: JSON.stringify({ memberRef: memberGrantRow.memberRef, confirmCritical: true, reason: 'No longer responsible for site support' }) };
  const revoke = await http.request('/admin/technical-grants/site-administrator/revoke', revokeRequest);
  assert.equal(revoke.status, 200);
  assert.equal((await revoke.json()).status, 'revoked');
  assert.equal(await hasActiveSiteAdministratorGrant(db, 'person:member'), false);
  const memberAccessAfterRevoke = await http.request('/admin/audit', { headers: { 'x-test-principal': 'person:member' } });
  assert.equal(memberAccessAfterRevoke.status, 403);
  const auditAfterRevoke = await http.request('/admin/audit', { headers: { 'x-test-principal': 'person:president' } });
  assert.equal((await auditAfterRevoke.json()).items.some(item => item.action === 'revoke_site_administrator'), true);
  const revokeReplay = await http.request('/admin/technical-grants/site-administrator/revoke', revokeRequest);
  assert.equal(revokeReplay.status, 200);
  const oldGrantReplay = await http.request('/admin/technical-grants/site-administrator', vpGrantRequest);
  assert.equal(oldGrantReplay.status, 409);
  assert.equal((await oldGrantReplay.json()).status, 'conflict');
  assert.equal(await hasActiveSiteAdministratorGrant(db, 'person:member'), false);
  const revokeConflict = await http.request('/admin/technical-grants/site-administrator/revoke', { ...revokeRequest, headers: { ...revokeRequest.headers, 'Idempotency-Key': 'revoke-site-admin-other' } });
  assert.equal(revokeConflict.status, 409);
  const grantAgain = await http.request('/admin/technical-grants/site-administrator', { method: 'POST', headers: { 'x-test-principal': 'person:president', 'Content-Type': 'application/json', 'Idempotency-Key': 'grant-site-admin-again-002' }, body: JSON.stringify({ memberRef: memberGrantRow.memberRef, confirmCritical: true }) });
  assert.equal(grantAgain.status, 200);
  assert.equal(await hasActiveSiteAdministratorGrant(db, 'person:member'), true);
  const oldRevokeReplay = await http.request('/admin/technical-grants/site-administrator/revoke', revokeRequest);
  assert.equal(oldRevokeReplay.status, 409);
  assert.equal((await oldRevokeReplay.json()).status, 'conflict');
  assert.equal(await hasActiveSiteAdministratorGrant(db, 'person:member'), true);

  // Granted Site Administrator can now view read-only Audit Log (AUTH-07), still cannot edit automation
  const auditRes = await http.request('/admin/audit', { headers: { 'x-test-principal': 'person:member' } });
  assert.equal(auditRes.status, 200);
  const auditBody = await auditRes.json();
  assert.equal(isCommunityAdminAuditResponse(auditBody), true);
  assert.equal(auditBody.status, 'ready');
  assert.ok(auditBody.items.length >= 4);
  assert.equal(auditBody.items.every(item => !item.actorNickname.includes('person:')), true);

  const siteAdminBlockedAuto = await http.request('/admin/automation/cs2_daily_reports', {
    method: 'PATCH',
    headers: { 'x-test-principal': 'person:member', 'Content-Type': 'application/json' },
    body: JSON.stringify({ expectedRevision: 3, enabled: false, mode: 'disabled' }),
  });
  assert.equal(siteAdminBlockedAuto.status, 403);
});
