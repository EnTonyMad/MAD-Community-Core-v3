import type { StatisticMatchInput } from '../domain.ts';

/** One profile's statistics for one accepted canonical match revision. */
export type MatchStatisticsContribution = StatisticMatchInput & { personId: string };

export type ContributionReplacementResult =
  | { status: 'replaced'; count: number }
  | { status: 'unchanged'; count: number }
  | { status: 'revision-conflict'; currentRevision: string | null }
  | { status: 'invalid-contributions' };

/** Owner-local transaction methods required to replace one match's complete contribution set. */
export interface MatchPersistenceTransactionPort {
  canonicalRevision(matchId: string): Promise<string | null>;
  contributionsForMatch(matchId: string): Promise<readonly MatchStatisticsContribution[]>;
  contributionsForPerson(personId: string): Promise<readonly MatchStatisticsContribution[]>;
  /** Must compare the current canonical revision and replace the full set atomically. */
  replaceContributionsForMatch(
    matchId: string,
    expectedCanonicalRevision: string,
    next: readonly MatchStatisticsContribution[],
  ): Promise<'replaced' | 'conflict'>;
}

/**
 * Provider-neutral local transaction boundary. A selected adapter must commit all writes made
 * through one transaction together or leave them unapplied; rollback is adapter-tested. This is
 * deliberately owner-local and does not represent a cross-owner transaction or durable guarantee.
 */
export interface MatchPersistenceTransactionBoundaryPort {
  run<T>(work: (transaction: MatchPersistenceTransactionPort) => Promise<T>): Promise<T>;
}

/** Read/write contract for the accepted match-revision keyed statistics contribution set. */
export interface MatchStatisticsContributionRepositoryPort {
  replaceForCanonicalRevision(input: {
    matchId: string;
    expectedCanonicalRevision: string;
    contributions: readonly MatchStatisticsContribution[];
  }): Promise<ContributionReplacementResult>;
  forPerson(personId: string): Promise<readonly MatchStatisticsContribution[]>;
}

const sameContribution = (a: MatchStatisticsContribution, b: MatchStatisticsContribution): boolean =>
  a.personId === b.personId
  && a.canonicalMatchId === b.canonicalMatchId
  && a.revision === b.revision
  && JSON.stringify([a.outcome, a.eligible, a.completeness, statisticsValue(a.statistics)])
    === JSON.stringify([b.outcome, b.eligible, b.completeness, statisticsValue(b.statistics)]);

function statisticsValue(value: MatchStatisticsContribution['statistics']): readonly unknown[] {
  return [
    value.kills ?? null,
    value.deaths ?? null,
    value.assists ?? null,
    value.damage ?? null,
    value.roundsPlayed ?? null,
    value.headshotKills ?? null,
    value.kast ? [value.kast.numerator, value.kast.denominator, value.kast.method] : null,
    value.rating ? [value.rating.value, value.rating.method] : null,
    value.accuracy ? [value.accuracy.numerator, value.accuracy.denominator, value.accuracy.method] : null,
  ];
}

function validReplacement(matchId: string, revision: string, rows: readonly MatchStatisticsContribution[]): boolean {
  const people = new Set<string>();
  for (const row of rows) {
    if (!row.personId || row.canonicalMatchId !== matchId || row.revision !== revision || people.has(row.personId)) return false;
    people.add(row.personId);
  }
  return true;
}

/** Repository implementation expressed only in the provider-neutral transaction port. */
export class MatchStatisticsContributionRepository implements MatchStatisticsContributionRepositoryPort {
  private readonly transactions: MatchPersistenceTransactionBoundaryPort;

  constructor(transactions: MatchPersistenceTransactionBoundaryPort) {
    this.transactions = transactions;
  }

  async replaceForCanonicalRevision(input: {
    matchId: string;
    expectedCanonicalRevision: string;
    contributions: readonly MatchStatisticsContribution[];
  }): Promise<ContributionReplacementResult> {
    return this.transactions.run(async transaction => {
      const currentRevision = await transaction.canonicalRevision(input.matchId);
      if (currentRevision !== input.expectedCanonicalRevision) return { status: 'revision-conflict', currentRevision };
      if (!validReplacement(input.matchId, input.expectedCanonicalRevision, input.contributions)) return { status: 'invalid-contributions' };

      const current = await transaction.contributionsForMatch(input.matchId);
      const same = current.length === input.contributions.length
        && current.every(old => input.contributions.some(next => sameContribution(old, next)));
      if (same) return { status: 'unchanged', count: current.length };

      const result = await transaction.replaceContributionsForMatch(
        input.matchId,
        input.expectedCanonicalRevision,
        input.contributions,
      );
      if (result === 'conflict') {
        return { status: 'revision-conflict', currentRevision: await transaction.canonicalRevision(input.matchId) };
      }
      return { status: 'replaced', count: input.contributions.length };
    });
  }

  async forPerson(personId: string): Promise<readonly MatchStatisticsContribution[]> {
    return this.transactions.run(transaction => transaction.contributionsForPerson(personId));
  }
}
