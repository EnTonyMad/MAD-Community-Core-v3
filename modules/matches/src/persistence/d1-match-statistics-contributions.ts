import type { CanonicalMatchReadRecord } from '../application.ts';
import type { MatchStatisticsContribution } from './statistics-contribution-repository.ts';
import type {
  MatchPersistenceTransactionBoundaryPort,
  MatchPersistenceTransactionPort,
} from './statistics-contribution-repository.ts';
import { MatchStatisticsContributionRepository } from './statistics-contribution-repository.ts';

type D1ReadResult<T> = { success?: unknown; results?: T[] };
type D1WriteResult = { success?: unknown; meta?: { changes?: unknown } };
type CanonicalRow = { revision: string; record_json: string };
type OutboxRow = { task_key: string; match_id: string; revision: string; payload_json: string };
type ContributionRow = { contribution_json: string };

export type D1StatisticsOutboxPage = {
  outcomes: readonly { taskKey: string; status: 'delivered' | 'superseded' | 'unconfirmed' }[];
  /** Pass to the next bounded drain call. Reset to null only after a page returns null. */
  nextCursor: string | null;
};

function rowsOf<T>(result: D1ReadResult<T>): readonly T[] {
  if (result.success !== true || !Array.isArray(result.results)) throw new Error('D1 statistics read outcome is not confirmed');
  return result.results;
}

function changed(result: D1WriteResult): number {
  const count = result.meta?.changes;
  if (result.success !== true || !Number.isSafeInteger(count) || (count as number) < 0) {
    throw new Error('D1 statistics write outcome is not confirmed');
  }
  return count as number;
}

function contributionsFrom(rows: readonly ContributionRow[]): readonly MatchStatisticsContribution[] {
  return rows.map(row => JSON.parse(row.contribution_json) as MatchStatisticsContribution);
}

export type CanonicalContributionProjection =
  | { status: 'classified'; contributions: readonly MatchStatisticsContribution[] }
  | { status: 'unconfirmed' };

type ExtendedParticipantStats = {
  kills?: number;
  deaths?: number;
  assists?: number;
  damage?: number;
  roundsPlayed?: number;
  headshotKills?: number;
  adr?: number;
  hsPercent?: number;
  kastPercent?: number;
  ratingVersion?: string | null;
  shotsFired?: number;
  shotsHit?: number;
  sAccPercent?: number;
  statsSource?: string | null;
  calcMethod?: string | null;
  sourceEvidenceRef?: string | null;
  metricProvenance?: Record<string, { source?: string | null; kind: string; method?: string | null }>;
  kast?: { numerator: number; denominator: number; method?: string };
  rating?: { value: number; method?: string; version?: string | null };
  accuracy?: { numerator: number; denominator: number; method?: string };
};

type ExtendedParticipant = CanonicalMatchReadRecord['participants'][number] & {
  result?: 'win' | 'draw' | 'loss' | 'unknown';
  teamNumber?: 1 | 2;
  statistics?: ExtendedParticipantStats;
};

type ExtendedCanonicalRecord = CanonicalMatchReadRecord & {
  historicalEligibility?: 'eligible' | 'excluded' | 'unknown';
  opposingResults?: boolean;
  platform?: string | null;
  mode?: string | null;
  matchFormat?: string | null;
  roundsCount?: number | null;
  durationSeconds?: number | null;
  score?: { status?: string; sides?: readonly [{ score: number }, { score: number }] };
  map?: { status?: string; value?: string };
  format?: { status?: string; value?: string };
  dateSortKey?: number | null;
};

export type TypedContributionColumns = {
  kills: number | null;
  deaths: number | null;
  assists: number | null;
  result: 'win' | 'draw' | 'loss' | 'unknown' | null;
  team_number: 1 | 2 | null;
  damage: number | null;
  rounds_played: number | null;
  adr: number | null;
  headshot_kills: number | null;
  hs_percent: number | null;
  kast_percent: number | null;
  kast_numerator: number | null;
  kast_denominator: number | null;
  rating: number | null;
  rating_version: string | null;
  shots_fired: number | null;
  shots_hit: number | null;
  s_acc_percent: number | null;
  historical_eligible: 0 | 1;
  strict_eligible: 0 | 1;
  date_sort_key: number | null;
  stats_source: string | null;
  calc_method: string | null;
  source_evidence_ref: string | null;
  metrics_coverage: 'complete' | 'partial' | 'unknown';
};

function nonNegInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function nonNegReal(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function percentReal(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;
}

export function extractTypedColumns(
  item: MatchStatisticsContribution & {
    result?: 'win' | 'draw' | 'loss' | 'unknown' | null;
    teamNumber?: 1 | 2 | null;
    historicalEligible?: boolean;
    strictEligible?: boolean;
    dateSortKey?: number | null;
    statsSource?: string | null;
    calcMethod?: string | null;
    sourceEvidenceRef?: string | null;
    metricsCoverage?: 'complete' | 'partial' | 'unknown';
  },
): TypedContributionColumns {
  const s = (item.statistics ?? {}) as ExtendedParticipantStats;
  const kills = nonNegInt(s.kills);
  const deaths = nonNegInt(s.deaths);
  const assists = nonNegInt(s.assists);
  const damage = nonNegInt(s.damage);
  const roundsPlayed = nonNegInt(s.roundsPlayed);
  const adr = nonNegReal(s.adr) ?? (damage !== null && roundsPlayed !== null && roundsPlayed > 0 ? Number((damage / roundsPlayed).toFixed(2)) : null);
  const headshotKills = nonNegInt(s.headshotKills);
  const hsPercent = percentReal(s.hsPercent) ?? (headshotKills !== null && kills !== null && kills > 0 ? Number(((headshotKills / kills) * 100).toFixed(2)) : null);
  const kastNumerator = nonNegInt(s.kast?.numerator);
  const kastDenominator = nonNegInt(s.kast?.denominator);
  const kastPercent = percentReal(s.kastPercent) ?? (kastNumerator !== null && kastDenominator !== null && kastDenominator > 0 ? Number(((kastNumerator / kastDenominator) * 100).toFixed(2)) : null);
  const rating = nonNegReal(s.rating?.value);
  const ratingVersion = typeof s.ratingVersion === 'string' && s.ratingVersion.length > 0
    ? s.ratingVersion
    : typeof s.rating?.version === 'string' && s.rating.version.length > 0
      ? s.rating.version
      : null;
  const sAccProv = s.metricProvenance?.sAcc as { confidence?: string; kind?: string } | undefined;
  const sAccAllowed = !sAccProv || (sAccProv.confidence !== 'unverified' && sAccProv.confidence !== 'ambiguous' && sAccProv.kind !== 'excluded');
  const sAccPercent = sAccAllowed ? percentReal(s.sAccPercent) : null;
  const shotsFired = nonNegInt(s.shotsFired) ?? nonNegInt(s.accuracy?.denominator);
  const shotsHit = nonNegInt(s.shotsHit) ?? nonNegInt(s.accuracy?.numerator);
  const hasAny = kills !== null || deaths !== null || assists !== null || adr !== null || hsPercent !== null || kastPercent !== null || rating !== null || sAccPercent !== null;
  const hasAllCore = kills !== null && deaths !== null && assists !== null && damage !== null && roundsPlayed !== null && headshotKills !== null;
  const coverage = item.metricsCoverage ?? (hasAllCore ? 'complete' : hasAny ? 'partial' : 'unknown');
  const result = item.result ?? (item.outcome === 'win' || item.outcome === 'draw' || item.outcome === 'loss' || item.outcome === 'unknown' ? item.outcome : null);
  return {
    kills,
    deaths,
    assists,
    result,
    team_number: item.teamNumber === 1 || item.teamNumber === 2 ? item.teamNumber : null,
    damage,
    rounds_played: roundsPlayed,
    adr,
    headshot_kills: headshotKills,
    hs_percent: hsPercent,
    kast_percent: kastPercent,
    kast_numerator: kastNumerator,
    kast_denominator: kastDenominator,
    rating,
    rating_version: ratingVersion,
    shots_fired: shotsFired,
    shots_hit: shotsHit,
    s_acc_percent: sAccPercent,
    historical_eligible: item.historicalEligible ? 1 : 0,
    strict_eligible: item.strictEligible ? 1 : 0,
    date_sort_key: typeof item.dateSortKey === 'number' && Number.isSafeInteger(item.dateSortKey) ? item.dateSortKey : null,
    stats_source: typeof item.statsSource === 'string' && item.statsSource.length > 0 ? item.statsSource : (typeof s.statsSource === 'string' ? s.statsSource : null),
    calc_method: typeof item.calcMethod === 'string' && item.calcMethod.length > 0 ? item.calcMethod : (typeof s.calcMethod === 'string' ? s.calcMethod : null),
    source_evidence_ref: typeof item.sourceEvidenceRef === 'string' && item.sourceEvidenceRef.length > 0 ? item.sourceEvidenceRef : (typeof s.sourceEvidenceRef === 'string' ? s.sourceEvidenceRef : null),
    metrics_coverage: coverage,
  };
}

function hasConfirmedIndividualStats(stats: ExtendedParticipantStats | undefined): boolean {
  if (!stats) return false;
  return nonNegInt(stats.kills) !== null
    || nonNegInt(stats.deaths) !== null
    || nonNegInt(stats.assists) !== null
    || nonNegReal(stats.adr) !== null
    || percentReal(stats.hsPercent) !== null
    || percentReal(stats.kastPercent) !== null
    || nonNegReal(stats.rating?.value) !== null
    || percentReal(stats.sAccPercent) !== null;
}

/**
 * Projects canonical match revisions into match_statistics_contributions.
 * Never blocks confirmed individual metrics due to incomplete match metadata or unknown overall outcome.
 * Keeps 'unknown' distinct from explicit 'excluded', preserves per-participant results (MAD vs MAD),
 * and keeps historicalEligibility separate from strict CS2 5v5 eligibility.
 */
export function projectCanonicalMatchContributions(record: ExtendedCanonicalRecord): CanonicalContributionProjection {
  if (record.statisticalScope === 'conflicted' || record.statistics === 'conflicted') {
    return { status: 'unconfirmed' };
  }

  if (record.statisticalScope === 'excluded' || record.statistics === 'excluded') {
    return { status: 'classified', contributions: [] };
  }

  const strictEligible = record.statisticalScope === 'eligible'
    && record.statistics === 'eligible'
    && record.completeness === 'complete'
    && ['win', 'draw', 'loss'].includes(record.outcome);

  const historicalEligible = strictEligible || record.historicalEligibility === 'eligible';

  const people = new Set<string>();
  const contributions: MatchStatisticsContribution[] = [];
  for (const rawParticipant of record.participants) {
    const participant = rawParticipant as ExtendedParticipant;
    if (participant.personId === null || participant.identityStatus !== 'confirmed') continue;
    if (participant.membershipAtMatch === 'not_member' || participant.membershipAtMatch === 'conflicted') continue;
    if (people.has(participant.personId)) return { status: 'unconfirmed' };

    const participantStrictEligible = strictEligible && participant.membershipAtMatch === 'confirmed';
    const stats = participant.statistics;
    const hasStats = hasConfirmedIndividualStats(stats);
    if (!participantStrictEligible && !historicalEligible && !hasStats) continue;

    people.add(participant.personId);
    const individualResult = participant.result ?? (record.opposingResults ? 'unknown' : record.outcome);
    const outcomeForContribution = individualResult === 'win' || individualResult === 'draw' || individualResult === 'loss'
      ? individualResult
      : 'unknown';

    contributions.push({
      canonicalMatchId: record.matchId,
      revision: record.revision,
      personId: participant.personId,
      outcome: outcomeForContribution,
      eligible: participantStrictEligible,
      completeness: record.completeness === 'complete' ? 'complete' : 'incomplete',
      statistics: (stats ?? {}) as MatchStatisticsContribution['statistics'],
      ...(individualResult ? { result: individualResult } : {}),
      ...(participant.teamNumber === 1 || participant.teamNumber === 2 ? { teamNumber: participant.teamNumber } : {}),
      historicalEligible,
      strictEligible: participantStrictEligible,
      ...(typeof record.dateSortKey === 'number' && Number.isSafeInteger(record.dateSortKey) ? { dateSortKey: record.dateSortKey } : {}),
      calcMethod: participantStrictEligible ? 'v1-strict-cs2' : 'v1-mad-compat',
    } as MatchStatisticsContribution);
  }

  if (contributions.length > 0) return { status: 'classified', contributions };
  // Unknown scope with zero confirmed stats remains pending so future enrichment can classify it.
  if (record.statisticalScope === 'unknown') return { status: 'unconfirmed' };
  return { status: 'classified', contributions: [] };
}

/** D1 transaction adapter for the existing revision-keyed statistics contribution repository. */
export class D1MatchStatisticsTransactionBoundary implements MatchPersistenceTransactionBoundaryPort {
  private readonly database: D1Database;

  constructor(database: D1Database) {
    this.database = database;
  }

  async run<T>(work: (transaction: MatchPersistenceTransactionPort) => Promise<T>): Promise<T> {
    const transaction: MatchPersistenceTransactionPort = {
      canonicalRevision: async matchId => {
        const row = await this.database.prepare('SELECT revision FROM match_canonical_records WHERE match_id = ?')
          .bind(matchId).first<{ revision: string }>();
        return row?.revision ?? null;
      },
      contributionsForMatch: async matchId => {
        const result = await this.database.prepare(`
          SELECT contributions.contribution_json
          FROM match_statistics_contributions AS contributions
          JOIN match_canonical_records AS canonical
            ON canonical.match_id = contributions.match_id AND canonical.revision = contributions.revision
          WHERE contributions.match_id = ? ORDER BY contributions.person_id COLLATE BINARY
        `).bind(matchId).all<ContributionRow>();
        return contributionsFrom(rowsOf(result));
      },
      contributionsForPerson: async personId => {
        const result = await this.database.prepare(`
          SELECT contributions.contribution_json
          FROM match_statistics_contributions AS contributions
          JOIN match_canonical_records AS canonical
            ON canonical.match_id = contributions.match_id AND canonical.revision = contributions.revision
          WHERE contributions.person_id = ? ORDER BY contributions.match_id COLLATE BINARY
        `).bind(personId).all<ContributionRow>();
        return contributionsFrom(rowsOf(result));
      },
      replaceContributionsForMatch: async (matchId, expectedRevision, next) => {
        const current = await this.database.prepare('SELECT revision, date_sort_key FROM match_canonical_records WHERE match_id = ?')
          .bind(matchId).first<{ revision: string; date_sort_key?: number | null }>();
        if (!current || current.revision !== expectedRevision) return 'conflict';

        // The no-op revision CAS is the first statement inside the D1 batch. All later statements
        // are guarded by that same canonical head, so a concurrent correction cannot publish stale
        // contributions. A constraint/write error rolls back replacement and outbox acknowledgement.
        const statements = [
          this.database.prepare(`UPDATE match_canonical_records SET revision = revision
            WHERE match_id = ? AND revision = ?`).bind(matchId, expectedRevision),
          this.database.prepare(`DELETE FROM match_statistics_contributions WHERE match_id = ?
            AND EXISTS (SELECT 1 FROM match_canonical_records WHERE match_id = ? AND revision = ?)`)
            .bind(matchId, matchId, expectedRevision),
          ...next.map(item => {
            const itemDateSortKey = (item as { dateSortKey?: number | null }).dateSortKey;
            const cols = extractTypedColumns({
              ...item,
              dateSortKey: typeof itemDateSortKey === 'number' ? itemDateSortKey : (current.date_sort_key ?? null),
            });
            return this.database.prepare(`INSERT INTO match_statistics_contributions
              (match_id, revision, person_id, contribution_json,
               kills, deaths, assists, result, team_number,
               damage, rounds_played, adr, headshot_kills, hs_percent,
               kast_percent, kast_numerator, kast_denominator,
               rating, rating_version, shots_fired, shots_hit, s_acc_percent,
               historical_eligible, strict_eligible, date_sort_key,
               stats_source, calc_method, source_evidence_ref, metrics_coverage)
            SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
            WHERE EXISTS
              (SELECT 1 FROM match_canonical_records WHERE match_id = ? AND revision = ?)`)
              .bind(
                matchId, expectedRevision, item.personId, JSON.stringify(item),
                cols.kills, cols.deaths, cols.assists, cols.result, cols.team_number,
                cols.damage, cols.rounds_played, cols.adr, cols.headshot_kills, cols.hs_percent,
                cols.kast_percent, cols.kast_numerator, cols.kast_denominator,
                cols.rating, cols.rating_version, cols.shots_fired, cols.shots_hit, cols.s_acc_percent,
                cols.historical_eligible, cols.strict_eligible, cols.date_sort_key,
                cols.stats_source, cols.calc_method, cols.source_evidence_ref, cols.metrics_coverage,
                matchId, expectedRevision,
              );
          }),
          this.database.prepare(`UPDATE match_outbox SET state = 'delivered'
            WHERE match_id = ? AND revision = ? AND state = 'pending'
              AND EXISTS (SELECT 1 FROM match_canonical_records WHERE match_id = ? AND revision = ?)`)
            .bind(matchId, expectedRevision, matchId, expectedRevision),
        ];
        const results = await this.database.batch(statements);
        if (!Array.isArray(results) || results.length !== statements.length) throw new Error('D1 statistics batch outcome is not confirmed');
        if (changed(results[0] as D1WriteResult) !== 1) return 'conflict';
        for (const result of results.slice(1)) changed(result as D1WriteResult);
        return 'replaced';
      },
    };
    return work(transaction);
  }
}

/** D1 consumer for the existing statistics-rebuild outbox. */
export class D1StatisticsRebuildOutboxConsumer {
  private readonly database: D1Database;
  private readonly repository: MatchStatisticsContributionRepository;
  private continuationCursor: string | null = null;

  constructor(database: D1Database) {
    this.database = database;
    this.repository = new MatchStatisticsContributionRepository(new D1MatchStatisticsTransactionBoundary(database));
  }

  async forPerson(personId: string): Promise<readonly MatchStatisticsContribution[]> {
    return this.repository.forPerson(personId);
  }

  /**
   * Processes one bounded keyset page. Unconfirmed work stays pending and is passed over by the
   * returned cursor, so later confirmed tasks can progress. The caller owns durable storage of
   * nextCursor for a resumable sweep; this adapter does not claim or add an outbox disposition.
   */
  async drain(limit = 50, afterTaskKey?: string | null): Promise<D1StatisticsOutboxPage> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new RangeError('statistics outbox limit must be between 1 and 500');
    const cursor = afterTaskKey === undefined ? this.continuationCursor : afterTaskKey;
    const pending = cursor === null
      ? await this.database.prepare(`SELECT task_key, match_id, revision, payload_json FROM match_outbox
          WHERE state = 'pending' ORDER BY task_key COLLATE BINARY LIMIT ?`).bind(limit).all<OutboxRow>()
      : await this.database.prepare(`SELECT task_key, match_id, revision, payload_json FROM match_outbox
          WHERE state = 'pending' AND task_key COLLATE BINARY > ?
          ORDER BY task_key COLLATE BINARY LIMIT ?`).bind(cursor, limit).all<OutboxRow>();
    const outcomes: { taskKey: string; status: 'delivered' | 'superseded' | 'unconfirmed' }[] = [];

    const tasks = rowsOf(pending);
    for (const task of tasks) {
      let envelope: unknown;
      try { envelope = JSON.parse(task.payload_json); }
      catch { outcomes.push({ taskKey: task.task_key, status: 'unconfirmed' }); continue; }
      if (task.task_key !== `statistics-rebuild:${task.match_id}:${task.revision}`
        || !envelope || typeof envelope !== 'object'
        || (envelope as { matchId?: unknown }).matchId !== task.match_id
        || (envelope as { revision?: unknown }).revision !== task.revision) {
        outcomes.push({ taskKey: task.task_key, status: 'unconfirmed' });
        continue;
      }
      const row = await this.database.prepare('SELECT revision, record_json FROM match_canonical_records WHERE match_id = ?')
        .bind(task.match_id).first<CanonicalRow>();
      if (!row || row.revision !== task.revision) {
        await this.setTaskState(task, 'superseded');
        outcomes.push({ taskKey: task.task_key, status: 'superseded' });
        continue;
      }

      const projection = projectCanonicalMatchContributions(JSON.parse(row.record_json) as CanonicalMatchReadRecord);
      if (projection.status === 'unconfirmed') {
        outcomes.push({ taskKey: task.task_key, status: 'unconfirmed' });
        continue;
      }

      const replacement = await this.repository.replaceForCanonicalRevision({
        matchId: task.match_id,
        expectedCanonicalRevision: task.revision,
        contributions: projection.contributions,
      });
      if (replacement.status === 'revision-conflict') {
        await this.setTaskState(task, 'superseded');
        outcomes.push({ taskKey: task.task_key, status: 'superseded' });
        continue;
      }
      if (replacement.status === 'invalid-contributions') throw new Error(`invalid contribution projection for ${task.task_key}`);

      // A changed set acknowledges its outbox row in the same contribution batch. Unchanged
      // projections have no data writes, so their durable acknowledgement is a separate one-row batch.
      if (replacement.status === 'unchanged') await this.setTaskState(task, 'delivered');
      outcomes.push({ taskKey: task.task_key, status: 'delivered' });
    }
    const nextCursor = tasks.length === limit ? tasks[tasks.length - 1]!.task_key : null;
    this.continuationCursor = nextCursor;
    return { outcomes, nextCursor };
  }

  private async setTaskState(task: OutboxRow, state: 'delivered' | 'superseded'): Promise<void> {
    const predicate = state === 'delivered'
      ? 'EXISTS (SELECT 1 FROM match_canonical_records WHERE match_id = ? AND revision = ?)'
      : 'NOT EXISTS (SELECT 1 FROM match_canonical_records WHERE match_id = ? AND revision = ?)';
    const result = await this.database.batch([this.database.prepare(`UPDATE match_outbox SET state = ?
      WHERE task_key = ? AND state = 'pending' AND ${predicate}`)
      .bind(state, task.task_key, task.match_id, task.revision)]);
    changed(result[0] as D1WriteResult);
    const current = await this.database.prepare('SELECT state FROM match_outbox WHERE task_key = ?')
      .bind(task.task_key).first<{ state: string }>();
    if (current?.state !== state) throw new Error(`statistics outbox task could not reach ${state}: ${task.task_key}`);
  }
}
