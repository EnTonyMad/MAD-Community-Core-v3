/** Pure offline classification for normalized, synthetic roster candidates. This module has no D1 or I/O port. */
export type RosterPreflightCandidate = Readonly<{
  candidateKey: string;
  personRef: string;
  identityStatus: 'confirmed' | 'unknown' | 'conflicted';
  membershipStatus: 'active' | 'former' | 'unknown';
  steamSubjects: readonly string[];
  membershipPeriodEvidence: 'confirmed' | 'missing' | 'conflicted';
  deletionSuppressionCheck: 'clear' | 'suppressed' | 'unknown';
}>;

export type RosterPreflightHold =
  | 'duplicate-candidate-key'
  | 'duplicate-person-ref'
  | 'identity-not-confirmed'
  | 'steam-subject-invalid'
  | 'steam-subject-linked-to-multiple-people'
  | 'membership-status-unknown'
  | 'membership-period-evidence-missing'
  | 'membership-period-evidence-conflicted'
  | 'deletion-suppression-unverified'
  | 'canonical-membership-history-unsupported';

export type RosterPreflightRow = Readonly<{
  candidateKey: string;
  identity: 'confirmed' | 'unknown' | 'conflicted';
  currentMembership: 'active' | 'former' | 'unknown';
  steam: 'absent' | 'unique' | 'invalid' | 'conflicted';
  membershipPeriodEvidence: 'confirmed' | 'missing' | 'conflicted';
  deletionSuppressionCheck: 'clear' | 'suppressed' | 'unknown';
  decision: 'classified-no-write' | 'hold' | 'skip-suppressed';
  holds: readonly RosterPreflightHold[];
}>;

export type RosterPreflightResult = Readonly<{
  mode: 'offline-no-write';
  writes: readonly [];
  rows: readonly RosterPreflightRow[];
}>;

/**
 * Deterministically classify normalized candidates without mapping legacy fields,
 * inventing membership dates/tombstones, or producing persistence operations.
 * This classifies only the supplied current-state contract. It never certifies
 * a migration or emits persistence operations; membership history still needs
 * its own approved contract.
 */
export function preflightRosterCandidates(input: readonly RosterPreflightCandidate[]): RosterPreflightResult {
  const candidates = [...input].map(candidate => ({ ...candidate, steamSubjects: [...candidate.steamSubjects] }))
    .sort((left, right) => left.candidateKey.localeCompare(right.candidateKey, 'en'));
  const candidateKeyCounts = countBy(candidates, candidate => candidate.candidateKey);
  const personCounts = countBy(candidates, candidate => candidate.personRef);
  const steamOwners = new Map<string, Set<string>>();
  const invalidSteamKeys = new Set<string>();

  for (const candidate of candidates) {
    for (const subject of new Set(candidate.steamSubjects)) {
      if (!/^(0|[1-9][0-9]{0,19})$/.test(subject)) invalidSteamKeys.add(candidate.candidateKey);
      else {
        const owners = steamOwners.get(subject) ?? new Set<string>();
        owners.add(candidate.personRef);
        steamOwners.set(subject, owners);
      }
    }
  }
  const conflictedSteamKeys = new Set<string>();
  for (const candidate of candidates) {
    if (candidate.steamSubjects.some(subject => (steamOwners.get(subject)?.size ?? 0) > 1)) conflictedSteamKeys.add(candidate.candidateKey);
  }

  const rows = candidates.map(candidate => {
    const holds: RosterPreflightHold[] = [];
    if (candidateKeyCounts.get(candidate.candidateKey)! > 1) holds.push('duplicate-candidate-key');
    if (personCounts.get(candidate.personRef)! > 1) holds.push('duplicate-person-ref');
    if (candidate.identityStatus !== 'confirmed') holds.push('identity-not-confirmed');
    if (invalidSteamKeys.has(candidate.candidateKey)) holds.push('steam-subject-invalid');
    if (conflictedSteamKeys.has(candidate.candidateKey)) holds.push('steam-subject-linked-to-multiple-people');
    if (candidate.membershipStatus === 'unknown') holds.push('membership-status-unknown');
    if (candidate.membershipPeriodEvidence === 'missing') holds.push('membership-period-evidence-missing');
    if (candidate.membershipPeriodEvidence === 'conflicted') holds.push('membership-period-evidence-conflicted');
    if (candidate.deletionSuppressionCheck === 'unknown') holds.push('deletion-suppression-unverified');

    const steam = candidate.steamSubjects.length === 0 ? 'absent'
      : invalidSteamKeys.has(candidate.candidateKey) ? 'invalid'
        : conflictedSteamKeys.has(candidate.candidateKey) ? 'conflicted' : 'unique';
    const hasIdentityConflict = holds.some(reason => reason === 'duplicate-candidate-key'
      || reason === 'duplicate-person-ref' || reason === 'identity-not-confirmed'
      || reason === 'steam-subject-invalid' || reason === 'steam-subject-linked-to-multiple-people');
    const decision = candidate.deletionSuppressionCheck === 'suppressed' && !hasIdentityConflict
      ? 'skip-suppressed' as const
      : holds.length > 0 ? 'hold' as const : 'classified-no-write' as const;
    return Object.freeze({
      candidateKey: candidate.candidateKey,
      identity: candidate.identityStatus,
      currentMembership: candidate.membershipStatus,
      steam,
      membershipPeriodEvidence: candidate.membershipPeriodEvidence,
      deletionSuppressionCheck: candidate.deletionSuppressionCheck,
      decision,
      holds: Object.freeze(holds),
    });
  });
  const writes: readonly [] = [];
  return Object.freeze({ mode: 'offline-no-write', writes, rows: Object.freeze(rows) });
}

function countBy<T>(items: readonly T[], key: (item: T) => string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(key(item), (counts.get(key(item)) ?? 0) + 1);
  return counts;
}
