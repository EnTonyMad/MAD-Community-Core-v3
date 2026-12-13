/** Synthetic-only reference transaction boundary; it does not prove database durability or isolation. */
import type {
  MatchPersistenceTransactionBoundaryPort,
  MatchPersistenceTransactionPort,
  MatchStatisticsContribution,
} from '../persistence/statistics-contribution-repository.ts';

export class InMemoryMatchStatisticsTransactionBoundary implements MatchPersistenceTransactionBoundaryPort {
  private canonicalRevisions: Map<string, string>;
  private contributions: MatchStatisticsContribution[];
  private transactionTail: Promise<void> = Promise.resolve();

  constructor(input: {
    canonicalRevisions: ReadonlyMap<string, string>;
    contributions?: readonly MatchStatisticsContribution[];
  }) {
    this.canonicalRevisions = new Map(input.canonicalRevisions);
    this.contributions = [...structuredClone(input.contributions ?? [])];
  }

  /** Test seam for changing a canonical revision independently of the statistics owner. */
  setCanonicalRevision(matchId: string, revision: string): void {
    this.canonicalRevisions.set(matchId, revision);
  }

  async snapshot(): Promise<{ canonicalRevisions: ReadonlyMap<string, string>; contributions: readonly MatchStatisticsContribution[] }> {
    return {
      canonicalRevisions: new Map(this.canonicalRevisions),
      contributions: structuredClone(this.contributions),
    };
  }

  async run<T>(work: (transaction: MatchPersistenceTransactionPort) => Promise<T>): Promise<T> {
    let release!: () => void;
    const previous = this.transactionTail;
    this.transactionTail = new Promise<void>(resolve => { release = resolve; });
    await previous;
    const draft = structuredClone(this.contributions);
    const transaction: MatchPersistenceTransactionPort = {
      canonicalRevision: async matchId => this.canonicalRevisions.get(matchId) ?? null,
      contributionsForMatch: async matchId => structuredClone(draft.filter(item => item.canonicalMatchId === matchId)),
      contributionsForPerson: async personId => structuredClone(draft.filter(item => item.personId === personId)),
      replaceContributionsForMatch: async (matchId, expectedRevision, next) => {
        if (this.canonicalRevisions.get(matchId) !== expectedRevision) return 'conflict';
        const unrelated = draft.filter(item => item.canonicalMatchId !== matchId);
        draft.splice(0, draft.length, ...unrelated, ...structuredClone(next));
        return 'replaced';
      },
    };
    try {
      const result = await work(transaction);
      this.contributions = draft;
      return result;
    } finally {
      release();
    }
  }
}
