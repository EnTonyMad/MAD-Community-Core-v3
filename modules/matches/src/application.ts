/** Read use cases for canonical matches. Policy and storage are replaceable private ports. */

export type MatchOutcome = 'win' | 'draw' | 'loss' | 'unknown' | 'conflicted';
export type MatchReadField = 'result' | 'completeness' | 'map' | 'composition';

/** Repository-only record. This must never be returned directly to a caller. */
export type CanonicalMatchReadRecord = {
  matchId: string;
  revision: string;
  playedAt: { status: 'confirmed'; value: { instant: string; precision: string }; evidenceRef: string } | { status: 'unknown' } | { status: 'conflicted' };
  format: { status: 'confirmed'; value: string; evidenceRef: string } | { status: 'unknown' } | { status: 'conflicted' };
  map?: { status: 'confirmed'; value: string; evidenceRef: string } | { status: 'unknown' } | { status: 'conflicted' };
  outcome: MatchOutcome;
  completeness: 'complete' | 'incomplete';
  statistics: 'eligible' | 'excluded' | 'partial' | 'unknown' | 'conflicted';
  teams: { status: 'confirmed'; value: readonly { teamId: string; rosterSize: number }[]; evidenceRef: string } | { status: 'unknown' } | { status: 'conflicted' };
  participants: readonly {
    personId: string | null;
    identityStatus: 'confirmed' | 'unknown' | 'conflicted';
    teamId: string | null;
    teamAssignment: 'confirmed' | 'unknown' | 'conflicted';
    membershipAtMatch: 'confirmed' | 'not_member' | 'unknown' | 'conflicted';
  }[];
  sourceAssociations: readonly {
    sourceId: string;
    sourceRecordId: string;
    sourceRecordVersion: string | null;
    payloadDigest: `sha256:${string}`;
  }[];
  /** Unknown repository extensions are intentionally tolerated but never projected. */
  [privateField: string]: unknown;
};

/** Deliberately small presentation projection; it has no person, match, source, or evidence IDs. */
export type MatchReadProjection = {
  result?: Exclude<MatchOutcome, 'conflicted'>;
  completeness?: 'complete' | 'incomplete';
  map?: { status: 'confirmed'; name: string } | { status: 'unknown' };
  composition?: { status: 'confirmed'; sides: readonly { participantCount: number }[] } | { status: 'unknown' };
};

export type MatchReadContext = { principalId: string; sessionId: string };

export type MatchReadDecision =
  | { allowed: true; accessRevision: string; fields: readonly MatchReadField[] }
  | { allowed: false; accessRevision: string };

export interface MatchReadAccessPort {
  /** Reads current server-side grants and the audience allowed for this query. */
  authorizeList(context: MatchReadContext): Promise<MatchReadDecision>;
  authorizeCard(context: MatchReadContext, matchId: string): Promise<MatchReadDecision>;
}

export type MatchListCursor = string & { readonly __matchListCursor: unique symbol };
export type MatchListView = 'canonical-match-list-v1';
export type OpaqueMatchReference = string & { readonly __opaqueMatchReference: unique symbol };

export type RepositoryMatchListPage = {
  status: 'ok';
  items: readonly CanonicalMatchReadRecord[];
  nextCursor: MatchListCursor | null;
  /** Private to this repository port; cursor tokens are bound to it and the fixed view. */
  viewRevision: string;
};

export interface MatchReadRepositoryPort {
  /** Stable order with opaque match ID tie-break; cursor wire form stays private to the adapter. */
  list(input: { view: MatchListView; limit: number; cursor: MatchListCursor | null }): Promise<
    RepositoryMatchListPage | { status: 'invalid-cursor' | 'stale-cursor' }
  >;
  getById(matchId: string): Promise<CanonicalMatchReadRecord | null>;
  /** A navigation reference is not a grant: every resolution is followed by normal Access checks. */
  referenceFor(matchId: string): Promise<OpaqueMatchReference>;
  resolveReference(reference: OpaqueMatchReference): Promise<string | null>;
}

export type MatchListResult =
  | { status: 'ok'; projectionContext: string; items: readonly { cardRef: OpaqueMatchReference; revision: string; fields: MatchReadProjection }[]; nextCursor: MatchListCursor | null }
  | { status: 'restricted' }
  | { status: 'internal-error' }
  | { status: 'invalid-query' }
  | { status: 'invalid-cursor' | 'stale-cursor' };

export type MatchCardResult =
  | { status: 'found'; projectionContext: string; revision: string; fields: MatchReadProjection }
  /** Denial, stale authorization, and absence intentionally have the same result. */
  | { status: 'not-found' };

const selectableFields: readonly MatchReadField[] = ['result', 'completeness', 'map', 'composition'];
const projectionContexts = new Map<string, string>();

/** Random stable-per-process tag for a granted field set; never encodes Access revision or a client grant. */
function projectionContext(context: MatchReadContext, accessRevision: string, fields: readonly MatchReadField[]): string {
  const key = [context.principalId, context.sessionId, accessRevision, ...fields].join('\u0000');
  let token = projectionContexts.get(key);
  if (!token) {
    token = globalThis.crypto.randomUUID();
    if (projectionContexts.size >= 2048) projectionContexts.delete(projectionContexts.keys().next().value!);
    projectionContexts.set(key, token);
  }
  return token;
}

function normalizeFields(decision: MatchReadDecision): readonly MatchReadField[] | null {
  if (!decision.allowed || typeof decision.accessRevision !== 'string' || decision.accessRevision.length === 0 || !Array.isArray(decision.fields)) return null;
  const fields = [...new Set(decision.fields.filter((field): field is MatchReadField => selectableFields.includes(field)))].sort();
  return fields.length > 0 ? fields : null;
}

function sameFields(a: readonly MatchReadField[], b: readonly MatchReadField[]): boolean {
  return a.length === b.length && a.every((field, index) => field === b[index]);
}

/** Explicit allowlist projection: extra repository fields and evidence/provenance never cross this boundary. */
function project(record: CanonicalMatchReadRecord, fields: readonly MatchReadField[]): MatchReadProjection {
  const output: MatchReadProjection = {};
  // Conflict/review state is service data (C3); it is retained in the canonical record but not disclosed here.
  if (fields.includes('result') && record.outcome !== 'conflicted') output.result = record.outcome;
  if (fields.includes('completeness')) output.completeness = record.completeness;
  if (fields.includes('map')) {
    const map = record.map;
    if (map?.status === 'confirmed' && typeof map.value === 'string' && map.value.trim().length > 0 && map.value.length <= 80) {
      output.map = { status: 'confirmed', name: map.value.trim() };
    } else if (map?.status === 'unknown') output.map = { status: 'unknown' };
  }
  if (fields.includes('composition')) {
    const teams = record.teams;
    if (teams.status === 'confirmed') {
      const sides = teams.value.map(team => team.rosterSize);
      if (sides.length === 2 && sides.every(count => Number.isSafeInteger(count) && count >= 0)) {
        output.composition = { status: 'confirmed', sides: sides.map(participantCount => ({ participantCount })) };
      } else output.composition = { status: 'unknown' };
    } else if (teams.status === 'unknown') output.composition = { status: 'unknown' };
  }
  return output;
}

export class MatchReadApplication {
  private readonly access: MatchReadAccessPort;
  private readonly matches: MatchReadRepositoryPort;

  constructor(access: MatchReadAccessPort, matches: MatchReadRepositoryPort) {
    this.access = access;
    this.matches = matches;
  }

  async list(context: MatchReadContext, input: { limit: number; cursor?: MatchListCursor | null }): Promise<MatchListResult> {
    const initial = await this.authorize(() => this.access.authorizeList(context));
    if (!initial) return { status: 'restricted' };
    if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 100) return { status: 'invalid-query' };

    let page: RepositoryMatchListPage | { status: 'invalid-cursor' | 'stale-cursor' };
    try {
      page = await this.matches.list({ view: 'canonical-match-list-v1', limit: input.limit, cursor: input.cursor ?? null });
    } catch {
      return { status: 'internal-error' };
    }
    let references: OpaqueMatchReference[] = [];
    if (page.status === 'ok') {
      try {
        references = await Promise.all(page.items.map(record => this.matches.referenceFor(record.matchId)));
      } catch {
        return { status: 'internal-error' };
      }
    }
    const current = await this.authorize(() => this.access.authorizeList(context));
    if (!current || current.accessRevision !== initial.accessRevision || !sameFields(current.fields, initial.fields)) return { status: 'restricted' };
    if (page.status !== 'ok') return { status: page.status };
    return {
      status: 'ok',
      projectionContext: projectionContext(context, initial.accessRevision, initial.fields),
      items: page.items.map((record, index) => ({ cardRef: references[index]!, revision: record.revision, fields: project(record, initial.fields) })),
      nextCursor: page.nextCursor,
    };
  }

  async card(context: MatchReadContext, reference: OpaqueMatchReference): Promise<MatchCardResult> {
    let matchId: string | null;
    try {
      matchId = await this.matches.resolveReference(reference);
    } catch {
      return { status: 'not-found' };
    }
    if (matchId === null) return { status: 'not-found' };
    const initial = await this.authorize(() => this.access.authorizeCard(context, matchId));
    if (!initial) return { status: 'not-found' };
    let record: CanonicalMatchReadRecord | null;
    try {
      record = await this.matches.getById(matchId);
    } catch {
      return { status: 'not-found' };
    }
    const current = await this.authorize(() => this.access.authorizeCard(context, matchId));
    if (!current || current.accessRevision !== initial.accessRevision || !sameFields(current.fields, initial.fields) || record === null) return { status: 'not-found' };
    return { status: 'found', projectionContext: projectionContext(context, initial.accessRevision, initial.fields), revision: record.revision, fields: project(record, initial.fields) };
  }

  private async authorize(check: () => Promise<MatchReadDecision>): Promise<{ accessRevision: string; fields: readonly MatchReadField[] } | null> {
    try {
      const decision = await check();
      const fields = normalizeFields(decision);
      return fields ? { accessRevision: decision.accessRevision, fields } : null;
    } catch {
      return null;
    }
  }
}
