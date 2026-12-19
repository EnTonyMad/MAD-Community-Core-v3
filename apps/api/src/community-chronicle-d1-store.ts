import type { ChronicleDatePrecisionDto, ChronicleEntryDto, ChronicleEntryStatusDto } from '../../../packages/contracts/src/community-chronicle-http.ts';
import type {
  ChronicleUpdateStoreResult,
  CommunityChronicleStorePort,
  NormalizedChronicleCreate,
  NormalizedChronicleUpdate,
} from '../../../modules/community/src/community-chronicle.ts';

type D1Rows<T> = { success?: unknown; results?: T[] };
type D1Write = { success?: unknown; meta?: { changes?: unknown } };

type ChronicleRow = {
  entry_id: string;
  event_date: string;
  date_precision: ChronicleDatePrecisionDto;
  title_ru: string;
  title_uk: string;
  title_en: string;
  summary_ru: string;
  summary_uk: string;
  summary_en: string;
  source_note: string | null;
  status: ChronicleEntryStatusDto;
  revision: number;
  updated_at: number;
};

function rowsOf<T>(result: D1Rows<T>): readonly T[] {
  if (result.success !== true || !Array.isArray(result.results)) {
    throw new Error('Chronicle D1 read was not confirmed');
  }
  return result.results;
}

function changesOf(result: D1Write): number {
  const changes = result.meta?.changes;
  if (result.success !== true || !Number.isSafeInteger(changes) || (changes as number) < 0) {
    throw new Error('Chronicle D1 write was not confirmed');
  }
  return changes as number;
}

function projectRow(row: ChronicleRow): ChronicleEntryDto {
  return Object.freeze({
    id: row.entry_id,
    eventDate: row.event_date,
    datePrecision: row.date_precision,
    title: Object.freeze({ ru: row.title_ru, uk: row.title_uk, en: row.title_en }),
    summary: Object.freeze({ ru: row.summary_ru, uk: row.summary_uk, en: row.summary_en }),
    sourceNote: row.source_note,
    status: row.status,
    revision: row.revision,
    updatedAt: new Date(row.updated_at).toISOString(),
  });
}

function makeId(prefix: string): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}-${hex}`;
}

const INTERNAL_ROLES_SQL = `'MAD DAD', 'President', 'Vice-President', 'Main Warden', 'Warden', 'Game Warden', 'Ancient', 'Legend', 'Member', 'MAD Junior'`;
const CHRONICLE_EDITOR_ROLES_SQL = `'MAD DAD', 'President'`;
const RECOVERY_GATE_OPEN_SQL = `EXISTS (SELECT 1 FROM community_recovery_gate WHERE gate_id = 'primary' AND state = 'open')`;
const ACTIVE_CHRONICLE_EDITOR_SQL = `EXISTS (
  SELECT 1 FROM community_roster_members m_auth
  WHERE m_auth.person_ref = ?
    AND m_auth.identity_status = 'confirmed'
    AND m_auth.membership_status = 'active'
    AND m_auth.role_status = 'confirmed'
    AND (
      m_auth.role_value IN (${CHRONICLE_EDITOR_ROLES_SQL})
      OR (
        m_auth.role_value IN (${INTERNAL_ROLES_SQL})
        AND EXISTS (
          SELECT 1 FROM community_technical_grants g_auth
          WHERE g_auth.person_ref = m_auth.person_ref
            AND g_auth.grant_key = 'site_administrator'
            AND g_auth.status = 'active'
        )
      )
    )
)`;

export class CommunityChronicleD1Store implements CommunityChronicleStorePort {
  private readonly db: D1Database;

  constructor(db: D1Database) {
    if (!db || typeof db.prepare !== 'function' || typeof db.batch !== 'function') {
      throw new TypeError('Community Chronicle store requires the shared D1 binding');
    }
    this.db = db;
  }

  private async isAuthorizedEditorAndOpenGate(actorRef: string): Promise<boolean> {
    const row = await this.db.prepare(`
      SELECT 1 AS ok
      WHERE ${RECOVERY_GATE_OPEN_SQL}
        AND ${ACTIVE_CHRONICLE_EDITOR_SQL}
    `).bind(actorRef).first<{ ok: number }>();
    return row?.ok === 1;
  }

  async listEntries(includeArchived: boolean): Promise<readonly ChronicleEntryDto[]> {
    const sql = includeArchived
      ? `SELECT entry_id, event_date, date_precision, title_ru, title_uk, title_en,
                summary_ru, summary_uk, summary_en, source_note, status, revision, updated_at
         FROM community_chronicle_entries
         ORDER BY event_date DESC, created_at DESC`
      : `SELECT entry_id, event_date, date_precision, title_ru, title_uk, title_en,
                summary_ru, summary_uk, summary_en, source_note, status, revision, updated_at
         FROM community_chronicle_entries
         WHERE status = 'published'
         ORDER BY event_date DESC, created_at DESC`;
    const result = await this.db.prepare(sql).all<ChronicleRow>();
    return Object.freeze(rowsOf(result).map(projectRow));
  }

  async createEntry(
    actorRef: string,
    idempotencyKey: string,
    input: NormalizedChronicleCreate,
    now: number,
    canCommit: () => Promise<boolean>,
  ): Promise<ChronicleEntryDto | null> {
    if (await canCommit() !== true) return null;

    const existing = rowsOf(await this.db.prepare(`
      SELECT entry_id, event_date, date_precision, title_ru, title_uk, title_en,
             summary_ru, summary_uk, summary_en, source_note, status, revision, updated_at
      FROM community_chronicle_entries
      WHERE created_by_ref = ? AND idempotency_key = ?
    `).bind(actorRef, idempotencyKey).all<ChronicleRow>());
    if (existing.length > 0) {
      if (!(await this.isAuthorizedEditorAndOpenGate(actorRef))) return null;
      return projectRow(existing[0]!);
    }

    const entryId = makeId('chronicle');
    const auditId = makeId('chaudit');

    const batchResult = await this.db.batch([
      this.db.prepare(`
        INSERT OR IGNORE INTO community_chronicle_entries (
          entry_id, event_date, date_precision,
          title_ru, title_uk, title_en,
          summary_ru, summary_uk, summary_en,
          source_note, status, revision, idempotency_key,
          created_by_ref, created_at, updated_by_ref, updated_at
        )
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'published', 1, ?, ?, ?, ?, ?
        WHERE ${RECOVERY_GATE_OPEN_SQL}
          AND ${ACTIVE_CHRONICLE_EDITOR_SQL}
      `).bind(
        entryId,
        input.eventDate,
        input.datePrecision,
        input.title.ru,
        input.title.uk,
        input.title.en,
        input.summary.ru,
        input.summary.uk,
        input.summary.en,
        input.sourceNote,
        idempotencyKey,
        actorRef,
        now,
        actorRef,
        now,
        actorRef,
      ),
      this.db.prepare(`
        SELECT entry_id, event_date, date_precision, title_ru, title_uk, title_en,
               summary_ru, summary_uk, summary_en, source_note, status, revision, updated_at
        FROM community_chronicle_entries
        WHERE created_by_ref = ? AND idempotency_key = ?
      `).bind(actorRef, idempotencyKey),
    ]);

    if (!Array.isArray(batchResult) || batchResult.length !== 2) {
      throw new Error('Chronicle D1 create outcome was not confirmed');
    }
    const inserted = changesOf(batchResult[0] as D1Write);
    const rows = rowsOf(batchResult[1] as D1Rows<ChronicleRow>);
    if (inserted === 0) {
      if (rows.length === 1) return projectRow(rows[0]!);
      return null;
    }
    if (rows.length !== 1) throw new Error('Chronicle entry was not durable after create');

    await this.db.prepare(`
      INSERT INTO community_chronicle_audit (
        audit_id, entry_id, action, actor_ref, previous_revision, next_revision, reason, recorded_at
      ) VALUES (?, ?, 'create', ?, NULL, 1, NULL, ?)
    `).bind(auditId, rows[0]!.entry_id, actorRef, now).run();

    return projectRow(rows[0]!);
  }

  async updateEntry(
    entryId: string,
    actorRef: string,
    input: NormalizedChronicleUpdate,
    now: number,
    canCommit: () => Promise<boolean>,
  ): Promise<ChronicleUpdateStoreResult> {
    if (await canCommit() !== true) return { outcome: 'aborted' };

    const existingRows = rowsOf(await this.db.prepare(`
      SELECT entry_id, event_date, date_precision, title_ru, title_uk, title_en,
             summary_ru, summary_uk, summary_en, source_note, status, revision, updated_at
      FROM community_chronicle_entries
      WHERE entry_id = ?
    `).bind(entryId).all<ChronicleRow>());
    if (existingRows.length === 0) return { outcome: 'not_found' };
    const current = existingRows[0]!;
    if (current.revision !== input.expectedRevision) return { outcome: 'conflict' };

    const nextDate = input.eventDate ?? current.event_date;
    const nextPrecision = input.datePrecision ?? current.date_precision;
    const nextTitle = input.title ?? { ru: current.title_ru, uk: current.title_uk, en: current.title_en };
    const nextSummary = input.summary ?? { ru: current.summary_ru, uk: current.summary_uk, en: current.summary_en };
    const nextSourceNote = input.sourceNote !== undefined ? input.sourceNote : current.source_note;
    const nextStatus = input.status ?? current.status;
    const nextRevision = current.revision + 1;
    const action = nextStatus !== current.status
      ? (nextStatus === 'archived' ? 'archive' : 'restore')
      : 'update';
    const auditId = makeId('chaudit');

    const batchResult = await this.db.batch([
      this.db.prepare(`
        UPDATE community_chronicle_entries
        SET event_date = ?, date_precision = ?,
            title_ru = ?, title_uk = ?, title_en = ?,
            summary_ru = ?, summary_uk = ?, summary_en = ?,
            source_note = ?, status = ?, revision = ?,
            updated_by_ref = ?, updated_at = ?
        WHERE entry_id = ? AND revision = ?
          AND ${RECOVERY_GATE_OPEN_SQL}
          AND ${ACTIVE_CHRONICLE_EDITOR_SQL}
      `).bind(
        nextDate,
        nextPrecision,
        nextTitle.ru,
        nextTitle.uk,
        nextTitle.en,
        nextSummary.ru,
        nextSummary.uk,
        nextSummary.en,
        nextSourceNote,
        nextStatus,
        nextRevision,
        actorRef,
        now,
        entryId,
        input.expectedRevision,
        actorRef,
      ),
      this.db.prepare(`
        SELECT entry_id, event_date, date_precision, title_ru, title_uk, title_en,
               summary_ru, summary_uk, summary_en, source_note, status, revision, updated_at
        FROM community_chronicle_entries
        WHERE entry_id = ?
      `).bind(entryId),
    ]);

    if (!Array.isArray(batchResult) || batchResult.length !== 2) {
      throw new Error('Chronicle D1 update outcome was not confirmed');
    }
    const updated = changesOf(batchResult[0] as D1Write);
    if (updated === 0) {
      if (!(await this.isAuthorizedEditorAndOpenGate(actorRef))) return { outcome: 'aborted' };
      return { outcome: 'conflict' };
    }

    await this.db.prepare(`
      INSERT INTO community_chronicle_audit (
        audit_id, entry_id, action, actor_ref, previous_revision, next_revision, reason, recorded_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(auditId, entryId, action, actorRef, current.revision, nextRevision, input.reason, now).run();

    const rows = rowsOf(batchResult[1] as D1Rows<ChronicleRow>);
    if (rows.length !== 1) throw new Error('Chronicle entry was not durable after update');
    return { outcome: 'updated', item: projectRow(rows[0]!) };
  }
}

export function createCommunityChronicleD1Store(db: D1Database): CommunityChronicleD1Store {
  return new CommunityChronicleD1Store(db);
}
