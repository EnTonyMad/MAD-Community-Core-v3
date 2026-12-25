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
  join_date?: string | null;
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

export type PinnedRosterSourceReference = Readonly<{ repository: string; commit: string; path: string; sha256: string }>;
export type RosterOwnerDocumentReference = Readonly<{ fileRef: string; sha256: string }>;

export type RosterOwnerCanonicalMapping = Readonly<{
  ownerRecordId: string;
  sourceRecordId: string;
  sourceKind: 'pinned-source' | 'owner-update';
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
  ownerDocumentRef: string;
  ownerDocumentDigest: string;
  sourceSnapshotDigest: string;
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
    || !digestPattern.test(sourceReference.sha256)
    || !requiredString(sourceReference.path) || !requiredString(source.format)) {
    throw new TypeError('Roster conversion requires pinned owner and source provenance');
  }
  return `${sourceReference.repository}@${sourceReference.commit}:${sourceReference.path}`;
}

function ownerDocumentRef(reference: RosterOwnerDocumentReference): string {
  if (!requiredString(reference.fileRef) || !digestPattern.test(reference.sha256)) {
    throw new TypeError('Roster conversion requires the actual owner-document file reference and digest');
  }
  return `${reference.fileRef}#sha256=${reference.sha256}`;
}

type SourceMatch = Readonly<{ kind: 'matched'; row: PinnedRosterRecord } | { kind: 'missing' } | { kind: 'conflict' }>;

function sourceMatch(owner: OwnerMember, sourceRows: readonly PinnedRosterRecord[]): SourceMatch {
  const byId = sourceRows.filter(row => row.member_id === owner.id);
  const bySteam = requiredString(owner.steam_id)
    ? sourceRows.filter(row => row.steam_id64 === owner.steam_id)
    : [];
  if (byId.length > 1 || bySteam.length > 1) return { kind: 'conflict' };
  if (byId.length === 1 && bySteam.length === 1 && byId[0]!.member_id !== bySteam[0]!.member_id) return { kind: 'conflict' };
  if (byId.length === 1 && requiredString(owner.steam_id) && byId[0]!.steam_id64 !== owner.steam_id) return { kind: 'conflict' };
  // A unique Steam match without an owner-ID match is only a proposed source link;
  // it is never enough to admit a canonical person mapping by itself.
  const row = bySteam[0] ?? byId[0];
  return row ? { kind: 'matched', row } : { kind: 'missing' };
}

function confirmedJoinDate(value: string | null | undefined, evidenceRef: string): RosterImportCandidate['periods'][number]['start'] {
  if (!requiredString(value)) return Object.freeze({ status: 'unknown', evidenceRef });
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    return Object.freeze({ status: 'unknown', evidenceRef });
  }
  return Object.freeze({ status: 'confirmed', value, precision: 'day', evidenceRef });
}

function suppressionRows(owner: OwnerUpdate, sourceRef: string, recordedAt: string, actualOwnerDocumentRef: string): readonly RosterImportSuppression[] {
  const result: RosterImportSuppression[] = [];
  const add = (digestKind: RosterImportSuppression['digestKind'], subjectDigest: unknown) => {
    if (!digestPattern.test(String(subjectDigest ?? ''))) return;
    const digest = String(subjectDigest);
    result.push(Object.freeze({
      suppressionRef: `suppression:${digestKind}:${digest}`,
      digestKind,
      subjectDigest: digest,
      sourceRef,
      evidenceRef: `${actualOwnerDocumentRef}#/deletion_instruction`,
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
  ownerDocument: RosterOwnerDocumentReference,
): Promise<RosterOwnerConversion> {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(recordedAt)
    || !Array.isArray(owner.active_members) || !Array.isArray(owner.inactive_members)
    || !Array.isArray(source.tables.mad_roster)) throw new TypeError('Roster owner update or pinned source is malformed');
  const sourceRef = pinnedSourceRef(sourceReference, source);
  const actualOwnerDocumentRef = ownerDocumentRef(ownerDocument);
  const all = [
    ...owner.active_members.map(member => ({ member, currentMembership: 'active' as const })),
    ...owner.inactive_members.map(member => ({ member, currentMembership: 'former' as const })),
  ];
  const mappingByOwner = new Map<string, RosterOwnerCanonicalMapping>();
  for (const mapping of mappings) {
    if (!requiredString(mapping.ownerRecordId) || !requiredString(mapping.sourceRecordId)
      || (mapping.sourceKind !== 'pinned-source' && mapping.sourceKind !== 'owner-update')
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
    const match = sourceMatch(member, source.tables.mad_roster);
    const sourceRow = match.kind === 'matched' ? match.row : undefined;
    if (sourceRow) sourceMatched++; else if (match.kind === 'missing') missingSourceMatch++;
    const mapping = mappingByOwner.get(member.id);
    const hasRequiredIdentityLink = !requiredString(member.steam_id) || requiredString(mapping?.steamAccountLinkRef);
    const ownerOnlyMapping = match.kind === 'missing' && !requiredString(member.steam_id)
      && mapping?.sourceKind === 'owner-update' && mapping.sourceRecordId === member.id;
    const pinnedMapping = match.kind === 'matched' && mapping?.sourceKind === 'pinned-source'
      && mapping.sourceRecordId === sourceRow?.member_id;
    if (!mapping || (!ownerOnlyMapping && !pinnedMapping) || !hasRequiredIdentityLink) missingCanonicalMapping++;
    const evidenceRef = `${actualOwnerDocumentRef}#/${currentMembership === 'active' ? 'active_members' : 'inactive_members'}/${member.id}`;
    const personMapping = match.kind !== 'conflict' && mapping && (ownerOnlyMapping || pinnedMapping) && hasRequiredIdentityLink ? mapping : undefined;
    const periodRef = personMapping?.membershipPeriodRef ?? `held-period:${member.id}`;
    return Object.freeze({
      sourceRecordRef: `${evidenceRef}`,
      sourceRecordId: sourceRow?.member_id ?? member.id,
      suppressionSourceIds: Object.freeze([...new Set([member.id, ...(sourceRow ? [sourceRow.member_id] : [])])]),
      suppressionSteamSubjects: Object.freeze(requiredString(member.steam_id) ? [member.steam_id] : []),
      ownerRecordId: member.id,
      sourceKind: sourceRow ? 'pinned-source' as const : 'owner-update' as const,
      ...(requiredString(member.steam_id) ? { steamSourceEvidence: Object.freeze({ subject: member.steam_id, evidenceRef }) } : {}),
      identityStatus: match.kind === 'conflict' ? 'conflicted' as const : personMapping ? 'confirmed' as const : 'unknown' as const,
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
        start: confirmedJoinDate(member.join_date, evidenceRef),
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
  const suppressions = suppressionRows(owner, sourceRef, recordedAt, actualOwnerDocumentRef);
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
      suppressionSourceIds: Object.freeze([sourceRow.member_id]),
      suppressionSteamSubjects: Object.freeze(requiredString(sourceRow.steam_id64) ? [sourceRow.steam_id64] : []),
      sourceKind: 'pinned-source',
      identityStatus: 'unknown',
      identityEvidenceRef: `${actualOwnerDocumentRef}#/deletion_instruction`,
      currentMembership: 'unknown',
      membershipEvidenceRef: `${actualOwnerDocumentRef}#/deletion_instruction`,
      role: '', roleEvidenceRef: `${actualOwnerDocumentRef}#/deletion_instruction`,
      nickname: '', nicknameEvidenceRef: `${actualOwnerDocumentRef}#/deletion_instruction`,
      nicknameConfirmedAt: recordedAt,
      periods: Object.freeze([]),
      ...(requiredString(sourceRow.steam_id64) ? { steam: Object.freeze({
        subject: sourceRow.steam_id64,
        evidenceRef: `${actualOwnerDocumentRef}#/deletion_instruction`,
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
    missingCanonicalMapping, ownerDocumentRef: actualOwnerDocumentRef,
    ownerDocumentDigest: ownerDocument.sha256, sourceSnapshotDigest: sourceReference.sha256 });
}
