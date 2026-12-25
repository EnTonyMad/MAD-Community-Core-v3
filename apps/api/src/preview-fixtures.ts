import type {
  CanonicalMatchReadRecord,
  MatchListCursor,
  MatchReadRepositoryPort,
  OpaqueMatchReference,
  OpaqueProfileReference,
  RepositoryMatchListPage,
} from '../../../modules/matches/src/application.ts';
import { compareCanonicalMatchRecency } from '../../../modules/matches/src/application.ts';

const viewRevision = 'mad-30-preview-synthetic-v1';
const matchIds = ['preview-match-001', 'preview-match-002'] as const;
const matchReferenceById = new Map<string, string>(matchIds.map((id, index) => [id, `preview-match-${index + 1}`]));
const matchIdByReference = new Map<string, string>([...matchReferenceById].map(([id, reference]) => [reference, id]));

function makeMatch(index: number): CanonicalMatchReadRecord {
  const madTeamId = `preview-team-mad-${index}`;
  const otherTeamId = `preview-team-opponent-${index}`;
  const date = index === 1 ? '2026-10-08T18:00:00Z' : '2026-10-15T18:00:00Z';
  const participants = Array.from({ length: 10 }, (_, personIndex) => {
    const isMadMember = personIndex < 2;
    return {
      personId: personIndex === 0 ? 'preview-person-shared' : `preview-person-${index}-${personIndex}`,
      identityStatus: 'confirmed' as const,
      teamId: isMadMember || personIndex < 5 ? madTeamId : otherTeamId,
      teamAssignment: 'confirmed' as const,
      membershipAtMatch: isMadMember ? 'confirmed' as const : 'not_member' as const,
    };
  });

  return {
    matchId: matchIds[index - 1]!,
    revision: 'preview-match-r1',
    playedAt: { status: 'confirmed', value: { instant: date, precision: 'minute' }, evidenceRef: 'preview-evidence-time' },
    matchDate: { status: 'confirmed', precision: 'date-time', instant: date, evidenceRef: 'preview-evidence-date' },
    format: { status: 'confirmed', value: 'CS2', evidenceRef: 'preview-evidence-format' },
    map: { status: 'confirmed', value: index === 1 ? 'Synthetic Map A' : 'Synthetic Map B', evidenceRef: 'preview-evidence-map' },
    outcome: index === 1 ? 'win' : 'draw',
    completeness: 'complete',
    statistics: 'eligible',
    statisticalScope: 'eligible',
    teams: {
      status: 'confirmed',
      value: [
        { teamId: madTeamId, rosterSize: 5, displayName: { status: 'confirmed', value: 'Synthetic MAD', evidenceRef: 'preview-evidence-team-name' } },
        { teamId: otherTeamId, rosterSize: 5, displayName: { status: 'confirmed', value: 'Synthetic Opponents', evidenceRef: 'preview-evidence-team-name' } },
      ],
      evidenceRef: 'preview-evidence-teams',
    },
    score: { status: 'confirmed', sides: [{ teamId: madTeamId, score: index === 1 ? 13 : 12 }, { teamId: otherTeamId, score: index === 1 ? 9 : 12 }], evidenceRef: 'preview-evidence-score' },
    concession: { status: 'unknown' },
    participants,
    sourceAssociations: [{ sourceId: 'preview-synthetic-source', sourceRecordId: `preview-record-${index}`, sourceRecordVersion: 'v1', payloadDigest: 'sha256:preview-fixture' }],
  };
}

// Keep repository pagination, profile records, and snapshot reads on one canonical match order.
const records = [makeMatch(1), makeMatch(2)].sort(compareCanonicalMatchRecency);
const recordsById = new Map<string, CanonicalMatchReadRecord>(records.map(record => [record.matchId, record]));

/** Runtime-compatible, immutable synthetic adapter for the public Preview only. No durable storage. */
export const previewMatchReadRepository: MatchReadRepositoryPort = {
  async list(input): Promise<RepositoryMatchListPage | { status: 'invalid-cursor' | 'stale-cursor' }> {
    let offset = 0;
    if (input.cursor !== null) {
      const match = new RegExp(`^preview-cursor:${viewRevision}:(\\d+)$`).exec(input.cursor);
      if (!match) return input.cursor.startsWith('preview-cursor:') ? { status: 'stale-cursor' } : { status: 'invalid-cursor' };
      offset = Number(match[1]);
      if (!Number.isSafeInteger(offset) || offset < 0 || offset >= records.length) return { status: 'invalid-cursor' };
    }
    const items = records.slice(offset, offset + input.limit);
    const nextOffset = offset + items.length;
    const nextCursor = nextOffset < records.length ? `preview-cursor:${viewRevision}:${nextOffset}` as MatchListCursor : null;
    return { status: 'ok', items, nextCursor, viewRevision };
  },
  async getById(matchId) { return recordsById.get(matchId) ?? null; },
  async referenceFor(matchId) {
    const reference = matchReferenceById.get(matchId);
    if (!reference) throw new Error('Unknown synthetic Preview match');
    return reference as OpaqueMatchReference;
  },
  async resolveReference(reference) { return matchIdByReference.get(reference) ?? null; },
  async profileReferenceFor(_personId) { return 'preview-profile-disabled' as OpaqueProfileReference; },
  async resolveProfileReference(_reference) { return null; },
  async recordsForPerson(personId) { return records.filter(record => record.participants.some(person => person.personId === personId)); },
  async readCanonicalSnapshot() { return { viewRevision, items: records.map(record => structuredClone(record)) }; },
};
