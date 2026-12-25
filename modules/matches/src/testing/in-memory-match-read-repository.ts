/** Synthetic-only adapter for examples and repository-port contract tests. Not durable storage. */
import { canonicalMatchDateFitsRange, compareCanonicalMatchRecency, matchListFilterKey, type CanonicalMatchReadRecord, type MatchListCursor, type MatchListFilters, type MatchReadRepositoryPort, type OpaqueMatchReference, type OpaqueProfileReference, type RepositoryMatchListPage } from '../application.ts';

type CursorPosition = { view: string; revision: string; filterKey: string; nextIndex: number };

export class InMemoryMatchReadRepository implements MatchReadRepositoryPort {
  readonly calls = { list: 0, getById: 0 };
  private records: readonly CanonicalMatchReadRecord[];
  private viewRevision: string;
  private readonly cursors = new Map<string, CursorPosition>();
  private readonly references = new Map<string, string>();
  private readonly referencesByMatchId = new Map<string, string>();
  private nextCursorId = 1;
  private readonly profileReferences = new Map<string, OpaqueProfileReference>();
  private readonly personIdsByProfileReference = new Map<OpaqueProfileReference, string>();

  constructor(records: readonly CanonicalMatchReadRecord[], viewRevision = 'synthetic-view-r3') {
    this.records = records;
    this.viewRevision = viewRevision;
  }

  /** Fixture helper: changing a list revision makes all prior cursors explicitly stale. */
  replaceSnapshot(records: readonly CanonicalMatchReadRecord[], viewRevision: string): void {
    this.records = records;
    this.viewRevision = viewRevision;
  }

  async list(input: { view: string; limit: number; cursor: MatchListCursor | null; filters: MatchListFilters }): Promise<RepositoryMatchListPage | { status: 'invalid-cursor' | 'stale-cursor' }> {
    this.calls.list += 1;
    const filters = input.filters ?? {};
    const ordered = [...this.records].filter(record => {
      if (filters.map !== undefined
        && !(record.map?.status === 'confirmed' && record.map.value.toLowerCase().includes(filters.map))) return false;
      if (filters.outcome !== undefined && record.outcome !== filters.outcome) return false;
      return filters.from === undefined || canonicalMatchDateFitsRange(record, filters.from, filters.to!);
    }).sort(compareCanonicalMatchRecency);
    const filterKey = matchListFilterKey(filters);
    let start = 0;
    if (input.cursor !== null) {
      const position = this.cursors.get(input.cursor);
      if (!position || position.view !== input.view) return { status: 'invalid-cursor' };
      if (position.revision !== this.viewRevision) return { status: 'stale-cursor' };
      if (position.filterKey !== filterKey) return { status: 'stale-cursor' };
      start = position.nextIndex;
    }
    const items = ordered.slice(start, start + input.limit);
    const hasMore = start + input.limit < ordered.length;
    let nextCursor: MatchListCursor | null = null;
    if (hasMore) {
      const token = `repo-cursor-${this.nextCursorId++}`;
      this.cursors.set(token, { view: input.view, revision: this.viewRevision, filterKey, nextIndex: start + input.limit });
      nextCursor = token as MatchListCursor;
    }
    return { status: 'ok', items, nextCursor, viewRevision: this.viewRevision };
  }

  async getById(matchId: string): Promise<CanonicalMatchReadRecord | null> {
    this.calls.getById += 1;
    return this.records.find(record => record.matchId === matchId) ?? null;
  }

  async referenceFor(matchId: string): Promise<OpaqueMatchReference> {
    let reference = this.referencesByMatchId.get(matchId);
    if (!reference) {
      reference = `match-ref-${this.referencesByMatchId.size + 1}`;
      this.referencesByMatchId.set(matchId, reference);
      this.references.set(reference, matchId);
    }
    return reference as OpaqueMatchReference;
  }

  async resolveReference(reference: OpaqueMatchReference): Promise<string | null> {
    return this.references.get(reference) ?? null;
  }

  async profileReferenceFor(personId: string): Promise<OpaqueProfileReference> {
    let reference = this.profileReferences.get(personId);
    if (!reference) {
      reference = `participant-${crypto.randomUUID()}` as OpaqueProfileReference;
      this.profileReferences.set(personId, reference);
      this.personIdsByProfileReference.set(reference, personId);
    }
    return reference;
  }

  async resolveProfileReference(reference: OpaqueProfileReference): Promise<string | null> {
    return this.personIdsByProfileReference.get(reference) ?? null;
  }

  async recordsForPerson(personId: string): Promise<readonly CanonicalMatchReadRecord[]> {
    return this.records.filter(record => record.participants.some(participant => participant.personId === personId)).sort(compareCanonicalMatchRecency);
  }

  async readCanonicalSnapshot() {
    return { viewRevision: this.viewRevision, items: structuredClone(this.records) };
  }
}
