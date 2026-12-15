/** Pure Community rules. Persistence, account verification and evidence collection live behind replaceable owner ports. */

export type PersonId = string & { readonly __personId: unique symbol };
export type UtcInstant = string & { readonly __utcInstant: unique symbol };

/** F20 play intent stays current for exactly two hours from confirmed creation. */
export function lobbyPlayIntentExpiresAt(createdAt: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(createdAt)) return null;
  const instant = Date.parse(createdAt);
  if (!Number.isFinite(instant) || new Date(instant).toISOString() !== createdAt) return null;
  return new Date(instant + 2 * 60 * 60 * 1000).toISOString();
}

export type ExternalAccount = {
  provider: string;
  subject: string;
  personId: PersonId;
  status: 'confirmed' | 'pending' | 'disputed';
  evidenceRef: string | null;
  confirmedBy: string | null;
  validFrom: UtcInstant | null;
  validUntil: UtcInstant | null;
};

export type IdentityResolution =
  | { status: 'confirmed'; personId: PersonId; evidenceRef: string }
  | { status: 'unknown'; reason: 'unconfirmed-account' | 'no-account-evidence' }
  | { status: 'conflicted'; reason: 'overlapping-account-assignments' };

/** Account subjects can resolve a person only when an authorized confirmation is present. Nicknames are intentionally not accepted here. */
export function resolveConfirmedAccount(
  provider: string,
  subject: string,
  at: UtcInstant,
  accounts: readonly ExternalAccount[],
): IdentityResolution {
  const matching = accounts.filter(account => account.provider === provider && account.subject === subject);
  const active = matching.filter(account => {
    const starts = account.validFrom === null || account.validFrom <= at;
    const notEnded = account.validUntil === null || at < account.validUntil;
    return starts && notEnded;
  });
  const confirmed = active.filter(account => account.status === 'confirmed' && account.evidenceRef && account.confirmedBy);
  const distinctPeople = new Set(confirmed.map(account => account.personId));
  if (distinctPeople.size > 1) return { status: 'conflicted', reason: 'overlapping-account-assignments' };
  if (distinctPeople.size === 1) {
    const account = confirmed[0]!;
    return { status: 'confirmed', personId: account.personId, evidenceRef: account.evidenceRef! };
  }
  if (active.length > 0 || matching.length > 0) return { status: 'unknown', reason: 'unconfirmed-account' };
  return { status: 'unknown', reason: 'no-account-evidence' };
}

export type MembershipPeriod = {
  membershipPeriodId: string;
  personId: PersonId;
  /** An absent date is unknown; it never means that the period is open-ended. */
  startsAt: MembershipStart;
  endsAt: MembershipEnd;
  revision: number;
};

export type MembershipStart =
  | { status: 'confirmed'; at: UtcInstant; precision: 'instant' | 'approximate'; evidenceRef: string }
  | { status: 'unknown' };

export type MembershipEnd =
  | { status: 'confirmed'; kind: 'closed'; at: UtcInstant; precision: 'instant' | 'approximate'; evidenceRef: string }
  | { status: 'confirmed'; kind: 'open'; confirmedThrough: UtcInstant; evidenceRef: string }
  | { status: 'unknown' };

export type MembershipAtMatch =
  | { status: 'confirmed'; membershipPeriodId: string; revision: number; evidenceRef: string }
  | { status: 'not_member'; reason: 'outside-confirmed-periods' }
  | { status: 'unknown'; reason: 'missing-or-uncertain-dates' }
  | { status: 'conflicted'; reason: 'overlapping-membership-evidence' };

export type MatchTime =
  | { status: 'confirmed'; at: UtcInstant; precision: 'instant' | 'approximate'; evidenceRef: string }
  | { status: 'unknown' };

function timeValue(value: UtcInstant): number | null {
  if (!value.endsWith('Z')) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function membershipPeriodAt(period: MembershipPeriod, at: MatchTime): 'inside' | 'outside' | 'unknown' | 'conflicted' {
  if (at.status !== 'confirmed' || at.precision !== 'instant') return 'unknown';
  const matchTime = timeValue(at.at);
  if (matchTime === null || !at.evidenceRef) return 'unknown';

  const exactStart = period.startsAt.status === 'confirmed' && period.startsAt.precision === 'instant' && period.startsAt.evidenceRef ? period.startsAt : null;
  const startTime = exactStart ? timeValue(exactStart.at) : null;
  const exactClosedEnd = period.endsAt.status === 'confirmed' && period.endsAt.kind === 'closed'
    && period.endsAt.precision === 'instant' && period.endsAt.evidenceRef ? period.endsAt : null;
  const endTime = exactClosedEnd ? timeValue(exactClosedEnd.at) : null;

  if (exactStart && startTime !== null && exactClosedEnd && endTime !== null && endTime <= startTime) return 'conflicted';
  if (exactStart && startTime !== null && period.endsAt.status === 'confirmed' && period.endsAt.kind === 'open') {
    const confirmedThrough = timeValue(period.endsAt.confirmedThrough);
    if (confirmedThrough !== null && confirmedThrough < startTime) return 'conflicted';
  }

  // A precise start/end can prove non-membership even when the opposite bound is unknown.
  if (exactStart && startTime !== null && matchTime < startTime) return 'outside';
  if (exactClosedEnd && endTime !== null && matchTime >= endTime) return 'outside';

  if (!exactStart || startTime === null || !exactStart.evidenceRef) return 'unknown';
  if (matchTime < startTime) return 'outside';

  if (period.endsAt.status === 'confirmed' && period.endsAt.kind === 'closed') {
    if (!exactClosedEnd || endTime === null || !exactClosedEnd.evidenceRef) return 'unknown';
    return matchTime < endTime ? 'inside' : 'outside';
  }
  if (period.endsAt.status === 'confirmed' && period.endsAt.kind === 'open') {
    const confirmedThrough = timeValue(period.endsAt.confirmedThrough);
    if (confirmedThrough === null || !period.endsAt.evidenceRef) return 'unknown';
    return matchTime <= confirmedThrough ? 'inside' : 'unknown';
  }
  return 'unknown';
}

/** Membership uses exact half-open periods [startsAt, endsAt); unknown boundaries never inherit current roster state. */
export function membershipAtMatch(
  personId: PersonId,
  at: MatchTime,
  periods: readonly MembershipPeriod[],
): MembershipAtMatch {
  const relevant = periods.filter(period => period.personId === personId);
  if (relevant.length === 0) return { status: 'unknown', reason: 'missing-or-uncertain-dates' };
  const evaluations = relevant.map(period => ({ period, state: membershipPeriodAt(period, at) }));
  if (evaluations.some(item => item.state === 'conflicted')) {
    return { status: 'conflicted', reason: 'overlapping-membership-evidence' };
  }
  const inside = evaluations.filter(item => item.state === 'inside');
  const possible = evaluations.filter(item => item.state !== 'outside');
  if (inside.length > 1 || (inside.length === 1 && possible.length > 1)) {
    return { status: 'conflicted', reason: 'overlapping-membership-evidence' };
  }
  if (inside.length === 1) {
    const period = inside[0]!.period;
    const startEvidence = period.startsAt.status === 'confirmed' ? period.startsAt.evidenceRef : '';
    const endEvidence = period.endsAt.status === 'confirmed' ? period.endsAt.evidenceRef : '';
    if (!startEvidence || !endEvidence || !Number.isInteger(period.revision) || period.revision < 1) {
      return { status: 'unknown', reason: 'missing-or-uncertain-dates' };
    }
    return {
      status: 'confirmed', membershipPeriodId: period.membershipPeriodId, revision: period.revision,
      evidenceRef: `${startEvidence};${endEvidence}`,
    };
  }
  if (possible.length > 0) return { status: 'unknown', reason: 'missing-or-uncertain-dates' };
  return { status: 'not_member', reason: 'outside-confirmed-periods' };
}
