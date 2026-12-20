import type {
  RosterImportCandidate,
  RosterImportInput,
  RosterImportSuppression,
} from './d1-roster-import-writer.ts';

type OwnerMember = Readonly<{
  id: string;
  canonical_nick: string;
  role: string;
  steam_id?: string | null;
  membership_status?: string;
}>;

type OwnerUpdate = Readonly<{
  decision_date: string;
  source: Readonly<{ repository: string; commit: string; path: string; as_of: string }>;
  active_members: readonly OwnerMember[];
  inactive_members: readonly OwnerMember[];
  deletion_instruction: Readonly<{ steam_id_sha256?: string; legacy_member_id_sha256?: string }>;
}>;

type PinnedRosterRecord = Readonly<{
  member_id: string;
  nickname?: string;
  steam_id64?: string | null;
}>;

type PinnedRosterSource = Readonly<{
  format: string;
  integrity?: Readonly<{ sha256?: string }>;
  tables: Readonly<{ mad_roster: readonly PinnedRosterRecord[] }>;
}>;

export type PinnedRosterSourceReference = Readonly<{ repository: string; commit: string; path: string }>;

export type RosterOwnerCanonicalMapping = Readonly<{
  ownerRecordId: string;
  sourceRecordId: string;
  personRef: string;
  evidenceRef: string;
  confirmedBy: string;
  receiptRef: string;
  nicknamePeriodRef: string;
  membershipPeriodRef: string;
  steamAccountLinkRef?: string;
}>;

export type RosterOwnerConversion = Readonly<{
  input: RosterImportInput;
  ownerRows: number;
  sourceMatched: number;
  missingSourceMatch: number;
  missingCanonicalMapping: number;
}>;

const digestPattern = /^[a-f0-9]{64}$/;

function requiredString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

async function digest(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const result = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...result].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

function pinnedSourceRef(sourceReference: PinnedRosterSourceReference, source: PinnedRosterSource): string {
  if (!requiredString(sourceReference.repository) || !/^[a-f0-9]{40}$/.test(sourceReference.commit)
    || !requiredString(sourceReference.path) || !requiredString(source.format)) {
    throw new TypeError('Roster conversion requires pinned owner and source provenance');
  }
  return `${sourceReference.repository}@${sourceReference.commit}:${sourceReference.path}`;
}

function ownerDocumentRef(owner: OwnerUpdate): string {
  return `${owner.source.repository}@${owner.source.commit}:${owner.source.path}`;
}

function sourceMatches(owner: OwnerMember, sourceRows: readonly PinnedRosterRecord[]): readonly PinnedRosterRecord[] {
  const byId = sourceRows.filter(row => row.member_id === owner.id);
  const bySteam = requiredString(owner.steam_id)
    ? sourceRows.filter(row => row.steam_id64 === owner.steam_id)
    : [];
  if (byId.length === 1 && bySteam.length === 1 && byId[0]!.member_id !== bySteam[0]!.member_id) return [];
  if (byId.length > 1 || bySteam.length > 1) return [];
  return bySteam.length === 1 ? bySteam : byId;
}

function suppressionRows(owner: OwnerUpdate, sourceRef: string, recordedAt: string): readonly RosterImportSuppression[] {
  const result: RosterImportSuppression[] = [];
  const add = (digestKind: RosterImportSuppression['digestKind'], subjectDigest: unknown) => {
    if (!digestPattern.test(String(subjectDigest ?? ''))) return;
    const digest = String(subjectDigest);
    result.push(Object.freeze({
      suppressionRef: `suppression:${digestKind}:${digest}`,
      digestKind,
      subjectDigest: digest,
      sourceRef,
      evidenceRef: `${ownerDocumentRef(owner)}#/deletion_instruction`,
      recordedBy: `owner-update:${owner.source.commit}`,
      recordedAt,
    }));
  };
  add('legacy-source-id', owner.deletion_instruction.legacy_member_id_sha256);
  add('steam-id64', owner.deletion_instruction.steam_id_sha256);
  return Object.freeze(result);
}

/**
 * Converts the private owner update and a pinned legacy source to the existing
 * import contract. No personRef is inferred from nickname, Steam, or legacy ID;
 * a canonical mapping is admitted only when the caller supplies its evidence.
 * Historical boundaries are deliberately unknown; current status is separate.
 */
export async function convertRosterOwnerUpdate(
  owner: OwnerUpdate,
  source: PinnedRosterSource,
  sourceReference: PinnedRosterSourceReference,
  mappings: readonly RosterOwnerCanonicalMapping[],
  recordedAt: string,
): Promise<RosterOwnerConversion> {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(recordedAt)
    || !Array.isArray(owner.active_members) || !Array.isArray(owner.inactive_members)
    || !Array.isArray(source.tables.mad_roster)) throw new TypeError('Roster owner update or pinned source is malformed');
  const sourceRef = pinnedSourceRef(sourceReference, source);
  const all = [
    ...owner.active_members.map(member => ({ member, currentMembership: 'active' as const })),
    ...owner.inactive_members.map(member => ({ member, currentMembership: 'former' as const })),
  ];
  const mappingByOwner = new Map<string, RosterOwnerCanonicalMapping>();
  for (const mapping of mappings) {
    if (!requiredString(mapping.ownerRecordId) || !requiredString(mapping.sourceRecordId)
      || !requiredString(mapping.personRef) || !requiredString(mapping.evidenceRef)
      || !requiredString(mapping.confirmedBy) || !requiredString(mapping.receiptRef)
      || !requiredString(mapping.nicknamePeriodRef) || !requiredString(mapping.membershipPeriodRef)
      || mappingByOwner.has(mapping.ownerRecordId)) throw new TypeError('Canonical mapping is missing or duplicated');
    mappingByOwner.set(mapping.ownerRecordId, mapping);
  }
  let sourceMatched = 0;
  let missingSourceMatch = 0;
  let missingCanonicalMapping = 0;
  const candidates: RosterImportCandidate[] = all.map(({ member, currentMembership }) => {
    const matches = sourceMatches(member, source.tables.mad_roster);
    const sourceRow = matches.length === 1 ? matches[0] : undefined;
    if (sourceRow) sourceMatched++; else missingSourceMatch++;
    const mapping = mappingByOwner.get(member.id);
    const hasRequiredIdentityLink = !requiredString(member.steam_id) || requiredString(mapping?.steamAccountLinkRef);
    if (!mapping || !sourceRow || mapping.sourceRecordId !== sourceRow.member_id || !hasRequiredIdentityLink) missingCanonicalMapping++;
    const evidenceRef = `${ownerDocumentRef(owner)}#/${currentMembership === 'active' ? 'active_members' : 'inactive_members'}/${member.id}`;
    const personMapping = mapping && sourceRow && mapping.sourceRecordId === sourceRow.member_id && hasRequiredIdentityLink ? mapping : undefined;
    const periodRef = personMapping?.membershipPeriodRef ?? `held-period:${member.id}`;
    return Object.freeze({
      sourceRecordRef: `${owner.source.path}#/${currentMembership === 'active' ? 'active_members' : 'inactive_members'}/${member.id}`,
      sourceRecordId: sourceRow?.member_id ?? member.id,
      identityStatus: personMapping ? 'confirmed' as const : 'unknown' as const,
      identityEvidenceRef: personMapping?.evidenceRef ?? evidenceRef,
      currentMembership,
      membershipEvidenceRef: evidenceRef,
      role: member.role,
      roleEvidenceRef: evidenceRef,
      nickname: member.canonical_nick,
      nicknameEvidenceRef: evidenceRef,
      nicknameConfirmedAt: recordedAt,
      periods: [Object.freeze({
        periodRef,
        start: Object.freeze({ status: 'unknown' as const, evidenceRef }),
        end: Object.freeze(currentMembership === 'active'
          ? { status: 'open' as const, evidenceRef }
          : { status: 'unknown' as const, evidenceRef }),
        evidenceRef,
        confirmedBy: personMapping?.confirmedBy ?? 'unmapped-owner-evidence',
        confirmedAt: recordedAt,
      })],
      ...(personMapping && member.steam_id ? { steam: Object.freeze({
        subject: member.steam_id,
        evidenceRef,
        confirmedBy: personMapping.confirmedBy,
        confirmedAt: recordedAt,
        accountLinkRef: personMapping.steamAccountLinkRef!,
      }) } : {}),
      ...(personMapping ? { mapping: Object.freeze({
        sourceRecordId: personMapping.sourceRecordId,
        personRef: personMapping.personRef,
        evidenceRef: personMapping.evidenceRef,
        receiptRef: personMapping.receiptRef,
        nicknamePeriodRef: personMapping.nicknamePeriodRef,
        confirmedBy: personMapping.confirmedBy,
      }) } : {}),
    });
  });
  const suppressions = suppressionRows(owner, sourceRef, recordedAt);
  const suppressedSourceCandidates: RosterImportCandidate[] = [];
  const representedSourceIds = new Set(candidates.flatMap(candidate =>
    source.tables.mad_roster.filter(row => row.member_id === candidate.sourceRecordId).map(row => row.member_id)));
  for (const sourceRow of source.tables.mad_roster) {
    if (representedSourceIds.has(sourceRow.member_id)) continue;
    const legacyDigest = await digest(sourceRow.member_id);
    const steamDigest = requiredString(sourceRow.steam_id64) ? await digest(sourceRow.steam_id64) : null;
    const matchesLegacy = suppressions.some(item => item.digestKind === 'legacy-source-id' && item.subjectDigest === legacyDigest);
    const matchesSteam = steamDigest !== null && suppressions.some(item => item.digestKind === 'steam-id64' && item.subjectDigest === steamDigest);
    if (!matchesLegacy && !matchesSteam) continue;
    suppressedSourceCandidates.push(Object.freeze({
      sourceRecordRef: `${sourceReference.path}#suppressed-source-${suppressedSourceCandidates.length + 1}`,
      sourceRecordId: sourceRow.member_id,
      identityStatus: 'unknown',
      identityEvidenceRef: `${sourceReference.path}#suppression`,
      currentMembership: 'unknown',
      membershipEvidenceRef: `${sourceReference.path}#suppression`,
      role: '', roleEvidenceRef: `${sourceReference.path}#suppression`,
      nickname: '', nicknameEvidenceRef: `${sourceReference.path}#suppression`,
      nicknameConfirmedAt: recordedAt,
      periods: Object.freeze([]),
      ...(requiredString(sourceRow.steam_id64) ? { steam: Object.freeze({
        subject: sourceRow.steam_id64,
        evidenceRef: `${sourceReference.path}#suppression`,
        confirmedBy: 'suppression-match', confirmedAt: recordedAt,
        accountLinkRef: 'suppression-match',
      }) } : {}),
    }));
  }
  const input: RosterImportInput = Object.freeze({
    sourceRef,
    sourceSnapshotRef: sourceRef,
    recordedAt,
    candidates: Object.freeze([...candidates, ...suppressedSourceCandidates]),
    suppressions,
  });
  return Object.freeze({ input, ownerRows: candidates.length, sourceMatched, missingSourceMatch,
    missingCanonicalMapping, });
}
