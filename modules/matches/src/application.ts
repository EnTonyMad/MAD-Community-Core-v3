/** Read use cases for canonical matches. Policy and storage are replaceable ports. */

export type Evidence<T> =
  | { status: 'confirmed'; value: T; evidenceRef: string }
  | { status: 'unknown' }
  | { status: 'conflicted' };

export type MatchListItem = {
  matchId: string;
  revision: string;
  playedAt: Evidence<{ instant: string; precision: string }>;
  format: Evidence<string>;
  outcome: 'win' | 'draw' | 'loss' | 'unknown' | 'conflicted';
  completeness: 'complete' | 'incomplete';
  statistics: 'eligible' | 'excluded' | 'partial' | 'unknown' | 'conflicted';
};

export type MatchCard = MatchListItem & {
  teams: Evidence<readonly { teamId: string; rosterSize: number }[]>;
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
};

/** Principal context comes from a trusted composition boundary, never a caller-supplied role. */
export type MatchReadContext = { principalId: string; sessionId: string };

export interface MatchReadAccessPort {
  authorizeList(context: MatchReadContext): Promise<{ allowed: boolean; accessRevision: string }>;
  authorizeCard(context: MatchReadContext, matchId: string): Promise<{ allowed: boolean; accessRevision: string }>;
}

export interface MatchReadRepositoryPort {
  /** Must be bounded and stable ordered, including an opaque-ID tie-breaker. */
  list(input: { limit: number; cursor: string | null }): Promise<{
    items: readonly MatchListItem[];
    nextCursor: string | null;
    viewRevision: string;
    watermark: string | null;
  }>;
  getById(matchId: string): Promise<MatchCard | null>;
}

export type ListMatchesResult =
  | { status: 'ok'; items: readonly MatchListItem[]; nextCursor: string | null; viewRevision: string; watermark: string | null; accessRevision: string }
  | { status: 'restricted' }
  | { status: 'invalid-query' };

export type MatchCardResult =
  | { status: 'found'; match: MatchCard; accessRevision: string }
  /** Denial and absent ID intentionally have the same observable result. */
  | { status: 'not-found' };

export class MatchReadApplication {
  private readonly access: MatchReadAccessPort;
  private readonly matches: MatchReadRepositoryPort;

  constructor(access: MatchReadAccessPort, matches: MatchReadRepositoryPort) {
    this.access = access;
    this.matches = matches;
  }

  async list(context: MatchReadContext, input: { limit: number; cursor?: string | null }): Promise<ListMatchesResult> {
    const decision = await this.access.authorizeList(context);
    if (!decision.allowed) return { status: 'restricted' };
    if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 100) return { status: 'invalid-query' };
    const page = await this.matches.list({ limit: input.limit, cursor: input.cursor ?? null });
    return { status: 'ok', ...page, accessRevision: decision.accessRevision };
  }

  async card(context: MatchReadContext, matchId: string): Promise<MatchCardResult> {
    const decision = await this.access.authorizeCard(context, matchId);
    if (!decision.allowed) return { status: 'not-found' };
    const match = await this.matches.getById(matchId);
    if (match === null) return { status: 'not-found' };
    return { status: 'found', match, accessRevision: decision.accessRevision };
  }
}
