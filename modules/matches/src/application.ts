/** Read use cases for canonical matches. Policy and storage are replaceable private ports. */

import { aggregateMatchStatistics, kyivCalendarBounds, kyivCalendarRangeBounds } from './domain.ts';
import type { MatchDateFact, MatchScoreFact, PlayerMatchStatistics, StatisticMatchInput } from './domain.ts';

export type MatchOutcome = 'win' | 'draw' | 'loss' | 'unknown' | 'conflicted';
export type MatchReadField = 'result' | 'completeness' | 'map' | 'composition' | 'matchDate' | 'matchFormat' | 'teamDisplayNames' | 'score' | 'concession' | 'historicalPlayerNickname' | 'currentMadNickname' | 'organizationRole' | 'playerStatistics' | 'memberProfile' | 'profileNickname' | 'profileRole' | 'profileAvatar' | 'membershipHistory' | 'matchHistory' | 'profileStatistics';
export type OpaqueProfileReference = string & { readonly __opaqueProfileReference: unique symbol };
export type MatchMembershipPeriodFact = { startsAt: MatchDateFact; endsAt: MatchDateFact | null };

/** Repository-only record. This must never be returned directly to a caller. */
export type CanonicalMatchReadRecord = {
  matchId: string;
  revision: string;
  /** Canonical importer classification of MAD/CS2/concession scope, independent of outcome. */
  statisticalScope: 'eligible' | 'excluded' | 'unknown' | 'conflicted';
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

/** Private immutable read snapshot for server-side, non-player archive summaries. */
export type CanonicalMatchReadSnapshot = {
  viewRevision: string;
  items: readonly CanonicalMatchReadRecord[];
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
  resolveProfileReference(reference: OpaqueProfileReference): Promise<string | null>;
  recordsForPerson(personId: string): Promise<readonly CanonicalMatchReadRecord[]>;
  /** Optional so repositories without a stable canonical snapshot fail closed for archive summaries. */
  readCanonicalSnapshot?(): Promise<CanonicalMatchReadSnapshot>;
}

export type MatchArchiveSummary = {
  period: MatchProfilePeriod;
  from?: string;
  to?: string;
  /** Visible eligible records whose date is unknown/ambiguous for this selection. */
  dateUncertainMatches: number;
  eligibleMatches: number;
  knownOutcomeMatches: number;
  unknownOutcomeMatches: number;
  confirmedOutcomes: { wins: number; draws: number; losses: number };
  winPercent: number | null;
  metrics: { kd: 'unknown'; adr: 'unknown'; headshotPercent: 'unknown'; rating: 'unknown' };
  coverage: 'unknown';
  /** Per-match maximum from the same authorized canonical snapshot; current display names require their grant. */
  maximumKills: { status: 'unknown' } | { status: 'confirmed'; kills: number; holders: readonly string[]; coverage: 'unknown' };
  /** Pairs are emitted only when current display names are granted and five distinct eligible matches are visible. */
  chemistry?: readonly {
    members: readonly [string, string];
    eligibleMatches: number;
    confirmedOutcomes: { wins: number; draws: number; losses: number };
    unknownOutcomeMatches: number;
    winPercent: number | null;
    coverage: 'unknown';
  }[];
};
export type MatchArchiveSummaryResult =
  | { status: 'ok'; value: MatchArchiveSummary }
  | { status: 'restricted' | 'internal-error' | 'invalid-period' };

export type MatchListResult =
  | { status: 'ok'; projectionContext: string; items: readonly { cardRef: OpaqueMatchReference; revision: string; fields: MatchReadProjection }[]; nextCursor: MatchListCursor | null }
  | { status: 'restricted' }
  | { status: 'internal-error' }
  | { status: 'invalid-query' }
  | { status: 'invalid-cursor' | 'stale-cursor' };

/** Trusted service filter. The HTTP list contract does not accept these fields. */
export type MatchArchiveDateFilter = { kind: 'range'; from: string; to: string } | { kind: 'unknown' };

type DateFilterPosition = { cursor: MatchListCursor | null; offset: number };
type DateFilterContinuation = DateFilterPosition & {
  scope: string;
  accessRevision: string;
  viewRevision: string;
  expiresAt: number;
};
const dateFilterBatch = 32;
const dateFilterMaxBatches = 8;
const dateFilterCursorCapacity = 2048;
const dateFilterCursorLifetimeMs = 5 * 60_000;

export type MatchCardResult =
  | { status: 'found'; projectionContext: string; revision: string; fields: MatchReadProjection }
  /** Denial, stale authorization, and absence intentionally have the same result. */
  | { status: 'not-found' };

export type MatchProfilePeriod = 'all' | 'current-month' | 'current-year' | 'custom';
export type MatchProfileStatistics = Omit<ReturnType<typeof aggregateMatchStatistics>, 'rating'> & { rating: { status: 'unknown' } | { status: 'confirmed'; value: number; coverage: 'complete' | 'incomplete' } };
export type MatchProfileProjection = {
  nickname?: string | null;
  role?: string | null;
  avatar?: string | null;
  history?: readonly { date?: NonNullable<MatchReadProjection['matchDate']>; result?: MatchOutcome | null; map?: NonNullable<MatchReadProjection['map']> }[];
  membershipHistory?: 'unknown' | readonly { from: NonNullable<MatchReadProjection['matchDate']>; to: NonNullable<MatchReadProjection['matchDate']> | null }[];
  statistics?: MatchProfileStatistics;
};
export type MatchProfileResult = { status: 'found'; projectionContext: string; fields: MatchProfileProjection } | { status: 'not-found' | 'invalid-period' | 'internal-error' };

const selectableFields: readonly MatchReadField[] = ['result', 'completeness', 'map', 'composition', 'matchDate', 'matchFormat', 'teamDisplayNames', 'score', 'concession', 'historicalPlayerNickname', 'currentMadNickname', 'organizationRole', 'playerStatistics', 'memberProfile', 'profileNickname', 'profileRole', 'profileAvatar', 'membershipHistory', 'matchHistory', 'profileStatistics'];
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

function validCalendarDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

type DateWindow = { from: number; to: number; point: boolean };

/** Conservative UTC interval for each stored date precision; coarse dates use Kyiv calendar days. */
function dateWindow(value: MatchDateFact | undefined): DateWindow | null {
  if (!value || value.status !== 'confirmed') return null;
  if (value.precision === 'date-time') {
    const parts = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?Z$/.exec(value.instant);
    if (!parts || !validCalendarDay(parts[1]!) || Number(parts[2]) > 23 || Number(parts[3]) > 59 || Number(parts[4]) > 59) return null;
    const from = Date.parse(value.instant);
    return Number.isFinite(from) ? { from, to: from, point: true } : null;
  }
  let fromDay: string;
  let toDay: string;
  if (value.precision === 'day') {
    if (!validCalendarDay(value.day)) return null;
    fromDay = value.day;
    const next = new Date(`${value.day}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    toDay = next.toISOString().slice(0, 10);
  } else if (value.precision === 'month') {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(value.month)) return null;
    const [year, month] = value.month.split('-').map(Number);
    fromDay = `${value.month}-01`;
    toDay = month === 12 ? `${year! + 1}-01-01` : `${year}-${String(month! + 1).padStart(2, '0')}-01`;
  } else {
    if (!Number.isInteger(value.year) || value.year < 1 || value.year >= 9999) return null;
    fromDay = `${value.year}-01-01`;
    toDay = `${value.year + 1}-01-01`;
  }
  const bounds = kyivCalendarRangeBounds(fromDay, toDay);
  return bounds ? { from: Date.parse(bounds.from), to: Date.parse(bounds.to), point: false } : null;
}

/** Match dates count only when their whole known interval is inside one confirmed membership period. */
function hasConfirmedMembershipForDate(
  matchDate: MatchDateFact | undefined,
  periods: readonly MatchMembershipPeriodFact[] | undefined,
): boolean {
  const match = dateWindow(matchDate);
  if (!match || !periods?.length) return false;
  const containing = periods.filter(period => {
    const start = dateWindow(period.startsAt);
    if (!start) return false;
    // A coarse start could have occurred anywhere in that interval: use its exclusive upper bound.
    const earliestCertainStart = start.point ? start.from : start.to;
    const end = period.endsAt === null ? null : dateWindow(period.endsAt);
    if (period.endsAt !== null && !end) return false;
    // A coarse end could have occurred at its first instant: use its lower bound as exclusive end.
    const latestCertainEnd = end === null ? Number.POSITIVE_INFINITY : end.from;
    return match.point
      ? match.from >= earliestCertainStart && match.from < latestCertainEnd
      : match.from >= earliestCertainStart && match.to <= latestCertainEnd;
  });
  return containing.length === 1;
}

function dateWithinRange(value: MatchDateFact | undefined, bounds: { from: string; to: string } | null): boolean {
  if (!bounds) return true;
  const window = dateWindow(value);
  if (!window) return false;
  const from = Date.parse(bounds.from);
  const to = Date.parse(bounds.to);
  return window.point ? window.from >= from && window.from < to : window.from >= from && window.to <= to;
}

function dateMayOverlapRange(value: MatchDateFact | undefined, bounds: { from: string; to: string }): boolean {
  const window = dateWindow(value);
  if (!window) return true;
  const from = Date.parse(bounds.from);
  const to = Date.parse(bounds.to);
  return window.point ? window.from >= from && window.from < to : window.from < to && window.to > from;
}

function periodBounds(input: { period: MatchProfilePeriod; from?: string; to?: string; now?: string }): { from: string; to: string } | null | 'invalid' {
  if (!['all', 'current-month', 'current-year', 'custom'].includes(input.period)) return 'invalid';
  if (input.period === 'all') return input.from === undefined && input.to === undefined ? null : 'invalid';
  if (input.period === 'current-month' || input.period === 'current-year') {
    return input.from === undefined && input.to === undefined
      ? kyivCalendarBounds(input.now ?? new Date().toISOString(), input.period)
      : 'invalid';
  }
  if (!input.from || !input.to) return 'invalid';
  const bounds = kyivCalendarRangeBounds(input.from, input.to);
  return bounds ?? 'invalid';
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
      else if (date.precision === 'day' && validCalendarDay(date.day)) output.matchDate = { status: 'confirmed', precision: 'day', day: date.day };
      else if (date.precision === 'month' && /^\d{4}-(0[1-9]|1[0-2])$/.test(date.month)) output.matchDate = { status: 'confirmed', precision: 'month', month: date.month };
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

  private readonly dateFilterCursors = new Map<MatchListCursor, DateFilterContinuation>();

  constructor(access: MatchReadAccessPort, matches: MatchReadRepositoryPort) {
    this.access = access;
    this.matches = matches;
  }

  /** Counts unique, current, eligible MAD matches from the repository snapshot, never profile rows. */
  async archiveSummary(context: MatchReadContext, input: { period: MatchProfilePeriod; from?: string; to?: string; now?: string } = { period: 'all' }): Promise<MatchArchiveSummaryResult> {
    const bounds = periodBounds(input);
    if (bounds === 'invalid') return { status: 'invalid-period' };
    const required = ['result', 'completeness', 'playerStatistics'] as const;
    const listDecision = await this.authorize(() => this.access.authorizeList(context));
    if (!listDecision || required.some(field => !listDecision.fields.includes(field))
      || (bounds && !listDecision.fields.includes('matchDate'))) return { status: 'restricted' };
    if (!this.matches.readCanonicalSnapshot) return { status: 'internal-error' };

    const decisionsFor = async (record: CanonicalMatchReadRecord) => {
      try {
        const decision = await this.access.authorizeCard(context, record.matchId);
        return {
          accessRevision: decision.accessRevision,
          fields: normalizeFields(decision),
        };
      } catch {
        return null;
      }
    };
    const sameDecision = (a: { accessRevision: string; fields: readonly MatchReadField[] | null } | null,
      b: { accessRevision: string; fields: readonly MatchReadField[] | null } | null) => !!a && !!b
      && a.accessRevision === b.accessRevision
      && ((a.fields === null && b.fields === null) || (a.fields !== null && b.fields !== null && sameFields(a.fields, b.fields)));

    try {
      const first = await this.matches.readCanonicalSnapshot();
      const canonical = new Map<string, CanonicalMatchReadRecord>();
      for (const record of first.items) {
        if (!record.matchId || !record.revision) return { status: 'internal-error' };
        const prior = canonical.get(record.matchId);
        if (prior && (prior.revision !== record.revision || JSON.stringify(prior) !== JSON.stringify(record))) return { status: 'internal-error' };
        canonical.set(record.matchId, record);
      }
      const records = [...canonical.values()];
      const initialCardAccess = await Promise.all(records.map(decisionsFor));
      if (initialCardAccess.some(decision => !decision || decision.accessRevision !== listDecision.accessRevision)) return { status: 'restricted' };

      const second = await this.matches.readCanonicalSnapshot();
      const sameSnapshot = first.viewRevision.length > 0 && first.viewRevision === second.viewRevision
        && first.items.length === second.items.length
        && first.items.every((record, index) => record.matchId === second.items[index]?.matchId && record.revision === second.items[index]?.revision);
      if (!sameSnapshot) return { status: 'restricted' };

      const finalCardAccess = await Promise.all(records.map(decisionsFor));
      if (finalCardAccess.some((decision, index) => !sameDecision(initialCardAccess[index]!, decision))) return { status: 'restricted' };
      const currentList = await this.authorize(() => this.access.authorizeList(context));
      if (!currentList || currentList.accessRevision !== listDecision.accessRevision || !sameFields(currentList.fields, listDecision.fields)) return { status: 'restricted' };

      let dateUncertainMatches = 0;
      let eligibleMatches = 0;
      let wins = 0;
      let draws = 0;
      let losses = 0;
      const maximumKillCandidates: { personId: string; kills: number; nickname: string }[] = [];
      const pairMatches = new Map<string, { names: readonly [string, string]; outcomes: { win: number; draw: number; loss: number; unknown: number }; matches: Set<string> }>();
      let maximumKillFieldsAvailable = true;
      let chemistryNamesAvailable = false;
      for (const [index, record] of records.entries()) {
        const fields = finalCardAccess[index]?.fields;
        if (!fields || !required.every(field => fields.includes(field)) || record.statisticalScope !== 'eligible') continue;
        // Period membership and the uncertainty count can both disclose a protected date.
        const canReadDate = currentList.fields.includes('matchDate') && fields.includes('matchDate');
        if (bounds) {
          if (!canReadDate) continue;
          if (!dateWithinRange(record.matchDate, bounds)) {
            if (dateMayOverlapRange(record.matchDate, bounds)) dateUncertainMatches++;
            continue;
          }
        } else if (canReadDate && dateWindow(record.matchDate) === null) {
          dateUncertainMatches++;
        }
        eligibleMatches++;
        if (record.outcome === 'win') wins++;
        if (record.outcome === 'draw') draws++;
        if (record.outcome === 'loss') losses++;

        const gameStatisticsAvailable = record.statistics === 'eligible' || record.statistics === 'partial';
        // F06: calculate from current canonical per-match contributions. If identity or
        // statistics are not granted for a visible eligible card, do not infer a maximum.
        // Unknown outcomes remain in the archive's unknown bucket, but cannot supply
        // gameplay records such as a maximum-kills value.
        if (gameStatisticsAvailable) {
          if (!fields.includes('playerStatistics') || !fields.includes('currentMadNickname')) {
            maximumKillFieldsAvailable = false;
          } else {
            const matchKillRows = new Map<string, { kills: number; nickname: string }>();
            const conflictingPeople = new Set<string>();
            for (const participant of record.participants) {
              if (participant.identityStatus !== 'confirmed' || participant.membershipAtMatch !== 'confirmed'
                || participant.teamAssignment !== 'confirmed' || !participant.personId) continue;
              const kills = participant.statistics?.kills;
              const nickname = participant.currentMadNickname?.status === 'confirmed' ? participant.currentMadNickname.value.trim().slice(0, 80) : '';
              if (!Number.isSafeInteger(kills) || kills! < 0 || !nickname) { maximumKillFieldsAvailable = false; continue; }
              const previous = matchKillRows.get(participant.personId);
              if (previous && (previous.kills !== kills || previous.nickname !== nickname)) conflictingPeople.add(participant.personId);
              else matchKillRows.set(participant.personId, { kills: kills!, nickname });
            }
            if (conflictingPeople.size > 0) maximumKillFieldsAvailable = false;
            for (const [personId, value] of matchKillRows) if (!conflictingPeople.has(personId)) maximumKillCandidates.push({ personId, ...value });
          }
        }

        // F21: use the canonical eligible decision and only current, explicitly granted
        // display names. personId is a private in-memory join key and is never projected.
        if (fields.includes('currentMadNickname')) {
          chemistryNamesAvailable = true;
          const byPerson = new Map<string, { teamId: string; name: string }>();
          const conflictingPeople = new Set<string>();
          for (const participant of record.participants) {
            if (!participant.personId || participant.identityStatus !== 'confirmed' || participant.membershipAtMatch !== 'confirmed'
              || participant.teamAssignment !== 'confirmed' || !participant.teamId
              || participant.currentMadNickname?.status !== 'confirmed') continue;
            const name = participant.currentMadNickname.value.trim().slice(0, 80);
            if (name) {
              const current = byPerson.get(participant.personId);
              if (current && (current.teamId !== participant.teamId || current.name !== name)) conflictingPeople.add(participant.personId);
              else byPerson.set(participant.personId, { teamId: participant.teamId, name });
            }
          }
          for (const personId of conflictingPeople) byPerson.delete(personId);
          const members = [...byPerson.entries()].sort(([a], [b]) => a.localeCompare(b));
          for (let left = 0; left < members.length; left++) for (let right = left + 1; right < members.length; right++) {
            const [firstId, first] = members[left]!;
            const [secondId, second] = members[right]!;
            if (first.teamId !== second.teamId || first.name === second.name) continue;
            const ids = [firstId, secondId] as const;
            const names = [first.name, second.name].sort((a, b) => a.localeCompare(b)) as unknown as readonly [string, string];
            const key = JSON.stringify(ids);
            let pair = pairMatches.get(key);
            if (!pair) {
              pair = { names, outcomes: { win: 0, draw: 0, loss: 0, unknown: 0 }, matches: new Set() };
              pairMatches.set(key, pair);
            }
            // A changing/ambiguous display name cannot be silently merged into one label.
            if (pair.names[0] !== names[0] || pair.names[1] !== names[1]) continue;
            if (pair.matches.has(record.matchId)) continue;
            pair.matches.add(record.matchId);
            if (record.outcome === 'win') pair.outcomes.win++;
            else if (record.outcome === 'draw') pair.outcomes.draw++;
            else if (record.outcome === 'loss') pair.outcomes.loss++;
            else pair.outcomes.unknown++;
          }
        }
      }
      const knownOutcomeMatches = wins + draws + losses;
      const maximumKills = maximumKillFieldsAvailable && maximumKillCandidates.length > 0
        ? (() => {
          const kills = Math.max(...maximumKillCandidates.map(row => row.kills));
          const holdersByPerson = new Map<string, string>();
          for (const row of maximumKillCandidates) if (row.kills === kills) holdersByPerson.set(row.personId, row.nickname);
          return { status: 'confirmed' as const, kills, holders: [...holdersByPerson.values()].sort((a, b) => a.localeCompare(b)), coverage: 'unknown' as const };
        })()
        : { status: 'unknown' as const };
      const chemistry = [...pairMatches.values()].filter(pair => pair.matches.size >= 5)
        .map(pair => {
          const known = pair.outcomes.win + pair.outcomes.draw + pair.outcomes.loss;
          return {
            members: pair.names,
            eligibleMatches: pair.matches.size,
            confirmedOutcomes: { wins: pair.outcomes.win, draws: pair.outcomes.draw, losses: pair.outcomes.loss },
            unknownOutcomeMatches: pair.outcomes.unknown,
            winPercent: known > 0 ? 100 * pair.outcomes.win / known : null,
            coverage: 'unknown' as const,
          };
        }).sort((a, b) => a.members[0].localeCompare(b.members[0]) || a.members[1].localeCompare(b.members[1]));
      return { status: 'ok', value: {
        period: input.period,
        ...(input.period === 'custom' ? { from: input.from, to: input.to } : {}),
        dateUncertainMatches,
        eligibleMatches,
        knownOutcomeMatches,
        unknownOutcomeMatches: eligibleMatches - knownOutcomeMatches,
        confirmedOutcomes: {
          wins, draws, losses,
        },
        winPercent: knownOutcomeMatches > 0 ? 100 * wins / knownOutcomeMatches : null,
        // A global player-stat denominator/roster selection is not defined by the profile contract.
        metrics: { kd: 'unknown', adr: 'unknown', headshotPercent: 'unknown', rating: 'unknown' },
        coverage: 'unknown',
        maximumKills,
        ...(chemistryNamesAvailable ? { chemistry } : {}),
      } };
    } catch {
      return { status: 'internal-error' };
    }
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

  /**
   * Filter the authorized list using the existing canonical keyset reader.
   * Return a continuation only after observing another authorized match.
   */
  async listByDate(context: MatchReadContext, input: {
    limit: number;
    filter: MatchArchiveDateFilter;
    cursor?: MatchListCursor | null;
  }): Promise<MatchListResult> {
    if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 100) return { status: 'invalid-query' };
    const bounds = input.filter.kind === 'range' ? kyivCalendarRangeBounds(input.filter.from, input.filter.to) : null;
    if (input.filter.kind !== 'unknown' && !bounds) return { status: 'invalid-query' };
    const allowed = await this.authorize(() => this.access.authorizeList(context));
    if (!allowed?.fields.includes('matchDate')) return { status: 'restricted' };
    const scope = JSON.stringify([context.principalId, context.sessionId, allowed.fields, bounds?.from, bounds?.to]);
    const continuation = input.cursor ? this.dateFilterCursors.get(input.cursor) : undefined;
    if (input.cursor != null && (!continuation || continuation.scope !== scope || continuation.expiresAt <= Date.now())) return { status: 'invalid-cursor' };
    if (continuation && continuation.accessRevision !== allowed.accessRevision) return { status: 'stale-cursor' };

    const readPage = (cursor: MatchListCursor | null, limit: number) => this.matches.list({ view: 'canonical-match-list-v1', limit, cursor });
    const readCard = async (matchId: string) => {
      const decision = await this.access.authorizeCard(context, matchId);
      return { revision: decision.accessRevision, fields: normalizeFields(decision) };
    };
    type CheckedCard = Awaited<ReturnType<typeof readCard>>;
    const examined = new Map<string, CheckedCard>();
    const selected: { record: CanonicalMatchReadRecord; fields: readonly MatchReadField[] }[] = [];
    let scanCursor = continuation?.cursor ?? null;
    let offset = continuation?.offset ?? 0;
    let revision = continuation?.viewRevision;
    let next: DateFilterPosition | null = null;
    let complete = false;

    try {
      for (let batch = 0; batch < dateFilterMaxBatches && !complete; batch++) {
        const page = await readPage(scanCursor, dateFilterBatch);
        if (page.status !== 'ok') return { status: page.status };
        if (!page.viewRevision) return { status: 'internal-error' };
        if (revision !== undefined && page.viewRevision !== revision) return { status: 'stale-cursor' };
        revision = page.viewRevision;
        const records = page.items.slice(offset);
        const cards = await Promise.all(records.map(record => readCard(record.matchId)));
        for (const [index, record] of records.entries()) {
          const card = cards[index]!;
          if (card.revision !== allowed.accessRevision) return { status: 'restricted' };
          if (!record.matchId || examined.has(record.matchId)) return { status: 'internal-error' };
          examined.set(record.matchId, card);
          if (!card.fields?.includes('matchDate')) continue;
          const date = record.matchDate;
          const matchesFilter = bounds ? dateWithinRange(date, bounds) : dateWindow(date) === null;
          if (!matchesFilter) continue;
          if (selected.length === input.limit) {
            // Resume at the visible lookahead, without exposing physical page boundaries.
            next = { cursor: scanCursor, offset: offset + index };
            complete = true;
            break;
          }
          selected.push({ record, fields: allowed.fields.filter(field => card.fields!.includes(field)) });
        }
        if (page.nextCursor === null) complete = true;
        scanCursor = page.nextCursor;
        offset = 0;
      }
      // The scan budget cannot turn an unverified tail into an empty result or a continuation.
      if (!complete || !revision) return { status: 'internal-error' };

      const output: { cardRef: OpaqueMatchReference; revision: string; fields: MatchReadProjection }[] = [];
      for (const { record, fields } of selected) {
        const profileReferences = new Map<string, OpaqueProfileReference>();
        if (fields.includes('memberProfile')) {
          for (const participant of record.participants) {
            if (participant.personId && participant.identityStatus === 'confirmed' && participant.membershipAtMatch === 'confirmed'
              && !profileReferences.has(participant.personId)) {
              profileReferences.set(participant.personId, await this.matches.profileReferenceFor(participant.personId));
            }
          }
        }
        output.push({ cardRef: await this.matches.referenceFor(record.matchId), revision: record.revision, fields: project(record, fields, profileReferences) });
      }
      const checks = [...examined];
      for (let index = 0; index < checks.length; index += dateFilterBatch) {
        const batch = await Promise.all(checks.slice(index, index + dateFilterBatch).map(async ([matchId, previous]) => {
          const current = await readCard(matchId);
          return current.revision === allowed.accessRevision
            && (current.fields === null || previous.fields === null
              ? current.fields === previous.fields
              : sameFields(current.fields, previous.fields));
        }));
        if (batch.some(check => !check)) return { status: 'restricted' };
      }
      // A one-row head read is sufficient to verify the current revision on the
      // existing port. No snapshot, count query or second pagination implementation.
      const currentView = await readPage(null, 1);
      if (currentView.status !== 'ok' || currentView.viewRevision !== revision) return { status: 'stale-cursor' };
      const current = await this.authorize(() => this.access.authorizeList(context));
      if (!current || current.accessRevision !== allowed.accessRevision || !sameFields(current.fields, allowed.fields)) return { status: 'restricted' };

      let nextCursor: MatchListCursor | null = null;
      if (next) {
        nextCursor = crypto.randomUUID() as MatchListCursor;
        if (this.dateFilterCursors.size >= dateFilterCursorCapacity) this.dateFilterCursors.delete(this.dateFilterCursors.keys().next().value!);
        this.dateFilterCursors.set(nextCursor, { ...next, scope, accessRevision: allowed.accessRevision, viewRevision: revision, expiresAt: Date.now() + dateFilterCursorLifetimeMs });
      }
      return { status: 'ok', projectionContext: projectionContext(context, current.accessRevision, current.fields), items: output, nextCursor };
    } catch {
      return { status: 'internal-error' };
    }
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

  /** Profile views resolve only opaque references and repeat Access checks for every contributing match. */
  async profile(context: MatchReadContext, reference: OpaqueProfileReference, input: { period: MatchProfilePeriod; from?: string; to?: string; now?: string }): Promise<MatchProfileResult> {
    if (!['all', 'current-month', 'current-year', 'custom'].includes(input.period)) return { status: 'invalid-period' };
    if (periodBounds(input) === 'invalid') return { status: 'invalid-period' };
    let personId: string | null;
    let records: readonly CanonicalMatchReadRecord[];
    try { personId = await this.matches.resolveProfileReference(reference); } catch { return { status: 'not-found' }; }
    if (!personId) return { status: 'not-found' };
    try { records = await this.matches.recordsForPerson(personId); } catch { return { status: 'internal-error' }; }
    const bounds = periodBounds(input);
    if (bounds === 'invalid') return { status: 'invalid-period' };
    // Resolve profile-level Access independently from the selected period, but only through
    // server-authorized member matches. The opaque reference alone never grants profile existence.
    const candidates = records.filter(record => record.participants.some(row => row.personId === personId
      && row.identityStatus === 'confirmed' && row.membershipAtMatch === 'confirmed'));
    const profileAccess: { record: CanonicalMatchReadRecord; decision: { accessRevision: string; fields: readonly MatchReadField[] } }[] = [];
    for (const record of candidates) {
      const decision = await this.authorize(() => this.access.authorizeCard(context, record.matchId));
      if (!decision || !decision.fields.includes('memberProfile')) continue;
      profileAccess.push({ record, decision });
    }
    if (!profileAccess.length) return { status: 'not-found' };
    const baseline = profileAccess[0]!.decision;
    if (profileAccess.some(row => row.decision.accessRevision !== baseline.accessRevision || !sameFields(row.decision.fields, baseline.fields))) return { status: 'not-found' };
    // Only contributing reads are restricted by the period and fully proven membership interval.
    const canUsePeriod = !bounds || baseline.fields.includes('matchDate');
    const authorized = profileAccess.filter(({ record }) => {
      if (!canUsePeriod) return false;
      const participant = record.participants.find(row => row.personId === personId && row.identityStatus === 'confirmed' && row.membershipAtMatch === 'confirmed'
        && hasConfirmedMembershipForDate(record.matchDate, row.membershipPeriods));
      return !!participant && dateWithinRange(record.matchDate, bounds);
    });
    const projection: MatchProfileProjection = {};
    const participants = profileAccess.flatMap(row => row.record.participants).filter(row => row.personId === personId && row.identityStatus === 'confirmed' && row.membershipAtMatch === 'confirmed');
    if (baseline.fields.includes('profileNickname')) {
      const current = participants.find(row => row.currentMadNickname?.status === 'confirmed')?.currentMadNickname;
      projection.nickname = current?.status === 'confirmed' ? current.value.trim().slice(0, 80) || null : null;
    }
    if (baseline.fields.includes('profileRole')) {
      const role = participants.find(row => row.organizationRole?.status === 'confirmed')?.organizationRole;
      projection.role = role?.status === 'confirmed' ? role.value.trim().slice(0, 80) || null : null;
    }
    if (baseline.fields.includes('profileAvatar')) projection.avatar = null;
    if (canUsePeriod && baseline.fields.includes('matchHistory') && ['matchDate', 'result', 'map'].some(field => baseline.fields.includes(field as MatchReadField))) projection.history = authorized.map(({ record }) => ({
      ...(baseline.fields.includes('matchDate') ? { date: project(record, ['matchDate']).matchDate ?? { status: 'unknown' as const } } : {}),
      ...(baseline.fields.includes('result') ? { result: record.outcome === 'conflicted' ? null : record.outcome } : {}),
      ...(baseline.fields.includes('map') ? { map: project(record, ['map']).map ?? { status: 'unknown' as const } } : {}),
    }));
    if (baseline.fields.includes('membershipHistory')) {
      const periods = participants.flatMap(row => row.membershipPeriods ?? []);
      const seen = new Set<string>();
      const safeDate = (date: MatchDateFact): NonNullable<MatchReadProjection['matchDate']> => {
        if (date.status !== 'confirmed') return { status: 'unknown' };
        if (date.precision === 'date-time' && Number.isFinite(Date.parse(date.instant))) return { status: 'confirmed', precision: 'date-time', instant: new Date(date.instant).toISOString() };
        if (date.precision === 'day' && validCalendarDay(date.day)) return { status: 'confirmed', precision: 'day', day: date.day };
        if (date.precision === 'month' && /^\d{4}-(0[1-9]|1[0-2])$/.test(date.month)) return { status: 'confirmed', precision: 'month', month: date.month };
        if (date.precision === 'year' && Number.isInteger(date.year) && date.year > 0) return { status: 'confirmed', precision: 'year', year: date.year };
        return { status: 'unknown' };
      };
      const safePeriods = periods.map(period => ({ from: safeDate(period.startsAt), to: period.endsAt ? safeDate(period.endsAt) : null })).filter(period => {
        const key = JSON.stringify(period); if (seen.has(key)) return false; seen.add(key); return true;
      });
      projection.membershipHistory = safePeriods.length > 0 ? safePeriods : 'unknown';
    }
    if (baseline.fields.includes('profileStatistics') && authorized.length > 0) {
      const rows: StatisticMatchInput[] = authorized.map(({ record }) => {
        const participant = record.participants.find(row => row.personId === personId && row.identityStatus === 'confirmed' && row.membershipAtMatch === 'confirmed'
          && hasConfirmedMembershipForDate(record.matchDate, row.membershipPeriods))!;
        const contributionAvailable = record.statistics === 'eligible' || record.statistics === 'partial';
        // Scope membership is separate from game-statistics eligibility. An unknown
        // outcome remains in archive coverage, but contributes no profile match or metrics.
        const eligible = record.statisticalScope === 'eligible' && contributionAvailable;
        return { canonicalMatchId: record.matchId, revision: record.revision, outcome: record.outcome, eligible, completeness: contributionAvailable ? record.completeness : 'incomplete', statistics: contributionAvailable ? participant.statistics ?? {} : {} };
      });
      const aggregate = aggregateMatchStatistics(rows);
      const rating = aggregate.rating.status === 'confirmed'
        ? { status: 'confirmed' as const, value: aggregate.rating.value, coverage: aggregate.rating.coverage }
        : { status: 'unknown' as const };
      projection.statistics = { ...aggregate, rating };
    }
    const current = await Promise.all(profileAccess.map(({ record }) => this.authorize(() => this.access.authorizeCard(context, record.matchId))));
    if (current.some(decision => !decision || decision.accessRevision !== baseline.accessRevision || !sameFields(decision.fields, baseline.fields))) return { status: 'not-found' };
    return { status: 'found', projectionContext: projectionContext(context, baseline.accessRevision, baseline.fields), fields: projection };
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
