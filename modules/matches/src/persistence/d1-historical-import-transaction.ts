import {
  receiptKey,
  sourceRecordKey,
  type ExistingReceipt,
  type ProcessingKey,
  type SourceReceiptIdentity,
} from '../domain.ts';
import { canonicalMatchRecencyKey, type CanonicalMatchReadRecord } from '../application.ts';
import type {
  HistoricalImportTransactionBoundaryPort,
  HistoricalImportTransactionPort,
  ImportDisposition,
  ImportCommitInput,
} from './historical-import-repository.ts';
import { extractTypedColumns, projectCanonicalMatchContributions } from './d1-match-statistics-contributions.ts';

type ReceiptRow = {
  receipt_key: string;
  receipt_id: string;
  payload_digest: string;
  result_json: string;
};

type PositionRow = { receipt_key: string; result_json: string; disposition: string };

type StagedMutation = {
  statements: D1PreparedStatement[];
  kind: 'disposition' | 'replay-position' | 'canonical-write';
  receiptKey: string;
  sourcePosition?: { sourceId: string; sequence: number };
};

const decode = <T>(value: string): T => JSON.parse(value) as T;
const savedReceiptKey = (identity: SourceReceiptIdentity): string => String(receiptKey(identity));
const savedSourceKey = (identity: SourceReceiptIdentity): string => String(sourceRecordKey(identity));

export type CanonicalScopeSqlProjection = {
  statisticalScope: 'eligible' | 'excluded' | 'unknown';
  historicalEligibility: 'eligible' | 'excluded' | 'unknown';
};

export type KdaCorrectionMetric = number | null;
export type KdaCorrectionInput = Readonly<{
  sourceId: string;
  sourceRecordId: string;
  sourceRecordVersion: string | null;
  sourcePayloadDigest: `sha256:${string}`;
  matchId: string;
  personRef: string;
  expectedRevision: string;
  expected: Readonly<{ kills: KdaCorrectionMetric; deaths: KdaCorrectionMetric; assists: KdaCorrectionMetric }>;
  corrected: Readonly<{ kills: number; deaths: number; assists: number }>;
  evidenceRef: string;
  correctionEvidenceDigest: `sha256:${string}`;
  suppressionSubjects: readonly Readonly<{
    personRef: string;
    digests: readonly Readonly<{ digestKind: 'legacy-source-id' | 'steam-id64'; subjectDigest: string }>[];
  }>[];
}>;

export type KdaCorrectionBatchResult = Readonly<{ status: 'planned' | 'applied' | 'replay'; revisions: 4 }>;

type CanonicalCorrectionRow = {
  revision: string;
  record_json: string;
  date_sort_key: number | null;
};

type CorrectionContributionRow = Record<string, unknown> & {
  match_id: string;
  revision: string;
  person_id: string;
  contribution_json: string;
};

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value).sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function validMetric(value: number | null): boolean {
  return value === null || (Number.isSafeInteger(value) && value >= 0);
}

function readKdaMetric(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error('canonical correction encountered invalid KDA state');
  }
  return value;
}

function validateKdaCorrectionShape(corrections: readonly KdaCorrectionInput[]): void {
  if (corrections.length !== 4) throw new Error('canonical KDA correction requires exactly four records');
  const matchIds = new Set<string>();
  const recordIds = new Set<string>();
  const personKeys = new Set<string>();
  const sourceIds = new Set(corrections.map(row => row.sourceId));
  const evidenceDigests = new Set(corrections.map(row => row.correctionEvidenceDigest));
  if (sourceIds.size !== 1 || evidenceDigests.size !== 1) throw new Error('canonical KDA correction scope is inconsistent');
  for (const row of corrections) {
    if (!row.sourceId.trim() || !row.sourceRecordId.trim() || !row.matchId.trim() || !row.personRef.trim()
      || !row.expectedRevision.trim() || !row.evidenceRef.trim()
      || !/^sha256:[a-f0-9]{64}$/.test(row.sourcePayloadDigest)
      || !/^sha256:[a-f0-9]{64}$/.test(row.correctionEvidenceDigest)) {
      throw new Error('canonical KDA correction evidence is incomplete');
    }
    if (matchIds.has(row.matchId) || recordIds.has(row.sourceRecordId) || personKeys.has(`${row.matchId}\0${row.personRef}`)) {
      throw new Error('canonical KDA correction contains duplicate scope');
    }
    matchIds.add(row.matchId);
    recordIds.add(row.sourceRecordId);
    personKeys.add(`${row.matchId}\0${row.personRef}`);
    if (![row.expected.kills, row.expected.deaths, row.expected.assists].every(validMetric)
      || ![row.corrected.kills, row.corrected.deaths, row.corrected.assists].every(value => Number.isSafeInteger(value) && value >= 0)) {
      throw new Error('canonical KDA correction contains invalid metric values');
    }
    const suppressionPeople = new Set<string>();
    for (const subject of row.suppressionSubjects) {
      if (!subject.personRef.trim() || suppressionPeople.has(subject.personRef) || subject.digests.length === 0) {
        throw new Error('canonical KDA correction suppression evidence is incomplete');
      }
      suppressionPeople.add(subject.personRef);
      const kinds = new Set<string>();
      for (const digest of subject.digests) {
        if (!/^sha256:[a-f0-9]{64}$/.test(digest.subjectDigest) || kinds.has(digest.digestKind)) {
          throw new Error('canonical KDA correction suppression evidence is invalid');
        }
        kinds.add(digest.digestKind);
      }
      if (!kinds.has('legacy-source-id')) throw new Error('canonical KDA correction suppression evidence is incomplete');
    }
    if (!suppressionPeople.has(row.personRef)) throw new Error('canonical KDA correction target lacks suppression evidence');
  }
}

async function correctionRevision(row: KdaCorrectionInput): Promise<string> {
  const material = JSON.stringify({
    version: 'kda-correction-v1', sourceId: row.sourceId, sourceRecordId: row.sourceRecordId,
    sourceRecordVersion: row.sourceRecordVersion, sourcePayloadDigest: row.sourcePayloadDigest,
    correctionEvidenceDigest: row.correctionEvidenceDigest, evidenceRef: row.evidenceRef,
    matchId: row.matchId, personRef: row.personRef, expectedRevision: row.expectedRevision,
    expected: row.expected, corrected: row.corrected,
  });
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(material)));
  const hex = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
  return `sha256:kda-correction-v1:${hex}`;
}

/** Keep the typed 0023 scope projection identical to the existing canonical backfill mapping. */
export function projectCanonicalScopeColumns(record: Pick<CanonicalMatchReadRecord, 'statisticalScope'> & { historicalEligibility?: unknown }): CanonicalScopeSqlProjection {
  const statisticalScope = record.statisticalScope;
  const historicalEligibility = record.historicalEligibility;
  return {
    statisticalScope: statisticalScope === 'eligible' || statisticalScope === 'excluded' ? statisticalScope : 'unknown',
    historicalEligibility: historicalEligibility === 'eligible' || historicalEligibility === 'excluded' ? historicalEligibility : 'unknown',
  };
}

type ConfirmedMatchDate = Extract<NonNullable<CanonicalMatchReadRecord['matchDate']>, { status: 'confirmed' }>;

function confirmedDate(record: CanonicalMatchReadRecord): ConfirmedMatchDate | null {
  if (record.matchDate?.status === 'confirmed') return record.matchDate;
  if (record.playedAt.status === 'confirmed') {
    return { status: 'confirmed', precision: 'date-time', instant: record.playedAt.value.instant, evidenceRef: record.playedAt.evidenceRef };
  }
  return null;
}

/** A conservative observation fallback may add evidence, but it may not erase facts from the expected revision. */
function fallbackWouldDowngrade(previous: CanonicalMatchReadRecord, candidate: CanonicalMatchReadRecord): boolean {
  const loses = (before: { status: string } | undefined, after: { status: string } | undefined) =>
    !!before && before.status !== 'unknown' && (!after || after.status === 'unknown');
  if (loses(previous.map, candidate.map) || loses(previous.format, candidate.format) || loses(previous.teams, candidate.teams)
    || loses(previous.score, candidate.score) || loses(previous.concession, candidate.concession)) return true;
  if ((previous.outcome !== 'unknown' && candidate.outcome === 'unknown')
    || (previous.completeness === 'complete' && candidate.completeness === 'incomplete')
    || (previous.statisticalScope !== 'unknown' && candidate.statisticalScope === 'unknown')
    || (previous.statistics !== 'unknown' && candidate.statistics === 'unknown')) return true;

  const beforeDate = confirmedDate(previous);
  const afterDate = confirmedDate(candidate);
  if (beforeDate && !afterDate) return true;
  if (beforeDate && afterDate) {
    const rank = { year: 1, month: 2, day: 3, 'date-time': 4 };
    if (rank[afterDate.precision] < rank[beforeDate.precision]) return true;
  }

  for (const before of previous.participants) {
    const sameIdentity = before.personId
      ? candidate.participants.find(row => row.personId === before.personId)
      : null;
    if (before.personId && before.identityStatus === 'confirmed'
      && (!sameIdentity || sameIdentity.identityStatus !== 'confirmed')) return true;
    if (before.teamAssignment === 'confirmed' && sameIdentity?.teamAssignment !== 'confirmed') return true;
    if (before.membershipAtMatch !== 'unknown' && sameIdentity?.membershipAtMatch === 'unknown') return true;
    const beforeNickname = before.matchNickname;
    if (beforeNickname?.status === 'confirmed'
      && !candidate.participants.some(row => row.matchNickname?.status === 'confirmed'
        && row.matchNickname.value === beforeNickname.value
        && row.matchNickname.evidenceRef === beforeNickname.evidenceRef)) return true;
    if (before.statistics && (!sameIdentity?.statistics
      || Object.keys(before.statistics).some(key => sameIdentity.statistics?.[key as keyof typeof before.statistics] === undefined))) return true;
  }
  return previous.sourceAssociations.some(source => !candidate.sourceAssociations.some(next =>
    next.sourceId === source.sourceId && next.sourceRecordId === source.sourceRecordId));
}

/**
 * D1 implementation of the existing historical-import transaction port.
 * Receipt, source-position, canonical revision/read row, association, participation index and
 * statistics rebuild task are committed together through the existing D1 batch boundary.
 */
export class D1HistoricalImportTransactionBoundary implements HistoricalImportTransactionBoundaryPort {
  private readonly database: D1Database;

  constructor(database: D1Database) {
    this.database = database;
  }

  private async hasCanonicalScopeProjection(): Promise<boolean> {
    const schema = await this.database.prepare('PRAGMA table_info(match_canonical_records)').all<{ name?: unknown }>();
    if (schema.success !== true || !Array.isArray(schema.results) || schema.results.some(column => !column || typeof column.name !== 'string')) {
      throw new Error('canonical match projection schema could not be verified');
    }
    const names = new Set(schema.results.map(column => column.name as string));
    if (['match_id', 'revision', 'date_sort_key', 'record_json'].some(name => !names.has(name))) {
      throw new Error('canonical match base schema could not be verified');
    }
    const hasStatisticalScope = names.has('statistical_scope');
    const hasHistoricalEligibility = names.has('historical_eligibility');
    const hasProjectionMarker = names.has('completeness');
    if (hasStatisticalScope !== hasHistoricalEligibility || hasStatisticalScope !== hasProjectionMarker) {
      throw new Error('canonical match scope projection schema is incomplete');
    }
    return hasStatisticalScope;
  }

  private async assertStatisticsProjectionSchema(): Promise<void> {
    const schema = await this.database.prepare('PRAGMA table_info(match_statistics_contributions)').all<{ name?: unknown }>();
    if (schema.success !== true || !Array.isArray(schema.results) || schema.results.some(column => !column || typeof column.name !== 'string')) {
      throw new Error('canonical statistics projection schema could not be verified');
    }
    const names = new Set(schema.results.map(column => column.name as string));
    const required = ['match_id', 'revision', 'person_id', 'contribution_json', 'kills', 'deaths', 'assists',
      'result', 'team_number', 'damage', 'rounds_played', 'adr', 'headshot_kills', 'hs_percent',
      'kast_percent', 'kast_numerator', 'kast_denominator', 'rating', 'rating_version', 'shots_fired',
      'shots_hit', 's_acc_percent', 'historical_eligible', 'strict_eligible', 'date_sort_key', 'stats_source',
      'calc_method', 'source_evidence_ref', 'metrics_coverage'];
    if (required.some(name => !names.has(name))) throw new Error('canonical statistics projection schema is incomplete');
  }

  private async assertContributionProjection(
    matchId: string,
    revision: string,
    dateSortKey: number | null,
    record: CanonicalMatchReadRecord,
  ): Promise<void> {
    const projection = projectCanonicalMatchContributions(record);
    if (projection.status !== 'classified') throw new Error('canonical statistics projection is unconfirmed');
    const result = await this.database.prepare(`SELECT * FROM match_statistics_contributions WHERE match_id = ?`)
      .bind(matchId).all<CorrectionContributionRow>();
    if (result.success !== true || !Array.isArray(result.results)) throw new Error('canonical statistics projection read is unavailable');
    const expected = projection.contributions.map(contribution => ({
      contribution,
      typed: extractTypedColumns({ ...contribution, dateSortKey }),
    }));
    if (result.results.length !== expected.length) throw new Error('canonical statistics projection is not current');
    const byPerson = new Map(result.results.map(row => [row.person_id, row]));
    if (byPerson.size !== result.results.length) throw new Error('canonical statistics projection has duplicate people');
    for (const item of expected) {
      const current = byPerson.get(item.contribution.personId);
      if (!current || current.revision !== revision || stableJson(JSON.parse(current.contribution_json)) !== stableJson(item.contribution)) {
        throw new Error('canonical statistics projection is not current');
      }
      for (const [column, value] of Object.entries(item.typed)) {
        if (current[column] !== value) throw new Error('canonical typed statistics projection is not current');
      }
    }
  }

  /**
   * Correction-only CAS path. It intentionally does not call the import transaction port:
   * no import receipt, source association, participation index, roster row, or source position
   * is created or changed. The private operator supplies the four normalized corrections only
   * after its existing owner admission has been re-read.
   */
  async correctKdaBatch(
    corrections: readonly KdaCorrectionInput[],
    mode: 'dry-run' | 'apply' = 'apply',
  ): Promise<KdaCorrectionBatchResult> {
    validateKdaCorrectionShape(corrections);
    if (!await this.hasCanonicalScopeProjection()) throw new Error('canonical correction requires the typed 0023 projection');
    await this.assertStatisticsProjectionSchema();

    // Suppression is checked before reading canonical rows or resolving correction targets.
    const suppressionKeys = corrections.flatMap(row => row.suppressionSubjects.flatMap(subject =>
      subject.digests.map(digest => ({ personRef: subject.personRef, ...digest }))));
    const seenSuppressionKeys = new Set<string>();
    for (const key of suppressionKeys) {
      const uniqueKey = `${key.digestKind}\0${key.subjectDigest}`;
      if (seenSuppressionKeys.has(uniqueKey)) continue;
      seenSuppressionKeys.add(uniqueKey);
      const suppressed = await this.database.prepare(`
        SELECT 1 AS present FROM community_roster_import_suppressions
         WHERE digest_kind = ? AND subject_digest = ? LIMIT 1
      `).bind(key.digestKind, key.subjectDigest).first<{ present: number }>();
      if (suppressed) throw new Error('canonical correction is blocked by suppression');
    }

    const recovery = await this.database.prepare(`
      SELECT state FROM community_recovery_gate WHERE gate_id = 'primary'
    `).first<{ state: string }>();
    if (recovery?.state !== 'open') throw new Error('canonical correction is blocked by recovery gate');

    const prepared: Array<{
      input: KdaCorrectionInput;
      newRevision: string;
      record: CanonicalMatchReadRecord;
      recordJson: string;
      dateSortKey: number | null;
      nextRecord: CanonicalMatchReadRecord;
      nextJson: string;
      scopeColumns: CanonicalScopeSqlProjection;
      nextContributions: ReturnType<typeof projectCanonicalMatchContributions>;
      confirmedPeople: string[];
    }> = [];
    let alreadyApplied = 0;
    for (const input of corrections) {
      const newRevision = await correctionRevision(input);
      const row = await this.database.prepare(`
        SELECT revision, record_json, date_sort_key FROM match_canonical_records WHERE match_id = ?
      `).bind(input.matchId).first<CanonicalCorrectionRow>();
      if (!row) throw new Error('canonical correction target is missing');
      const record = decode<CanonicalMatchReadRecord>(row.record_json);
      if (record.matchId !== input.matchId || !Array.isArray(record.sourceAssociations) || !Array.isArray(record.participants)) {
        throw new Error('canonical correction target is invalid');
      }
      await this.assertContributionProjection(input.matchId, row.revision, row.date_sort_key, record);
      if (row.revision !== newRevision) {
        const priorRevision = await this.database.prepare(`
          SELECT record_json FROM match_canonical_revisions WHERE match_id = ? AND revision = ?
        `).bind(input.matchId, input.expectedRevision).first<{ record_json: string }>();
        if (!priorRevision || priorRevision.record_json !== row.record_json) {
          throw new Error('canonical correction revision history is inconsistent');
        }
      }
      const sourceRows = await this.database.prepare(`
        SELECT source_id, source_record_id, match_id, source_record_version, payload_digest
          FROM match_source_associations WHERE source_id = ? AND source_record_id = ?
      `).bind(input.sourceId, input.sourceRecordId).all<{
        source_id: string; source_record_id: string; match_id: string; source_record_version: string | null; payload_digest: string;
      }>();
      const sourceMatches = record.sourceAssociations.filter(association =>
        association.sourceId === input.sourceId && association.sourceRecordId === input.sourceRecordId);
      const sourceRow = sourceRows.results[0];
      const sourceMatch = sourceMatches[0];
      if (sourceRows.success !== true || !Array.isArray(sourceRows.results)
        || sourceRows.results.length !== 1 || sourceMatches.length !== 1 || !sourceRow || !sourceMatch
        || sourceRow.match_id !== input.matchId
        || sourceRow.source_record_version !== input.sourceRecordVersion
        || sourceRow.payload_digest !== input.sourcePayloadDigest
        || sourceMatch.sourceRecordVersion !== input.sourceRecordVersion
        || sourceMatch.payloadDigest !== input.sourcePayloadDigest) {
        throw new Error('canonical correction source association is not exact');
      }
      const confirmedPeople = record.participants
        .filter(participant => participant.identityStatus === 'confirmed' && participant.personId !== null)
        .map(participant => participant.personId!);
      if (new Set(confirmedPeople).size !== confirmedPeople.length) throw new Error('canonical correction has duplicate confirmed participants');
      const suppliedSuppressionPeople = new Set(input.suppressionSubjects.map(subject => subject.personRef));
      if (confirmedPeople.length !== suppliedSuppressionPeople.size
        || confirmedPeople.some(personRef => !suppliedSuppressionPeople.has(personRef))) {
        throw new Error('canonical correction suppression evidence does not cover the canonical participants');
      }
      const restricted = confirmedPeople.length === 0 ? null : await this.database.prepare(`
        SELECT 1 AS present FROM community_processing_restrictions
         WHERE status = 'active' AND scope = 'all_non_essential'
           AND subject_ref IN (${confirmedPeople.map(() => '?').join(', ')}) LIMIT 1
      `).bind(...confirmedPeople).first<{ present: number }>();
      if (restricted) throw new Error('canonical correction is blocked by processing restriction');

      if (row.revision === newRevision) {
        const target = record.participants.filter(participant =>
          participant.personId === input.personRef && participant.identityStatus === 'confirmed');
        const participation = await this.database.prepare(`SELECT 1 AS present FROM match_participations
          WHERE match_id = ? AND person_id = ?`).bind(input.matchId, input.personRef).first<{ present: number }>();
        const evidence = await this.database.prepare(`
          SELECT evidence_ref FROM match_canonical_revisions WHERE match_id = ? AND revision = ?
        `).bind(input.matchId, newRevision).first<{ evidence_ref: string }>();
        const outbox = await this.database.prepare(`
          SELECT 1 AS present FROM match_outbox WHERE task_key = ?
        `).bind(`statistics-rebuild:${input.matchId}:${newRevision}`).first<{ present: number }>();
        if (record.revision !== newRevision || target.length !== 1 || !participation
          || evidence?.evidence_ref !== input.evidenceRef || !outbox
          || readKdaMetric(target[0].statistics?.kills) !== input.corrected.kills
          || readKdaMetric(target[0].statistics?.deaths) !== input.corrected.deaths
          || readKdaMetric(target[0].statistics?.assists) !== input.corrected.assists) {
          throw new Error('canonical correction replay state is inconsistent');
        }
        const nextContributions = projectCanonicalMatchContributions(record);
        alreadyApplied += 1;
        prepared.push({ input, newRevision, record, recordJson: row.record_json, dateSortKey: row.date_sort_key,
          nextRecord: record, nextJson: row.record_json, scopeColumns: projectCanonicalScopeColumns(record),
          nextContributions, confirmedPeople });
        continue;
      }

      if (row.revision !== input.expectedRevision || record.revision !== input.expectedRevision) {
        throw new Error('canonical correction revision is stale');
      }
      const target = record.participants.filter(participant =>
        participant.personId === input.personRef && participant.identityStatus === 'confirmed');
      if (target.length !== 1
        || readKdaMetric(target[0].statistics?.kills) !== input.expected.kills
        || readKdaMetric(target[0].statistics?.deaths) !== input.expected.deaths
        || readKdaMetric(target[0].statistics?.assists) !== input.expected.assists) {
        throw new Error('canonical correction expected KDA does not match');
      }
      const participation = await this.database.prepare(`SELECT 1 AS present FROM match_participations
        WHERE match_id = ? AND person_id = ?`).bind(input.matchId, input.personRef).first<{ present: number }>();
      if (!participation) throw new Error('canonical correction participant index is inconsistent');
      const nextRecord: CanonicalMatchReadRecord = {
        ...record,
        revision: newRevision,
        participants: record.participants.map(participant => participant.personId === input.personRef
          && participant.identityStatus === 'confirmed'
          ? { ...participant, statistics: { ...participant.statistics,
            kills: input.corrected.kills, deaths: input.corrected.deaths, assists: input.corrected.assists } }
          : participant),
      };
      const nextContributions = projectCanonicalMatchContributions(nextRecord);
      if (nextContributions.status !== 'classified') throw new Error('canonical statistics correction projection is unconfirmed');
      prepared.push({ input, newRevision, record, recordJson: row.record_json, nextRecord, nextJson: JSON.stringify(nextRecord),
        dateSortKey: row.date_sort_key, scopeColumns: projectCanonicalScopeColumns(nextRecord), nextContributions, confirmedPeople });
    }

    if (alreadyApplied === corrections.length) return { status: 'replay', revisions: 4 };
    if (alreadyApplied !== 0) throw new Error('canonical correction package is partially applied');

    const statements: D1PreparedStatement[] = [];
    const expectedChanges: number[] = [];
    for (const item of prepared) {
      const { input, newRevision, nextJson, scopeColumns, confirmedPeople, recordJson, dateSortKey, nextContributions } = item;
      const suppressionConditions = input.suppressionSubjects.flatMap(subject => subject.digests.map(() =>
        '(s.digest_kind = ? AND s.subject_digest = ?)'));
      const suppressionBindings = input.suppressionSubjects.flatMap(subject => subject.digests.flatMap(digest =>
        [digest.digestKind, digest.subjectDigest]));
      const currentProjection = projectCanonicalMatchContributions(item.record);
      if (currentProjection.status !== 'classified') throw new Error('canonical statistics correction preflight is unconfirmed');
      const currentContributions = currentProjection.contributions.map(contribution => ({
        contribution,
        typed: extractTypedColumns({ ...contribution, dateSortKey }),
      }));
      const contributionSnapshot = JSON.stringify(currentContributions.map(({ contribution, typed }) => ({
        personId: contribution.personId,
        revision: input.expectedRevision,
        contributionJson: JSON.stringify(contribution),
        typed,
      })));
      const contributionGuard = `(SELECT COUNT(*) FROM match_statistics_contributions c WHERE c.match_id = ?) = ?
        AND NOT EXISTS (
          SELECT 1 FROM json_each(?) expected
          WHERE NOT EXISTS (
            SELECT 1 FROM match_statistics_contributions c
             WHERE c.match_id = r.match_id
               AND c.person_id = json_extract(expected.value, '$.personId')
               AND c.revision = json_extract(expected.value, '$.revision')
               AND c.contribution_json = json_extract(expected.value, '$.contributionJson')
               AND c.kills IS json_extract(expected.value, '$.typed.kills')
               AND c.deaths IS json_extract(expected.value, '$.typed.deaths')
               AND c.assists IS json_extract(expected.value, '$.typed.assists')
               AND c.result IS json_extract(expected.value, '$.typed.result')
               AND c.team_number IS json_extract(expected.value, '$.typed.team_number')
               AND c.damage IS json_extract(expected.value, '$.typed.damage')
               AND c.rounds_played IS json_extract(expected.value, '$.typed.rounds_played')
               AND c.adr IS json_extract(expected.value, '$.typed.adr')
               AND c.headshot_kills IS json_extract(expected.value, '$.typed.headshot_kills')
               AND c.hs_percent IS json_extract(expected.value, '$.typed.hs_percent')
               AND c.kast_percent IS json_extract(expected.value, '$.typed.kast_percent')
               AND c.kast_numerator IS json_extract(expected.value, '$.typed.kast_numerator')
               AND c.kast_denominator IS json_extract(expected.value, '$.typed.kast_denominator')
               AND c.rating IS json_extract(expected.value, '$.typed.rating')
               AND c.rating_version IS json_extract(expected.value, '$.typed.rating_version')
               AND c.shots_fired IS json_extract(expected.value, '$.typed.shots_fired')
               AND c.shots_hit IS json_extract(expected.value, '$.typed.shots_hit')
               AND c.s_acc_percent IS json_extract(expected.value, '$.typed.s_acc_percent')
               AND c.historical_eligible IS json_extract(expected.value, '$.typed.historical_eligible')
               AND c.strict_eligible IS json_extract(expected.value, '$.typed.strict_eligible')
               AND c.date_sort_key IS json_extract(expected.value, '$.typed.date_sort_key')
               AND c.stats_source IS json_extract(expected.value, '$.typed.stats_source')
               AND c.calc_method IS json_extract(expected.value, '$.typed.calc_method')
               AND c.source_evidence_ref IS json_extract(expected.value, '$.typed.source_evidence_ref')
               AND c.metrics_coverage IS json_extract(expected.value, '$.typed.metrics_coverage')
          )
        )`;
      const participantValues = [input.personRef, input.expected.kills, input.expected.deaths, input.expected.assists];
      const validState = `EXISTS (
          SELECT 1 FROM match_canonical_records r
          JOIN match_source_associations a ON a.source_id = ? AND a.source_record_id = ?
            AND a.match_id = r.match_id AND a.source_record_version IS ? AND a.payload_digest = ?
         WHERE r.match_id = ? AND r.revision = ? AND r.record_json = ?
           AND EXISTS (SELECT 1 FROM community_recovery_gate g WHERE g.gate_id = 'primary' AND g.state = 'open')
           AND NOT EXISTS (
             SELECT 1 FROM community_processing_restrictions restriction
              WHERE restriction.status = 'active' AND restriction.scope = 'all_non_essential'
                AND restriction.subject_ref IN (${confirmedPeople.map(() => '?').join(', ')})
           )
           AND NOT EXISTS (SELECT 1 FROM community_roster_import_suppressions s WHERE ${suppressionConditions.join(' OR ')})
           AND EXISTS (SELECT 1 FROM match_participations p WHERE p.match_id = r.match_id AND p.person_id = ?)
           AND ${contributionGuard}
           AND (SELECT COUNT(*) FROM json_each(r.record_json, '$.participants') p
                 WHERE json_extract(p.value, '$.personId') = ?
                   AND json_extract(p.value, '$.identityStatus') = 'confirmed'
                   AND json_extract(p.value, '$.statistics.kills') IS ?
                   AND json_extract(p.value, '$.statistics.deaths') IS ?
                   AND json_extract(p.value, '$.statistics.assists') IS ?) = 1
        )`;
      const guardBindings = [input.sourceId, input.sourceRecordId, input.sourceRecordVersion, input.sourcePayloadDigest,
        input.matchId, input.expectedRevision, recordJson, ...confirmedPeople, ...suppressionBindings,
        input.personRef, input.matchId, currentContributions.length, contributionSnapshot, ...participantValues];
      if (guardBindings.length + 3 > 100) throw new Error('canonical correction guard exceeds D1 binding limit');
      // A duplicate of the existing expected revision deliberately fails the full D1 batch
      // when any in-batch state guard is false. This makes four-row CAS all-or-nothing.
      statements.push(this.database.prepare(`
        INSERT INTO match_canonical_revisions(match_id, revision, expected_revision, record_json, evidence_ref)
        SELECT ?, ?, NULL, '{}', ? WHERE NOT ${validState}
      `).bind(input.matchId, input.expectedRevision, input.evidenceRef, ...guardBindings));
      expectedChanges.push(0);
      statements.push(this.database.prepare(`
        INSERT INTO match_canonical_revisions(match_id, revision, expected_revision, record_json, evidence_ref)
        VALUES (?, ?, ?, ?, ?)
      `).bind(input.matchId, newRevision, input.expectedRevision, nextJson, input.evidenceRef));
      expectedChanges.push(1);
      statements.push(this.database.prepare(`
        UPDATE match_canonical_records
           SET revision = ?, record_json = ?, statistical_scope = ?, historical_eligibility = ?
         WHERE match_id = ? AND revision = ?
      `).bind(newRevision, nextJson, scopeColumns.statisticalScope, scopeColumns.historicalEligibility,
        input.matchId, input.expectedRevision));
      expectedChanges.push(1);
      statements.push(this.database.prepare(`DELETE FROM match_statistics_contributions WHERE match_id = ?`)
        .bind(input.matchId));
      expectedChanges.push(currentContributions.length);
      if (nextContributions.status !== 'classified') throw new Error('canonical statistics correction projection is unconfirmed');
      for (const contribution of nextContributions.contributions) {
        const typed = extractTypedColumns({ ...contribution, dateSortKey });
        statements.push(this.database.prepare(`INSERT INTO match_statistics_contributions(
          match_id, revision, person_id, contribution_json, kills, deaths, assists, result, team_number,
          damage, rounds_played, adr, headshot_kills, hs_percent, kast_percent, kast_numerator, kast_denominator,
          rating, rating_version, shots_fired, shots_hit, s_acc_percent, historical_eligible, strict_eligible,
          date_sort_key, stats_source, calc_method, source_evidence_ref, metrics_coverage
        ) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
          WHERE EXISTS (SELECT 1 FROM match_canonical_records WHERE match_id = ? AND revision = ?)`)
          .bind(input.matchId, newRevision, contribution.personId, JSON.stringify(contribution),
            typed.kills, typed.deaths, typed.assists, typed.result, typed.team_number,
            typed.damage, typed.rounds_played, typed.adr, typed.headshot_kills,
            typed.hs_percent, typed.kast_percent, typed.kast_numerator, typed.kast_denominator,
            typed.rating, typed.rating_version, typed.shots_fired, typed.shots_hit,
            typed.s_acc_percent, typed.historical_eligible, typed.strict_eligible, typed.date_sort_key,
            typed.stats_source, typed.calc_method, typed.source_evidence_ref, typed.metrics_coverage,
            input.matchId, newRevision));
        expectedChanges.push(1);
      }
      statements.push(this.database.prepare(`
        INSERT INTO match_outbox(task_key, match_id, revision, payload_json, state)
        VALUES (?, ?, ?, ?, 'pending')
      `).bind(`statistics-rebuild:${input.matchId}:${newRevision}`, input.matchId, newRevision,
        JSON.stringify({ matchId: input.matchId, revision: newRevision })));
      expectedChanges.push(1);
    }
    if (mode === 'dry-run') return { status: 'planned', revisions: 4 };
    const batchResults = await this.database.batch(statements) as Array<{ success?: unknown; meta?: { changes?: unknown } }>;
    if (!Array.isArray(batchResults) || batchResults.length !== expectedChanges.length
      || batchResults.some((result, index) => result?.success !== true
        || !Number.isSafeInteger(result.meta?.changes) || result.meta?.changes !== expectedChanges[index])) {
      throw new Error('canonical correction D1 batch outcome is not confirmed');
    }
    return { status: 'applied', revisions: 4 };
  }

  async run<T>(work: (transaction: HistoricalImportTransactionPort) => Promise<T>): Promise<T> {
    const staged: StagedMutation[] = [];
    const ensureNoMutation = () => {
      if (staged.length) throw new Error('D1 historical transaction supports one terminal mutation per import operation');
    };
    const stagePosition = async (
      statements: D1PreparedStatement[],
      identity: SourceReceiptIdentity,
      result: ImportDisposition,
      sourcePosition: { sourceId: string; sequence: number } | undefined,
      preserveExistingResult = false,
    ) => {
      if (!sourcePosition) return;
      if (sourcePosition.sourceId !== identity.sourceId || !Number.isSafeInteger(sourcePosition.sequence) || sourcePosition.sequence < 1) {
        throw new TypeError('source position must use the receipt source and a positive safe sequence');
      }
      const key = savedReceiptKey(identity);
      const existing = await this.database.prepare(`
        SELECT receipt_key, result_json, disposition
        FROM match_source_positions WHERE source_id = ? AND sequence = ?`)
        .bind(sourcePosition.sourceId, sourcePosition.sequence)
        .first<PositionRow>();
      if (existing && existing.receipt_key !== key) throw new Error('source position already has a different receipt');
      if (existing && preserveExistingResult) return;
      if (existing) {
        statements.push(this.database.prepare(`
          UPDATE match_source_positions SET disposition = ?, result_json = ?
          WHERE source_id = ? AND sequence = ? AND receipt_key = ?`)
          .bind(result.status, JSON.stringify(result), sourcePosition.sourceId, sourcePosition.sequence, key));
      } else {
        statements.push(this.database.prepare(`
          INSERT INTO match_source_positions(source_id, sequence, receipt_key, disposition, result_json)
          VALUES(?, ?, ?, ?, ?)`)
          .bind(sourcePosition.sourceId, sourcePosition.sequence, key, result.status, JSON.stringify(result)));
      }
    };

    const transaction: HistoricalImportTransactionPort = {
      receiptsForRecord: async key => {
        ensureNoMutation();
        const result = await this.database.prepare(`
          SELECT receipt_key AS key, receipt_id AS receiptId, payload_digest AS payloadDigest, disposition
          FROM match_import_receipts WHERE source_key = ? ORDER BY receipt_key`)
          .bind(String(key))
          .all<ExistingReceipt>();
        return result.results;
      },
      previousResult: async key => {
        ensureNoMutation();
        const row = await this.database.prepare('SELECT result_json FROM match_import_receipts WHERE receipt_key = ?')
          .bind(key)
          .first<{ result_json: string }>();
        return row ? decode<Exclude<ImportDisposition, { status: 'replay' }>>(row.result_json) : null;
      },
      recordDisposition: async input => {
        ensureNoMutation();
        const key = savedReceiptKey(input.identity);
        const current = await this.database.prepare(`
          SELECT receipt_key, receipt_id, payload_digest, result_json
          FROM match_import_receipts WHERE receipt_key = ?`)
          .bind(key)
          .first<ReceiptRow>();
        let result: ImportDisposition = input.result;
        const statements: D1PreparedStatement[] = [];

        if (input.result.status === 'receipt-conflict') {
          if (!current || current.receipt_id !== input.receiptId || current.payload_digest !== input.result.acceptedDigest) {
            throw new Error('receipt conflict no longer matches the accepted source receipt');
          }
        } else if (current) {
          if (current.payload_digest !== input.identity.payloadDigest) {
            result = {
              status: 'receipt-conflict', receiptId: current.receipt_id, processingKey: input.processingKey,
              acceptedDigest: current.payload_digest, incomingDigest: input.identity.payloadDigest,
            };
          } else {
            const prior = decode<Exclude<ImportDisposition, { status: 'replay' }>>(current.result_json);
            result = { status: 'replay', receiptId: current.receipt_id, processingKey: input.processingKey, prior };
          }
        } else {
          statements.push(this.database.prepare(`
            INSERT INTO match_import_receipts(
              receipt_key, source_key, receipt_id, source_id, source_record_id, source_record_version,
              reliable_version, payload_digest, processing_key, disposition, result_json, source_position
            ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
            .bind(
              key, savedSourceKey(input.identity), input.receiptId, input.identity.sourceId,
              input.identity.sourceRecordId, input.identity.sourceRecordVersion,
              input.identity.reliableVersion ? 1 : 0, input.identity.payloadDigest,
              input.processingKey, input.result.status, JSON.stringify(input.result), input.sourcePosition?.sequence ?? null,
            ));
        }

        await stagePosition(
          statements, input.identity, result, input.sourcePosition,
          result.status === 'receipt-conflict',
        );
        staged.push({
          statements, kind: 'disposition', receiptKey: key,
          ...(input.sourcePosition ? { sourcePosition: input.sourcePosition } : {}),
        });
        return result;
      },
      recordReplayPosition: async input => {
        ensureNoMutation();
        const key = savedReceiptKey(input.identity);
        const current = await this.database.prepare(`
          SELECT receipt_id, payload_digest FROM match_import_receipts WHERE receipt_key = ?`)
          .bind(key)
          .first<{ receipt_id: string; payload_digest: string }>();
        if (!current || current.receipt_id !== input.receiptId || current.payload_digest !== input.identity.payloadDigest) {
          throw new Error('replay receipt no longer matches source input');
        }
        const statements: D1PreparedStatement[] = [];
        await stagePosition(statements, input.identity, input.result, input.sourcePosition, true);
        staged.push({ statements, kind: 'replay-position', receiptKey: key, sourcePosition: input.sourcePosition });
        return input.result;
      },
      commitImport: async input => {
        ensureNoMutation();
        if (input.association.status === 'quarantine') {
          return transaction.recordDisposition({ identity: input.identity, receiptId: input.receiptId, processingKey: input.processingKey,
            result: { status: 'quarantined', receiptId: input.receiptId, processingKey: input.processingKey, reason: input.association.reason }, sourcePosition: input.sourcePosition });
        }
        const record = input.canonicalReadRecord;
        if (!record) throw new Error('D1 canonical write is not enabled: ImportCommitInput lacks canonicalReadRecord required by match_canonical_records and match_participations');
        const matchId = input.association.canonicalMatchId;
        if (record.matchId !== matchId || record.revision !== input.canonicalRevision) {
          throw new Error('canonical read record must match the approved match association and revision');
        }
        const associations = record.sourceAssociations.filter(item => item.sourceId === input.identity.sourceId && item.sourceRecordId === input.identity.sourceRecordId);
        const sourceAssociation = associations[0];
        if (associations.length !== 1 || !sourceAssociation || sourceAssociation.sourceRecordVersion !== input.identity.sourceRecordVersion || sourceAssociation.payloadDigest !== input.identity.payloadDigest) {
          throw new Error('canonical read record must contain the exact imported source association');
        }
        const canonicalConfirmedPeople = record.participants
          .filter(item => item.identityStatus === 'confirmed' && item.personId !== null)
          .map(item => item.personId!);
        if (new Set(canonicalConfirmedPeople).size !== canonicalConfirmedPeople.length) throw new Error('canonical read record contains duplicate confirmed participation identities');
        const confirmedPeople = [...new Set([
          ...canonicalConfirmedPeople,
          ...input.observed.participants
            .filter(item => item.identity === 'confirmed' && item.personId !== null)
            .map(item => item.personId!),
        ])];

        const key = savedReceiptKey(input.identity);
        const association = await this.database.prepare(`
          SELECT match_id FROM match_source_associations WHERE source_id = ? AND source_record_id = ?`)
          .bind(input.identity.sourceId, input.identity.sourceRecordId)
          .first<{ match_id: string }>();
        if (association && association.match_id !== matchId) {
          return transaction.recordDisposition({ identity: input.identity, receiptId: input.receiptId, processingKey: input.processingKey,
            result: { status: 'quarantined', receiptId: input.receiptId, processingKey: input.processingKey, reason: 'source-association-conflict' }, sourcePosition: input.sourcePosition });
        }
        const current = await this.database.prepare('SELECT revision, record_json FROM match_canonical_records WHERE match_id = ?')
          .bind(matchId).first<{ revision: string; record_json: string }>();
        const actualRevision = current?.revision ?? null;
        if (actualRevision !== input.association.expectedRevision) {
          return transaction.recordDisposition({ identity: input.identity, receiptId: input.receiptId, processingKey: input.processingKey,
            result: { status: 'quarantined', receiptId: input.receiptId, processingKey: input.processingKey, reason: 'revision-conflict' }, sourcePosition: input.sourcePosition });
        }
        if (current && record._conservativeObservationFallback === true
          && fallbackWouldDowngrade(decode<CanonicalMatchReadRecord>(current.record_json), record)) {
          return transaction.recordDisposition({ identity: input.identity, receiptId: input.receiptId, processingKey: input.processingKey,
            result: { status: 'quarantined', receiptId: input.receiptId, processingKey: input.processingKey, reason: 'insufficient-match-evidence' }, sourcePosition: input.sourcePosition });
        }

        const disposition = input.observed.map.status !== 'confirmed' || input.observed.playedAt.status !== 'confirmed'
          || input.observed.outcome.status !== 'confirmed' || input.observed.participants.some(person => person.identity !== 'confirmed')
          ? 'incomplete' : 'accepted';
        const result: ImportDisposition = {
          status: disposition, observationId: input.observationId, receiptId: input.receiptId,
          processingKey: input.processingKey, canonicalMatchId: matchId, canonicalRevision: input.canonicalRevision,
        };
        // These private archive fields are repository data and are stripped by Application projection.
        const persistedRecord: CanonicalMatchReadRecord = {
          ...record,
          _archive: input.archiveReference === null ? null : { reference: input.archiveReference, digest: input.archiveDigest },
        };
        const json = JSON.stringify(persistedRecord);
        const dateSortKey = canonicalMatchRecencyKey(record);
        const scopeColumns = projectCanonicalScopeColumns(record);
        const hasScopeProjection = await this.hasCanonicalScopeProjection();
        const statements: D1PreparedStatement[] = [];
        if (confirmedPeople.length) {
          // community_processing_restrictions is the canonical Core policy table. Keep this
          // exact-subject check in the same D1 batch as the canonical write, receipt, outbox,
          // and source position. The deliberately invalid disposition violates the table CHECK
          // only when an active all_non_essential restriction matches; D1 then rolls back the
          // entire batch. That leaves no receipt or position to make a later replay look done.
          const placeholders = confirmedPeople.map(() => '?').join(', ');
          statements.push(this.database.prepare(`
            INSERT INTO match_import_receipts(
              receipt_key, source_key, receipt_id, source_id, source_record_id, source_record_version,
              reliable_version, payload_digest, processing_key, disposition, result_json, source_position
            )
            SELECT '__processing_restriction_guard__', '__processing_restriction_guard__',
              '__processing_restriction_guard__', '__processing_restriction_guard__',
              '__processing_restriction_guard__', NULL, 0, '__processing_restriction_guard__',
              '__processing_restriction_guard__', 'processing-restricted', '{}', NULL
            WHERE EXISTS (
              SELECT 1 FROM community_processing_restrictions
              WHERE status = 'active' AND scope = 'all_non_essential'
                AND subject_ref IN (${placeholders})
            )`).bind(...confirmedPeople));
        }
        statements.push(
          this.database.prepare(`INSERT INTO match_canonical_revisions(match_id, revision, expected_revision, record_json, evidence_ref)
            VALUES(?, ?, ?, ?, ?)`).bind(matchId, input.canonicalRevision, input.association.expectedRevision, json, input.association.evidenceRef),
        );
        if (actualRevision === null) {
          statements.push(hasScopeProjection
            ? this.database.prepare(`INSERT INTO match_canonical_records(match_id, revision, date_sort_key, record_json, statistical_scope, historical_eligibility) VALUES(?, ?, ?, ?, ?, ?)`)
              .bind(matchId, input.canonicalRevision, dateSortKey, json, scopeColumns.statisticalScope, scopeColumns.historicalEligibility)
            : this.database.prepare(`INSERT INTO match_canonical_records(match_id, revision, date_sort_key, record_json) VALUES(?, ?, ?, ?)`)
              .bind(matchId, input.canonicalRevision, dateSortKey, json));
        } else {
          statements.push(hasScopeProjection
            ? this.database.prepare(`UPDATE match_canonical_records
              SET revision = ?, date_sort_key = ?, record_json = ?, statistical_scope = ?, historical_eligibility = ?
              WHERE match_id = ? AND revision = ?`)
              .bind(input.canonicalRevision, dateSortKey, json, scopeColumns.statisticalScope, scopeColumns.historicalEligibility, matchId, actualRevision)
            : this.database.prepare(`UPDATE match_canonical_records SET revision = ?, date_sort_key = ?, record_json = ?
              WHERE match_id = ? AND revision = ?`)
              .bind(input.canonicalRevision, dateSortKey, json, matchId, actualRevision));
          // D1 treats a zero-row UPDATE as success. Force the entire batch to fail if a concurrent
          // writer won between the preflight read and this CAS update.
          statements.push(this.database.prepare(`INSERT INTO match_read_state(view_id, revision)
            SELECT 'canonical-match-list-v1', 0 WHERE NOT EXISTS
              (SELECT 1 FROM match_canonical_records WHERE match_id = ? AND revision = ?)`)
            .bind(matchId, input.canonicalRevision));
        }
        statements.push(this.database.prepare(`INSERT INTO match_source_associations(source_id, source_record_id, match_id, source_record_version, payload_digest)
          VALUES(?, ?, ?, ?, ?) ON CONFLICT(source_id, source_record_id) DO UPDATE SET
            match_id = CASE WHEN match_source_associations.match_id = excluded.match_id THEN excluded.match_id ELSE NULL END,
            source_record_version = excluded.source_record_version, payload_digest = excluded.payload_digest`)
          .bind(input.identity.sourceId, input.identity.sourceRecordId, matchId, input.identity.sourceRecordVersion, input.identity.payloadDigest));
        statements.push(this.database.prepare('DELETE FROM match_participations WHERE match_id = ?').bind(matchId));
        for (const personId of confirmedPeople) {
          statements.push(this.database.prepare('INSERT INTO match_participations(match_id, person_id) VALUES(?, ?)').bind(matchId, personId));
        }
        statements.push(this.database.prepare(`INSERT INTO match_outbox(task_key, match_id, revision, payload_json, state)
          VALUES(?, ?, ?, ?, 'pending')`)
          .bind(`statistics-rebuild:${matchId}:${input.canonicalRevision}`, matchId, input.canonicalRevision, JSON.stringify({ matchId, revision: input.canonicalRevision })));
        statements.push(this.database.prepare(`INSERT INTO match_import_receipts(
          receipt_key, source_key, receipt_id, source_id, source_record_id, source_record_version,
          reliable_version, payload_digest, processing_key, disposition, result_json, source_position
        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .bind(key, savedSourceKey(input.identity), input.receiptId, input.identity.sourceId, input.identity.sourceRecordId,
            input.identity.sourceRecordVersion, input.identity.reliableVersion ? 1 : 0, input.identity.payloadDigest,
            input.processingKey, disposition, JSON.stringify(result), input.sourcePosition?.sequence ?? null));
        await stagePosition(statements, input.identity, result, input.sourcePosition);
        staged.push({ statements, kind: 'canonical-write', receiptKey: key, ...(input.sourcePosition ? { sourcePosition: input.sourcePosition } : {}) });
        return result;
      },
    };

    const result = await work(transaction);
    const mutation = staged[0];
    if (!mutation?.statements.length) return result;
    // D1 batch is the single atomic boundary: any constraint/trigger error rolls back every statement.
    await this.database.batch(mutation.statements);
    return result;
  }
}
