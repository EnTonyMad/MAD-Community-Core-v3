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

/**
 * Uses the classification persisted by the canonicalizer. It does not reclassify a match or
 * invent metric formulas. Unknown/conflicted scope remains pending; explicit exclusions,
 * incomplete/unknown statistics, and unknown outcomes publish an empty replacement.
 */
export function projectCanonicalMatchContributions(record: CanonicalMatchReadRecord): CanonicalContributionProjection {
  if (record.statisticalScope === 'unknown' || record.statisticalScope === 'conflicted'
    || record.statistics === 'conflicted') return { status: 'unconfirmed' };

  if (record.statisticalScope === 'excluded' || record.statistics === 'excluded'
    || record.completeness === 'incomplete' || record.statistics === 'partial'
    || record.statistics === 'unknown' || record.outcome === 'unknown') {
    return { status: 'classified', contributions: [] };
  }

  if (record.statisticalScope !== 'eligible' || record.statistics !== 'eligible'
    || record.completeness !== 'complete' || !['win', 'draw', 'loss'].includes(record.outcome)) {
    return { status: 'unconfirmed' };
  }

  const people = new Set<string>();
  const contributions: MatchStatisticsContribution[] = [];
  for (const participant of record.participants) {
    if (participant.personId === null || participant.identityStatus !== 'confirmed'
      || participant.membershipAtMatch !== 'confirmed') continue;
    if (people.has(participant.personId)) return { status: 'unconfirmed' };
    people.add(participant.personId);
    contributions.push({
      canonicalMatchId: record.matchId,
      revision: record.revision,
      personId: participant.personId,
      outcome: record.outcome,
      eligible: true,
      completeness: 'complete',
      statistics: participant.statistics ?? {},
    });
  }
  return contributions.length ? { status: 'classified', contributions } : { status: 'unconfirmed' };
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
        const current = await this.database.prepare('SELECT revision FROM match_canonical_records WHERE match_id = ?')
          .bind(matchId).first<{ revision: string }>();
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
          ...next.map(item => this.database.prepare(`INSERT INTO match_statistics_contributions
              (match_id, revision, person_id, contribution_json)
            SELECT ?, ?, ?, ? WHERE EXISTS
              (SELECT 1 FROM match_canonical_records WHERE match_id = ? AND revision = ?)`)
            .bind(matchId, expectedRevision, item.personId, JSON.stringify(item), matchId, expectedRevision)),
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
