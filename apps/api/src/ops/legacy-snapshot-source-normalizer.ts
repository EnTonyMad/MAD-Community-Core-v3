import type { CollectorSource } from '../../../../modules/integrations/src/collector.ts';
import type { ImportCommitInput } from '../../../../modules/matches/src/persistence/historical-import-repository.ts';

export type LegacySnapshotMatch = Readonly<{
  sourceId: string;
  sourceRecordId: string;
  payloadDigest: `sha256:${string}`;
  participants: readonly Readonly<{
    legacyPersonRef: string;
    nickname?: string | null;
    statistics?: Readonly<{ kills?: number; deaths?: number; assists?: number }>;
  }>[];
  outcome: 'win' | 'draw' | 'loss' | 'unknown';
  playedAt: string | null;
  map: string | null;
  provenanceRefs?: readonly string[];
  sourceRefs?: readonly string[];
  identityConflict?: boolean;
}>;

export type LegacyCrosswalk = Readonly<{
  sourceSha256: string;
  people: ReadonlyMap<string, string>;
  suppressedPeople: ReadonlySet<string>;
}>;

export type PinnedLegacySnapshotTables = Readonly<{
  matches: readonly {
    id: string;
    canonical_key: string | null;
    started_at: string | null;
    map_name: string | null;
    mode?: string | null;
    score_a?: number | null;
    score_b?: number | null;
    status?: string | null;
  }[];
  match_participants: readonly {
    match_id: string;
    member_id: string | null;
    steam_id64: string | null;
    kills?: number | null;
    deaths?: number | null;
    assists?: number | null;
    result?: string | null;
    team_number?: number | null;
  }[];
  match_source_refs: readonly { match_id: string; provider: string; provider_match_id: string; source_ref: string }[];
  match_provenance: readonly { match_id: string; source_id: string; source_path: string; source_line: number }[];
}>;

export type PinnedLegacyCrosswalk = Readonly<{
  crosswalk: readonly { legacyMemberId: string; currentPersonRef: string; basis: string; legacyIdAlsoMatches: boolean }[];
  suppression: readonly { digestKind: 'legacy-source-id' | 'steam-id64'; subjectDigest: string; evidence: string }[];
}>;

const sha256 = async (value: string): Promise<string> => {
  const bytes = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
};

function nonNegativeInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

/** Projects only unambiguous integer K/D/A counters; never coerces missing/invalid values to zero. */
function extractConfirmedKda(row: PinnedLegacySnapshotTables['match_participants'][number]): Readonly<{ kills?: number; deaths?: number; assists?: number }> | undefined {
  const kills = nonNegativeInt(row.kills);
  const deaths = nonNegativeInt(row.deaths);
  const assists = nonNegativeInt(row.assists);
  if (kills === undefined && deaths === undefined && assists === undefined) return undefined;
  return {
    ...(kills !== undefined ? { kills } : {}),
    ...(deaths !== undefined ? { deaths } : {}),
    ...(assists !== undefined ? { assists } : {}),
  };
}

/** Projects the pinned legacy table shape in memory only; all returned references stay private pointers. */
export async function projectPinnedLegacySnapshot(
  tables: PinnedLegacySnapshotTables,
  crosswalk: PinnedLegacyCrosswalk,
  sourceSha256: string,
  sourceId: string,
): Promise<{ matches: LegacySnapshotMatch[]; quarantine: readonly { sourceRecordId: string; reason: 'crosswalk-conflict' }[]; suppressedParticipants: number; unresolvedParticipants: number }> {
  if (!/^[a-f0-9]{64}$/.test(sourceSha256) || !sourceId) throw new TypeError('pinned source identity is invalid');
  const mapping = new Map<string, PinnedLegacyCrosswalk['crosswalk'][number]>();
  const mappingConflicts = new Set<string>();
  for (const item of crosswalk.crosswalk) {
    const prior = mapping.get(item.legacyMemberId);
    if (prior && prior.currentPersonRef !== item.currentPersonRef) mappingConflicts.add(item.legacyMemberId);
    else mapping.set(item.legacyMemberId, item);
  }
  const suppressedSubjects = new Set(crosswalk.suppression.map(item => `${item.digestKind}:${item.subjectDigest}`));
  const participants = new Map<string, LegacySnapshotMatch['participants'][number][]>();
  const conflicts = new Set<string>();
  let suppressedParticipants = 0;
  let unresolvedParticipants = 0;
  const quarantineMatches = new Set<string>();
  for (const row of tables.match_participants) {
    const memberId = row.member_id ?? '';
    const steamId = row.steam_id64 ?? '';
    const memberDigest = memberId ? await sha256(memberId) : '';
    const steamDigest = steamId ? await sha256(steamId) : '';
    if ((memberDigest && suppressedSubjects.has(`legacy-source-id:${memberDigest}`))
      || (steamDigest && suppressedSubjects.has(`steam-id64:${steamDigest}`))) {
      suppressedParticipants += 1;
      continue;
    }
    const mapped = memberId ? mapping.get(memberId) : undefined;
    if (!mapped) { unresolvedParticipants += 1; continue; }
    if (mappingConflicts.has(memberId)) { conflicts.add(row.match_id); quarantineMatches.add(row.match_id); continue; }
    // Steam IDs are never used as a fallback identity. Suppression above is the only
    // Steam-based action here; the boolean crosswalk field is not a Steam-ID collection.
    void steamId;
    const list = participants.get(row.match_id) ?? [];
    const statistics = extractConfirmedKda(row);
    list.push({ legacyPersonRef: memberId, ...(statistics ? { statistics } : {}) });
    participants.set(row.match_id, list);
  }
  const sourceRefs = new Map<string, string[]>();
  for (const row of tables.match_source_refs) {
    const list = sourceRefs.get(row.match_id) ?? [];
    list.push(`${row.provider}:${row.provider_match_id}:${row.source_ref}`);
    sourceRefs.set(row.match_id, list);
  }
  const provenanceRefs = new Map<string, string[]>();
  for (const row of tables.match_provenance) {
    const list = provenanceRefs.get(row.match_id) ?? [];
    list.push(`${row.source_id}:${row.source_path}:${row.source_line}`);
    provenanceRefs.set(row.match_id, list);
  }
  const matches = await Promise.all(tables.matches.filter(row => !conflicts.has(row.id)).map(async row => {
    const people = participants.get(row.id) ?? [];
    const refs = [...(sourceRefs.get(row.id) ?? [])].sort();
    const provenance = [...(provenanceRefs.get(row.id) ?? [])].sort();
    const payload = JSON.stringify({ id: row.id, canonicalKey: row.canonical_key, startedAt: row.started_at,
      map: row.map_name, people: people.map(person => person.legacyPersonRef).sort(), refs, provenance });
    return { sourceId, sourceRecordId: row.id, payloadDigest: `sha256:${await sha256(payload)}` as const,
      participants: people, outcome: 'unknown' as const, playedAt: row.started_at, map: row.map_name,
      sourceRefs: refs, provenanceRefs: provenance };
  }));
  return { matches, quarantine: [...quarantineMatches].map(sourceRecordId => ({ sourceRecordId, reason: 'crosswalk-conflict' as const })), suppressedParticipants, unresolvedParticipants };
}

export type PendingLegacyRecord = Readonly<{
  status: 'pending-target-readback' | 'suppressed' | 'unresolved-identity';
  sourceRecordId: string;
}>;

export type LegacyNormalization = Readonly<{
  source: CollectorSource<ImportCommitInput> | null;
  pending: readonly PendingLegacyRecord[];
  counts: Readonly<{ input: number; normalized: number; suppressed: number; unresolved: number; pendingReadback: number }>;
}>;

/**
 * Pure closed-input normalizer. No input record becomes runner-ready until a caller supplies
 * trusted target readback and archive admission. Suppression is checked before any identity
 * lookup; unresolved identities stay pending and are never linked by nickname.
 */
export function normalizeLegacySnapshotSource(
  snapshot: Readonly<{ sourceSha256: string; matches: readonly LegacySnapshotMatch[] }>,
  crosswalk: LegacyCrosswalk,
  confirm: (row: LegacySnapshotMatch, people: readonly string[]) => ImportCommitInput | null,
): LegacyNormalization {
  if (!/^[a-f0-9]{64}$/.test(snapshot.sourceSha256) || snapshot.sourceSha256 !== crosswalk.sourceSha256) {
    throw new TypeError('snapshot and crosswalk source digest mismatch');
  }
  const pending: PendingLegacyRecord[] = [];
  const ready: Array<{ cursor: string; input: ImportCommitInput }> = [];
  let suppressed = 0;
  let unresolved = 0;
  let pendingReadback = 0;
  snapshot.matches.forEach((row, index) => {
    if (row.participants.some(person => crosswalk.suppressedPeople.has(person.legacyPersonRef))) {
      suppressed += 1;
      pending.push({ status: 'suppressed', sourceRecordId: row.sourceRecordId });
      return;
    }
    const mapped = row.participants.map(person => crosswalk.people.get(person.legacyPersonRef));
    if (mapped.some(person => typeof person !== 'string' || person.length === 0)) {
      unresolved += 1;
      pending.push({ status: 'unresolved-identity', sourceRecordId: row.sourceRecordId });
      return;
    }
    const people = mapped as string[];
    const input = confirm(row, people as string[]);
    if (!input) {
      pendingReadback += 1;
      pending.push({ status: 'pending-target-readback', sourceRecordId: row.sourceRecordId });
      return;
    }
    if (input.identity.sourceId !== row.sourceId || input.identity.sourceRecordId !== row.sourceRecordId
      || input.identity.payloadDigest !== row.payloadDigest || input.admission.sourceId !== row.sourceId
      || input.association.status !== 'accepted') {
      throw new TypeError('trusted confirmation does not match source record');
    }
    ready.push({ cursor: String(index + 1), input });
  });
  const source: CollectorSource<ImportCommitInput> | null = ready.length ? {
    id: ready[0]!.input.identity.sourceId,
    async readAfter(cursor) {
      const position = Number(cursor ?? 0);
      return ready.filter(row => Number(row.cursor) > position);
    },
  } : null;
  return { source, pending, counts: { input: snapshot.matches.length, normalized: ready.length, suppressed, unresolved, pendingReadback } };
}

/** Anonymized read-only dry-run summary of unambiguous legacy field recovery (zero writes). */
export function summarizeLegacyFieldRecoveryDryRun(matches: readonly LegacySnapshotMatch[]) {
  let matchesWithKda = 0;
  let participantsWithKda = 0;
  let matchesRetainingUnknownOutcome = 0;
  for (const match of matches) {
    let hasKda = false;
    for (const participant of match.participants) {
      if (participant.statistics && Object.keys(participant.statistics).length > 0) {
        participantsWithKda += 1;
        hasKda = true;
      }
    }
    if (hasKda) matchesWithKda += 1;
    if (match.outcome === 'unknown') matchesRetainingUnknownOutcome += 1;
  }
  return {
    totalMatches: matches.length,
    matchesWithKda,
    participantsWithKda,
    matchesRetainingUnknownOutcome,
    matchesRetainingUnknownScope: matches.length,
    matchesRetainingIncomplete: matches.length,
    writes: 0 as const,
  };
}

