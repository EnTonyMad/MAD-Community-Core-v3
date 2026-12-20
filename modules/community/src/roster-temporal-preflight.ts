/** Offline-only validator for a proposed temporal roster model; it has no database or writer port. */
export type TemporalEvidence = Readonly<{
  ref: string;
  claim: 'identity' | 'role' | 'membership-status' | 'membership-start' | 'membership-end' | 'steam-link' | 'source-state' | 'suppression';
  provenance: string;
  observedAt: string;
}>;

export type MembershipBound =
  | Readonly<{ kind: 'known'; value: string; precision: 'instant' | 'day' | 'month'; evidenceRef: string }>
  | Readonly<{ kind: 'unknown'; evidenceRef: string }>
  | Readonly<{ kind: 'open'; evidenceRef: string }>;

export type TemporalRosterPerson = Readonly<{
  personRef: string;
  identity: Readonly<{ status: 'confirmed' | 'unknown' | 'conflicted'; evidenceRef: string }>;
  currentRole: Readonly<{ value: string | 'unknown'; evidenceRef: string }>;
  membershipStatus: Readonly<{ value: 'active' | 'former' | 'unknown'; evidenceRef: string }>;
  periods: readonly Readonly<{ periodRef: string; start: MembershipBound; end: MembershipBound }>[];
  steamLinks: readonly Readonly<{ subjectToken: string; status: 'confirmed' | 'unknown' | 'conflicted'; evidenceRef: string }>[];
  source: Readonly<{ state: 'present' | 'deleted'; evidenceRef: string }>;
  suppression: Readonly<{ state: 'clear' | 'confirmed' | 'unknown' | 'conflicted'; evidenceRef: string }>;
  evidence: readonly TemporalEvidence[];
}>;

export type TemporalRosterHold =
  | 'identity-unconfirmed'
  | 'role-unknown'
  | 'membership-status-unknown'
  | 'missing-membership-period'
  | 'unknown-membership-date'
  | 'unsupported-date-precision'
  | 'invalid-membership-interval'
  | 'overlapping-membership-periods'
  | 'membership-status-period-mismatch'
  | 'provenance-missing-or-mismatched'
  | 'steam-link-unconfirmed'
  | 'steam-subject-not-synthetic'
  | 'steam-subject-conflict'
  | 'deletion-suppression-unverified';

export type TemporalRosterRow = Readonly<{
  personRef: string;
  membershipStatus: 'active' | 'former' | 'unknown';
  periodCount: number;
  steamLinkCount: number;
  source: 'present' | 'deleted';
  suppression: 'clear' | 'confirmed' | 'unknown' | 'conflicted';
  decision: 'classified-no-write' | 'hold' | 'skip-suppressed';
  holds: readonly TemporalRosterHold[];
}>;

export type TemporalRosterPreflight = Readonly<{
  mode: 'synthetic-offline-no-write';
  writes: readonly [];
  rows: readonly TemporalRosterRow[];
}>;

/** Stable output for the same normalized input; dates use half-open [start,end) semantics. */
export function preflightTemporalRoster(people: readonly TemporalRosterPerson[]): TemporalRosterPreflight {
  const sorted = [...people].sort((a, b) => a.personRef.localeCompare(b.personRef, 'en'));
  const steamOwners = new Map<string, Set<string>>();
  for (const person of sorted) for (const link of person.steamLinks) {
    if (link.status !== 'confirmed' || !/^synthetic:[a-z0-9-]{1,64}$/i.test(link.subjectToken)) continue;
    const owners = steamOwners.get(link.subjectToken) ?? new Set<string>();
    owners.add(person.personRef);
    steamOwners.set(link.subjectToken, owners);
  }

  const rows = sorted.map(person => {
    const holds = new Set<TemporalRosterHold>();
    const evidenceByRef = new Map(person.evidence.map(item => [item.ref, item]));
    const evidenceMatches = (ref: string, claim: TemporalEvidence['claim']): boolean => {
      const item = evidenceByRef.get(ref);
      return !!item && item.claim === claim && item.ref.length > 0 && item.provenance.startsWith('synthetic:') && validInstant(item.observedAt);
    };
    if (!person.personRef.trim() || person.identity.status !== 'confirmed') holds.add('identity-unconfirmed');
    if (evidenceByRef.size !== person.evidence.length || !evidenceMatches(person.identity.evidenceRef, 'identity')) holds.add('provenance-missing-or-mismatched');
    if (!evidenceMatches(person.currentRole.evidenceRef, 'role')) holds.add('provenance-missing-or-mismatched');
    if (!evidenceMatches(person.membershipStatus.evidenceRef, 'membership-status')) holds.add('provenance-missing-or-mismatched');
    if (!evidenceMatches(person.source.evidenceRef, 'source-state')) holds.add('provenance-missing-or-mismatched');
    if (!evidenceMatches(person.suppression.evidenceRef, 'suppression')) holds.add('provenance-missing-or-mismatched');
    if (person.currentRole.value === 'unknown' || !person.currentRole.value.trim()) holds.add('role-unknown');
    if (person.membershipStatus.value === 'unknown') holds.add('membership-status-unknown');
    if (person.periods.length === 0) holds.add('missing-membership-period');

    const checkedPeriods = [...person.periods].sort((a, b) => boundSortKey(a.start).localeCompare(boundSortKey(b.start)) || a.periodRef.localeCompare(b.periodRef, 'en'));
    let previousEnd: string | null = null;
    let sawOpen = false;
    for (let index = 0; index < checkedPeriods.length; index += 1) {
      const period = checkedPeriods[index];
      if (!period) continue;
      if (!evidenceMatches(period.start.evidenceRef, 'membership-start') || !evidenceMatches(period.end.evidenceRef, period.end.kind === 'open' ? 'membership-status' : 'membership-end')) holds.add('provenance-missing-or-mismatched');
      if (period.start.kind === 'unknown' || period.end.kind === 'unknown') holds.add('unknown-membership-date');
      if (period.start.kind !== 'known' || (period.end.kind !== 'known' && period.end.kind !== 'open')) continue;
      if (period.start.precision === 'month' || (period.end.kind === 'known' && period.end.precision === 'month')) {
        holds.add('unsupported-date-precision');
        continue;
      }
      const start = normalizeComparableDate(period.start.value, period.start.precision);
      const end = period.end.kind === 'open' ? null : normalizeComparableDate(period.end.value, period.end.precision);
      if (!start || (period.end.kind === 'known' && (!end || end <= start))) {
        holds.add('invalid-membership-interval');
        continue;
      }
      if (sawOpen || (previousEnd !== null && start < previousEnd)) holds.add('overlapping-membership-periods');
      if (period.end.kind === 'open') {
        sawOpen = true;
        if (index !== checkedPeriods.length - 1) holds.add('overlapping-membership-periods');
      } else previousEnd = end;
    }
    if ((person.membershipStatus.value === 'active') !== sawOpen) holds.add('membership-status-period-mismatch');

    for (const link of person.steamLinks) {
      if (!evidenceMatches(link.evidenceRef, 'steam-link')) holds.add('provenance-missing-or-mismatched');
      if (link.status !== 'confirmed') holds.add('steam-link-unconfirmed');
      if (!/^synthetic:[a-z0-9-]{1,64}$/i.test(link.subjectToken)) holds.add('steam-subject-not-synthetic');
      if ((steamOwners.get(link.subjectToken)?.size ?? 0) > 1) holds.add('steam-subject-conflict');
    }
    if (!evidenceMatches(person.suppression.evidenceRef, 'suppression') || person.suppression.state === 'unknown' || person.suppression.state === 'conflicted'
      || (person.source.state === 'deleted' && person.suppression.state !== 'confirmed')) holds.add('deletion-suppression-unverified');

    const identityConflict = ['identity-unconfirmed', 'steam-link-unconfirmed', 'steam-subject-conflict'].some(reason => holds.has(reason as TemporalRosterHold));
    const decision = person.suppression.state === 'confirmed' && person.source.state === 'deleted' && !identityConflict
      ? 'skip-suppressed' as const : holds.size > 0 ? 'hold' as const : 'classified-no-write' as const;
    return Object.freeze({
      personRef: person.personRef,
      membershipStatus: person.membershipStatus.value,
      periodCount: person.periods.length,
      steamLinkCount: person.steamLinks.length,
      source: person.source.state,
      suppression: person.suppression.state,
      decision,
      holds: Object.freeze([...holds].sort()),
    });
  });
  const writes: readonly [] = [];
  return Object.freeze({ mode: 'synthetic-offline-no-write', writes, rows: Object.freeze(rows) });
}

function boundSortKey(bound: MembershipBound): string {
  return bound.kind === 'known' ? bound.value : bound.kind === 'unknown' ? '~unknown' : '~open';
}

function normalizeComparableDate(value: string, precision: 'instant' | 'day' | 'month'): string | null {
  if (precision === 'month') return null;
  if (precision === 'day') return /^\d{4}-\d{2}-\d{2}$/.test(value) && validDay(value) ? `${value}T00:00:00.000Z` : null;
  return validInstant(value) ? new Date(value).toISOString() : null;
}

function validDay(value: string): boolean {
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function validInstant(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value));
}
