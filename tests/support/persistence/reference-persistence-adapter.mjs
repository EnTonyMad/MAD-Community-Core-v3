/**
 * Composition of existing owner read ports and the new contribution transaction port.
 * This synthetic reference adapter is only an equivalence-test subject; it is not durable storage.
 */
import { InMemoryRosterDirectory } from '../../../modules/community/src/testing/in-memory-roster-directory.ts';
import { InMemoryMatchReadRepository } from '../../../modules/matches/src/testing/in-memory-match-read-repository.ts';
import { InMemoryMatchStatisticsTransactionBoundary } from '../../../modules/matches/src/testing/in-memory-match-statistics-transaction.ts';
import { MatchStatisticsContributionRepository } from '../../../modules/matches/src/persistence/statistics-contribution-repository.ts';

export function createReferencePersistenceAdapter({ rosterRevision, rosterMembers, matchViewRevision, matches, contributions = [] }) {
  const roster = new InMemoryRosterDirectory({ revision: rosterRevision, items: rosterMembers });
  const matchReads = new InMemoryMatchReadRepository(matches, matchViewRevision);
  const statisticsTransactions = new InMemoryMatchStatisticsTransactionBoundary({
    canonicalRevisions: new Map(matches.map(match => [match.matchId, match.revision])),
    contributions,
  });
  const statistics = new MatchStatisticsContributionRepository(statisticsTransactions);
  return { roster, matchReads, statistics, statisticsTransactions };
}
