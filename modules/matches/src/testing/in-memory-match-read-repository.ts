/** Synthetic-only adapter for executable examples and port contract tests. Not durable storage. */
import type { MatchCard, MatchListItem, MatchReadRepositoryPort } from '../application.ts';

export class InMemoryMatchReadRepository implements MatchReadRepositoryPort {
  readonly calls = { list: 0, getById: 0 };
  private readonly cards: ReadonlyMap<string, MatchCard>;

  constructor(cards: readonly MatchCard[]) {
    this.cards = new Map(cards.map(card => [card.matchId, card]));
  }

  async list(input: { limit: number; cursor: string | null }) {
    this.calls.list += 1;
    const ordered = [...this.cards.values()].sort((a, b) => a.matchId.localeCompare(b.matchId));
    const start = input.cursor === null ? 0 : ordered.findIndex(card => card.matchId === input.cursor) + 1;
    const items: MatchListItem[] = ordered.slice(start, start + input.limit).map(({ matchId, revision, playedAt, format, outcome, completeness, statistics }) => ({ matchId, revision, playedAt, format, outcome, completeness, statistics }));
    const last = ordered[start + input.limit - 1];
    return {
      items,
      nextCursor: start + input.limit < ordered.length && last ? last.matchId : null,
      viewRevision: 'synthetic-view-r3',
      watermark: 'synthetic-watermark-r3',
    };
  }

  async getById(matchId: string): Promise<MatchCard | null> {
    this.calls.getById += 1;
    return this.cards.get(matchId) ?? null;
  }
}
