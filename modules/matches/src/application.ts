/** Read use cases for canonical matches. Policy and storage are replaceable private ports. */

import { aggregateMatchStatistics, kyivCalendarBounds } from './domain.ts';
import type { MatchDateFact, MatchScoreFact, PlayerMatchStatistics, StatisticMatchInput } from './domain.ts';

export type MatchOutcome = 'win' | 'draw' | 'loss' | 'unknown' | 'conflicted';
export type MatchReadField = 'result' | 'completeness' | 'map' | 'composition' | 'matchDate' | 'matchFormat' | 'teamDisplayNames' | 'score' | 'concession' | 'historicalPlayerNickname' | 'currentMadNickname' | 'organizationRole' | 'playerStatistics' | 'memberProfile' | 'profileNickname' | 'profileRole' | 'profileAvatar' | 'membershipHistory' | 'matchHistory' | 'profileStatistics';
export type OpaqueProfileReference = string & { readonly __opaqueProfileReference: unique symbol };
export type MatchMembershipPeriodFact = { startsAt: MatchDateFact; endsAt: MatchDateFact | null };

/** Repository-only record. This must never be returned directly to a caller. */
export type CanonicalMatchReadRecord = {
  matchId: string;
  revision: string;
  playedAt: { status: 'confirmed'; value: { instant: string; precision: string }; evidenceRef: string } | { status: 'unknown' } | { status: 'conflicted' };
  matchDate?: MatchDateFact;
  format: { status: 'confirmed'; value: string; evidenceRef: string } | { status: 'unknown' } | { status: 'conflicted' };
  map?: { status: 'confirmed'; value: string; evidenceRef: string } | { status: 'unknown' } | { status: 'conflicted' };
  outcome: MatchOutcome;
  completeness: 'complete' | 'incomplete';
  statistics: 'eligible' | 'excluded' | 'partial' | 'unknown' | 'conflicted';
  teams: { status: 'confirmed'; value: readonly { teamId: string; rosterSize: number; displayName?: { status: 'confirmed'; value: string; evidenceRef: string } | { status: 'unknown' } }[]; evidenceRef: string } | { status: 'unknown' } | { status: 'conflicted' };
  score?: MatchScoreFact;
  concession?: { status: 'confirmed'; teamId: string } | { status: 'unknown' };
  participants: readonly {
    personId: string | null;
    identityStatus: 'confirmed' | 'unknown' | 'conflicted';
    teamId: string | null;
    teamAssignment: 'confirmed' | 'unknown' | 'conflicted';
    membershipAtMatch: 'confirmed' | 'not_member' | 'unknown' | 'conflicted';
    matchNickname?: { status: 'confirmed'; value: string; evidenceRef: string } | { status: 'unknown' };
    currentMadNickname?: { status: 'confirmed'; value: string; evidenceRef: string } | { status: 'unknown' };
    organizationRole?: { status: 'confirmed'; value: string; evidenceRef: string } | { status: 'unknown' };
    avatarRef?: { status: 'confirmed'; value: string; evidenceRef: string } | { status: 'unknown' };
    membershipPeriods?: readonly MatchMembershipPeriodFact[];
    statistics?: PlayerMatchStatistics;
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
  matchDate?:
    | { status: 'confirmed'; precision: 'date-time'; instant: string }
    | { status: 'confirmed'; precision: 'day'; day: string }
    | { status: 'confirmed'; precision: 'month'; month: string }
    | { status: 'confirmed'; precision: 'year'; year: number }
    | { status: 'unknown' };
  matchFormat?: string;
  teams?: { status: 'confirmed'; sides: readonly ({ name: string | null })[] } | { status: 'unknown' };
  score?: { status: 'confirmed'; sides: readonly { score: number }[]; madSide?: 0 | 1 } | { status: 'unknown' };
  concession?: 'confirmed';
  participants?: readonly {
    side: number | null;
    kind: 'member' | 'external' | 'unknown';
    matchNickname?: string | null;
    currentMadNickname?: string | null;
    organizationRole?: string | null;
    profileRef?: string;
    statistics?: {
      kills: number | null; deaths: number | null; assists: number | null; damage: number | null;
      roundsPlayed: number | null; headshotKills: number | null; plusMinus: number | null;
      kast: { status: 'confirmed'; numerator: number; denominator: number; coverage: 'complete' | 'incomplete' } | { status: 'unknown' };
      rating: { status: 'confirmed'; value: number; coverage: 'complete' | 'incomplete' } | { status: 'unknown' };
      accuracy: { status: 'confirmed'; numerator: number; denominator: number; coverage: 'complete' | 'incomplete' } | { status: 'unknown' };
    };
  }[];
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
  profileReferenceFor(personId: string): Promise<OpaqueProfileReference>;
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

const selectableFields: readonly MatchReadField[] = ['result', 'completeness', 'map', 'composition', 'matchDate', 'matchFormat', 'teamDisplayNames', 'score', 'concession', 'historicalPlayerNickname', 'currentMadNickname', 'organizationRole', 'playerStatistics', 'memberProfile'];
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

function projectStatistics(value: PlayerMatchStatistics | undefined): NonNullable<NonNullable<MatchReadProjection['participants']>[number]['statistics']> {
  const count = (key: 'kills' | 'deaths' | 'assists' | 'damage' | 'roundsPlayed' | 'headshotKills') => {
    const number = value?.[key];
    return Number.isSafeInteger(number) && number! >= 0 ? number! : null;
  };
  const metric = (source: { numerator: number; denominator: number; method: string } | undefined) => source && Number.isFinite(source.numerator) && source.numerator >= 0 && Number.isFinite(source.denominator) && source.denominator > 0 && source.method.trim().length > 0
    ? { status: 'confirmed' as const, numerator: source.numerator, denominator: source.denominator, coverage: 'complete' as const }
    : { status: 'unknown' as const };
  const rating = value?.rating && Number.isFinite(value.rating.value) && value.rating.method.trim().length > 0
    ? { status: 'confirmed' as const, value: value.rating.value, coverage: 'complete' as const }
    : { status: 'unknown' as const };
  return {
    kills: count('kills'), deaths: count('deaths'), assists: count('assists'), damage: count('damage'),
    roundsPlayed: count('roundsPlayed'), headshotKills: count('headshotKills'),
    plusMinus: count('kills') !== null && count('deaths') !== null ? count('kills')! - count('deaths')! : null,
    kast: metric(value?.kast), rating, accuracy: metric(value?.accuracy),
  };
}

/** Explicit allowlist projection: extra repository fields and evidence/provenance never cross this boundary. */
function project(record: CanonicalMatchReadRecord, fields: readonly MatchReadField[], profileReferences: ReadonlyMap<string, OpaqueProfileReference> = new Map()): MatchReadProjection {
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
  if (fields.includes('matchDate')) {
    const date = record.matchDate;
    if (date?.status === 'confirmed') {
      if (date.precision === 'date-time' && Number.isFinite(Date.parse(date.instant))) output.matchDate = { status: 'confirmed', precision: date.precision, instant: new Date(date.instant).toISOString() };
      else if (date.precision === 'day' && /^\d{4}-\d{2}-\d{2}$/.test(date.day)) output.matchDate = { status: 'confirmed', precision: date.precision, day: date.day };
      else if (date.precision === 'month' && /^\d{4}-\d{2}$/.test(date.month)) output.matchDate = { status: 'confirmed', precision: date.precision, month: date.month };
      else if (date.precision === 'year' && Number.isInteger(date.year) && date.year > 0) output.matchDate = { status: 'confirmed', precision: date.precision, year: date.year };
      else output.matchDate = { status: 'unknown' };
    } else output.matchDate = { status: 'unknown' };
  }
  if (fields.includes('matchFormat') && record.format.status === 'confirmed' && record.format.value.trim().length > 0 && record.format.value.length <= 40) output.matchFormat = record.format.value.trim();
  if (fields.includes('teamDisplayNames')) {
    const teamData = record.teams;
    if (teamData.status !== 'confirmed' || teamData.value.length !== 2) output.teams = { status: 'unknown' };
    else output.teams = { status: 'confirmed', sides: teamData.value.map(team => ({ name: team.displayName?.status === 'confirmed' && team.displayName.value.trim().length > 0 ? team.displayName.value.trim().slice(0, 80) : null })) };
  }
  if (fields.includes('score')) {
    const score = record.score;
    const scoreTeams = record.teams.status === 'confirmed' ? record.teams.value : null;
    if (score?.status === 'confirmed' && score.sides.length === 2 && score.sides.every(side => Number.isSafeInteger(side.score) && side.score >= 0)
      && scoreTeams?.length === 2 && score.sides.every((side, index) => side.teamId === scoreTeams[index]?.teamId)) {
      const membersByTeam = new Map<string, Set<string>>();
      for (const participant of record.participants) if (participant.personId && participant.identityStatus === 'confirmed' && participant.membershipAtMatch === 'confirmed' && participant.teamAssignment === 'confirmed' && participant.teamId) {
        const members = membersByTeam.get(participant.teamId) ?? new Set<string>();
        members.add(participant.personId);
        membersByTeam.set(participant.teamId, members);
      }
      const madTeams = [...membersByTeam].filter(([, members]) => members.size >= 2);
      const madSide = madTeams.length === 1 ? scoreTeams.findIndex(team => team.teamId === madTeams[0]![0]) : -1;
      output.score = {
        status: 'confirmed', sides: [{ score: score.sides[0]!.score }, { score: score.sides[1]!.score }],
        ...(madSide === 0 || madSide === 1 ? { madSide } : {}),
      };
    } else output.score = { status: 'unknown' };
  }
  if (fields.includes('concession') && record.concession?.status === 'confirmed') output.concession = 'confirmed';
  if (fields.some(field => ['historicalPlayerNickname', 'currentMadNickname', 'organizationRole', 'playerStatistics', 'memberProfile'].includes(field))) {
    output.participants = record.participants.map(participant => {
      const kind = participant.identityStatus !== 'confirmed' ? 'unknown' : participant.membershipAtMatch === 'confirmed' ? 'member' : participant.membershipAtMatch === 'not_member' ? 'external' : 'unknown';
      const confirmedTeams = record.teams.status === 'confirmed' ? record.teams.value : null;
      const side = confirmedTeams && participant.teamAssignment === 'confirmed' && participant.teamId !== null
        ? confirmedTeams.findIndex(team => team.teamId === participant.teamId) : -1;
      const row: NonNullable<MatchReadProjection['participants']>[number] = { side: side >= 0 ? side : null, kind };
      if (fields.includes('historicalPlayerNickname')) {
        if (participant.matchNickname?.status === 'confirmed') row.matchNickname = participant.matchNickname.value.trim().slice(0, 80) || null;
        else row.matchNickname = null;
      }
      if (kind === 'member' && fields.includes('currentMadNickname')) row.currentMadNickname = participant.currentMadNickname?.status === 'confirmed' ? participant.currentMadNickname.value.trim().slice(0, 80) || null : null;
      if (kind === 'member' && fields.includes('organizationRole')) row.organizationRole = participant.organizationRole?.status === 'confirmed' ? participant.organizationRole.value.trim().slice(0, 80) || null : null;
      if (kind === 'member' && fields.includes('memberProfile') && participant.personId) {
        const reference = profileReferences.get(participant.personId);
        if (reference) row.profileRef = reference;
      }
      if (fields.includes('playerStatistics') && kind !== 'unknown') {
        row.statistics = projectStatistics(participant.statistics);
      }
      return row;
    });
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
    const profileReferences = new Map<string, OpaqueProfileReference>();
    if (page.status === 'ok') {
      try {
        references = await Promise.all(page.items.map(record => this.matches.referenceFor(record.matchId)));
        if (initial.fields.includes('memberProfile')) {
          for (const participant of page.items.flatMap(record => record.participants)) {
            if (participant.personId && participant.identityStatus === 'confirmed' && participant.membershipAtMatch === 'confirmed') {
              profileReferences.set(participant.personId, await this.matches.profileReferenceFor(participant.personId));
            }
          }
        }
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
      items: page.items.map((record, index) => ({ cardRef: references[index]!, revision: record.revision, fields: project(record, initial.fields, profileReferences) })),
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
    const profileReferences = new Map<string, OpaqueProfileReference>();
    try {
      record = await this.matches.getById(matchId);
      if (record && initial.fields.includes('memberProfile')) {
        for (const participant of record.participants) if (participant.personId && participant.identityStatus === 'confirmed' && participant.membershipAtMatch === 'confirmed') {
          profileReferences.set(participant.personId, await this.matches.profileReferenceFor(participant.personId));
        }
      }
    } catch {
      return { status: 'not-found' };
    }
    const current = await this.authorize(() => this.access.authorizeCard(context, matchId));
    if (!current || current.accessRevision !== initial.accessRevision || !sameFields(current.fields, initial.fields) || record === null) return { status: 'not-found' };
    return { status: 'found', projectionContext: projectionContext(context, initial.accessRevision, initial.fields), revision: record.revision, fields: project(record, initial.fields, profileReferences) };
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
