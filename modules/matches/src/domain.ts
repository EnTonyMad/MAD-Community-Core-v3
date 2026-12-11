/** Pure match and ingestion identity rules. This module does not implement persistence or a statistical pipeline. */

export type StableId = string & { readonly __stableId: unique symbol };
export type SourceRecordKey = string & { readonly __sourceRecordKey: unique symbol };
export type ReceiptKey = string & { readonly __receiptKey: unique symbol };
export type ProcessingKey = string & { readonly __processingKey: unique symbol };
export type PayloadDigest = `sha256:${string}`;

/** Confirmed match-time fact. All full instants are normalized to UTC at the trusted ingest boundary. */
export type MatchDateFact =
  | { status: 'confirmed'; precision: 'date-time'; instant: string; evidenceRef: string }
  | { status: 'confirmed'; precision: 'day'; day: string; evidenceRef: string }
  | { status: 'confirmed'; precision: 'month'; month: string; evidenceRef: string }
  | { status: 'confirmed'; precision: 'year'; year: number; evidenceRef: string }
  | { status: 'unknown' }
  | { status: 'conflicted' };

/** Scores stay attached to the actual source sides; a MAD-side orientation is separate evidence. */
export type MatchScoreFact =
  | { status: 'confirmed'; sides: readonly [{ teamId: string; score: number }, { teamId: string; score: number }]; evidenceRef: string }
  | { status: 'unknown' }
  | { status: 'conflicted' };

function kyivLocalMidnightUtc(year: number, month: number, day: number): string {
  const desiredWallTime = Date.UTC(year, month - 1, day);
  let guess = desiredWallTime;
  const formatter = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  for (let attempt = 0; attempt < 4; attempt++) {
    const values = Object.fromEntries(formatter.formatToParts(new Date(guess)).map(part => [part.type, part.value]));
    const wall = Date.UTC(Number(values.year), Number(values.month) - 1, Number(values.day), Number(values.hour), Number(values.minute), Number(values.second));
    const correction = desiredWallTime - wall;
    if (!correction) break;
    guess += correction;
  }
  return new Date(guess).toISOString();
}

/** Convert a half-open pair of Kyiv calendar dates into UTC instants. */
export function kyivCalendarRangeBounds(fromDay: string, toDay: string): { from: string; to: string } | null {
  const valid = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
  if (!valid(fromDay) || !valid(toDay) || fromDay >= toDay) return null;
  const parse = (value: string) => value.split('-').map(Number);
  const [fromYear, fromMonth, fromDate] = parse(fromDay);
  const [toYear, toMonth, toDate] = parse(toDay);
  return { from: kyivLocalMidnightUtc(fromYear!, fromMonth!, fromDate!), to: kyivLocalMidnightUtc(toYear!, toMonth!, toDate!) };
}

/** Domain calendar interval; [from,to) follows Europe/Kyiv local midnight and historical DST. */
export function kyivCalendarBounds(referenceInstant: string, period: 'current-month' | 'current-year'): { from: string; to: string } {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit' }).formatToParts(new Date(referenceInstant));
  const year = Number(parts.find(part => part.type === 'year')?.value);
  const month = Number(parts.find(part => part.type === 'month')?.value);
  if (period === 'current-year') return { from: kyivLocalMidnightUtc(year, 1, 1), to: kyivLocalMidnightUtc(year + 1, 1, 1) };
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  return { from: kyivLocalMidnightUtc(year, month, 1), to: kyivLocalMidnightUtc(nextYear, nextMonth, 1) };
}

export type MetricMeasure =
  | { status: 'confirmed'; numerator: number; denominator: number; coverage: 'complete' | 'incomplete' }
  | { status: 'unknown' };

export type PlayerMatchStatistics = {
  kills?: number;
  deaths?: number;
  assists?: number;
  damage?: number;
  roundsPlayed?: number;
  headshotKills?: number;
  kast?: { numerator: number; denominator: number; method: string };
  rating?: { value: number; method: string };
  accuracy?: { numerator: number; denominator: number; method: string };
};

export type StatisticMatchInput = {
  canonicalMatchId: string;
  revision: string;
  outcome: 'win' | 'draw' | 'loss' | 'unknown' | 'conflicted';
  eligible: boolean;
  completeness: 'complete' | 'incomplete';
  statistics: PlayerMatchStatistics;
};

export type MatchStatistics = {
  matches: number;
  wins: number;
  draws: number;
  losses: number;
  kills: number | null;
  deaths: number | null;
  assists: number | null;
  plusMinus: number | null;
  plusMinusCoverage: 'complete' | 'incomplete' | 'unknown';
  kd: MetricMeasure;
  adr: MetricMeasure;
  headshotPercent: MetricMeasure;
  winPercent: MetricMeasure;
  kast: MetricMeasure;
  rating: { status: 'confirmed'; value: number; method: string; coverage: 'complete' | 'incomplete' } | { status: 'unknown' };
  accuracy: MetricMeasure;
  completeness: 'complete' | 'incomplete';
};

const ratio = (numerator: number, denominator: number, incomplete: boolean): MetricMeasure =>
  denominator > 0
    ? { status: 'confirmed', numerator, denominator, coverage: incomplete ? 'incomplete' : 'complete' }
    : { status: 'unknown' };

/**
 * Deterministic aggregation over a canonical snapshot. Replayed equivalent rows are deduplicated by
 * canonical ID. If two different contributions for one ID are present, neither is selected: the
 * repository must supply the accepted current revision, never ask this function to order revisions.
 */
export function aggregateMatchStatistics(input: readonly StatisticMatchInput[]): MatchStatistics {
  const byMatch = new Map<string, StatisticMatchInput[]>();
  for (const item of input) {
    const rows = byMatch.get(item.canonicalMatchId) ?? [];
    rows.push(item);
    byMatch.set(item.canonicalMatchId, rows);
  }
  const current = [...byMatch.values()].flatMap(rows => {
    const fingerprint = (item: StatisticMatchInput) => {
      const stats = item.statistics;
      return JSON.stringify([item.outcome, item.eligible, item.completeness,
        stats.kills ?? null, stats.deaths ?? null, stats.assists ?? null, stats.damage ?? null,
        stats.roundsPlayed ?? null, stats.headshotKills ?? null,
        stats.kast ? [stats.kast.numerator, stats.kast.denominator, stats.kast.method] : null,
        stats.rating ? [stats.rating.value, stats.rating.method] : null,
        stats.accuracy ? [stats.accuracy.numerator, stats.accuracy.denominator, stats.accuracy.method] : null]);
    };
    const contribution = fingerprint(rows[0]!);
    return rows.every(item => fingerprint(item) === contribution) ? [rows[0]!] : [];
  });
  const eligible = current.filter(item => item.eligible);
  const knownOutcomes = eligible.filter(item => ['win', 'draw', 'loss'].includes(item.outcome));
  const wins = knownOutcomes.filter(item => item.outcome === 'win').length;
  const draws = knownOutcomes.filter(item => item.outcome === 'draw').length;
  const losses = knownOutcomes.filter(item => item.outcome === 'loss').length;
  const sumKnown = (key: 'kills' | 'deaths' | 'assists') => {
    const present = eligible.filter(item => Number.isSafeInteger(item.statistics[key]) && item.statistics[key]! >= 0);
    return { value: present.length ? present.reduce((sum, item) => sum + item.statistics[key]!, 0) : null, incomplete: present.length !== eligible.length || eligible.some(item => item.completeness === 'incomplete') };
  };
  const kills = sumKnown('kills');
  const deaths = sumKnown('deaths');
  const assists = sumKnown('assists');
  const pairedCounts = eligible.filter(item => Number.isSafeInteger(item.statistics.kills) && item.statistics.kills! >= 0
    && Number.isSafeInteger(item.statistics.deaths) && item.statistics.deaths! >= 0);
  const plusMinus = pairedCounts.length > 0
    ? pairedCounts.reduce((sum, item) => sum + item.statistics.kills! - item.statistics.deaths!, 0)
    : null;
  const plusMinusCoverage = plusMinus === null ? 'unknown' as const
    : pairedCounts.length === eligible.length && eligible.every(item => item.completeness === 'complete') ? 'complete' as const : 'incomplete' as const;
  const pairs = (numeratorKey: 'kills' | 'headshotKills' | 'damage', denominatorKey: 'deaths' | 'kills' | 'roundsPlayed') => {
    const rows = eligible.filter(item => Number.isFinite(item.statistics[numeratorKey]) && item.statistics[numeratorKey]! >= 0
      && Number.isFinite(item.statistics[denominatorKey]) && item.statistics[denominatorKey]! >= 0);
    return {
      numerator: rows.reduce((sum, item) => sum + item.statistics[numeratorKey]!, 0),
      denominator: rows.reduce((sum, item) => sum + item.statistics[denominatorKey]!, 0),
      incomplete: rows.length !== eligible.length || rows.some(item => item.completeness === 'incomplete'),
    };
  };
  const kd = pairs('kills', 'deaths');
  const adr = pairs('damage', 'roundsPlayed');
  const hs = pairs('headshotKills', 'kills');
  const metricRows = (key: 'kast' | 'accuracy') => eligible.filter(item => item.statistics[key] !== undefined);
  const combineMetric = (key: 'kast' | 'accuracy'): MetricMeasure => {
    const rows = metricRows(key);
    if (!rows.length) return { status: 'unknown' };
    const method = rows[0]!.statistics[key]!.method;
    if (rows.some(item => item.statistics[key]!.method !== method)) return { status: 'unknown' };
    const numerator = rows.reduce((sum, item) => sum + item.statistics[key]!.numerator, 0);
    const denominator = rows.reduce((sum, item) => sum + item.statistics[key]!.denominator, 0);
    return ratio(numerator, denominator, rows.length !== eligible.length || rows.some(item => item.completeness === 'incomplete'));
  };
  const ratingRows = eligible.filter(item => item.statistics.rating !== undefined);
  const ratingMethod = ratingRows[0]?.statistics.rating?.method;
  // Rating aggregation is not defined by a ratio. Expose only a single eligible match value;
  // multiple ratings remain unknown until a method-specific aggregation rule is approved.
  const rating = ratingMethod && ratingRows.length === 1 && ratingRows.length === eligible.length
    ? { status: 'confirmed' as const, value: ratingRows[0]!.statistics.rating!.value, method: ratingMethod, coverage: ratingRows[0]!.completeness === 'incomplete' ? 'incomplete' as const : 'complete' as const }
    : { status: 'unknown' as const };
  return {
    matches: eligible.length, wins, draws, losses,
    kills: kills.value, deaths: deaths.value, assists: assists.value,
    plusMinus, plusMinusCoverage,
    kd: kills.value === null || deaths.value === null ? { status: 'unknown' } : ratio(kd.numerator, kd.denominator, kd.incomplete),
    adr: ratio(adr.numerator, adr.denominator, adr.incomplete),
    headshotPercent: ratio(hs.numerator, hs.denominator, hs.incomplete),
    winPercent: ratio(wins, knownOutcomes.length, knownOutcomes.length !== eligible.length || eligible.some(item => item.completeness === 'incomplete')),
    kast: combineMetric('kast'), rating,
    accuracy: combineMetric('accuracy'),
    completeness: eligible.every(item => item.completeness === 'complete') ? 'complete' : 'incomplete',
  };
}

export type SourceRecordIdentity = {
  sourceId: string;
  sourceRecordId: string;
};

export type SourceReceiptIdentity = SourceRecordIdentity & {
  /** Upstream revision. It is independent of both payload digest and MAD IDs. */
  sourceRecordVersion: string | null;
  /** Digest of exact received bytes; it is not an entity ID or a truth claim. */
  payloadDigest: PayloadDigest;
  reliableVersion: boolean;
};

export type ReceiptSelector =
  | { kind: 'version'; sourceRecordVersion: string }
  | { kind: 'digest'; payloadDigest: PayloadDigest };

export function sourceRecordKey(identity: SourceRecordIdentity): SourceRecordKey {
  return JSON.stringify([identity.sourceId, identity.sourceRecordId]) as SourceRecordKey;
}

export function receiptSelector(input: SourceReceiptIdentity): ReceiptSelector {
  if (input.reliableVersion && input.sourceRecordVersion !== null) {
    return { kind: 'version', sourceRecordVersion: input.sourceRecordVersion };
  }
  return { kind: 'digest', payloadDigest: input.payloadDigest };
}

export function receiptKey(input: SourceReceiptIdentity): ReceiptKey {
  const selector = receiptSelector(input);
  return JSON.stringify([input.sourceId, input.sourceRecordId, selector.kind, selector.kind === 'version' ? selector.sourceRecordVersion : selector.payloadDigest]) as ReceiptKey;
}

export type ProcessingVersions = {
  formatVersion: string;
  schemaVersion: string;
  parserVersion: string;
  normalizerVersion: string;
  semanticInputsVersion: string;
};

/** Processing key is distinct from record key, upstream version, digest, receipt ID, and canonical match ID. */
export function processingKey(receiptId: StableId, digest: PayloadDigest, versions: ProcessingVersions): ProcessingKey {
  return JSON.stringify([
    receiptId,
    digest,
    versions.formatVersion,
    versions.schemaVersion,
    versions.parserVersion,
    versions.normalizerVersion,
    versions.semanticInputsVersion,
  ]) as ProcessingKey;
}

export type ReceiptDisposition =
  | { status: 'new'; receiptKey: ReceiptKey; reason: 'first-delivery' | 'new-digest-candidate' }
  | { status: 'repeat'; receiptId: StableId; disposition: string }
  | { status: 'conflict'; receiptId: StableId; reason: 'same-receipt-key-different-digest'; incomingDigest: PayloadDigest; acceptedDigest: PayloadDigest };

export type ExistingReceipt = {
  key: ReceiptKey;
  receiptId: StableId;
  payloadDigest: PayloadDigest;
  disposition: string;
};

/** Pure decision only: a persistence adapter must enforce the lookup/insert atomically and durably. */
export function assessReceiptDelivery(
  incoming: SourceReceiptIdentity,
  existingByKey: readonly ExistingReceipt[],
): ReceiptDisposition {
  const key = receiptKey(incoming);
  const existing = existingByKey.find(receipt => receipt.key === key);
  if (existing) {
    if (existing.payloadDigest === incoming.payloadDigest) {
      return { status: 'repeat', receiptId: existing.receiptId, disposition: existing.disposition };
    }
    return {
      status: 'conflict', receiptId: existing.receiptId, reason: 'same-receipt-key-different-digest',
      incomingDigest: incoming.payloadDigest, acceptedDigest: existing.payloadDigest,
    };
  }
  const sameRecordExists = existingByKey.some(receipt => {
    // Keys are JSON tuples; compare the independent (source, source record) prefix.
    const prior = JSON.parse(receipt.key) as unknown[];
    return prior[0] === incoming.sourceId && prior[1] === incoming.sourceRecordId;
  });
  return { status: 'new', receiptKey: key, reason: sameRecordExists ? 'new-digest-candidate' : 'first-delivery' };
}

export type EvidenceValue<T> =
  | { status: 'confirmed'; value: T; evidenceRef: string }
  | { status: 'unknown' }
  | { status: 'conflicted' };

export type MatchParticipant = {
  /** A person ID is countable only with confirmed identity; nicknames are not represented here. */
  personId: string | null;
  identityStatus: 'confirmed' | 'unknown' | 'conflicted';
  identityEvidenceRef: string | null;
  teamId: string | null;
  teamAssignment: 'confirmed' | 'unknown' | 'conflicted';
  teamEvidenceRef: string | null;
  membershipAtMatch: 'confirmed' | 'not_member' | 'unknown' | 'conflicted';
  membershipEvidenceRef: string | null;
};

export type TeamStructure = readonly { teamId: string; rosterSize: number }[];

export type VerifiedOutcome = 'win' | 'draw' | 'loss' | 'unknown' | 'conflicted';
export type MatchAssessment = {
  madMatch: 'confirmed' | 'not_confirmed';
  /** Structural MAD/CS2/concession classification; independent of outcome and completeness. */
  statisticalScope: 'eligible' | 'excluded' | 'unknown' | 'conflicted';
  outcome: VerifiedOutcome;
  completeness: 'complete' | 'incomplete';
  statistics: 'eligible' | 'excluded' | 'partial' | 'unknown' | 'conflicted';
  reasons: readonly string[];
};

export function assessMatch(input: {
  format: EvidenceValue<string>;
  teams: EvidenceValue<TeamStructure>;
  participants: readonly MatchParticipant[];
  outcome: VerifiedOutcome;
  completeness: 'complete' | 'incomplete';
  concession: boolean;
}): MatchAssessment {
  const confirmedTeamsByPerson = new Map<string, Set<string>>();
  for (const participant of input.participants) {
    if (participant.personId !== null && participant.identityStatus === 'confirmed'
      && participant.teamId !== null && participant.teamAssignment === 'confirmed'
      && participant.membershipAtMatch === 'confirmed'
      && participant.identityEvidenceRef && participant.teamEvidenceRef && participant.membershipEvidenceRef) {
      const teams = confirmedTeamsByPerson.get(participant.personId) ?? new Set<string>();
      teams.add(participant.teamId);
      confirmedTeamsByPerson.set(participant.personId, teams);
    }
  }
  const confirmedMadByTeam = new Map<string, Set<string>>();
  for (const [personId, teams] of confirmedTeamsByPerson) {
    // A repeated participant counts once; a person assigned to multiple teams is unresolved.
    if (teams.size !== 1) continue;
    const teamId = [...teams][0]!;
    const people = confirmedMadByTeam.get(teamId) ?? new Set<string>();
    people.add(personId);
    confirmedMadByTeam.set(teamId, people);
  }
  const madMatch = [...confirmedMadByTeam.values()].some(people => people.size >= 2) ? 'confirmed' : 'not_confirmed';
  const reasons: string[] = [];
  if (madMatch !== 'confirmed') reasons.push('minimum-two-confirmed-members-same-team-not-met');
  if (input.concession) reasons.push('concession-excluded-from-game-statistics');
  if (input.outcome === 'unknown') reasons.push('outcome-unknown');
  if (input.outcome === 'conflicted') reasons.push('outcome-conflicted');

  let formatState: 'valid' | 'excluded' | 'unknown' | 'conflicted' = 'valid';
  if (input.format.status === 'unknown') formatState = 'unknown';
  else if (input.format.status === 'conflicted') formatState = 'conflicted';
  else if (!input.format.evidenceRef) formatState = 'conflicted';
  else if (input.format.value !== 'CS2') formatState = 'excluded';

  let teamState: 'valid' | 'excluded' | 'unknown' | 'conflicted' = 'valid';
  const declaredTeams = input.teams.status === 'confirmed' ? input.teams.value : [];
  if (input.teams.status === 'unknown') teamState = 'unknown';
  else if (input.teams.status === 'conflicted') teamState = 'conflicted';
  else if (!input.teams.evidenceRef) teamState = 'conflicted';
  else {
    const teamIds = declaredTeams.map(team => team.teamId);
    const uniqueTeamIds = new Set(teamIds);
    if (declaredTeams.some(team => !team.teamId || !Number.isInteger(team.rosterSize) || team.rosterSize < 1)
      || uniqueTeamIds.size !== declaredTeams.length) teamState = 'conflicted';
    else if (declaredTeams.length === 0 || declaredTeams.length === 1) teamState = 'conflicted';
    else if (declaredTeams.length !== 2 || declaredTeams.some(team => team.rosterSize !== 5)) teamState = 'excluded';

    const knownTeamIds = new Set(teamIds);
    const assigned = input.participants.filter(participant => participant.teamAssignment === 'confirmed');
    if (assigned.some(participant => participant.teamId === null || !knownTeamIds.has(participant.teamId))) teamState = 'conflicted';
    if (assigned.some(participant => !participant.teamEvidenceRef)) teamState = 'conflicted';
    if (input.participants.some(participant => participant.teamAssignment === 'conflicted')) teamState = 'conflicted';
    if (input.completeness === 'complete' && input.participants.some(participant => participant.teamAssignment !== 'confirmed')) {
      if (teamState === 'valid') teamState = 'unknown';
    }

    const personRows = new Map<string, number>();
    for (const participant of assigned) {
      if (participant.personId !== null && participant.identityStatus === 'confirmed') {
        personRows.set(participant.personId, (personRows.get(participant.personId) ?? 0) + 1);
      }
    }
    if ([...personRows.values()].some(count => count > 1)) teamState = 'conflicted';

    if (teamState === 'valid') {
      for (const team of declaredTeams) {
        const observedCount = assigned.filter(participant => participant.teamId === team.teamId).length;
        if (observedCount > team.rosterSize || (input.completeness === 'complete' && observedCount !== team.rosterSize)) {
          teamState = 'conflicted';
          break;
        }
      }
    }
  }

  if (formatState === 'excluded' || teamState === 'excluded') reasons.push('not-confirmed-cs2-5x5-scope');
  if (formatState === 'unknown' || teamState === 'unknown') reasons.push('format-or-team-structure-unknown');
  if (formatState === 'conflicted' || teamState === 'conflicted') reasons.push('format-or-team-structure-conflicted');

  const statisticalScope: MatchAssessment['statisticalScope'] = input.concession
    ? 'excluded'
    : formatState === 'conflicted' || teamState === 'conflicted' ? 'conflicted'
      : madMatch !== 'confirmed' || formatState === 'excluded' || teamState === 'excluded' ? 'excluded'
        : formatState === 'unknown' || teamState === 'unknown' ? 'unknown'
          : 'eligible';

  let statistics: MatchAssessment['statistics'];
  if (input.concession) statistics = 'excluded';
  else if (formatState === 'conflicted' || teamState === 'conflicted' || input.outcome === 'conflicted') statistics = 'conflicted';
  else if (madMatch !== 'confirmed' || formatState === 'excluded' || teamState === 'excluded') statistics = 'excluded';
  else if (formatState === 'unknown' || teamState === 'unknown') statistics = 'unknown';
  else if (input.outcome === 'unknown') statistics = 'unknown';
  else statistics = input.completeness === 'complete' ? 'eligible' : 'partial';
  return { madMatch, statisticalScope, outcome: input.outcome, completeness: input.completeness, statistics, reasons };
}

export type MatchLinkEvidence =
  | { kind: 'exact-source-record' }
  | { kind: 'confirmed-upstream-match-id'; value: string; semantics: 'same-real-match' }
  | { kind: 'reviewed-match-evidence'; evidenceRef: string; decision: 'confirmed' }
  | { kind: 'similarity-only'; features: readonly string[] };

export type SourceAssociation = {
  sourceId: string;
  sourceRecordId: string;
  matchId: StableId;
  decision: 'accepted';
};

export type AssociationDecision =
  | { status: 'associated'; association: SourceAssociation; idempotent: boolean }
  | { status: 'quarantine'; reason: 'insufficient-match-evidence' }
  | { status: 'conflict'; reason: 'source-record-already-associated' };

/** A new canonical ID is supplied by an ID port; it is never derived from source, nickname, fingerprint, or digest. */
export function associateSourceRecord(input: {
  source: SourceRecordIdentity;
  proposedMatchId: StableId;
  evidence: MatchLinkEvidence;
  existing: readonly SourceAssociation[];
}): AssociationDecision {
  const prior = input.existing.find(association => association.sourceId === input.source.sourceId && association.sourceRecordId === input.source.sourceRecordId);
  if (prior) {
    if (prior.matchId === input.proposedMatchId) return { status: 'associated', association: prior, idempotent: true };
    return { status: 'conflict', reason: 'source-record-already-associated' };
  }
  const sufficient = input.evidence.kind === 'exact-source-record'
    ? false
    : (input.evidence.kind === 'confirmed-upstream-match-id' && input.evidence.value.length > 0 && input.evidence.semantics === 'same-real-match')
      || (input.evidence.kind === 'reviewed-match-evidence' && input.evidence.evidenceRef.length > 0 && input.evidence.decision === 'confirmed');
  if (!sufficient) return { status: 'quarantine', reason: 'insufficient-match-evidence' };
  return {
    status: 'associated', idempotent: false,
    association: { sourceId: input.source.sourceId, sourceRecordId: input.source.sourceRecordId, matchId: input.proposedMatchId, decision: 'accepted' },
  };
}

export function createCanonicalMatch(createOpaqueId: () => StableId): { matchId: StableId } {
  return { matchId: createOpaqueId() };
}
