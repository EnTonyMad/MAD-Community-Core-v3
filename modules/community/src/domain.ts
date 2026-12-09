/** Pure Community rules. Persistence, account verification and evidence collection live behind replaceable owner ports. */

export type PersonId = string & { readonly __personId: unique symbol };
export type UtcInstant = string & { readonly __utcInstant: unique symbol };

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
  /** A null boundary means that boundary is unknown, not unbounded. */
  startsAt: UtcInstant | null;
  endsAt: UtcInstant | null;
  revision: number;
  evidenceRef: string | null;
};

export type MembershipAtMatch =
  | { status: 'confirmed'; membershipPeriodId: string; revision: number; evidenceRef: string }
  | { status: 'not_member'; reason: 'outside-confirmed-periods' }
  | { status: 'unknown'; reason: 'missing-or-uncertain-dates' }
  | { status: 'conflicted'; reason: 'overlapping-membership-evidence' };

function membershipPeriodAt(period: MembershipPeriod, at: UtcInstant): 'inside' | 'outside' | 'unknown' {
  if (period.startsAt !== null && period.endsAt !== null) {
    return period.startsAt <= at && at < period.endsAt ? 'inside' : 'outside';
  }
  if (period.startsAt !== null && at < period.startsAt) return 'outside';
  if (period.endsAt !== null && at >= period.endsAt) return 'outside';
  return 'unknown';
}

/** Membership uses exact half-open periods [startsAt, endsAt); unknown boundaries never inherit current roster state. */
export function membershipAtMatch(
  personId: PersonId,
  at: UtcInstant,
  periods: readonly MembershipPeriod[],
): MembershipAtMatch {
  const relevant = periods.filter(period => period.personId === personId);
  if (relevant.length === 0) return { status: 'unknown', reason: 'missing-or-uncertain-dates' };
  const evaluations = relevant.map(period => ({ period, state: membershipPeriodAt(period, at) }));
  const inside = evaluations.filter(item => item.state === 'inside');
  const possible = evaluations.filter(item => item.state !== 'outside');
  if (inside.length > 1 || (inside.length === 1 && possible.length > 1)) {
    return { status: 'conflicted', reason: 'overlapping-membership-evidence' };
  }
  if (inside.length === 1) {
    const period = inside[0]!.period;
    if (!period.evidenceRef || !Number.isInteger(period.revision) || period.revision < 1) {
      return { status: 'unknown', reason: 'missing-or-uncertain-dates' };
    }
    return { status: 'confirmed', membershipPeriodId: period.membershipPeriodId, revision: period.revision, evidenceRef: period.evidenceRef };
  }
  if (possible.length > 0) return { status: 'unknown', reason: 'missing-or-uncertain-dates' };
  return { status: 'not_member', reason: 'outside-confirmed-periods' };
}
