import {
  canonicalMatchRecencyKey,
  matchListFilterKey,
  type CanonicalMatchReadRecord,
  type CanonicalMatchReadSnapshot,
  type MatchListCursor,
  type MatchListFilters,
  type MatchReadRepositoryPort,
  type OpaqueMatchReference,
  type OpaqueProfileReference,
  type RepositoryMatchListPage,
} from '../application.ts';
import { kyivCalendarRangeBounds } from '../domain.ts';

const VIEW = 'canonical-match-list-v1';
const LIST_SQL = `
WITH context AS (
  SELECT state.revision AS view_revision,
    cursor.cursor_id,
    cursor.view_revision AS cursor_view_revision,
    cursor.filter_key AS cursor_filter_key,
    cursor.last_date_sort_key,
    cursor.last_match_id
  FROM match_read_state AS state
  LEFT JOIN match_read_cursors AS cursor
    ON cursor.cursor_id = ? AND cursor.view_id = state.view_id
  WHERE state.view_id = ?
)
SELECT context.view_revision, context.cursor_id, context.cursor_view_revision, context.cursor_filter_key,
  match.match_id, match.revision, match.date_sort_key, match.record_json
FROM context
LEFT JOIN match_canonical_records AS match ON ((
  ? IS NULL OR (
    context.cursor_id IS NOT NULL AND context.cursor_view_revision = context.view_revision AND (
      (context.last_date_sort_key IS NOT NULL AND (
        match.date_sort_key IS NULL OR match.date_sort_key < context.last_date_sort_key
        OR (match.date_sort_key = context.last_date_sort_key AND match.match_id COLLATE BINARY > context.last_match_id COLLATE BINARY)
      ))
      OR (context.last_date_sort_key IS NULL AND match.date_sort_key IS NULL AND match.match_id COLLATE BINARY > context.last_match_id COLLATE BINARY)
    )
  ))
  /* list_filters */
)
ORDER BY match.date_sort_key DESC, match.match_id COLLATE BINARY ASC
LIMIT ?`;

// Keep the first page as a forward scan from the head of the recent index. For
// continuation pages, split confirmed dates from the unknown-date tail so the
// date predicate can seek into the existing (date_sort_key DESC, match_id ASC)
// index instead of scanning and discarding every newer row before the cursor.
const CURSOR_LIST_SQL = `
WITH context AS (
  SELECT state.revision AS view_revision,
    cursor.cursor_id,
    cursor.view_revision AS cursor_view_revision,
    cursor.filter_key AS cursor_filter_key,
    cursor.last_date_sort_key,
    cursor.last_match_id
  FROM match_read_state AS state
  LEFT JOIN match_read_cursors AS cursor
    ON cursor.cursor_id = ? AND cursor.view_id = state.view_id
  WHERE state.view_id = ?
), dated AS (
  SELECT match.match_id, match.revision, match.date_sort_key, match.record_json
  FROM context
  CROSS JOIN match_canonical_records AS match
  WHERE context.cursor_id IS NOT NULL
    AND context.cursor_view_revision = context.view_revision
    AND context.last_date_sort_key IS NOT NULL
    AND match.date_sort_key <= context.last_date_sort_key
    AND (
      match.date_sort_key < context.last_date_sort_key
      OR (match.date_sort_key = context.last_date_sort_key
        AND match.match_id COLLATE BINARY > context.last_match_id COLLATE BINARY)
    )
    /* dated_filters */
  ORDER BY match.date_sort_key DESC, match.match_id COLLATE BINARY ASC
  LIMIT ?
), undated AS (
  SELECT match.match_id, match.revision, match.date_sort_key, match.record_json
  FROM context
  CROSS JOIN match_canonical_records AS match
  WHERE context.cursor_id IS NOT NULL
    AND context.cursor_view_revision = context.view_revision
    AND match.date_sort_key IS NULL
    AND (context.last_date_sort_key IS NOT NULL
      OR match.match_id COLLATE BINARY > context.last_match_id COLLATE BINARY)
    /* undated_filters */
  ORDER BY match.match_id COLLATE BINARY ASC
  LIMIT ?
), candidates AS (
  SELECT * FROM dated
  UNION ALL
  SELECT * FROM undated
), page AS (
  SELECT * FROM candidates
  ORDER BY date_sort_key DESC, match_id COLLATE BINARY ASC
  LIMIT ?
)
SELECT context.view_revision, context.cursor_id, context.cursor_view_revision, context.cursor_filter_key,
  context.last_date_sort_key, context.last_match_id,
  page.match_id, page.revision, page.date_sort_key, page.record_json
FROM context
LEFT JOIN page ON 1 = 1
ORDER BY page.date_sort_key DESC, page.match_id COLLATE BINARY ASC`;

const SNAPSHOT_SQL = `
WITH state AS (SELECT revision AS view_revision FROM match_read_state WHERE view_id = ?)
SELECT state.view_revision, match.match_id, match.revision, match.record_json
FROM state LEFT JOIN match_canonical_records AS match ON 1 = 1
ORDER BY match.date_sort_key DESC, match.match_id COLLATE BINARY ASC`;

type ReadRow = {
  view_revision: number;
  cursor_id?: string | null;
  cursor_view_revision?: number | null;
  cursor_filter_key?: string | null;
  match_id: string | null;
  revision: string | null;
  date_sort_key: number | null;
  record_json: string | null;
};

function decodeRecord(row: Pick<ReadRow, 'record_json'>): CanonicalMatchReadRecord {
  if (!row.record_json) throw new Error('Canonical match row has no serialized record');
  const value: unknown = JSON.parse(row.record_json);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Canonical match record is malformed');
  const record = value as CanonicalMatchReadRecord;
  if (!record.matchId || !record.revision) throw new Error('Canonical match record is missing its ID or revision');
  return record;
}

function viewRevision(value: number): string {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('Canonical read view revision is invalid');
  return `canonical-view-r${value}`;
}

function filterConditions(filters: MatchListFilters, includeCursorKey: boolean): { sql: string; values: unknown[] } {
  const conditions: string[] = [];
  const values: unknown[] = [];
  if (includeCursorKey) {
    conditions.push('context.cursor_filter_key = ?');
    values.push(matchListFilterKey(filters));
  }
  if (filters.map !== undefined) {
    conditions.push(`json_extract(match.record_json, '$.map.status') = 'confirmed'
      AND instr(lower(json_extract(match.record_json, '$.map.value')), ?) > 0`);
    values.push(filters.map);
  }
  if (filters.outcome !== undefined) {
    conditions.push(`json_extract(match.record_json, '$.outcome') = ?`);
    values.push(filters.outcome);
  }
  if (filters.from !== undefined || filters.to !== undefined) {
    if (filters.from === undefined || filters.to === undefined) throw new TypeError('Match list date filters require both bounds');
    const bounds = kyivCalendarRangeBounds(filters.from, filters.to);
    if (!bounds) throw new TypeError('Match list date filters must be a valid increasing Kyiv date range');
    const dateStatus = `COALESCE(json_extract(match.record_json, '$.matchDate.status'), json_extract(match.record_json, '$.playedAt.status'))`;
    const datePrecision = `COALESCE(json_extract(match.record_json, '$.matchDate.precision'), CASE WHEN json_extract(match.record_json, '$.playedAt.status') = 'confirmed' THEN 'date-time' END)`;
    const dateTime = `(${datePrecision} = 'date-time' AND match.date_sort_key >= ? AND match.date_sort_key < ?)`;
    const day = `((${datePrecision} = 'day') AND json_extract(match.record_json, '$.matchDate.day') >= ? AND date(json_extract(match.record_json, '$.matchDate.day'), '+1 day') <= ?)`;
    const monthStart = `date(json_extract(match.record_json, '$.matchDate.month') || '-01')`;
    const month = `((${datePrecision} = 'month') AND ${monthStart} >= ? AND date(${monthStart}, '+1 month') <= ?)`;
    const yearStart = `date(printf('%04d-01-01', json_extract(match.record_json, '$.matchDate.year')))`;
    const year = `((${datePrecision} = 'year') AND ${yearStart} >= ? AND date(${yearStart}, '+1 year') <= ?)`;
    conditions.push(`(${dateStatus} = 'confirmed' AND (${dateTime} OR ${day} OR ${month} OR ${year}))`);
    values.push(Date.parse(bounds.from), Date.parse(bounds.to), filters.from, filters.to, filters.from, filters.to, filters.from, filters.to);
  }
  return { sql: conditions.map(condition => `AND (${condition})`).join('\n'), values };
}

/**
 * D1 implementation of the existing match read port. Access remains exclusively in MatchReadApplication.
 * Cursor state is opaque and persisted, so a process restart does not restart or offset-page the scan.
 */
export class D1MatchReadRepository implements MatchReadRepositoryPort {
  private readonly database: D1Database;

  constructor(database: D1Database) {
    this.database = database;
  }

  async list(input: { view: string; limit: number; cursor: MatchListCursor | null; filters: MatchListFilters }): Promise<RepositoryMatchListPage | { status: 'invalid-cursor' | 'stale-cursor' }> {
    if (input.view !== VIEW) return { status: 'invalid-cursor' };
    if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 100) throw new TypeError('Match list page limit must be between 1 and 100');
    const filters = input.filters ?? {};
    const firstPageFilters = filterConditions(filters, false);
    const cursorPageFilters = filterConditions(filters, true);
    const result = input.cursor === null
      ? await this.database.prepare(LIST_SQL.replace('/* list_filters */', firstPageFilters.sql))
        .bind(null, VIEW, null, ...firstPageFilters.values, input.limit + 1)
        .all<ReadRow>()
      : await this.database.prepare(CURSOR_LIST_SQL
        .replace('/* dated_filters */', cursorPageFilters.sql)
        .replace('/* undated_filters */', cursorPageFilters.sql))
        .bind(input.cursor, VIEW,
          ...cursorPageFilters.values, input.limit + 1,
          ...cursorPageFilters.values, input.limit + 1,
          input.limit + 1)
      .all<ReadRow>();
    const rows = result.results;
    const context = rows[0];
    if (!context) throw new Error('Canonical match read state is missing');
    if (input.cursor !== null) {
      if (!context.cursor_id) return { status: 'invalid-cursor' };
      if (context.cursor_view_revision !== context.view_revision) return { status: 'stale-cursor' };
      if (context.cursor_filter_key !== matchListFilterKey(filters)) return { status: 'stale-cursor' };
    }
    const records = rows.filter(row => row.match_id !== null).map(decodeRecord);
    const hasMore = records.length > input.limit;
    const items = records.slice(0, input.limit);
    let nextCursor: MatchListCursor | null = null;
    if (hasMore) {
      const last = items.at(-1)!;
      const token = globalThis.crypto.randomUUID();
      const cursorResult = await this.database.prepare(`
        INSERT INTO match_read_cursors(cursor_id, view_id, view_revision, filter_key, last_date_sort_key, last_match_id)
        SELECT ?, ?, ?, ?, ?, ?
        WHERE EXISTS (SELECT 1 FROM match_read_state WHERE view_id = ? AND revision = ?)
          AND NOT EXISTS (
            SELECT 1 FROM match_read_cursors
            WHERE view_id = ? AND view_revision = ? AND filter_key = ? AND last_date_sort_key IS ? AND last_match_id = ?
          )`)
        .bind(token, VIEW, context.view_revision, matchListFilterKey(filters), canonicalMatchRecencyKey(last), last.matchId,
          VIEW, context.view_revision, VIEW, context.view_revision, matchListFilterKey(filters), canonicalMatchRecencyKey(last), last.matchId)
        .run();
      if (cursorResult.meta.changes === 1) {
        nextCursor = token as MatchListCursor;
      } else {
        // The insert is conditional and atomic, so concurrent reads converge on one opaque token.
        // Reuse only the exact boundary in the same canonical view revision; this is not an Access grant.
        const existing = await this.database.prepare(`
          SELECT cursor.cursor_id
          FROM match_read_cursors AS cursor
          JOIN match_read_state AS state ON state.view_id = cursor.view_id
          WHERE cursor.view_id = ? AND cursor.view_revision = ? AND cursor.filter_key = ? AND cursor.last_date_sort_key IS ?
            AND cursor.last_match_id = ? AND state.revision = ?
          LIMIT 1`)
          .bind(VIEW, context.view_revision, matchListFilterKey(filters), canonicalMatchRecencyKey(last), last.matchId, context.view_revision)
          .first<{ cursor_id: string }>();
        if (!existing) return { status: 'stale-cursor' };
        nextCursor = existing.cursor_id as MatchListCursor;
      }
    }
    return { status: 'ok', items, nextCursor, viewRevision: viewRevision(context.view_revision) };
  }

  async getById(matchId: string): Promise<CanonicalMatchReadRecord | null> {
    const row = await this.database.prepare('SELECT record_json FROM match_canonical_records WHERE match_id = ?').bind(matchId).first<Pick<ReadRow, 'record_json'>>();
    return row ? decodeRecord(row) : null;
  }

  async referenceFor(matchId: string): Promise<OpaqueMatchReference> {
    return await this.#reference('match', matchId) as OpaqueMatchReference;
  }

  async resolveReference(reference: OpaqueMatchReference): Promise<string | null> {
    return this.#resolveReference('match', reference);
  }

  async profileReferenceFor(personId: string): Promise<OpaqueProfileReference> {
    return await this.#reference('profile', personId) as OpaqueProfileReference;
  }

  /** Read an existing profile reference without allocating one. Safe for read-only projections. */
  async existingProfileReferenceFor(personId: string): Promise<OpaqueProfileReference | null> {
    const row = await this.database.prepare(
      "SELECT reference FROM match_opaque_references WHERE reference_kind = 'profile' AND entity_id = ?",
    ).bind(personId).first<{ reference: string }>();
    return row?.reference ? row.reference as OpaqueProfileReference : null;
  }

  async resolveProfileReference(reference: OpaqueProfileReference): Promise<string | null> {
    return this.#resolveReference('profile', reference);
  }

  async recordsForPerson(personId: string): Promise<readonly CanonicalMatchReadRecord[]> {
    const result = await this.database.prepare(`
      SELECT match.record_json
      FROM match_participations AS participation
      JOIN match_canonical_records AS match ON match.match_id = participation.match_id
      WHERE participation.person_id = ?
      ORDER BY match.date_sort_key DESC, match.match_id COLLATE BINARY ASC`)
      .bind(personId)
      .all<Pick<ReadRow, 'record_json'>>();
    return result.results.map(decodeRecord);
  }

  async existingMatchReferencesForPerson(personId: string): Promise<ReadonlyMap<string, OpaqueMatchReference>> {
    const result = await this.database.prepare(`
      SELECT ref.entity_id, ref.reference
        FROM match_opaque_references ref
        JOIN match_participations p ON p.match_id = ref.entity_id
       WHERE ref.reference_kind = 'match' AND p.person_id = ?
    `).bind(personId).all<{ entity_id: string; reference: string }>();
    return new Map(result.results.map(row => [row.entity_id, row.reference as OpaqueMatchReference]));
  }

  async readCanonicalSnapshot(): Promise<CanonicalMatchReadSnapshot> {
    const result = await this.database.prepare(SNAPSHOT_SQL).bind(VIEW).all<ReadRow>();
    const first = result.results[0];
    if (!first) throw new Error('Canonical match read state is missing');
    return {
      viewRevision: viewRevision(first.view_revision),
      items: result.results.filter(row => row.match_id !== null).map(decodeRecord),
    };
  }

  /** Lightweight current read-view token for callers that do not need to materialize the snapshot. */
  async readCanonicalViewRevision(): Promise<string> {
    const row = await this.database.prepare('SELECT revision FROM match_read_state WHERE view_id = ?')
      .bind(VIEW)
      .first<{ revision: number }>();
    if (!row) throw new Error('Canonical match read state is missing');
    return viewRevision(row.revision);
  }

  async readArchiveCoverage(): Promise<{ canonicalMatches: number; canonicalIncompleteMatches: number; eligibleMatches: number; unknownScopeMatches: number; quarantinedMatches: number }> {
    const canonical = await this.database.prepare(`
      SELECT COUNT(*) AS canonicalMatches,
        SUM(CASE WHEN json_extract(record_json, '$.completeness') = 'incomplete' THEN 1 ELSE 0 END) AS canonicalIncompleteMatches,
        SUM(CASE WHEN json_extract(record_json, '$.statisticalScope') = 'eligible' THEN 1 ELSE 0 END) AS eligibleMatches,
        SUM(CASE WHEN json_extract(record_json, '$.statisticalScope') = 'unknown' THEN 1 ELSE 0 END) AS unknownScopeMatches
      FROM match_canonical_records`).first<{ canonicalMatches: number | null; canonicalIncompleteMatches: number | null; eligibleMatches: number | null; unknownScopeMatches: number | null }>();
    return {
      canonicalMatches: Number(canonical?.canonicalMatches ?? 0),
      canonicalIncompleteMatches: Number(canonical?.canonicalIncompleteMatches ?? 0),
      eligibleMatches: Number(canonical?.eligibleMatches ?? 0),
      unknownScopeMatches: Number(canonical?.unknownScopeMatches ?? 0),
      quarantinedMatches: await this.readEffectiveQuarantineCount(),
    };
  }

  async readEffectiveQuarantineCount(): Promise<number> {
    const quarantined = await this.database.prepare(`
      SELECT COUNT(*) AS quarantinedMatches
      FROM match_import_receipts AS original_quarantine
      WHERE original_quarantine.disposition = 'quarantined'
        AND NOT EXISTS (
          SELECT 1
          FROM match_import_receipts AS recovery_receipt
          JOIN match_source_associations AS recovery_association
            ON recovery_association.source_id = recovery_receipt.source_id
            AND recovery_association.source_record_id = recovery_receipt.source_record_id
            AND recovery_association.source_record_version = recovery_receipt.source_record_version
            AND recovery_association.payload_digest = recovery_receipt.payload_digest
          JOIN match_canonical_records AS current_canonical
            ON current_canonical.match_id = recovery_association.match_id
            AND current_canonical.revision = recovery_receipt.payload_digest
          WHERE recovery_receipt.source_id = original_quarantine.source_id
            AND recovery_receipt.source_record_id = original_quarantine.source_record_id
            AND recovery_receipt.disposition IN ('accepted', 'incomplete')
            AND recovery_receipt.source_record_version LIKE 'recovery-v1:sha256:%'
        )`)
      .first<{ quarantinedMatches: number | null }>();
    return Number(quarantined?.quarantinedMatches ?? 0);
  }

  async #reference(kind: 'match' | 'profile', entityId: string): Promise<string> {
    const current = await this.database.prepare('SELECT reference FROM match_opaque_references WHERE reference_kind = ? AND entity_id = ?')
      .bind(kind, entityId).first<{ reference: string }>();
    if (current) return current.reference;
    const candidate = globalThis.crypto.randomUUID();
    await this.database.prepare(`INSERT INTO match_opaque_references(reference, reference_kind, entity_id)
      VALUES(?, ?, ?) ON CONFLICT(reference_kind, entity_id) DO NOTHING`).bind(candidate, kind, entityId).run();
    const saved = await this.database.prepare('SELECT reference FROM match_opaque_references WHERE reference_kind = ? AND entity_id = ?')
      .bind(kind, entityId).first<{ reference: string }>();
    if (!saved) throw new Error('Could not persist opaque match reference');
    return saved.reference;
  }

  async #resolveReference(kind: 'match' | 'profile', reference: string): Promise<string | null> {
    const row = await this.database.prepare('SELECT entity_id FROM match_opaque_references WHERE reference_kind = ? AND reference = ?')
      .bind(kind, reference).first<{ entity_id: string }>();
    return row?.entity_id ?? null;
  }
}
