import type { PinnedLegacyCrosswalk } from './legacy-snapshot-source-normalizer.ts';

export type LegacyRosterIdentityRow = Readonly<{ member_id: string | null; steam_id64: string | null }>;
export type LegacyParticipantIdentityRow = Readonly<{ match_id: string; member_id: string | null; steam_id64: string | null }>;
export type ConfirmedTargetSteamLink = Readonly<{ subject: string; personRef: string; evidenceRef: string }>;
export type TargetSuppressionDigest = Readonly<{ digestKind: 'legacy-source-id' | 'steam-id64'; subjectDigest: string }>;

export type TargetDerivedCrosswalk = Readonly<{
  crosswalk: PinnedLegacyCrosswalk;
  counts: Readonly<{ linked: number; unresolved: number; suppressed: number; conflicts: number }>;
}>;

export type ConfirmedSteamReadPort = Readonly<{
  resolveConfirmed(input: { provider: 'steam'; subject: string; at: number }): Promise<
    { status: 'confirmed'; personRef: string; evidenceRef: string } | { status: 'unknown' | 'conflicted' }
  >;
}>;

export async function readD1HistoricalRecoveryGate(database: Pick<D1Database, 'prepare'>): Promise<'open' | 'locked_pending_reconciliation' | 'unknown'> {
  try {
    const result = await database.prepare(`
      SELECT state FROM community_recovery_gate WHERE gate_id = 'primary'
    `).all<unknown>();
    if (!result || !Array.isArray(result.results) || result.results.length !== 1) return 'unknown';
    const state = (result.results[0] as Record<string, unknown> | null)?.state;
    return state === 'open' || state === 'locked_pending_reconciliation' ? state : 'unknown';
  } catch { return 'unknown'; }
}

export async function readD1HistoricalSuppressionDigests(database: Pick<D1Database, 'prepare'>): Promise<readonly TargetSuppressionDigest[]> {
  const result = await database.prepare(`
    SELECT digest_kind AS digestKind, subject_digest AS subjectDigest
      FROM community_roster_import_suppressions
     ORDER BY digest_kind COLLATE BINARY, subject_digest COLLATE BINARY
  `).all<unknown>();
  if (!result || !Array.isArray(result.results)
    || !result.results.every(row => !!row && typeof row === 'object' && !Array.isArray(row)
      && ((row as Record<string, unknown>).digestKind === 'legacy-source-id' || (row as Record<string, unknown>).digestKind === 'steam-id64')
      && typeof (row as Record<string, unknown>).subjectDigest === 'string'
      && /^[a-f0-9]{64}$/.test((row as Record<string, unknown>).subjectDigest as string))) {
    throw new Error('historical suppression readback unavailable');
  }
  return result.results as TargetSuppressionDigest[];
}

const sha256 = async (value: string): Promise<string> => {
  const bytes = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
};

function validRows(roster: readonly LegacyRosterIdentityRow[], links: readonly ConfirmedTargetSteamLink[], suppressions: readonly TargetSuppressionDigest[]): boolean {
  return roster.every(row => (row.member_id === null || (typeof row.member_id === 'string' && !!row.member_id.trim()))
      && (row.steam_id64 === null || (typeof row.steam_id64 === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(row.steam_id64))))
    && links.every(row => /^(0|[1-9][0-9]{0,19})$/.test(row.subject) && !!row.personRef.trim() && !!row.evidenceRef.trim())
    && suppressions.every(row => /^[a-f0-9]{64}$/.test(row.subjectDigest));
}

/**
 * Derive only exact legacy-roster-member -> snapshot Steam subject -> confirmed target link
 * associations. Participant Steam IDs can match suppression records, but are never an
 * identity fallback. All digests and identifiers remain in memory.
 */
export async function deriveTargetConfirmedCrosswalk(input: Readonly<{
  sourceSha256: string;
  roster: readonly LegacyRosterIdentityRow[];
  participants: readonly LegacyParticipantIdentityRow[];
  confirmedTargetLinks: readonly ConfirmedTargetSteamLink[];
  suppressions: readonly TargetSuppressionDigest[];
}>): Promise<TargetDerivedCrosswalk> {
  if (!/^[a-f0-9]{64}$/.test(input.sourceSha256) || !validRows(input.roster, input.confirmedTargetLinks, input.suppressions)) {
    throw new TypeError('historical target crosswalk input invalid');
  }
  const suppressionKeys = new Set(input.suppressions.map(row => `${row.digestKind}:${row.subjectDigest}`));
  const suppressed = async (kind: TargetSuppressionDigest['digestKind'], value: string | null | undefined) =>
    !!value && suppressionKeys.has(`${kind}:${await sha256(value)}`);

  const targetBySteam = new Map<string, Set<string>>();
  for (const link of input.confirmedTargetLinks) {
    const refs = targetBySteam.get(link.subject) ?? new Set<string>();
    refs.add(link.personRef);
    targetBySteam.set(link.subject, refs);
  }
  const rosterByMember = new Map<string, LegacyRosterIdentityRow>();
  const rosterConflicts = new Set<string>();
  for (const row of input.roster) {
    if (!row.member_id) continue;
    const previous = rosterByMember.get(row.member_id);
    if (previous && previous.steam_id64 !== row.steam_id64) rosterConflicts.add(row.member_id);
    else rosterByMember.set(row.member_id, row);
  }

  const accepted: PinnedLegacyCrosswalk['crosswalk'][number][] = [];
  const byMember = new Map<string, string>();
  const ambiguousMembers = new Set(rosterConflicts);
  for (const [memberId, row] of rosterByMember) {
    if (rosterConflicts.has(memberId) || await suppressed('legacy-source-id', memberId)
      || await suppressed('steam-id64', row.steam_id64)) {
      continue;
    }
    if (!row.steam_id64) continue;
    const people = targetBySteam.get(row.steam_id64);
    if (people && people.size > 1) { ambiguousMembers.add(memberId); continue; }
    if (!people) continue;
    const currentPersonRef = [...people][0]!;
    byMember.set(memberId, currentPersonRef);
  }

  const membersByPerson = new Map<string, string[]>();
  for (const [memberId, personRef] of byMember) {
    const members = membersByPerson.get(personRef) ?? [];
    members.push(memberId);
    membersByPerson.set(personRef, members);
  }
  for (const members of membersByPerson.values()) if (members.length > 1) {
    for (const memberId of members) ambiguousMembers.add(memberId);
  }
  for (const [memberId, currentPersonRef] of byMember) if (!ambiguousMembers.has(memberId)) {
    accepted.push({ legacyMemberId: memberId, currentPersonRef,
      basis: 'exact-pinned-roster-steam-to-confirmed-target-link', legacyIdAlsoMatches: false });
  }

  let linked = 0;
  let unresolved = 0;
  let suppressedCount = 0;
  let conflicts = ambiguousMembers.size;
  for (const participant of input.participants) {
    const sourceRosterRow = participant.member_id ? rosterByMember.get(participant.member_id) : undefined;
    const isSuppressed = await suppressed('legacy-source-id', participant.member_id)
      || await suppressed('steam-id64', participant.steam_id64)
      || (sourceRosterRow ? await suppressed('steam-id64', sourceRosterRow.steam_id64) : false);
    if (isSuppressed) { suppressedCount += 1; continue; }
    if (participant.member_id && ambiguousMembers.has(participant.member_id)) { continue; }
    if (participant.member_id && accepted.some(row => row.legacyMemberId === participant.member_id)) { linked += 1; continue; }
    unresolved += 1;
  }

  return {
    crosswalk: {
      crosswalk: accepted,
      suppression: input.suppressions.map(row => ({ ...row, evidence: 'confirmed-target-suppression-readback' })),
    },
    counts: { linked, unresolved, suppressed: suppressedCount, conflicts },
  };
}

/**
 * Production-shaped read path: suppression digests are read first, suppressed subjects are
 * excluded before any account-link resolution, then exact snapshot-roster Steam subjects are
 * resolved through the existing community D1 reader. Participant Steam values are never used
 * for identity resolution.
 */
export async function deriveTargetConfirmedCrosswalkFromReadPorts(input: Readonly<{
  sourceSha256: string;
  roster: readonly LegacyRosterIdentityRow[];
  participants: readonly LegacyParticipantIdentityRow[];
  readSuppressions: () => Promise<readonly TargetSuppressionDigest[]>;
  accountLinks: ConfirmedSteamReadPort;
  at: number;
}>): Promise<TargetDerivedCrosswalk> {
  if (!/^[a-f0-9]{64}$/.test(input.sourceSha256) || !Number.isSafeInteger(input.at) || input.at < 0) {
    throw new TypeError('historical target readback input invalid');
  }
  const suppressions = await input.readSuppressions();
  if (!Array.isArray(suppressions) || suppressions.length !== 6) throw new Error('historical suppression set incomplete');
  const suppressionKeys = new Set(suppressions.map(row => `${row.digestKind}:${row.subjectDigest}`));
  const suppressed = async (kind: TargetSuppressionDigest['digestKind'], value: string | null | undefined) =>
    !!value && suppressionKeys.has(`${kind}:${await sha256(value)}`);
  const subjects = new Set<string>();
  for (const row of input.roster) {
    if (!row.member_id || !row.steam_id64) continue;
    if (await suppressed('legacy-source-id', row.member_id) || await suppressed('steam-id64', row.steam_id64)) continue;
    subjects.add(row.steam_id64);
  }
  const links: ConfirmedTargetSteamLink[] = [];
  for (const subject of subjects) {
    const link = await input.accountLinks.resolveConfirmed({ provider: 'steam', subject, at: input.at });
    if (link.status === 'confirmed') links.push({ subject, personRef: link.personRef, evidenceRef: link.evidenceRef });
  }
  return deriveTargetConfirmedCrosswalk({ ...input, confirmedTargetLinks: links, suppressions });
}

export function matchesApprovedHistoricalAggregates(counts: TargetDerivedCrosswalk['counts']): boolean {
  return counts.linked === 5587 && counts.unresolved === 411 && counts.suppressed === 5 && counts.conflicts === 0;
}
