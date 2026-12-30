import type {
  AdminAuditEntryDto,
  AdminAuditSourceDto,
  AutomationControlModeDto,
  TechnicalGrantMemberDto,
} from '../../../packages/contracts/src/community-admin-http.ts';
import {
  AUTOMATION_CATALOG_BY_KEY,
  AUTOMATION_CONTROL_CATALOG,
  type CommunityAdminStorePort,
  type ControlMutationStoreResult,
  type SiteAdminGrantStoreResult,
  type SiteAdminRevokeStoreResult,
  type StoredAutomationRow,
} from '../../../modules/community/src/community-admin.ts';

type D1Rows<T> = { success?: unknown; results?: T[] };
type D1Write = { success?: unknown; meta?: { changes?: unknown } };

type ControlRow = {
  control_key: string;
  enabled: number;
  mode: AutomationControlModeDto;
  revision: number;
  previous_enabled: number | null;
  previous_mode: AutomationControlModeDto | null;
  updated_at: number;
};

type ActiveMemberRow = {
  person_ref: string;
  organizational_role: string;
  nickname: string;
  grant_status: string | null;
  granted_at: number | null;
  grant_note: string | null;
};

type RawAuditRow = {
  audit_id: string;
  source: AdminAuditSourceDto;
  target: string;
  action: string;
  actor_nickname: string | null;
  previous_state: string | null;
  next_state: string;
  reason: string | null;
  recorded_at: number;
};

const INTERNAL_ROLES_SQL = `'MAD DAD', 'President', 'Vice-President', 'Main Warden', 'Warden', 'Game Warden', 'Ancient', 'Legend', 'Member', 'MAD Junior'`;
const AUTOMATION_MANAGER_ROLES_SQL = `'MAD DAD', 'President'`;
const SITE_ADMIN_GRANTOR_ROLES_SQL = `'MAD DAD', 'President', 'Vice-President'`;
const RECOVERY_GATE_OPEN_SQL = `EXISTS (SELECT 1 FROM community_recovery_gate WHERE gate_id = 'primary' AND state = 'open')`;
const ACTIVE_AUTOMATION_MANAGER_SQL = `EXISTS (
  SELECT 1 FROM community_roster_members m_auth
  WHERE m_auth.person_ref = ?
    AND m_auth.identity_status = 'confirmed'
    AND m_auth.membership_status = 'active'
    AND m_auth.role_status = 'confirmed'
    AND m_auth.role_value IN (${AUTOMATION_MANAGER_ROLES_SQL})
)`;
const ACTIVE_SITE_ADMIN_GRANTOR_SQL = `EXISTS (
  SELECT 1 FROM community_roster_members m_auth
  WHERE m_auth.person_ref = ?
    AND m_auth.identity_status = 'confirmed'
    AND m_auth.membership_status = 'active'
    AND m_auth.role_status = 'confirmed'
    AND m_auth.role_value IN (${SITE_ADMIN_GRANTOR_ROLES_SQL})
)`;
const ACTIVE_INTERNAL_MEMBER_SQL = `EXISTS (
  SELECT 1 FROM community_roster_members m_target
  WHERE m_target.person_ref = ?
    AND m_target.identity_status = 'confirmed'
    AND m_target.membership_status = 'active'
    AND m_target.role_status = 'confirmed'
    AND m_target.role_value IN (${INTERNAL_ROLES_SQL})
)`;

function rowsOf<T>(result: D1Rows<T>): readonly T[] {
  if (result.success !== true || !Array.isArray(result.results)) {
    throw new Error('Admin D1 read was not confirmed');
  }
  return result.results;
}

function changesOf(result: D1Write): number {
  const changes = result.meta?.changes;
  if (result.success !== true || !Number.isSafeInteger(changes) || (changes as number) < 0) {
    throw new Error('Admin D1 write was not confirmed');
  }
  return changes as number;
}

function makeId(prefix: string): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return `${prefix}-${Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')}`;
}

export async function opaqueAdminMemberRef(personRef: string): Promise<string> {
  const bytes = new TextEncoder().encode(`mad-admin-member-ref-v1:${personRef}`);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const hex = Array.from(digest.slice(0, 16), b => b.toString(16).padStart(2, '0')).join('');
  return `adm-member-${hex}`;
}

async function receiptId(operation: 'grant' | 'revoke', actorRef: string, idempotencyKey: string): Promise<string> {
  const operationName = operation === 'grant' ? 'site-admin-grant' : 'site-admin-revoke';
  const bytes = new TextEncoder().encode(`${operationName}\0${actorRef}\0${idempotencyKey}`);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const hex = Array.from(digest, b => b.toString(16).padStart(2, '0')).join('');
  return `admaudit:${operation}:${hex.slice(0, 32)}`;
}

async function grantReceiptId(actorRef: string, idempotencyKey: string): Promise<string> {
  return receiptId('grant', actorRef, idempotencyKey);
}

async function revokeReceiptId(actorRef: string, idempotencyKey: string): Promise<string> {
  return receiptId('revoke', actorRef, idempotencyKey);
}

export async function hasActiveSiteAdministratorGrant(db: D1Database, personRef: string): Promise<boolean> {
  const row = await db.prepare(`
    SELECT status FROM community_technical_grants
    WHERE person_ref = ? AND grant_key = 'site_administrator' AND status = 'active'
  `).bind(personRef).first<{ status: string }>();
  return row?.status === 'active';
}

function projectControlRow(row: ControlRow): StoredAutomationRow {
  return Object.freeze({
    controlKey: row.control_key,
    enabled: row.enabled === 1,
    mode: row.mode,
    revision: row.revision,
    previousEnabled: row.previous_enabled === null ? null : row.previous_enabled === 1,
    previousMode: row.previous_mode,
    updatedAt: row.updated_at,
  });
}

export class CommunityAdminD1Store implements CommunityAdminStorePort {
  private readonly db: D1Database;

  constructor(db: D1Database) {
    if (!db || typeof db.prepare !== 'function' || typeof db.batch !== 'function') {
      throw new TypeError('Community Admin store requires the shared D1 binding');
    }
    this.db = db;
  }

  private async technicalGrantColumns(): Promise<Set<string>> {
    const result = await this.db.prepare('PRAGMA table_info(community_technical_grants)')
      .all<{ name: string }>()
    return new Set(rowsOf(result).map(column => column.name));
  }

  private async isAuthorizedAutomationManagerAndOpenGate(actorRef: string): Promise<boolean> {
    const row = await this.db.prepare(`
      SELECT 1 AS ok
      WHERE ${RECOVERY_GATE_OPEN_SQL}
        AND ${ACTIVE_AUTOMATION_MANAGER_SQL}
    `).bind(actorRef).first<{ ok: number }>();
    return row?.ok === 1;
  }

  private async isAuthorizedSiteAdminGrantorAndOpenGate(actorRef: string): Promise<boolean> {
    const row = await this.db.prepare(`
      SELECT 1 AS ok
      WHERE ${RECOVERY_GATE_OPEN_SQL}
        AND ${ACTIVE_SITE_ADMIN_GRANTOR_SQL}
    `).bind(actorRef).first<{ ok: number }>();
    return row?.ok === 1;
  }

  async readAutomationControls(): Promise<readonly StoredAutomationRow[]> {
    const result = await this.db.prepare(`
      SELECT control_key, enabled, mode, revision, previous_enabled, previous_mode, updated_at
      FROM community_automation_controls
    `).all<ControlRow>();
    return Object.freeze(rowsOf(result).map(projectControlRow));
  }

  async updateAutomationControl(
    controlKey: string,
    actorRef: string,
    next: Readonly<{ expectedRevision: number; enabled: boolean; mode: AutomationControlModeDto; reason: string | null }>,
    now: number,
    canCommit: () => Promise<boolean>,
  ): Promise<ControlMutationStoreResult> {
    if (await canCommit() !== true) return { outcome: 'aborted' };

    const def = AUTOMATION_CATALOG_BY_KEY.get(controlKey);
    if (!def) throw new Error('Unknown automation control key');

    const existingRows = rowsOf(await this.db.prepare(`
      SELECT control_key, enabled, mode, revision, previous_enabled, previous_mode, updated_at
      FROM community_automation_controls
      WHERE control_key = ?
    `).bind(controlKey).all<ControlRow>());

    const current = existingRows[0];
    const currentRevision = current ? current.revision : 1;
    if (currentRevision !== next.expectedRevision) return { outcome: 'conflict' };

    const prevEnabled = current ? current.enabled : (def.defaultEnabled ? 1 : 0);
    const prevMode = current ? current.mode : def.defaultMode;
    const nextRevision = currentRevision + 1;
    const nextEnabledInt = next.enabled ? 1 : 0;

    let writeChanges = 0;
    if (!current) {
      const batchRes = await this.db.batch([
        this.db.prepare(`
          INSERT OR IGNORE INTO community_automation_controls (
            control_key, enabled, mode, revision, previous_enabled, previous_mode, updated_by_ref, updated_at
          )
          SELECT ?, ?, ?, ?, ?, ?, ?, ?
          WHERE ${RECOVERY_GATE_OPEN_SQL}
            AND ${ACTIVE_AUTOMATION_MANAGER_SQL}
        `).bind(controlKey, nextEnabledInt, next.mode, nextRevision, prevEnabled, prevMode, actorRef, now, actorRef),
        this.db.prepare(`
          SELECT control_key, enabled, mode, revision, previous_enabled, previous_mode, updated_at
          FROM community_automation_controls
          WHERE control_key = ?
        `).bind(controlKey),
      ]);
      writeChanges = changesOf(batchRes[0] as D1Write);
      if (writeChanges === 0) {
        if (!(await this.isAuthorizedAutomationManagerAndOpenGate(actorRef))) return { outcome: 'aborted' };
        return { outcome: 'conflict' };
      }
      const rows = rowsOf(batchRes[1] as D1Rows<ControlRow>);
      if (rows.length !== 1) throw new Error('Automation control not durable after insert');

      await this.db.prepare(`
        INSERT INTO community_admin_audit (
          audit_id, category, target_key, action, actor_ref, previous_state, next_state, reason, recorded_at
        ) VALUES (?, 'automation_control', ?, 'update', ?, ?, ?, ?, ?)
      `).bind(
        makeId('admaudit'),
        controlKey,
        actorRef,
        `${prevEnabled === 1 ? 'enabled' : 'disabled'}:${prevMode}@r${currentRevision}`,
        `${next.enabled ? 'enabled' : 'disabled'}:${next.mode}@r${nextRevision}`,
        next.reason,
        now,
      ).run();

      return { outcome: 'updated', row: projectControlRow(rows[0]!) };
    }

    const batchRes = await this.db.batch([
      this.db.prepare(`
        UPDATE community_automation_controls
        SET enabled = ?, mode = ?, revision = ?,
            previous_enabled = ?, previous_mode = ?,
            updated_by_ref = ?, updated_at = ?
        WHERE control_key = ? AND revision = ?
          AND ${RECOVERY_GATE_OPEN_SQL}
          AND ${ACTIVE_AUTOMATION_MANAGER_SQL}
      `).bind(nextEnabledInt, next.mode, nextRevision, prevEnabled, prevMode, actorRef, now, controlKey, next.expectedRevision, actorRef),
      this.db.prepare(`
        SELECT control_key, enabled, mode, revision, previous_enabled, previous_mode, updated_at
        FROM community_automation_controls
        WHERE control_key = ?
      `).bind(controlKey),
    ]);
    writeChanges = changesOf(batchRes[0] as D1Write);
    if (writeChanges === 0) {
      if (!(await this.isAuthorizedAutomationManagerAndOpenGate(actorRef))) return { outcome: 'aborted' };
      return { outcome: 'conflict' };
    }
    const rows = rowsOf(batchRes[1] as D1Rows<ControlRow>);
    if (rows.length !== 1) throw new Error('Automation control not durable after update');

    await this.db.prepare(`
      INSERT INTO community_admin_audit (
        audit_id, category, target_key, action, actor_ref, previous_state, next_state, reason, recorded_at
      ) VALUES (?, 'automation_control', ?, 'update', ?, ?, ?, ?, ?)
    `).bind(
      makeId('admaudit'),
      controlKey,
      actorRef,
      `${prevEnabled === 1 ? 'enabled' : 'disabled'}:${prevMode}@r${currentRevision}`,
      `${next.enabled ? 'enabled' : 'disabled'}:${next.mode}@r${nextRevision}`,
      next.reason,
      now,
    ).run();

    return { outcome: 'updated', row: projectControlRow(rows[0]!) };
  }

  async rollbackAutomationControl(
    controlKey: string,
    actorRef: string,
    expectedRevision: number,
    reason: string | null,
    now: number,
    canCommit: () => Promise<boolean>,
  ): Promise<ControlMutationStoreResult> {
    if (await canCommit() !== true) return { outcome: 'aborted' };

    const existingRows = rowsOf(await this.db.prepare(`
      SELECT control_key, enabled, mode, revision, previous_enabled, previous_mode, updated_at
      FROM community_automation_controls
      WHERE control_key = ?
    `).bind(controlKey).all<ControlRow>());
    const current = existingRows[0];
    if (!current || current.previous_enabled === null || current.previous_mode === null) {
      return { outcome: 'no_previous' };
    }
    if (current.revision !== expectedRevision) return { outcome: 'conflict' };

    const restoredEnabled = current.previous_enabled;
    const restoredMode = current.previous_mode;
    const nextRevision = current.revision + 1;

    const batchRes = await this.db.batch([
      this.db.prepare(`
        UPDATE community_automation_controls
        SET enabled = ?, mode = ?, revision = ?,
            previous_enabled = ?, previous_mode = ?,
            updated_by_ref = ?, updated_at = ?
        WHERE control_key = ? AND revision = ?
          AND ${RECOVERY_GATE_OPEN_SQL}
          AND ${ACTIVE_AUTOMATION_MANAGER_SQL}
      `).bind(restoredEnabled, restoredMode, nextRevision, current.enabled, current.mode, actorRef, now, controlKey, expectedRevision, actorRef),
      this.db.prepare(`
        SELECT control_key, enabled, mode, revision, previous_enabled, previous_mode, updated_at
        FROM community_automation_controls
        WHERE control_key = ?
      `).bind(controlKey),
    ]);
    if (changesOf(batchRes[0] as D1Write) === 0) {
      if (!(await this.isAuthorizedAutomationManagerAndOpenGate(actorRef))) return { outcome: 'aborted' };
      return { outcome: 'conflict' };
    }
    const rows = rowsOf(batchRes[1] as D1Rows<ControlRow>);
    if (rows.length !== 1) throw new Error('Automation control not durable after rollback');

    await this.db.prepare(`
      INSERT INTO community_admin_audit (
        audit_id, category, target_key, action, actor_ref, previous_state, next_state, reason, recorded_at
      ) VALUES (?, 'automation_control', ?, 'rollback', ?, ?, ?, ?, ?)
    `).bind(
      makeId('admaudit'),
      controlKey,
      actorRef,
      `${current.enabled === 1 ? 'enabled' : 'disabled'}:${current.mode}@r${current.revision}`,
      `${restoredEnabled === 1 ? 'enabled' : 'disabled'}:${restoredMode}@r${nextRevision}`,
      reason,
      now,
    ).run();

    return { outcome: 'updated', row: projectControlRow(rows[0]!) };
  }

  async listTechnicalGrantMembers(): Promise<readonly TechnicalGrantMemberDto[]> {
    const rows = rowsOf(await this.db.prepare(`
      SELECT
        m.person_ref,
        m.role_value AS organizational_role,
        COALESCE(
          (SELECT n.nickname FROM community_nickname_periods n
           WHERE n.person_ref = m.person_ref AND n.status = 'confirmed' AND n.end_status = 'open'
           LIMIT 1),
          '—'
        ) AS nickname,
        g.status AS grant_status,
        g.granted_at,
        g.note AS grant_note
      FROM community_roster_members m
      LEFT JOIN community_technical_grants g
        ON g.person_ref = m.person_ref AND g.grant_key = 'site_administrator' AND g.status = 'active'
      WHERE m.identity_status = 'confirmed'
        AND m.membership_status = 'active'
        AND m.role_status = 'confirmed'
        AND m.role_value IN (${INTERNAL_ROLES_SQL})
      ORDER BY LOWER(nickname) ASC, m.person_ref ASC
    `).all<ActiveMemberRow>());

    const projected = await Promise.all(rows.map(async row => Object.freeze({
      memberRef: await opaqueAdminMemberRef(row.person_ref),
      nickname: row.nickname,
      organizationalRole: row.organizational_role,
      hasSiteAdministrator: row.grant_status === 'active',
      grantedAt: row.granted_at !== null ? new Date(row.granted_at).toISOString() : null,
      note: row.grant_note,
    })));
    return Object.freeze(projected);
  }

  async grantSiteAdministrator(
    actorRef: string,
    memberRef: string,
    idempotencyKey: string,
    note: string | null,
    now: number,
    canCommit: () => Promise<boolean>,
  ): Promise<SiteAdminGrantStoreResult> {
    if (await canCommit() !== true) return { outcome: 'aborted' };

    const rows = rowsOf(await this.db.prepare(`
      SELECT
        m.person_ref,
        m.role_value AS organizational_role,
        COALESCE(
          (SELECT n.nickname FROM community_nickname_periods n
           WHERE n.person_ref = m.person_ref AND n.status = 'confirmed' AND n.end_status = 'open'
           LIMIT 1),
          '—'
        ) AS nickname,
        g.status AS grant_status,
        g.granted_at,
        g.note AS grant_note
      FROM community_roster_members m
      LEFT JOIN community_technical_grants g
        ON g.person_ref = m.person_ref AND g.grant_key = 'site_administrator' AND g.status = 'active'
      WHERE m.identity_status = 'confirmed'
        AND m.membership_status = 'active'
        AND m.role_status = 'confirmed'
        AND m.role_value IN (${INTERNAL_ROLES_SQL})
    `).all<ActiveMemberRow>());

    let matched: ActiveMemberRow | null = null;
    for (const row of rows) {
      if (await opaqueAdminMemberRef(row.person_ref) === memberRef) {
        matched = row;
        break;
      }
    }
    if (!matched) return { outcome: 'not_found' };

    const receiptId = await grantReceiptId(actorRef, idempotencyKey);
    const projectMember = (grantedAt: number, grantNote: string | null): TechnicalGrantMemberDto => Object.freeze({
      memberRef,
      nickname: matched!.nickname,
      organizationalRole: matched!.organizational_role,
      hasSiteAdministrator: true,
      grantedAt: new Date(grantedAt).toISOString(),
      note: grantNote,
    });
    const receipt = () => this.db.prepare(`SELECT action, reason FROM community_admin_audit WHERE audit_id = ?`)
      .bind(receiptId).first<{ action: string; reason: string | null }>();
    const priorReceipt = await receipt();
    if (priorReceipt) {
      if (!(await this.isAuthorizedSiteAdminGrantorAndOpenGate(actorRef))) return { outcome: 'aborted' };
      const current = await this.db.prepare(`SELECT status, granted_at, note, idempotency_key FROM community_technical_grants WHERE person_ref = ? AND grant_key = 'site_administrator'`)
        .bind(matched.person_ref).first<{ status: string; granted_at: number; note: string | null; idempotency_key: string | null }>();
      if (priorReceipt.action === 'grant_site_administrator'
        && priorReceipt.reason === note && current?.status === 'active' && current.idempotency_key === idempotencyKey && current.note === note) {
        return { outcome: 'granted', member: projectMember(current.granted_at, current.note) };
      }
      return { outcome: 'conflict' };
    }

    if (matched.grant_status === 'active') {
      if (!(await this.isAuthorizedSiteAdminGrantorAndOpenGate(actorRef))) return { outcome: 'aborted' };
      return { outcome: 'granted', member: projectMember(matched.granted_at ?? now, matched.grant_note) };
    }

    const grantColumns = await this.technicalGrantColumns();
    const revocationReset = ['revoked_by_ref', 'revoked_at', 'revocation_reason'].every(column => grantColumns.has(column))
      ? ', revoked_by_ref = NULL, revoked_at = NULL, revocation_reason = NULL'
      : '';
    const grantWrite = this.db.prepare(`
      INSERT INTO community_technical_grants (
        person_ref, grant_key, status, granted_by_ref, granted_at, note, idempotency_key
      )
      SELECT ?, 'site_administrator', 'active', ?, ?, ?, ?
      WHERE ${RECOVERY_GATE_OPEN_SQL}
        AND ${ACTIVE_SITE_ADMIN_GRANTOR_SQL}
        AND ${ACTIVE_INTERNAL_MEMBER_SQL}
        AND NOT EXISTS (SELECT 1 FROM community_admin_audit WHERE audit_id = ?)
      ON CONFLICT(person_ref, grant_key) DO UPDATE SET
        status = 'active', granted_by_ref = excluded.granted_by_ref, granted_at = excluded.granted_at,
        note = excluded.note, idempotency_key = excluded.idempotency_key${revocationReset}
      WHERE community_technical_grants.status = 'revoked'
    `).bind(matched.person_ref, actorRef, now, note, idempotencyKey, actorRef, matched.person_ref, receiptId);
    const auditWrite = this.db.prepare(`
      INSERT INTO community_admin_audit (
        audit_id, category, target_key, action, actor_ref, previous_state, next_state, reason, recorded_at
      ) SELECT ?, 'technical_grant', ?, 'grant_site_administrator', ?, 'none', 'site_administrator:active', ?, ?
      WHERE changes() = 1
    `).bind(receiptId, matched.nickname, actorRef, note, now);
    const results = await this.db.batch([grantWrite, auditWrite]);
    const inserted = changesOf(results[0] as D1Write);

    if (inserted === 0) {
      if (!(await this.isAuthorizedSiteAdminGrantorAndOpenGate(actorRef))) return { outcome: 'aborted' };
      const racedReceipt = await receipt();
      if (racedReceipt) {
        const current = await this.db.prepare(`SELECT status, granted_at, note, idempotency_key FROM community_technical_grants WHERE person_ref = ? AND grant_key = 'site_administrator'`)
          .bind(matched.person_ref).first<{ status: string; granted_at: number; note: string | null; idempotency_key: string | null }>();
        if (racedReceipt.action === 'grant_site_administrator' && racedReceipt.reason === note
          && current?.status === 'active' && current.idempotency_key === idempotencyKey && current.note === note) {
          return { outcome: 'granted', member: projectMember(current.granted_at, current.note) };
        }
        return { outcome: 'conflict' };
      }
      const activeGrant = await this.db.prepare(`
        SELECT granted_at, note FROM community_technical_grants
        WHERE person_ref = ? AND grant_key = 'site_administrator' AND status = 'active'
      `).bind(matched.person_ref).first<{ granted_at: number; note: string | null }>();
      if (!activeGrant) return { outcome: 'aborted' };
      return { outcome: 'granted', member: projectMember(activeGrant.granted_at, activeGrant.note) };
    }
    changesOf(results[1] as D1Write);
    return { outcome: 'granted', member: projectMember(now, note) };
  }

  async revokeSiteAdministrator(actorRef: string, memberRef: string, idempotencyKey: string, reason: string, now: number, canCommit: () => Promise<boolean>): Promise<SiteAdminRevokeStoreResult> {
    if (await canCommit() !== true) return { outcome: 'aborted' };
    const grantColumns = await this.technicalGrantColumns();
    if (!['revoked_by_ref', 'revoked_at', 'revocation_reason'].every(column => grantColumns.has(column))) return { outcome: 'conflict' };
    const rows = rowsOf(await this.db.prepare(`
      SELECT m.person_ref, m.role_value AS organizational_role,
        COALESCE((SELECT n.nickname FROM community_nickname_periods n WHERE n.person_ref = m.person_ref AND n.status = 'confirmed' AND n.end_status = 'open' LIMIT 1), '—') AS nickname
      FROM community_roster_members m
      WHERE m.identity_status = 'confirmed' AND m.membership_status = 'active' AND m.role_status = 'confirmed'
        AND m.role_value IN (${INTERNAL_ROLES_SQL})
    `).all<{ person_ref: string; organizational_role: string; nickname: string }>());
    let target: (typeof rows)[number] | undefined;
    for (const row of rows) if (await opaqueAdminMemberRef(row.person_ref) === memberRef) { target = row; break; }
    if (!target) return { outcome: 'not_found' };

    const receiptId = await revokeReceiptId(actorRef, idempotencyKey);
    const projectMember = (): TechnicalGrantMemberDto => Object.freeze({ memberRef, nickname: target!.nickname, organizationalRole: target!.organizational_role, hasSiteAdministrator: false, grantedAt: null, note: null });
    const readReceipt = () => this.db.prepare(`SELECT action, reason FROM community_admin_audit WHERE audit_id = ?`)
      .bind(receiptId).first<{ action: string; reason: string | null }>();
    const checkReceipt = async () => {
      const prior = await readReceipt();
      if (!prior) return null;
      if (!(await this.isAuthorizedSiteAdminGrantorAndOpenGate(actorRef))) return { outcome: 'aborted' as const };
      const row = await this.db.prepare(`SELECT status, revoked_by_ref, revocation_reason, idempotency_key FROM community_technical_grants WHERE person_ref = ? AND grant_key = 'site_administrator'`)
        .bind(target!.person_ref).first<{ status: string; revoked_by_ref: string | null; revocation_reason: string | null; idempotency_key: string | null }>();
      if (prior.action === 'revoke_site_administrator' && prior.reason === reason
        && row?.status === 'revoked' && row.revoked_by_ref === actorRef && row.revocation_reason === reason && row.idempotency_key === idempotencyKey) {
        return { outcome: 'revoked' as const, member: projectMember() };
      }
      return { outcome: 'conflict' as const };
    };
    const replay = await checkReceipt();
    if (replay) return replay;

    const revokedAt = new Date(now).toISOString();
    const update = this.db.prepare(`UPDATE community_technical_grants SET status = 'revoked', revoked_by_ref = ?, revoked_at = ?, revocation_reason = ?, idempotency_key = ?
      WHERE person_ref = ? AND grant_key = 'site_administrator' AND status = 'active'
        AND ${RECOVERY_GATE_OPEN_SQL} AND ${ACTIVE_SITE_ADMIN_GRANTOR_SQL} AND ${ACTIVE_INTERNAL_MEMBER_SQL}
        AND NOT EXISTS (SELECT 1 FROM community_admin_audit WHERE audit_id = ?)`)
      .bind(actorRef, revokedAt, reason, idempotencyKey, target.person_ref, actorRef, target.person_ref, receiptId);
    const audit = this.db.prepare(`INSERT INTO community_admin_audit (audit_id, category, target_key, action, actor_ref, previous_state, next_state, reason, recorded_at)
      SELECT ?, 'technical_grant', ?, 'revoke_site_administrator', ?, 'site_administrator:active', 'site_administrator:revoked', ?, ?
      WHERE changes() = 1`).bind(receiptId, target.nickname, actorRef, reason, now);
    const results = await this.db.batch([update, audit]);
    const changed = changesOf(results[0] as D1Write);
    if (changed === 0) {
      if (!(await this.isAuthorizedSiteAdminGrantorAndOpenGate(actorRef))) return { outcome: 'aborted' };
      const racedReplay = await checkReceipt();
      if (racedReplay) return racedReplay;
      const row = await this.db.prepare(`SELECT status, revoked_by_ref, revocation_reason, idempotency_key FROM community_technical_grants WHERE person_ref = ? AND grant_key = 'site_administrator'`).bind(target.person_ref).first<{ status: string; revoked_by_ref: string | null; revocation_reason: string | null; idempotency_key: string | null }>();
      if (row?.status === 'revoked' && row.revoked_by_ref === actorRef && row.revocation_reason === reason && row.idempotency_key === idempotencyKey) {
        return { outcome: 'revoked', member: projectMember() };
      }
      return { outcome: 'conflict' };
    }
    changesOf(results[1] as D1Write);
    return { outcome: 'revoked', member: projectMember() };
  }

  async listAuditEntries(limit: number): Promise<readonly AdminAuditEntryDto[]> {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const tableCheck = rowsOf(await this.db.prepare(`
      SELECT name FROM sqlite_master WHERE type = 'table'
        AND name IN ('community_admin_audit', 'community_chronicle_audit', 'community_media_audit', 'community_achievements_audit')
    `).all<{ name: string }>());
    const present = new Set(tableCheck.map(r => r.name));

    const actorLookup = `COALESCE(
      (SELECT n.nickname FROM community_nickname_periods n WHERE n.person_ref = a.actor_ref AND n.status = 'confirmed' AND n.end_status = 'open' LIMIT 1),
      'MAD Admin'
    )`;

    const queries: string[] = [];
    if (present.has('community_admin_audit')) {
      queries.push(`
        SELECT
          a.audit_id,
          a.category AS source,
          a.target_key AS target,
          a.action,
          ${actorLookup} AS actor_nickname,
          a.previous_state,
          a.next_state,
          a.reason,
          a.recorded_at
        FROM community_admin_audit a
      `);
    }
    if (present.has('community_chronicle_audit')) {
      queries.push(`
        SELECT
          a.audit_id,
          'chronicle' AS source,
          a.entry_id AS target,
          a.action,
          ${actorLookup} AS actor_nickname,
          CASE WHEN a.previous_revision IS NULL THEN NULL ELSE ('r' || a.previous_revision) END AS previous_state,
          ('r' || a.next_revision) AS next_state,
          a.reason,
          a.recorded_at
        FROM community_chronicle_audit a
      `);
    }
    if (present.has('community_media_audit')) {
      queries.push(`
        SELECT
          a.audit_id,
          'media_moderation' AS source,
          a.media_id AS target,
          a.action,
          ${actorLookup} AS actor_nickname,
          NULL AS previous_state,
          a.action AS next_state,
          a.reason,
          CAST(strftime('%s', a.recorded_at) AS INTEGER) * 1000 AS recorded_at
        FROM community_media_audit a
      `);
    }
    if (present.has('community_achievements_audit')) {
      queries.push(`
        SELECT
          a.audit_id,
          'achievements' AS source,
          a.achievement_id AS target,
          a.action,
          ${actorLookup} AS actor_nickname,
          CASE WHEN a.previous_revision IS NULL THEN NULL ELSE ('r' || a.previous_revision) END AS previous_state,
          ('r' || a.next_revision) AS next_state,
          a.reason,
          a.recorded_at
        FROM community_achievements_audit a
      `);
    }

    if (queries.length === 0) return Object.freeze([]);
    const combinedSql = `${queries.join('\nUNION ALL\n')}\nORDER BY recorded_at DESC LIMIT ?`;
    const rows = rowsOf(await this.db.prepare(combinedSql).bind(safeLimit).all<RawAuditRow>());

    return Object.freeze(rows.map(row => Object.freeze({
      id: row.audit_id,
      source: row.source,
      target: row.target,
      action: row.action,
      actorNickname: row.actor_nickname ?? 'MAD Admin',
      previousState: row.previous_state,
      nextState: row.next_state,
      reason: row.reason,
      recordedAt: new Date(Number(row.recorded_at) || 0).toISOString(),
    })));
  }

  async readOperationalReadiness(now: number): Promise<import('../../../packages/contracts/src/community-admin-http.ts').CommunityAdminReadinessResponseDto> {
    const expectedTables = [
      'steam_sign_in_states', 'access_sessions',
      'community_external_account_links', 'community_roster_members',
      'match_read_state', 'match_read_cursors', 'match_canonical_records',
      'match_participations', 'match_opaque_references', 'community_lobby_play_intents', 'community_nickname_periods',
      'community_charter_revisions', 'community_media_items', 'community_media_audit',
      'community_assembly_threads', 'community_assembly_replies',
      'community_chronicle_entries', 'community_chronicle_audit',
      'community_technical_grants', 'community_automation_controls', 'community_admin_audit',
      'community_lobby_invitations',
      'community_achievements', 'community_achievements_audit',
      'community_recovery_gate', 'community_processing_restrictions', 'community_recovery_obligations',
    ];
    const tableRows = rowsOf(await this.db.prepare(`
      SELECT name FROM sqlite_master WHERE type = 'table'
    `).all<{ name: string }>());
    const present = new Set(tableRows.map(r => r.name));
    const missingTables = expectedTables.filter(t => !present.has(t));

    const safeCount = async (table: string, whereClause = ''): Promise<number> => {
      if (!present.has(table)) return 0;
      const row = await this.db.prepare(`SELECT COUNT(*) AS count FROM "${table}" ${whereClause}`).first<{ count: number }>();
      return Number(row?.count ?? 0);
    };

    const [
      activeRosterMembers,
      canonicalMatches,
      charterRevisions,
      mediaItems,
      assemblyThreads,
      chronicleEntries,
      achievements,
      activeSiteAdministrators,
      adminAuditCount,
      chronicleAuditCount,
      mediaAuditCount,
      achievementsAuditCount,
    ] = await Promise.all([
      safeCount('community_roster_members', `WHERE identity_status = 'confirmed' AND membership_status = 'active'`),
      safeCount('match_canonical_records'),
      safeCount('community_charter_revisions'),
      safeCount('community_media_items'),
      safeCount('community_assembly_threads'),
      safeCount('community_chronicle_entries'),
      safeCount('community_achievements'),
      safeCount('community_technical_grants', `WHERE grant_key = 'site_administrator' AND status = 'active'`),
      safeCount('community_admin_audit'),
      safeCount('community_chronicle_audit'),
      safeCount('community_media_audit'),
      safeCount('community_achievements_audit'),
    ]);

    const mandatoryKeys = AUTOMATION_CONTROL_CATALOG.filter(c => c.mandatory).map(c => c.key);
    let mandatoryControlsIntact = present.has('community_automation_controls')
      && present.has('community_admin_audit')
      && mandatoryKeys.length > 0;
    if (mandatoryControlsIntact) {
      const storedMandatory = rowsOf(await this.db.prepare(`
        SELECT control_key, enabled, mode
        FROM community_automation_controls
        WHERE control_key IN (${mandatoryKeys.map(() => '?').join(', ')})
      `).bind(...mandatoryKeys).all<{ control_key: string; enabled: number; mode: string }>());
      const byKey = new Map(storedMandatory.map(row => [row.control_key, row]));
      // Every mandatory MAC-06 guard MUST be explicitly present and enforced; absence is a violation.
      for (const mandatoryKey of mandatoryKeys) {
        const row = byKey.get(mandatoryKey);
        if (!row || row.enabled !== 1 || row.mode !== 'enforced') {
          mandatoryControlsIntact = false;
          break;
        }
      }
    }

    let recoveryGateOpen = false;
    let recoveryEvidence: import('../../../packages/contracts/src/community-admin-http.ts').CommunityAdminReadinessResponseDto['recoveryEvidence'] = Object.freeze({ status: 'unknown', backupCreatedAt: null });
    if (present.has('community_recovery_gate')) {
      const gate = await this.db.prepare(
        `SELECT state, restored_from_sha256, backup_created_at, reconciled_by_ref, reconciled_at,
                reconciled_ledger_sha256, authority_key_fingerprint
           FROM community_recovery_gate WHERE gate_id = 'primary'`,
      ).first<{
        state: string; restored_from_sha256: string | null; backup_created_at: number | null;
        reconciled_by_ref: string | null; reconciled_at: number | null;
        reconciled_ledger_sha256: string | null; authority_key_fingerprint: string | null;
      }>();
      recoveryGateOpen = gate?.state === 'open';
      if (gate?.state === 'open' && typeof gate.restored_from_sha256 === 'string'
        && /^[a-f0-9]{64}$/.test(gate.restored_from_sha256)
        && Number.isSafeInteger(gate.backup_created_at) && Number(gate.backup_created_at) >= 0
        && typeof gate.reconciled_by_ref === 'string' && gate.reconciled_by_ref.length > 0
        && Number.isSafeInteger(gate.reconciled_at) && Number(gate.reconciled_at) >= 0
        && typeof gate.reconciled_ledger_sha256 === 'string' && /^[a-f0-9]{64}$/.test(gate.reconciled_ledger_sha256)
        && typeof gate.authority_key_fingerprint === 'string' && /^[a-f0-9]{64}$/.test(gate.authority_key_fingerprint)) {
        const backupCreatedAt = new Date(Number(gate.backup_created_at));
        if (Number.isFinite(backupCreatedAt.getTime())) {
          recoveryEvidence = Object.freeze({ status: 'verified', backupCreatedAt: backupCreatedAt.toISOString() });
        }
      }
    }

    const mandatoryGuardsEnforced = mandatoryControlsIntact && recoveryGateOpen;
    const schemaComplete = missingTables.length === 0;
    return Object.freeze({
      status: schemaComplete && mandatoryGuardsEnforced ? 'ready' : 'degraded',
      schemaComplete,
      presentTablesCount: expectedTables.length - missingTables.length,
      expectedTablesCount: expectedTables.length,
      missingTables: Object.freeze(missingTables),
      mandatoryGuardsEnforced,
      recoveryEvidence,
      domainCounts: Object.freeze({
        activeRosterMembers,
        canonicalMatches,
        charterRevisions,
        mediaItems,
        assemblyThreads,
        chronicleEntries,
        achievements,
        activeSiteAdministrators,
        auditEntries: adminAuditCount + chronicleAuditCount + mediaAuditCount + achievementsAuditCount,
      }),
      policyTargets: Object.freeze({
        rtoTargetHours: 4,
        rpoTargetHours: 24,
        backupRetentionDays: 30,
        auditRetentionDays: 365,
        sessionMaxDays: 90,
      }),
      checkedAt: new Date(now).toISOString(),
    });
  }
}

export function createCommunityAdminD1Store(db: D1Database): CommunityAdminD1Store {
  return new CommunityAdminD1Store(db);
}
