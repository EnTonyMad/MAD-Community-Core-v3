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
      adr?: number; hsPercent?: number; kastPercent?: number; sAccPercent?: number;
      metricProvenance?: Record<string, unknown>;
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
  /** Optional equivalent, ordered per-card decisions from a trusted batch-capable Access port. */
  authorizeCards?(context: MatchReadContext, matchIds: readonly string[]): Promise<readonly MatchReadDecision[]>;
}

export type MatchListCursor = string & { readonly __matchListCursor: unique symbol };
export type MatchListView = 'canonical-match-list-v1';
export type MatchListFilters = { map?: string; outcome?: Exclude<MatchOutcome, 'conflicted'>; from?: string; to?: string };
export function matchListFilterKey(filters: MatchListFilters = {}): string {
  // Keep the existing unbounded cursor scope byte-for-byte compatible. A dated
  // range gets its own scope without invalidating pre-existing map/outcome cursors.
  return filters.from === undefined && filters.to === undefined
    ? JSON.stringify([filters.map ?? null, filters.outcome ?? null])
    : JSON.stringify([filters.map ?? null, filters.outcome ?? null, filters.from ?? null, filters.to ?? null]);
}
export type OpaqueMatchReference = string & { readonly __opaqueMatchReference: unique symbol };

/** Checked current roster facts for an already admitted canonical archive participant.
 * This does not assert membership at match time or grant access to a match. */
export type AdmittedArchiveRosterMember = Readonly<{ nickname: string | null; role: string | null; profileRef?: OpaqueProfileReference }>;
export type AdmittedArchiveRosterLookup = (personIds: readonly string[]) => Promise<ReadonlyMap<string, AdmittedArchiveRosterMember>>;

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
  list(input: { view: MatchListView; limit: number; cursor: MatchListCursor | null; filters: MatchListFilters }): Promise<
    RepositoryMatchListPage | { status: 'invalid-cursor' | 'stale-cursor' }
  >;
  getById(matchId: string): Promise<CanonicalMatchReadRecord | null>;
  /** A navigation reference is not a grant: every resolution is followed by normal Access checks. */
  referenceFor(matchId: string): Promise<OpaqueMatchReference>;
  resolveReference(reference: OpaqueMatchReference): Promise<string | null>;
  profileReferenceFor(personId: string): Promise<OpaqueProfileReference>;
  resolveProfileReference(reference: OpaqueProfileReference): Promise<string | null>;
  recordsForPerson(personId: string): Promise<readonly CanonicalMatchReadRecord[]>;
  /** Existing opaque references only; profile reads must not allocate hundreds of references. */
  existingMatchReferencesForPerson?(personId: string): Promise<ReadonlyMap<string, OpaqueMatchReference>>;
  /** Optional so repositories without a stable canonical snapshot fail closed for archive summaries. */
  readCanonicalSnapshot?(): Promise<CanonicalMatchReadSnapshot>;
  /** Optional strict monotone token covering every mutation visible in readCanonicalSnapshot(). */
  readCanonicalViewRevision?(): Promise<string>;
  /** Narrow read when canonical counts were already computed from authorized snapshot. */
  readEffectiveQuarantineCount?(): Promise<number>;
  readArchiveCoverage?(): Promise<{ canonicalMatches: number; canonicalIncompleteMatches: number; eligibleMatches: number; unknownScopeMatches: number; quarantinedMatches: number }>;
}

export type MatchStatisticsScope = 'all' | 'historical' | 'strict';
function matchesStatisticsScope(record: CanonicalMatchReadRecord, scope: MatchStatisticsScope): boolean {
  if (scope === 'strict') return record.statisticalScope === 'eligible';
  if (scope === 'historical') {
    const historical = (record as { historicalEligibility?: unknown }).historicalEligibility;
    return historical === 'eligible' || historical === 'eligible-historical';
  }
  return true;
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

export type ChemistryPairAccumulator = Map<
  string,
  { names: readonly [string, string]; outcomes: { win: number; draw: number; loss: number; unknown: number }; matches: Set<string> }
>;

export type ChemistryParticipantInput = {
  personId?: string | null;
  identityStatus?: string;
  membershipAtMatch?: string;
  teamAssignment?: string;
  teamId?: string | null;
  displayName?: string | null;
};

/**
 * Pure F21 MAD Chemistry accumulator.
 * Joins strictly by private personId (never emitted), confirmed membership at match,
 * confirmed teamAssignment + teamId (never inferred), and explicitly granted current
 * display names. Conflicting duplicate rows for the same personId are excluded.
 */
export function accumulateChemistryPairs(
  pairMatches: ChemistryPairAccumulator,
  matchId: string,
  outcome: MatchOutcome,
  participants: readonly ChemistryParticipantInput[],
): void {
  const byPerson = new Map<string, { teamId: string; name: string }>();
  const conflictingPeople = new Set<string>();
  for (const participant of participants) {
    if (!participant.personId || participant.identityStatus !== 'confirmed' || participant.membershipAtMatch !== 'confirmed'
      || participant.teamAssignment !== 'confirmed' || !participant.teamId) continue;
    const name = typeof participant.displayName === 'string' ? participant.displayName.trim().slice(0, 80) : '';
    if (!name) continue;
    const current = byPerson.get(participant.personId);
    if (current && (current.teamId !== participant.teamId || current.name !== name)) conflictingPeople.add(participant.personId);
    else byPerson.set(participant.personId, { teamId: participant.teamId, name });
  }
  for (const personId of conflictingPeople) byPerson.delete(personId);
  const members = [...byPerson.entries()].sort(([a], [b]) => a.localeCompare(b));
  for (let left = 0; left < members.length; left++) {
    for (let right = left + 1; right < members.length; right++) {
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
      if (pair.matches.has(matchId)) continue;
      pair.matches.add(matchId);
      if (outcome === 'win') pair.outcomes.win++;
      else if (outcome === 'draw') pair.outcomes.draw++;
      else if (outcome === 'loss') pair.outcomes.loss++;
      else pair.outcomes.unknown++;
    }
  }
}

export function finalizeChemistryPairs(pairMatches: ChemistryPairAccumulator, minMatches = 5) {
  return [...pairMatches.values()].filter(pair => pair.matches.size >= minMatches)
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
}
export type MatchArchiveSummaryResult =
  | { status: 'ok'; value: MatchArchiveSummary }
  | { status: 'restricted' | 'internal-error' | 'invalid-period' };

export type MatchArchiveSummaryGuardInput = {
  period: MatchProfilePeriod;
  scope: MatchStatisticsScope;
  from?: string;
  to?: string;
};
export type MatchArchiveSummaryGuardPort = {
  /** Fresh server-only token for an unchanged authorized summary projection; null fails closed. */
  snapshot(context: MatchReadContext, input: MatchArchiveSummaryGuardInput): Promise<string | null>;
};
export type MatchArchiveSummaryConditionalResult =
  | { status: 'unchanged'; etag: string }
  | { status: 'ok'; value: MatchArchiveSummary; etag?: string }
  | { status: 'restricted' | 'internal-error' | 'invalid-period' };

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

export type MatchProfilePeriod = 'all' | 'current-month' | 'current-year' | 'custom';
export type MatchProfileWrapped = {
  eligibleMatches: number;
  knownOutcomeMatches: number;
  unknownOutcomeMatches: number;
  confirmedOutcomes: { wins: number; draws: number; losses: number };
  winPercent: number | null;
  coverage: 'unknown';
};
export type MatchProfileStatistics = Omit<ReturnType<typeof aggregateMatchStatistics>, 'rating'> & {
  rating: { status: 'unknown' } | { status: 'confirmed'; value: number; coverage: 'complete' | 'incomplete' };
  wrapped?: MatchProfileWrapped;
  sampleCoverage?: { totalMatches: number; killsMatches: number; deathsMatches: number; assistsMatches: number; kdPairedMatches: number; kdPairedKills: number; kdPairedDeaths: number; knownOutcomeMatches: number; unknownOutcomeMatches: number; observedAdrMatches: number; observedHsMatches: number; observedKastMatches: number; observedRatingMatches: number; observedSAccMatches: number };
};
export type MatchProfileProjection = {
  nickname?: string | null;
  role?: string | null;
  avatar?: string | null;
  history?: readonly ({ cardRef?: string; date?: NonNullable<MatchReadProjection['matchDate']>; result?: MatchOutcome | null; map?: NonNullable<MatchReadProjection['map']> } & Partial<NonNullable<NonNullable<MatchReadProjection['participants']>[number]['statistics']>> )[];
  membershipHistory?: 'unknown' | readonly { from: NonNullable<MatchReadProjection['matchDate']>; to: NonNullable<MatchReadProjection['matchDate']> | null }[];
  statistics?: MatchProfileStatistics;
};
export type MatchProfileResult = { status: 'found'; projectionContext: string; fields: MatchProfileProjection } | { status: 'not-found' | 'invalid-period' | 'internal-error' };

const selectableFields: readonly MatchReadField[] = ['result', 'completeness', 'map', 'composition', 'matchDate', 'matchFormat', 'teamDisplayNames', 'score', 'concession', 'historicalPlayerNickname', 'currentMadNickname', 'organizationRole', 'playerStatistics', 'memberProfile', 'profileNickname', 'profileRole', 'profileAvatar', 'membershipHistory', 'matchHistory', 'profileStatistics'];
const profileFinalAccessBatchSize = 16;
const archiveSummaryAccessBatchSize = 16;

async function mapConcurrentOrdered<T, R>(items: readonly T[], concurrency: number, map: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(items.length, concurrency) }, async () => {
    while (true) {
      const index = nextIndex++;
      if (index >= items.length) return;
      results[index] = await map(items[index]!, index);
    }
  });
  await Promise.all(workers);
  return results;
}

/** An opaque session/field-set fence must survive independent Worker isolates. The server-issued
 * session UUID supplies high entropy; the domain-separated digest contains no raw identifiers.
 * This tag is not authorization. Every read still independently checks current Access. */
async function projectionContext(context: MatchReadContext, accessRevision: string, fields: readonly MatchReadField[]): Promise<string> {
  const encoded = new TextEncoder().encode(JSON.stringify(['mad-match-projection-context-v1', context.principalId, context.sessionId, accessRevision, fields]));
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', encoded)).slice(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x80; // UUIDv8, custom opaque digest.
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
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

function matchDateForOrdering(record: CanonicalMatchReadRecord): MatchDateFact | undefined {
  if (record.matchDate !== undefined) return record.matchDate;
  return record.playedAt.status === 'confirmed'
    ? { status: 'confirmed', precision: 'date-time', instant: record.playedAt.value.instant, evidenceRef: record.playedAt.evidenceRef }
    : undefined;
}

/** Indexable lower boundary of a confirmed date interval; null represents unknown/conflicted/invalid. */
export function canonicalMatchRecencyKey(record: CanonicalMatchReadRecord): number | null {
  return dateWindow(matchDateForOrdering(record))?.from ?? null;
}

const utf8Encoder = new TextEncoder();

/** SQLite COLLATE BINARY compares the UTF-8 bytes of text; locale ordering differs for IDs. */
function compareUtf8Binary(leftValue: string, rightValue: string): number {
  const left = utf8Encoder.encode(leftValue);
  const right = utf8Encoder.encode(rightValue);
  const sharedLength = Math.min(left.length, right.length);
  for (let index = 0; index < sharedLength; index++) {
    if (left[index] !== right[index]) return left[index]! - right[index]!;
  }
  return left.length - right.length;
}

/** Orders by the lower boundary of the confirmed date interval; the projection keeps its original precision. */
export function compareCanonicalMatchRecency(a: CanonicalMatchReadRecord, b: CanonicalMatchReadRecord): number {
  const left = canonicalMatchRecencyKey(a);
  const right = canonicalMatchRecencyKey(b);
  if (left !== null && right === null) return -1;
  if (left === null && right !== null) return 1;
  if (left !== null && right !== null && left !== right) return right - left;
  return compareUtf8Binary(a.matchId, b.matchId);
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

/** Apply the approved half-open Kyiv date-range containment rule to a canonical record. */
export function canonicalMatchDateFitsRange(record: CanonicalMatchReadRecord, from: string, to: string): boolean {
  const bounds = kyivCalendarRangeBounds(from, to);
  return bounds !== null && dateWithinRange(matchDateForOrdering(record), bounds);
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
  const extended = (value ?? {}) as PlayerMatchStatistics & { adr?: unknown; hsPercent?: unknown; kastPercent?: unknown; sAccPercent?: unknown; metricProvenance?: unknown };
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
  const safeNumber = (candidate: unknown, min: number, max = Number.MAX_VALUE) => typeof candidate === 'number' && Number.isFinite(candidate) && candidate >= min && candidate <= max ? candidate : undefined;
  const provenance = extended.metricProvenance && typeof extended.metricProvenance === 'object' && !Array.isArray(extended.metricProvenance)
    ? Object.fromEntries(Object.entries(extended.metricProvenance as Record<string, unknown>).filter(([key, raw]) =>
      ['kda', 'adr', 'hsPercent', 'kast', 'rating', 'accuracy', 'sAcc'].includes(key) && raw && typeof raw === 'object' && !Array.isArray(raw))
      .map(([key, raw]) => {
        const entry = raw as Record<string, unknown>;
        const output: Record<string, unknown> = {};
        const kinds = ['exact', 'source-reported-rounded', 'computed', 'unknown', 'excluded'];
        const confidences = ['confirmed', 'ambiguous', 'unverified', 'unknown'];
        if (typeof entry.kind !== 'string' || !kinds.includes(entry.kind)) return [key, null];
        output.kind = entry.kind;
        for (const name of ['method', 'version', 'precision', 'provider']) {
          const item = entry[name];
          if (typeof item === 'string' && /^[a-zA-Z0-9 ._-]{1,64}$/.test(item)) output[name] = item;
        }
        if (typeof entry.sourceReported === 'boolean') output.sourceReported = entry.sourceReported;
        if (typeof entry.confidence === 'string' && confidences.includes(entry.confidence)) output.confidence = entry.confidence;
        return [key, output];
      }).filter(([, entry]) => entry !== null))
    : undefined;
  const sAccEntry = (extended.metricProvenance as Record<string, { confidence?: unknown; kind?: unknown }> | undefined)?.sAcc;
  const sAccAllowed = !sAccEntry || (sAccEntry.confidence !== 'unverified' && sAccEntry.confidence !== 'ambiguous' && sAccEntry.kind !== 'excluded');
  return {
    kills: count('kills'), deaths: count('deaths'), assists: count('assists'), damage: count('damage'),
    roundsPlayed: count('roundsPlayed'), headshotKills: count('headshotKills'),
    plusMinus: count('kills') !== null && count('deaths') !== null ? count('kills')! - count('deaths')! : null,
    kast: metric(value?.kast), rating, accuracy: metric(value?.accuracy),
    ...(safeNumber(extended.adr, 0) === undefined ? {} : { adr: safeNumber(extended.adr, 0)! }),
    ...(safeNumber(extended.hsPercent, 0, 100) === undefined ? {} : { hsPercent: safeNumber(extended.hsPercent, 0, 100)! }),
    ...(safeNumber(extended.kastPercent, 0, 100) === undefined ? {} : { kastPercent: safeNumber(extended.kastPercent, 0, 100)! }),
    ...(sAccAllowed && safeNumber(extended.sAccPercent, 0, 100) !== undefined ? { sAccPercent: safeNumber(extended.sAccPercent, 0, 100)! } : {}),
    ...(provenance && Object.keys(provenance).length ? { metricProvenance: provenance } : {}),
  };
}

/** Explicit allowlist projection: extra repository fields and evidence/provenance never cross this boundary. */
function project(record: CanonicalMatchReadRecord, fields: readonly MatchReadField[], profileReferences: ReadonlyMap<string, OpaqueProfileReference> = new Map(), admittedRoster: ReadonlyMap<string, AdmittedArchiveRosterMember> = new Map()): MatchReadProjection {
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
      && (record.teams.status === 'unknown' || (scoreTeams?.length === 2 && score.sides.every((side, index) => side.teamId === scoreTeams[index]?.teamId)))) {
      const membersByTeam = new Map<string, Set<string>>();
      for (const participant of record.participants) if (participant.personId && participant.identityStatus === 'confirmed' && participant.membershipAtMatch === 'confirmed' && participant.teamAssignment === 'confirmed' && participant.teamId) {
        const members = membersByTeam.get(participant.teamId) ?? new Set<string>();
        members.add(participant.personId);
        membersByTeam.set(participant.teamId, members);
      }
      const madTeams = [...membersByTeam].filter(([, members]) => members.size >= 2);
      const madSide = madTeams.length === 1 && scoreTeams ? scoreTeams.findIndex(team => team.teamId === madTeams[0]![0]) : -1;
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
      // Historical identity can be admitted without proof of membership at match time.
      // Keep kind/side unknown, and publish only user fields granted by normal Access.
      const admitted = participant.identityStatus === 'confirmed' && participant.membershipAtMatch === 'unknown' && participant.personId
        ? admittedRoster.get(participant.personId) : undefined;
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
      if (admitted) {
        if (fields.includes('currentMadNickname')) row.currentMadNickname = admitted.nickname;
        if (fields.includes('organizationRole')) row.organizationRole = admitted.role;
        if (fields.includes('memberProfile') && admitted.profileRef) row.profileRef = admitted.profileRef;
      }
      if (fields.includes('playerStatistics') && (kind !== 'unknown' || admitted)) {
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
  private readonly admittedArchiveRoster: AdmittedArchiveRosterLookup | undefined;
  private readonly summaryGuard: MatchArchiveSummaryGuardPort | undefined;

  constructor(access: MatchReadAccessPort, matches: MatchReadRepositoryPort, admittedArchiveRoster?: AdmittedArchiveRosterLookup, summaryGuard?: MatchArchiveSummaryGuardPort) {
    this.access = access;
    this.matches = matches;
    this.admittedArchiveRoster = admittedArchiveRoster;
    this.summaryGuard = summaryGuard;
  }

  private async archiveRoster(personIds: readonly string[]): Promise<ReadonlyMap<string, AdmittedArchiveRosterMember>> {
    if (!this.admittedArchiveRoster || personIds.length === 0) return new Map();
    try { return await this.admittedArchiveRoster(personIds); } catch { return new Map(); }
  }

  async archiveCoverage(context: MatchReadContext): Promise<{ status: 'ok'; value: { canonicalMatches: number; canonicalIncompleteMatches: number; eligibleMatches: number; unknownScopeMatches: number; quarantinedMatches: number | null } } | { status: 'restricted' | 'internal-error' }> {
    const required = ['result', 'completeness', 'playerStatistics'] as const;
    const initial = await this.authorize(() => this.access.authorizeList(context));
    if (!initial || required.some(field => !initial.fields.includes(field))) return { status: 'restricted' };
    if (!this.matches.readCanonicalSnapshot) return { status: 'internal-error' };


    const sameDecision = (a: { accessRevision: string; fields: readonly MatchReadField[] | null } | null,
      b: { accessRevision: string; fields: readonly MatchReadField[] | null } | null) => !!a && !!b
      && a.accessRevision === b.accessRevision
      && ((a.fields === null && b.fields === null) || (a.fields !== null && b.fields !== null && sameFields(a.fields, b.fields)));

    try {
      const snapshot = await this.matches.readCanonicalSnapshot();
      const initialCardAccess = await this.archiveCardDecisions(context, snapshot.items);
      if (initialCardAccess.some(decision => !decision || decision.accessRevision !== initial.accessRevision)) return { status: 'restricted' };
      const initiallyAuthorized = snapshot.items.filter((_, index) => {
        const fields = initialCardAccess[index]?.fields;
        return !!fields && required.every(field => fields.includes(field));
      });
      const quarantineCount = initiallyAuthorized.length === snapshot.items.length
        ? this.matches.readEffectiveQuarantineCount
          ? await this.matches.readEffectiveQuarantineCount()
          : (await this.matches.readArchiveCoverage?.())?.quarantinedMatches ?? null
        : null;
      if (this.matches.readCanonicalViewRevision) {
        const currentViewRevision = await this.matches.readCanonicalViewRevision();
        if (!snapshot.viewRevision || snapshot.viewRevision !== currentViewRevision) return { status: 'restricted' };
      } else {
        const current = await this.matches.readCanonicalSnapshot();
        if (!snapshot.viewRevision || snapshot.viewRevision !== current.viewRevision || snapshot.items.length !== current.items.length
          || !snapshot.items.every((record, index) => record.matchId === current.items[index]?.matchId && record.revision === current.items[index]?.revision)) return { status: 'restricted' };
      }
      const finalCardAccess = await this.archiveCardDecisions(context, snapshot.items);
      if (finalCardAccess.some((decision, index) => !sameDecision(initialCardAccess[index]!, decision))) return { status: 'restricted' };
      const currentList = await this.authorize(() => this.access.authorizeList(context));
      if (!currentList || currentList.accessRevision !== initial.accessRevision || !sameFields(currentList.fields, initial.fields)) return { status: 'restricted' };

      const authorized = snapshot.items.filter((_, index) => {
        const fields = finalCardAccess[index]?.fields;
        return !!fields && required.every(field => fields.includes(field));
      });
      const quarantinedMatches = authorized.length === snapshot.items.length ? quarantineCount : null;
      return { status: 'ok', value: {
        canonicalMatches: authorized.length,
        canonicalIncompleteMatches: authorized.filter(record => record.completeness === 'incomplete').length,
        eligibleMatches: authorized.filter(record => record.statisticalScope === 'eligible').length,
        unknownScopeMatches: authorized.filter(record => record.statisticalScope === 'unknown').length,
        quarantinedMatches,
      } };
    } catch { return { status: 'internal-error' }; }
  }

  /** Counts unique, current, eligible MAD matches from the repository snapshot, never profile rows. */
  async archiveSummary(context: MatchReadContext, input: { period: MatchProfilePeriod; scope?: MatchStatisticsScope; from?: string; to?: string; now?: string } = { period: 'all' }): Promise<MatchArchiveSummaryResult> {
    const bounds = periodBounds(input);
    if (bounds === 'invalid') return { status: 'invalid-period' };
    const required = ['result', 'completeness', 'playerStatistics'] as const;
    const listDecision = await this.authorize(() => this.access.authorizeList(context));
    if (!listDecision || required.some(field => !listDecision.fields.includes(field))
      || (bounds && !listDecision.fields.includes('matchDate'))) return { status: 'restricted' };
    if (!this.matches.readCanonicalSnapshot) return { status: 'internal-error' };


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
      const records = [...canonical.values()].sort(compareCanonicalMatchRecency);
      const historicalRecordView = this.admittedArchiveRoster !== undefined && (input.scope === 'all' || input.scope === 'historical');
      const archiveParticipants = historicalRecordView ? [...new Set(records.flatMap(record => record.participants
        .filter(row => row.identityStatus === 'confirmed' && row.personId && (row.membershipAtMatch === 'confirmed' || row.membershipAtMatch === 'unknown'))
        .map(row => row.personId!)))] : [];
      const beforeArchiveRoster = await this.archiveRoster(archiveParticipants);
      const initialCardAccess = await this.archiveCardDecisions(context, records);
      if (initialCardAccess.some(decision => !decision || decision.accessRevision !== listDecision.accessRevision)) return { status: 'restricted' };

      if (this.matches.readCanonicalViewRevision) {
        const currentViewRevision = await this.matches.readCanonicalViewRevision();
        if (first.viewRevision.length === 0 || first.viewRevision !== currentViewRevision) return { status: 'restricted' };
      } else {
        const second = await this.matches.readCanonicalSnapshot();
        const sameSnapshot = first.viewRevision.length > 0 && first.viewRevision === second.viewRevision
          && first.items.length === second.items.length
          && first.items.every((record, index) => record.matchId === second.items[index]?.matchId && record.revision === second.items[index]?.revision);
        if (!sameSnapshot) return { status: 'restricted' };
      }

      const afterArchiveRoster = await this.archiveRoster(archiveParticipants);
      const archiveRoster = new Map([...afterArchiveRoster].filter(([id]) => beforeArchiveRoster.has(id)));
      const finalCardAccess = await this.archiveCardDecisions(context, records);
      if (finalCardAccess.some((decision, index) => !sameDecision(initialCardAccess[index]!, decision))) return { status: 'restricted' };
      const currentList = await this.authorize(() => this.access.authorizeList(context));
      if (!currentList || currentList.accessRevision !== listDecision.accessRevision || !sameFields(currentList.fields, listDecision.fields)) return { status: 'restricted' };

      let dateUncertainMatches = 0;
      let eligibleMatches = 0;
      let wins = 0;
      let draws = 0;
      let losses = 0;
      let maximumKillsValue: number | null = null;
      const maximumKillHolders = new Map<string, string>();
      const pairMatches = new Map<string, { names: readonly [string, string]; outcomes: { win: number; draw: number; loss: number; unknown: number }; matches: Set<string> }>();
      let maximumKillFieldsAvailable = true;
      // An empty canonical snapshot is a proven empty chemistry slice when the list
      // grant permits current names. For non-empty snapshots, keep availability
      // tied to the per-card grants below; a list grant cannot override a card ACL.
      let chemistryNamesAvailable = records.length === 0 && listDecision.fields.includes('currentMadNickname');
      for (const [index, record] of records.entries()) {
        const fields = finalCardAccess[index]?.fields;
        if (!fields || !required.every(field => fields.includes(field)) || !matchesStatisticsScope(record, input.scope ?? 'strict')) continue;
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
        const opposing = (record as { opposingResults?: unknown }).opposingResults === true;
        const outcome = !opposing && ['win', 'draw', 'loss'].includes(record.outcome) ? record.outcome : 'unknown';
        if (outcome === 'win') wins++;
        if (outcome === 'draw') draws++;
        if (outcome === 'loss') losses++;

        const gameStatisticsAvailable = record.statisticalScope === 'eligible' && (record.statistics === 'eligible' || record.statistics === 'partial');
        // F06: calculate from current canonical per-match contributions. If identity or
        // statistics are not granted for a visible eligible card, do not infer a maximum.
        // Unknown outcomes remain in the archive's unknown bucket, but cannot supply
        // gameplay records such as a maximum-kills value.
        if (historicalRecordView) {
          // The available-archive record is not an official or strict 5×5 award.
          // Use only admitted current roster identities and known canonical observations.
          if ((record as { historicalEligibility?: unknown }).historicalEligibility !== 'excluded') {
            if (!fields.includes('currentMadNickname')) maximumKillFieldsAvailable = false;
            else for (const participant of record.participants) {
              if (!participant.personId || participant.identityStatus !== 'confirmed'
                || (participant.membershipAtMatch !== 'confirmed' && participant.membershipAtMatch !== 'unknown')
                || record.participants.filter(row => row.personId === participant.personId).length !== 1) continue;
              const member = archiveRoster.get(participant.personId);
              const individual = (participant as { result?: unknown }).result;
              const knownResult = individual === 'win' || individual === 'draw' || individual === 'loss'
                || (individual === undefined && outcome !== 'unknown');
              const kills = participant.statistics?.kills;
              if (!member?.nickname || !knownResult || !Number.isSafeInteger(kills) || kills! < 0) continue;
              if (maximumKillsValue === null || kills! > maximumKillsValue) {
                maximumKillsValue = kills!;
                maximumKillHolders.clear();
                maximumKillHolders.set(participant.personId, member.nickname);
              } else if (kills === maximumKillsValue) maximumKillHolders.set(participant.personId, member.nickname);
            }
          }
        } else if (gameStatisticsAvailable) {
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
            for (const [personId, value] of matchKillRows) {
              if (conflictingPeople.has(personId)) continue;
              if (maximumKillsValue === null || value.kills > maximumKillsValue) {
                maximumKillsValue = value.kills;
                maximumKillHolders.clear();
                maximumKillHolders.set(personId, value.nickname);
              } else if (value.kills === maximumKillsValue) {
                maximumKillHolders.set(personId, value.nickname);
              }
            }
          }
        }

        // F21: use the canonical eligible decision and only current, explicitly granted
        // display names. personId is a private in-memory join key and is never projected.
        if (fields.includes('currentMadNickname')) {
          chemistryNamesAvailable = true;
          if (record.statisticalScope !== 'eligible') continue;
          accumulateChemistryPairs(
            pairMatches,
            record.matchId,
            outcome,
            record.participants.map(participant => ({
              personId: participant.personId ?? null,
              identityStatus: participant.identityStatus,
              membershipAtMatch: participant.membershipAtMatch,
              teamAssignment: participant.teamAssignment,
              teamId: participant.teamId ?? null,
              displayName: participant.currentMadNickname?.status === 'confirmed' ? participant.currentMadNickname.value : null,
            })),
          );
        }
      }
      const knownOutcomeMatches = wins + draws + losses;
      const maximumKills = maximumKillFieldsAvailable && maximumKillsValue !== null
        ? { status: 'confirmed' as const, kills: maximumKillsValue, holders: [...maximumKillHolders.values()].sort((a, b) => a.localeCompare(b)), coverage: 'unknown' as const }
        : { status: 'unknown' as const };
      const chemistry = finalizeChemistryPairs(pairMatches);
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

  /** Conditional summary path is enabled only by a trusted composition supplying a complete fresh guard. */
  async archiveSummaryConditional(
    context: MatchReadContext,
    input: { period: MatchProfilePeriod; scope?: MatchStatisticsScope; from?: string; to?: string; now?: string },
    ifNoneMatch: string | null,
  ): Promise<MatchArchiveSummaryConditionalResult> {
    if (!this.summaryGuard) return this.archiveSummary(context, input);
    const normalizedInput = { ...input, now: input.now ?? new Date().toISOString() };
    const bounds = periodBounds(normalizedInput);
    if (bounds === 'invalid') return { status: 'invalid-period' };
    const guardInput: MatchArchiveSummaryGuardInput = {
      period: normalizedInput.period,
      scope: normalizedInput.scope ?? 'strict',
      ...(bounds ? { from: bounds.from, to: bounds.to } : {}),
    };
    const before = await this.summaryGuard.snapshot(context, guardInput).catch(() => null);
    if (before !== null && ifNoneMatch === before) {
      const verified = await this.summaryGuard.snapshot(context, guardInput).catch(() => null);
      if (verified === before) return { status: 'unchanged', etag: before };
    }
    const result = await this.archiveSummary(context, normalizedInput);
    if (result.status !== 'ok' || before === null) return result;
    const after = await this.summaryGuard.snapshot(context, guardInput).catch(() => null);
    return after === before ? { ...result, etag: before } : result;
  }

  async list(context: MatchReadContext, input: { limit: number; cursor?: MatchListCursor | null; map?: string; outcome?: string; from?: string; to?: string }): Promise<MatchListResult> {
    const initial = await this.authorize(() => this.access.authorizeList(context));
    if (!initial) return { status: 'restricted' };
    if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 100) return { status: 'invalid-query' };
    if ((input.map !== undefined && (typeof input.map !== 'string' || input.map.trim().length > 80))
      || (input.outcome !== undefined && !['win', 'draw', 'loss', 'unknown'].includes(input.outcome))
      || ((input.from === undefined) !== (input.to === undefined))
      || (input.from !== undefined && input.to !== undefined && kyivCalendarRangeBounds(input.from, input.to) === null)) return { status: 'invalid-query' };
    const map = input.map?.trim().toLowerCase();
    const filters: MatchListFilters = {
      ...(map ? { map } : {}),
      ...(input.outcome === undefined ? {} : { outcome: input.outcome as Exclude<MatchOutcome, 'conflicted'> }),
      ...(input.from === undefined ? {} : { from: input.from, to: input.to! }),
    };
    if ((filters.map !== undefined && !initial.fields.includes('map'))
      || (filters.outcome !== undefined && !initial.fields.includes('result'))
      || (filters.from !== undefined && !initial.fields.includes('matchDate'))) return { status: 'restricted' };

    let page: RepositoryMatchListPage | { status: 'invalid-cursor' | 'stale-cursor' };
    try {
      page = await this.matches.list({ view: 'canonical-match-list-v1', limit: input.limit, cursor: input.cursor ?? null, filters });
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
              if (!profileReferences.has(participant.personId)) {
                profileReferences.set(participant.personId, await this.matches.profileReferenceFor(participant.personId));
              }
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
      projectionContext: await projectionContext(context, initial.accessRevision, initial.fields),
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
    const candidateIds = record ? [...new Set(record.participants.filter(row => row.identityStatus === 'confirmed' && row.membershipAtMatch === 'unknown' && row.personId
      && record!.participants.filter(other => other.personId === row.personId).length === 1).map(row => row.personId!))] : [];
    const before = await this.archiveRoster(candidateIds);
    const after = await this.archiveRoster(candidateIds);
    const admitted = new Map([...after].filter(([id]) => before.has(id) && candidateIds.includes(id)));
    const current = await this.authorize(() => this.access.authorizeCard(context, matchId));
    if (!current || current.accessRevision !== initial.accessRevision || !sameFields(current.fields, initial.fields) || record === null) return { status: 'not-found' };
    return { status: 'found', projectionContext: await projectionContext(context, initial.accessRevision, initial.fields), revision: record.revision, fields: project(record, initial.fields, profileReferences, admitted) };
  }

  /** Profile views resolve only opaque references and repeat Access checks for every contributing match. */
  async profile(context: MatchReadContext, reference: OpaqueProfileReference, input: { period: MatchProfilePeriod; scope?: MatchStatisticsScope; from?: string; to?: string; now?: string; admittedRosterArchive?: boolean; referenceMode?: 'allocate' | 'existing-only' | 'none' }): Promise<MatchProfileResult> {
    if (!['all', 'current-month', 'current-year', 'custom'].includes(input.period)) return { status: 'invalid-period' };
    if (periodBounds(input) === 'invalid') return { status: 'invalid-period' };
    let personId: string | null;
    let records: readonly CanonicalMatchReadRecord[];
    try { personId = await this.matches.resolveProfileReference(reference); } catch { return { status: 'not-found' }; }
    if (!personId) return { status: 'not-found' };
    try { records = [...await this.matches.recordsForPerson(personId)].sort(compareCanonicalMatchRecency); } catch { return { status: 'internal-error' }; }
    const bounds = periodBounds(input);
    if (bounds === 'invalid') return { status: 'invalid-period' };
    // Only the protected roster composition can opt in, after checking the target's current
    // confirmed active identity. Historical admission is not proof of membership at match.
    // The existing roster composition already authenticates this option. For a direct card
    // link, resolve the same exact active roster identity server-side, not from request input.
    const directArchive = input.admittedRosterArchive === undefined && input.scope !== 'strict'
      ? (await this.archiveRoster([personId])).get(personId) : undefined;
    const archiveRead = input.scope !== 'strict' && (input.admittedRosterArchive === true || directArchive !== undefined);
    const participantFor = (record: CanonicalMatchReadRecord, requireInterval = false) => {
      const matches = record.participants.filter(row => row.personId === personId && row.identityStatus === 'confirmed');
      if (archiveRead) return matches.length === 1 && (matches[0]!.membershipAtMatch === 'confirmed' || matches[0]!.membershipAtMatch === 'unknown') ? matches[0] : undefined;
      return matches.find(row => row.membershipAtMatch === 'confirmed' && (!requireInterval || hasConfirmedMembershipForDate(record.matchDate, row.membershipPeriods)));
    };
    const outcomeFor = (record: CanonicalMatchReadRecord, participant = participantFor(record)): MatchOutcome => {
      if (!archiveRead) return record.outcome;
      const individual = (participant as { result?: unknown } | undefined)?.result;
      if (individual === 'win' || individual === 'draw' || individual === 'loss') return individual;
      if (individual === 'unknown' || individual === 'conflicted' || (record as { opposingResults?: unknown }).opposingResults === true) return 'unknown';
      return record.outcome === 'win' || record.outcome === 'draw' || record.outcome === 'loss' ? record.outcome : 'unknown';
    };
    // The opaque reference alone never grants profile existence.
    const candidates = records.filter(record => !!participantFor(record));
    const profileAccess: { record: CanonicalMatchReadRecord; decision: { accessRevision: string; fields: readonly MatchReadField[] } }[] = [];
    if (this.access.authorizeCards) {
      const decisions = await this.archiveCardDecisions(context, candidates);
      for (const [index, record] of candidates.entries()) {
        const decision = decisions[index];
        if (!decision?.fields?.includes('memberProfile')) continue;
        profileAccess.push({ record, decision: { accessRevision: decision.accessRevision, fields: decision.fields } });
      }
    } else {
      for (const record of candidates) {
        const decision = await this.authorize(() => this.access.authorizeCard(context, record.matchId));
        if (!decision || !decision.fields.includes('memberProfile')) continue;
        profileAccess.push({ record, decision });
      }
    }
    if (!profileAccess.length) return { status: 'not-found' };
    const baseline = profileAccess[0]!.decision;
    if (profileAccess.some(row => row.decision.accessRevision !== baseline.accessRevision || !sameFields(row.decision.fields, baseline.fields))) return { status: 'not-found' };
    // Only contributing reads are restricted by the period and fully proven membership interval.
    const canUsePeriod = !bounds || baseline.fields.includes('matchDate');
    const authorized = profileAccess.filter(({ record }) => {
      if (!matchesStatisticsScope(record, input.scope ?? 'all')) return false;
      if (!canUsePeriod) return false;
      const participant = participantFor(record, true);
      return !!participant && dateWithinRange(record.matchDate, bounds);
    });
    const projection: MatchProfileProjection = {};
    const participants = profileAccess.flatMap(({ record }) => { const participant = participantFor(record); return participant ? [participant] : []; });
    if (baseline.fields.includes('profileNickname')) {
      const current = participants.find(row => row.currentMadNickname?.status === 'confirmed')?.currentMadNickname;
      projection.nickname = directArchive?.nickname ?? (current?.status === 'confirmed' ? current.value.trim().slice(0, 80) || null : null);
    }
    if (baseline.fields.includes('profileRole')) {
      const role = participants.find(row => row.organizationRole?.status === 'confirmed')?.organizationRole;
      projection.role = directArchive?.role ?? (role?.status === 'confirmed' ? role.value.trim().slice(0, 80) || null : null);
    }
    if (baseline.fields.includes('profileAvatar')) projection.avatar = null;
    if (canUsePeriod && baseline.fields.includes('matchHistory') && ['matchDate', 'result', 'map'].some(field => baseline.fields.includes(field as MatchReadField))) {
      const existingOnly = input.referenceMode === 'existing-only';
      const references = input.referenceMode === 'none' ? null : existingOnly
        ? this.matches.existingMatchReferencesForPerson
          ? await this.matches.existingMatchReferencesForPerson(personId)
          : new Map<string, OpaqueMatchReference>()
        : archiveRead && this.matches.existingMatchReferencesForPerson
          ? await this.matches.existingMatchReferencesForPerson(personId)
          : null;
      projection.history = await Promise.all(authorized.map(async ({ record }) => {
      const participant = participantFor(record);
      const stats = baseline.fields.includes('playerStatistics') ? projectStatistics(participant?.statistics) : undefined;
      const cardRef = input.referenceMode === 'none' ? undefined : references ? references.get(record.matchId) : existingOnly ? undefined : await this.matches.referenceFor(record.matchId);
      return {
        ...(cardRef !== undefined ? { cardRef } : {}),
        ...(baseline.fields.includes('matchDate') ? { date: project(record, ['matchDate']).matchDate ?? { status: 'unknown' as const } } : {}),
        ...(baseline.fields.includes('result') ? { result: outcomeFor(record) === 'conflicted' ? null : outcomeFor(record) } : {}),
        ...(baseline.fields.includes('map') ? { map: project(record, ['map']).map ?? { status: 'unknown' as const } } : {}),
        ...(stats ? { ...stats } : {}),
      };
      }));
    }
    if (baseline.fields.includes('membershipHistory')) {
      const periods = participants.filter(row => row.membershipAtMatch === 'confirmed').flatMap(row => row.membershipPeriods ?? []);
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
        const participant = participantFor(record, true)!;
        const contributionAvailable = archiveRead ? record.statistics !== 'conflicted' : record.statistics === 'eligible' || record.statistics === 'partial';
        // Archived observations stay separate from the strict official statistical scope.
        const eligible = matchesStatisticsScope(record, input.scope ?? 'all') && (archiveRead || (record.statisticalScope === 'eligible' && contributionAvailable));
        return { canonicalMatchId: record.matchId, revision: record.revision, outcome: outcomeFor(record, participant), eligible, completeness: contributionAvailable ? record.completeness : 'incomplete', statistics: contributionAvailable ? participant.statistics ?? {} : {} };
      });
      const aggregate = aggregateMatchStatistics(rows);
      const rating = aggregate.rating.status === 'confirmed'
        ? { status: 'confirmed' as const, value: aggregate.rating.value, coverage: aggregate.rating.coverage }
        : { status: 'unknown' as const };
      // Personal Wrapped reads outcome facts only when both profile statistics and result
      // are granted. It does not infer unknown outcomes from the statistics aggregate.
      const wrapped = baseline.fields.includes('result') ? (() => {
        const uniqueEligible = new Map<string, MatchOutcome>();
        for (const { record } of authorized) {
          const outcome = outcomeFor(record);
          if (matchesStatisticsScope(record, input.scope ?? 'all')
            && ['win', 'draw', 'loss', 'unknown'].includes(outcome)
            && !uniqueEligible.has(record.matchId)) uniqueEligible.set(record.matchId, outcome);
        }
        const wrappedRecords = [...uniqueEligible.values()];
        const wins = wrappedRecords.filter(outcome => outcome === 'win').length;
        const draws = wrappedRecords.filter(outcome => outcome === 'draw').length;
        const losses = wrappedRecords.filter(outcome => outcome === 'loss').length;
        const knownOutcomeMatches = wins + draws + losses;
        return {
          eligibleMatches: wrappedRecords.length,
          knownOutcomeMatches,
          unknownOutcomeMatches: wrappedRecords.filter(outcome => outcome === 'unknown').length,
          confirmedOutcomes: { wins, draws, losses },
          winPercent: knownOutcomeMatches > 0 ? 100 * wins / knownOutcomeMatches : null,
          coverage: 'unknown' as const,
        } satisfies MatchProfileWrapped;
      })() : undefined;
      const sampleCoverage = (() => {
        const byMatch = new Map<string, StatisticMatchInput[]>();
        for (const item of rows) {
          const list = byMatch.get(item.canonicalMatchId) ?? [];
          list.push(item);
          byMatch.set(item.canonicalMatchId, list);
        }
        const fingerprint = (item: StatisticMatchInput) => {
          const s = item.statistics;
          return JSON.stringify([item.outcome, item.eligible, item.completeness,
            s.kills ?? null, s.deaths ?? null, s.assists ?? null, s.damage ?? null,
            s.roundsPlayed ?? null, s.headshotKills ?? null,
            s.kast ? [s.kast.numerator, s.kast.denominator, s.kast.method] : null,
            s.rating ? [s.rating.value, s.rating.method] : null,
            s.accuracy ? [s.accuracy.numerator, s.accuracy.denominator, s.accuracy.method] : null]);
        };
        const eligibleRows = [...byMatch.values()]
          .flatMap(group => {
            const first = fingerprint(group[0]!);
            return group.every(item => fingerprint(item) === first) ? [group[0]!] : [];
          })
          .filter(item => item.eligible);
        let killsMatches = 0; let deathsMatches = 0; let assistsMatches = 0; let kdPairedMatches = 0;
        let kdPairedKills = 0; let kdPairedDeaths = 0; let observedAdrMatches = 0; let observedHsMatches = 0;
        let observedKastMatches = 0; let observedRatingMatches = 0; let observedSAccMatches = 0;
        for (const row of eligibleRows) {
          const s = row.statistics as (PlayerMatchStatistics & { adr?: unknown; hsPercent?: unknown; kastPercent?: unknown; sAccPercent?: unknown; metricProvenance?: Record<string, { confidence?: unknown; kind?: unknown }> }) | undefined;
          const kills = Number.isSafeInteger(s?.kills) && s!.kills! >= 0 ? s!.kills! : null;
          const deaths = Number.isSafeInteger(s?.deaths) && s!.deaths! >= 0 ? s!.deaths! : null;
          if (kills !== null) killsMatches++; if (deaths !== null) deathsMatches++;
          if (Number.isSafeInteger(s?.assists) && s!.assists! >= 0) assistsMatches++;
          if (kills !== null && deaths !== null) { kdPairedMatches++; kdPairedKills += kills; kdPairedDeaths += deaths; }
          if ((typeof s?.adr === 'number' && Number.isFinite(s.adr) && s.adr >= 0) || (typeof s?.damage === 'number' && s.damage >= 0 && typeof s.roundsPlayed === 'number' && s.roundsPlayed > 0)) observedAdrMatches++;
          if ((typeof s?.hsPercent === 'number' && s.hsPercent >= 0 && s.hsPercent <= 100) || (typeof s?.headshotKills === 'number' && s.headshotKills >= 0 && kills !== null && kills > 0)) observedHsMatches++;
          if ((typeof s?.kastPercent === 'number' && s.kastPercent >= 0 && s.kastPercent <= 100) || !!s?.kast && s.kast.denominator > 0) observedKastMatches++;
          if (s?.rating && Number.isFinite(s.rating.value)) observedRatingMatches++;
          const prov = s?.metricProvenance?.sAcc;
          if ((!prov || (prov.confidence !== 'unverified' && prov.confidence !== 'ambiguous' && prov.kind !== 'excluded')) && typeof s?.sAccPercent === 'number' && s.sAccPercent >= 0 && s.sAccPercent <= 100) observedSAccMatches++;
        }
        return { totalMatches: eligibleRows.length, killsMatches, deathsMatches, assistsMatches, kdPairedMatches, kdPairedKills, kdPairedDeaths, knownOutcomeMatches: aggregate.wins + aggregate.draws + aggregate.losses, unknownOutcomeMatches: eligibleRows.length - aggregate.wins - aggregate.draws - aggregate.losses, observedAdrMatches, observedHsMatches, observedKastMatches, observedRatingMatches, observedSAccMatches };
      })();
      projection.statistics = { ...aggregate, rating, sampleCoverage, ...(wrapped ? { wrapped } : {}) };
    }
    if (directArchive && !(await this.archiveRoster([personId])).has(personId)) return { status: 'not-found' };
    const current: ({ accessRevision: string; fields: readonly MatchReadField[] } | null)[] = [];
    if (this.access.authorizeCards) {
      const decisions = await this.archiveCardDecisions(context, profileAccess.map(({ record }) => record));
      current.push(...decisions.map(decision => decision?.fields ? { accessRevision: decision.accessRevision, fields: decision.fields } : null));
    } else {
      for (let offset = 0; offset < profileAccess.length; offset += profileFinalAccessBatchSize) {
        const batch = profileAccess.slice(offset, offset + profileFinalAccessBatchSize);
        current.push(...await Promise.all(batch.map(({ record }) => this.authorize(() => this.access.authorizeCard(context, record.matchId)))));
      }
    }
    if (current.some(decision => !decision || decision.accessRevision !== baseline.accessRevision || !sameFields(decision.fields, baseline.fields))) return { status: 'not-found' };
    return { status: 'found', projectionContext: await projectionContext(context, baseline.accessRevision, baseline.fields), fields: projection };
  }

  /** Read fresh ordered Access decisions at each existing validation boundary.
   * Non-uniform or older policies retain the original individual-card path. */
  private async archiveCardDecisions(context: MatchReadContext, records: readonly CanonicalMatchReadRecord[]) {
    const projectDecision = (decision: MatchReadDecision) => ({ accessRevision: decision.accessRevision, fields: normalizeFields(decision) });
    if (this.access.authorizeCards && records.length > 0) {
      try {
        const decisions = await this.access.authorizeCards(context, records.map(record => record.matchId));
        if (!Array.isArray(decisions) || decisions.length !== records.length) return records.map(() => null);
        return decisions.map(projectDecision);
      } catch { return records.map(() => null); }
    }
    return mapConcurrentOrdered(records, archiveSummaryAccessBatchSize, async record => {
      try { return projectDecision(await this.access.authorizeCard(context, record.matchId)); }
      catch { return null; }
    });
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
