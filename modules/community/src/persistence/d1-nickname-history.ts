import type { NicknameHistoryPort } from '../nickname-confirmation.ts';
import type { NicknamePeriod } from '../nickname-history.ts';

type NicknameRow = {
  nickname_period_id: string; person_ref: string; nickname: string; status: string; source_kind: string;
  start_status: string; effective_from: string | null; effective_from_evidence_ref: string | null;
  end_status: string; effective_until: string | null; end_evidence_ref: string | null;
  evidence_ref: string | null; identity_link_evidence_ref: string | null; confirmed_by: string | null; confirmed_at: string | null;
};
type D1NicknameDatabase = Pick<D1Database, 'prepare'> & Partial<Pick<D1Database, 'batch'>>;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNicknameRow(value: unknown): value is NicknameRow {
  if (!isObject(value)) return false;
  return typeof value.nickname_period_id === 'string' && value.nickname_period_id.length > 0
    && typeof value.person_ref === 'string' && value.person_ref.length > 0
    && typeof value.nickname === 'string' && value.nickname.trim().length > 0 && value.nickname.length <= 80
    && (value.status === 'confirmed' || value.status === 'disputed')
    && (value.source_kind === 'roster-entry' || value.source_kind === 'human-confirmed-change' || value.source_kind === 'external-observation')
    && (value.start_status === 'confirmed' || value.start_status === 'unknown')
    && (value.effective_from === null || typeof value.effective_from === 'string')
    && (value.effective_from_evidence_ref === null || typeof value.effective_from_evidence_ref === 'string')
    && (value.end_status === 'open' || value.end_status === 'closed' || value.end_status === 'unknown')
    && (value.effective_until === null || typeof value.effective_until === 'string')
    && (value.end_evidence_ref === null || typeof value.end_evidence_ref === 'string')
    && (value.evidence_ref === null || typeof value.evidence_ref === 'string')
    && (value.identity_link_evidence_ref === null || typeof value.identity_link_evidence_ref === 'string')
    && (value.confirmed_by === null || typeof value.confirmed_by === 'string')
    && (value.confirmed_at === null || typeof value.confirmed_at === 'string')
    && (value.start_status !== 'confirmed' || (typeof value.effective_from === 'string' && typeof value.effective_from_evidence_ref === 'string'))
    && (value.end_status !== 'closed' || typeof value.effective_until === 'string')
    && (value.status !== 'confirmed' || (typeof value.evidence_ref === 'string' && typeof value.identity_link_evidence_ref === 'string'
      && typeof value.confirmed_by === 'string' && typeof value.confirmed_at === 'string'));
}

function fromRow(row: NicknameRow): NicknamePeriod {
  return Object.freeze({
    periodId: row.nickname_period_id,
    personRef: row.person_ref,
    nickname: row.nickname,
    status: row.status as NicknamePeriod['status'],
    sourceKind: row.source_kind as NicknamePeriod['sourceKind'],
    effectiveFrom: row.start_status === 'confirmed' ? row.effective_from : null,
    effectiveFromEvidenceRef: row.effective_from_evidence_ref,
    endStatus: row.end_status as NicknamePeriod['endStatus'],
    effectiveUntil: row.effective_until,
    evidenceRef: row.evidence_ref,
    identityLinkEvidenceRef: row.identity_link_evidence_ref,
    confirmedBy: row.confirmed_by,
    confirmedAt: row.confirmed_at,
  });
}

/** Community-owned D1 nickname history, isolated behind the confirmation and roster read ports. */
export class D1NicknameHistoryStore implements NicknameHistoryPort {
  private readonly db: D1NicknameDatabase;

  constructor(db: D1Database) {
    if (!isObject(db) || typeof db.prepare !== 'function') {
      throw new TypeError('Community nickname history requires a D1 binding');
    }
    this.db = db as D1NicknameDatabase;
  }

  async readPersonPeriods(personRef: string): Promise<readonly NicknamePeriod[]> {
    if (!personRef) throw new TypeError('Nickname history requires a person reference');
    const result = await this.db.prepare(`
      SELECT nickname_period_id, person_ref, nickname, status, source_kind, start_status,
             effective_from, effective_from_evidence_ref, end_status, effective_until,
             end_evidence_ref, evidence_ref, identity_link_evidence_ref, confirmed_by, confirmed_at
        FROM community_nickname_periods
       WHERE person_ref = ?
       ORDER BY effective_from COLLATE BINARY ASC, nickname_period_id COLLATE BINARY ASC
    `).bind(personRef).all<unknown>();
    if (!Array.isArray(result.results) || !result.results.every(isNicknameRow)) {
      throw new Error('Canonical nickname history is unavailable or malformed');
    }
    return Object.freeze(result.results.map(fromRow));
  }

  async readPeoplePeriods(personRefs: readonly string[]): Promise<ReadonlyMap<string, readonly NicknamePeriod[]>> {
    if (!Array.isArray(personRefs) || personRefs.some(personRef => typeof personRef !== 'string' || personRef.length === 0)) {
      throw new TypeError('Nickname history requires valid person references');
    }
    const uniquePersonRefs = [...new Set(personRefs)];
    const periodsByPerson = new Map<string, NicknamePeriod[]>(
      uniquePersonRefs.map(personRef => [personRef, []]),
    );

    // D1 permits up to 100 bound parameters per query. Keep each read bounded
    // and scope it to only the person references in this roster snapshot.
    for (let offset = 0; offset < uniquePersonRefs.length; offset += 100) {
      const chunk = uniquePersonRefs.slice(offset, offset + 100);
      const requested = new Set(chunk);
      const placeholders = chunk.map(() => '?').join(', ');
      const result = await this.db.prepare(`
        SELECT nickname_period_id, person_ref, nickname, status, source_kind, start_status,
               effective_from, effective_from_evidence_ref, end_status, effective_until,
               end_evidence_ref, evidence_ref, identity_link_evidence_ref, confirmed_by, confirmed_at
          FROM community_nickname_periods
         WHERE person_ref IN (${placeholders})
         ORDER BY person_ref COLLATE BINARY ASC,
                  effective_from COLLATE BINARY ASC,
                  nickname_period_id COLLATE BINARY ASC
      `).bind(...chunk).all<unknown>();
      if (result.success === false || !Array.isArray(result.results) || !result.results.every(isNicknameRow)) {
        throw new Error('Canonical nickname history is unavailable or malformed');
      }
      for (const row of result.results) {
        if (!requested.has(row.person_ref)) {
          throw new Error('Canonical nickname history returned an unrequested person reference');
        }
        periodsByPerson.get(row.person_ref)!.push(fromRow(row));
      }
    }

    return new Map([...periodsByPerson].map(([personRef, periods]) => [
      personRef,
      Object.freeze(periods),
    ]));
  }

  async commitConfirmedPeriod(input: Parameters<NicknameHistoryPort['commitConfirmedPeriod']>[0]): Promise<'saved' | 'conflict' | 'unavailable'> {
    const { period } = input;
    if (period.status !== 'confirmed' || period.endStatus !== 'open' || period.effectiveUntil !== null
      || !period.personRef || !period.nickname || !period.periodId || !period.evidenceRef
      || !period.identityLinkEvidenceRef || !period.effectiveFrom || !period.effectiveFromEvidenceRef
      || !period.confirmedBy || !period.confirmedAt || input.closePeriodIds.length > 1) return 'conflict';
    try {
      if (typeof this.db.batch !== 'function') return 'unavailable';
      const latest = await this.readPersonPeriods(period.personRef);
      const before = await input.canCommit();
      if (!before) return 'conflict';
      const active = latest.filter(item => item.status === 'confirmed' && item.endStatus === 'open');
      if (input.closePeriodIds.length === 0 && active.length > 0) return 'conflict';
      if (input.closePeriodIds.length === 1 && (active.length !== 1 || active[0]!.periodId !== input.closePeriodIds[0])) return 'conflict';
      const statements: D1PreparedStatement[] = [];
      if (input.closePeriodIds.length === 1) {
        statements.push(this.db.prepare(`
          UPDATE community_nickname_periods
             SET end_status = 'closed', effective_until = ?, end_evidence_ref = ?
           WHERE nickname_period_id = ? AND person_ref = ? AND status = 'confirmed' AND end_status = 'open'
        `).bind(period.effectiveFrom, period.effectiveFromEvidenceRef, input.closePeriodIds[0], period.personRef));
      }
      statements.push(this.db.prepare(`
        INSERT INTO community_nickname_periods (
          nickname_period_id, person_ref, nickname, status, source_kind, start_status, effective_from,
          effective_from_evidence_ref, end_status, effective_until, end_evidence_ref, evidence_ref,
          identity_link_evidence_ref, confirmed_by, confirmed_at
        ) VALUES (?, ?, ?, 'confirmed', ?, 'confirmed', ?, ?, 'open', NULL, NULL, ?, ?, ?, ?)
      `).bind(period.periodId, period.personRef, period.nickname, period.sourceKind, period.effectiveFrom,
        period.effectiveFromEvidenceRef, period.evidenceRef, period.identityLinkEvidenceRef, period.confirmedBy, period.confirmedAt));
      const result = await this.db.batch(statements);
      if (result.length !== statements.length) return 'unavailable';
      if (input.closePeriodIds.length === 1 && Number(result[0]?.meta?.changes ?? 0) !== 1) return 'conflict';
      const insertResult = result.at(-1);
      return Number(insertResult?.meta?.changes ?? 0) === 1 ? 'saved' : 'unavailable';
    } catch {
      // A failed D1 batch is atomic; no partial history update is reported as success.
      return 'unavailable';
    }
  }
}
