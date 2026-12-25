import type {
  AchievementCategoryDto,
  AchievementDatePrecisionDto,
  AchievementHolderOptionDto,
  AchievementStatusDto,
  CommunityAchievementDto,
} from '../../../packages/contracts/src/community-achievements-http.ts';
import type {
  AchievementCreateStoreResult,
  AchievementUpdateStoreResult,
  CommunityAchievementsStorePort,
  NormalizedAchievementCreate,
  NormalizedAchievementUpdate,
} from '../../../modules/community/src/community-achievements.ts';

type D1Rows<T> = { success?: unknown; results?: T[] };
type D1Write = { success?: unknown; meta?: { changes?: unknown } };

type AchievementRow = {
  achievement_id: string;
  category: AchievementCategoryDto;
  title_ru: string;
  title_uk: string;
  title_en: string;
  description_ru: string;
  description_uk: string;
  description_en: string;
  holder_nickname: string | null;
  holder_person_ref: string | null;
  metric_value: string | null;
  evidence_note: string;
  achieved_date: string | null;
  date_precision: AchievementDatePrecisionDto;
  status: AchievementStatusDto;
  revision: number;
  updated_at: number;
};

type MemberRow = {
  person_ref: string;
  nickname: string;
  organizational_role: string;
};

const INTERNAL_ROLES_SQL = `'MAD DAD', 'President', 'Vice-President', 'Main Warden', 'Warden', 'Game Warden', 'Ancient', 'Legend', 'Member', 'MAD Junior'`;
const ACHIEVEMENTS_MANAGER_ROLES_SQL = `'MAD DAD', 'President'`;
const RECOVERY_GATE_OPEN_SQL = `EXISTS (SELECT 1 FROM community_recovery_gate WHERE gate_id = 'primary' AND state = 'open')`;
const ACTIVE_ACHIEVEMENTS_MANAGER_SQL = `EXISTS (
  SELECT 1 FROM community_roster_members m_auth
  WHERE m_auth.person_ref = ?
    AND m_auth.identity_status = 'confirmed'
    AND m_auth.membership_status = 'active'
    AND m_auth.role_status = 'confirmed'
    AND m_auth.role_value IN (${ACHIEVEMENTS_MANAGER_ROLES_SQL})
)`;
const ACTIVE_INTERNAL_MEMBER_SQL = `EXISTS (
  SELECT 1 FROM community_roster_members m_holder
  WHERE m_holder.person_ref = ?
    AND m_holder.identity_status = 'confirmed'
    AND m_holder.membership_status = 'active'
    AND m_holder.role_status = 'confirmed'
    AND m_holder.role_value IN (${INTERNAL_ROLES_SQL})
)`;

function rowsOf<T>(result: D1Rows<T>): readonly T[] {
  if (result.success !== true || !Array.isArray(result.results)) {
    throw new Error('Achievements D1 read was not confirmed');
  }
  return result.results;
}

function changesOf(result: D1Write): number {
  const changes = result.meta?.changes;
  if (result.success !== true || !Number.isSafeInteger(changes) || (changes as number) < 0) {
    throw new Error('Achievements D1 write was not confirmed');
  }
  return changes as number;
}

function makeId(prefix: string): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return `${prefix}-${Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')}`;
}

export async function opaqueAchievementHolderRef(personRef: string): Promise<string> {
  const bytes = new TextEncoder().encode(`mad-achievement-holder-ref-v1:${personRef}`);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const hex = Array.from(digest.slice(0, 16), b => b.toString(16).padStart(2, '0')).join('');
  return `ach-member-${hex}`;
}

const ACHIEVEMENT_SELECT = `
  SELECT
    a.achievement_id,
    a.category,
    a.title_ru, a.title_uk, a.title_en,
    a.description_ru, a.description_uk, a.description_en,
    CASE
      WHEN a.holder_person_ref IS NULL THEN NULL
      ELSE (
        SELECT n.nickname FROM community_nickname_periods n
        WHERE n.person_ref = a.holder_person_ref AND n.status = 'confirmed' AND n.end_status = 'open'
        LIMIT 1
      )
    END AS holder_nickname,
    a.holder_person_ref,
    a.metric_value,
    a.evidence_note,
    a.achieved_date,
    a.date_precision,
    a.status,
    a.revision,
    a.updated_at
  FROM community_achievements a
`;

function projectRow(row: AchievementRow): CommunityAchievementDto {
  return Object.freeze({
    id: row.achievement_id,
    category: row.category,
    title: Object.freeze({ ru: row.title_ru, uk: row.title_uk, en: row.title_en }),
    description: Object.freeze({ ru: row.description_ru, uk: row.description_uk, en: row.description_en }),
    holderNickname: row.holder_nickname,
    metricValue: row.metric_value,
    evidenceNote: row.evidence_note,
    achievedDate: row.achieved_date,
    datePrecision: row.date_precision,
    status: row.status,
    revision: row.revision,
    updatedAt: new Date(row.updated_at).toISOString(),
  });
}

async function matchesCreate(row: AchievementRow, input: NormalizedAchievementCreate): Promise<boolean> {
  return row.category === input.category
    && row.title_ru === input.title.ru && row.title_uk === input.title.uk && row.title_en === input.title.en
    && row.description_ru === input.description.ru && row.description_uk === input.description.uk && row.description_en === input.description.en
    && (row.holder_person_ref === null
      ? input.holderMemberRef === null
      : input.holderMemberRef !== null && await opaqueAchievementHolderRef(row.holder_person_ref) === input.holderMemberRef)
    && row.metric_value === input.metricValue && row.evidence_note === input.evidenceNote
    && row.achieved_date === input.achievedDate && row.date_precision === input.datePrecision;
}

export class CommunityAchievementsD1Store implements CommunityAchievementsStorePort {
  private readonly db: D1Database;

  constructor(db: D1Database) {
    if (!db || typeof db.prepare !== 'function' || typeof db.batch !== 'function') {
      throw new TypeError('Community Achievements store requires the shared D1 binding');
    }
    this.db = db;
  }

  private async isAuthorizedManagerAndOpenGate(actorRef: string): Promise<boolean> {
    const row = await this.db.prepare(`
      SELECT 1 AS ok
      WHERE ${RECOVERY_GATE_OPEN_SQL}
        AND ${ACTIVE_ACHIEVEMENTS_MANAGER_SQL}
    `).bind(actorRef).first<{ ok: number }>();
    return row?.ok === 1;
  }

  async listAchievements(includeArchived: boolean): Promise<readonly CommunityAchievementDto[]> {
    const sql = includeArchived
      ? `${ACHIEVEMENT_SELECT} ORDER BY COALESCE(a.achieved_date, '0000') DESC, a.recorded_at DESC`
      : `${ACHIEVEMENT_SELECT} WHERE a.status = 'verified' ORDER BY COALESCE(a.achieved_date, '0000') DESC, a.recorded_at DESC`;
    const rows = rowsOf(await this.db.prepare(sql).all<AchievementRow>());
    return Object.freeze(rows.map(projectRow));
  }

  async listHolderOptions(): Promise<readonly AchievementHolderOptionDto[]> {
    const rows = rowsOf(await this.db.prepare(`
      SELECT
        m.person_ref,
        COALESCE(
          (SELECT n.nickname FROM community_nickname_periods n WHERE n.person_ref = m.person_ref AND n.status = 'confirmed' AND n.end_status = 'open' LIMIT 1),
          '—'
        ) AS nickname,
        m.role_value AS organizational_role
      FROM community_roster_members m
      WHERE m.identity_status = 'confirmed'
        AND m.membership_status = 'active'
        AND m.role_status = 'confirmed'
        AND m.role_value IN (${INTERNAL_ROLES_SQL})
      ORDER BY LOWER(nickname) ASC, m.person_ref ASC
    `).all<MemberRow>());
    const options = await Promise.all(rows.map(async r => Object.freeze({
      memberRef: await opaqueAchievementHolderRef(r.person_ref),
      nickname: r.nickname,
      role: r.organizational_role,
    })));
    return Object.freeze(options);
  }

  async createAchievement(
    actorRef: string,
    idempotencyKey: string,
    input: NormalizedAchievementCreate,
    now: number,
    canCommit: () => Promise<boolean>,
  ): Promise<AchievementCreateStoreResult> {
    if (await canCommit() !== true) return { outcome: 'aborted' };

    const existing = rowsOf(await this.db.prepare(`
      ${ACHIEVEMENT_SELECT}
      WHERE a.recorded_by_ref = ? AND a.idempotency_key = ?
    `).bind(actorRef, idempotencyKey).all<AchievementRow>());
    if (existing.length > 0) {
      if (!(await this.isAuthorizedManagerAndOpenGate(actorRef))) return { outcome: 'aborted' };
      return await matchesCreate(existing[0]!, input)
        ? { outcome: 'created', item: projectRow(existing[0]!) }
        : { outcome: 'conflict' };
    }

    let holderPersonRef: string | null = null;
    if (input.holderMemberRef) {
      const members = rowsOf(await this.db.prepare(`
        SELECT person_ref FROM community_roster_members
        WHERE identity_status = 'confirmed' AND membership_status = 'active' AND role_status = 'confirmed'
          AND role_value IN (${INTERNAL_ROLES_SQL})
      `).all<{ person_ref: string }>());
      for (const m of members) {
        if (await opaqueAchievementHolderRef(m.person_ref) === input.holderMemberRef) {
          holderPersonRef = m.person_ref;
          break;
        }
      }
      if (!holderPersonRef) return { outcome: 'holder_not_found' };
    }

    const achievementId = makeId('ach');
    const holderClause = holderPersonRef !== null ? ` AND ${ACTIVE_INTERNAL_MEMBER_SQL}` : '';
    const insertBindings: unknown[] = [
      achievementId,
      input.category,
      input.title.ru,
      input.title.uk,
      input.title.en,
      input.description.ru,
      input.description.uk,
      input.description.en,
      holderPersonRef,
      input.metricValue,
      input.evidenceNote,
      input.achievedDate,
      input.datePrecision,
      idempotencyKey,
      actorRef,
      now,
      actorRef,
      now,
      actorRef,
    ];
    if (holderPersonRef !== null) {
      insertBindings.push(holderPersonRef);
    }

    const batchRes = await this.db.batch([
      this.db.prepare(`
        INSERT OR IGNORE INTO community_achievements (
          achievement_id, category,
          title_ru, title_uk, title_en,
          description_ru, description_uk, description_en,
          holder_person_ref, metric_value, evidence_note,
          achieved_date, date_precision, status, revision, idempotency_key,
          recorded_by_ref, recorded_at, updated_by_ref, updated_at
        )
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'verified', 1, ?, ?, ?, ?, ?
        WHERE ${RECOVERY_GATE_OPEN_SQL}
          AND ${ACTIVE_ACHIEVEMENTS_MANAGER_SQL}${holderClause}
      `).bind(...insertBindings),
      this.db.prepare(`
        ${ACHIEVEMENT_SELECT}
        WHERE a.recorded_by_ref = ? AND a.idempotency_key = ?
      `).bind(actorRef, idempotencyKey),
    ]);
    const inserted = changesOf(batchRes[0] as D1Write);
    const rows = rowsOf(batchRes[1] as D1Rows<AchievementRow>);
    if (inserted === 0) {
      if (rows.length === 1) {
        if (!(await this.isAuthorizedManagerAndOpenGate(actorRef))) return { outcome: 'aborted' };
        return await matchesCreate(rows[0]!, input)
          ? { outcome: 'created', item: projectRow(rows[0]!) }
          : { outcome: 'conflict' };
      }
      return { outcome: 'aborted' };
    }
    if (rows.length !== 1) throw new Error('Achievement not durable after create');

    await this.db.prepare(`
      INSERT INTO community_achievements_audit (
        audit_id, achievement_id, action, actor_ref, previous_revision, next_revision, reason, recorded_at
      ) VALUES (?, ?, 'create', ?, NULL, 1, ?, ?)
    `).bind(makeId('achaudit'), rows[0]!.achievement_id, actorRef, input.evidenceNote, now).run();

    return { outcome: 'created', item: projectRow(rows[0]!) };
  }

  async updateAchievement(
    achievementId: string,
    actorRef: string,
    input: NormalizedAchievementUpdate,
    now: number,
    canCommit: () => Promise<boolean>,
  ): Promise<AchievementUpdateStoreResult> {
    if (await canCommit() !== true) return { outcome: 'aborted' };

    const existingRows = rowsOf(await this.db.prepare(`
      ${ACHIEVEMENT_SELECT}
      WHERE a.achievement_id = ?
    `).bind(achievementId).all<AchievementRow>());
    if (existingRows.length === 0) return { outcome: 'not_found' };
    const current = existingRows[0]!;
    if (current.revision !== input.expectedRevision) return { outcome: 'conflict' };

    const nextStatus = input.status ?? current.status;
    const nextMetric = input.metricValue !== undefined ? input.metricValue : current.metric_value;
    const nextEvidence = input.evidenceNote ?? current.evidence_note;
    const nextRevision = current.revision + 1;
    const action = nextStatus !== current.status
      ? (nextStatus === 'archived' ? 'archive' : 'restore')
      : 'update';

    const batchRes = await this.db.batch([
      this.db.prepare(`
        UPDATE community_achievements
        SET status = ?, metric_value = ?, evidence_note = ?, revision = ?, updated_by_ref = ?, updated_at = ?
        WHERE achievement_id = ? AND revision = ?
          AND ${RECOVERY_GATE_OPEN_SQL}
          AND ${ACTIVE_ACHIEVEMENTS_MANAGER_SQL}
      `).bind(nextStatus, nextMetric, nextEvidence, nextRevision, actorRef, now, achievementId, input.expectedRevision, actorRef),
      this.db.prepare(`
        ${ACHIEVEMENT_SELECT}
        WHERE a.achievement_id = ?
      `).bind(achievementId),
    ]);
    if (changesOf(batchRes[0] as D1Write) === 0) {
      if (!(await this.isAuthorizedManagerAndOpenGate(actorRef))) return { outcome: 'aborted' };
      return { outcome: 'conflict' };
    }

    await this.db.prepare(`
      INSERT INTO community_achievements_audit (
        audit_id, achievement_id, action, actor_ref, previous_revision, next_revision, reason, recorded_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(makeId('achaudit'), achievementId, action, actorRef, current.revision, nextRevision, input.reason, now).run();

    const rows = rowsOf(batchRes[1] as D1Rows<AchievementRow>);
    if (rows.length !== 1) throw new Error('Achievement not durable after update');
    return { outcome: 'updated', item: projectRow(rows[0]!) };
  }
}

export function createCommunityAchievementsD1Store(db: D1Database): CommunityAchievementsD1Store {
  return new CommunityAchievementsD1Store(db);
}
