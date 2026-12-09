/** Synthetic-only adapter for examples and repository-port contract tests. Not durable storage. */
import type { CanonicalMatchReadRecord, MatchListCursor, MatchReadRepositoryPort, RepositoryMatchListPage } from '../application.ts';

type CursorPosition = { view: string; revision: string; nextIndex: number };

export class InMemoryMatchReadRepository implements MatchReadRepositoryPort {
  readonly calls = { list: 0, getById: 0 };
  private records: readonly CanonicalMatchReadRecord[];
  private viewRevision: string;
  private readonly cursors = new Map<string, CursorPosition>();
  private nextCursorId = 1;

  constructor(records: readonly CanonicalMatchReadRecord[], viewRevision = 'synthetic-view-r3') {
    this.records = records;
    this.viewRevision = viewRevision;
  }

  /** Fixture helper: changing a list revision makes all prior cursors explicitly stale. */
  replaceSnapshot(records: readonly CanonicalMatchReadRecord[], viewRevision: string): void {
    this.records = records;
    this.viewRevision = viewRevision;
  }

  async list(input: { view: string; limit: number; cursor: MatchListCursor | null }): Promise<RepositoryMatchListPage | { status: 'invalid-cursor' | 'stale-cursor' }> {
    this.calls.list += 1;
    const ordered = [...this.records].sort((a, b) => a.matchId.localeCompare(b.matchId));
    let start = 0;
    if (input.cursor !== null) {
      const position = this.cursors.get(input.cursor);
      if (!position || position.view !== input.view) return { status: 'invalid-cursor' };
      if (position.revision !== this.viewRevision) return { status: 'stale-cursor' };
      start = position.nextIndex;
    }
    const items = ordered.slice(start, start + input.limit);
    const hasMore = start + input.limit < ordered.length;
    let nextCursor: MatchListCursor | null = null;
    if (hasMore) {
      const token = `repo-cursor-${this.nextCursorId++}`;
      this.cursors.set(token, { view: input.view, revision: this.viewRevision, nextIndex: start + input.limit });
      nextCursor = token as MatchListCursor;
    }
    return { status: 'ok', items, nextCursor, viewRevision: this.viewRevision };
  }

  async getById(matchId: string): Promise<CanonicalMatchReadRecord | null> {
    this.calls.getById += 1;
    return this.records.find(record => record.matchId === matchId) ?? null;
  }
}
