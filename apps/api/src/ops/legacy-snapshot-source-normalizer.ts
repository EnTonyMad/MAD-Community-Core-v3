import type { CollectorSource } from '../../../../modules/integrations/src/collector.ts';
import type { ImportCommitInput } from '../../../../modules/matches/src/persistence/historical-import-repository.ts';

export type LegacySnapshotMatch = Readonly<{
  sourceId: string;
  sourceRecordId: string;
  payloadDigest: `sha256:${string}`;
  participants: readonly Readonly<{ legacyPersonRef: string; nickname?: string | null }>[];
  outcome: 'win' | 'draw' | 'loss' | 'unknown';
  playedAt: string | null;
  map: string | null;
}>;

export type LegacyCrosswalk = Readonly<{
  sourceSha256: string;
  people: ReadonlyMap<string, string>;
  suppressedPeople: ReadonlySet<string>;
}>;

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
