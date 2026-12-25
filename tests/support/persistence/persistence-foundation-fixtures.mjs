import { createHash } from 'node:crypto';
import { SYNTHETIC_OTHER_PERSON_ID, SYNTHETIC_PERSON_ID, syntheticMatchReadRecords } from './match-read-repository-fixtures.mjs';

export const SYNTHETIC_ROSTER_REVISION = 'roster-view-r1';
export const SYNTHETIC_ACCESS_REVISION = 'access-r4';
export const SYNTHETIC_MATCH_RECORDS = syntheticMatchReadRecords();

export const SYNTHETIC_ROSTER_MEMBERS = [
  { personId: SYNTHETIC_PERSON_ID, revision: 'person-r1', identityStatus: 'confirmed', membershipStatus: 'active', nickname: { status: 'confirmed', value: 'CurrentNickA' }, role: { status: 'confirmed', value: 'Participant' } },
  { personId: SYNTHETIC_OTHER_PERSON_ID, revision: 'person-r3', identityStatus: 'confirmed', membershipStatus: 'active', nickname: { status: 'confirmed', value: 'CurrentNickB' }, role: { status: 'unknown' } },
  { personId: 'person-synthetic-former', revision: 'person-r2', identityStatus: 'confirmed', membershipStatus: 'former', nickname: { status: 'confirmed', value: 'FormerNick' }, role: { status: 'unknown' } },
  { personId: 'person-synthetic-unknown', revision: 'person-r5', identityStatus: 'unknown', membershipStatus: 'active', nickname: { status: 'unknown' }, role: { status: 'unknown' } },
];

/** Fixed oracle values are intentionally literal and do not call the production aggregation function. */
export const EXPECTED_PERSISTENCE_OUTPUTS = Object.freeze({
  activeRoster: [
    { nickname: 'CurrentNickA', role: 'Participant' },
    { nickname: 'CurrentNickB', role: null },
  ],
  personAHistory: ['match-synthetic-003', 'match-synthetic-001'],
  personBHistory: ['match-synthetic-001', 'match-synthetic-002'],
  personAStatistics: {
    matches: 2, wins: 2, draws: 0, losses: 0,
    kills: 24, deaths: 8, assists: 4, plusMinus: 16, plusMinusCoverage: 'complete',
    kd: { status: 'confirmed', numerator: 24, denominator: 8, coverage: 'complete' },
    adr: { status: 'confirmed', numerator: 1800, denominator: 40, coverage: 'complete' },
    headshotPercent: { status: 'confirmed', numerator: 6, denominator: 24, coverage: 'complete' },
    winPercent: { status: 'confirmed', numerator: 2, denominator: 2, coverage: 'complete' },
    kast: { status: 'unknown' }, rating: { status: 'unknown' }, accuracy: { status: 'unknown' },
    completeness: 'complete',
  },
  correctedPersonAStatistics: {
    matches: 2, wins: 2, draws: 0, losses: 0,
    kills: 30, deaths: 8, assists: 4, plusMinus: 22, plusMinusCoverage: 'complete',
    kd: { status: 'confirmed', numerator: 30, denominator: 8, coverage: 'complete' },
    adr: { status: 'confirmed', numerator: 1800, denominator: 40, coverage: 'complete' },
    headshotPercent: { status: 'confirmed', numerator: 6, denominator: 30, coverage: 'complete' },
    winPercent: { status: 'confirmed', numerator: 2, denominator: 2, coverage: 'complete' },
    kast: { status: 'unknown' }, rating: { status: 'unknown' }, accuracy: { status: 'unknown' },
    completeness: 'complete',
  },
});

export function contributionsForMatch(record) {
  return record.participants
    .filter(participant => participant.personId)
    .map(participant => ({
      personId: participant.personId,
      canonicalMatchId: record.matchId,
      revision: record.revision,
      outcome: record.outcome,
      eligible: record.statistics === 'eligible' && record.concession?.status !== 'confirmed',
      completeness: record.completeness,
      statistics: participant.statistics ?? {},
    }));
}

function digest(value) {
  return `sha256:${createHash('sha256').update(JSON.stringify(value)).digest('hex')}`;
}

/** Synthetic logical snapshot only; no physical backup or durability is implied. */
export function makeSyntheticSnapshot() {
  const payload = {
    formatVersion: 'synthetic-snapshot-v1',
    ownerRevisions: { community: 'community-r4', matches: 'matches-r8', statistics: 'statistics-g2', access: 'access-r4' },
    members: [
      { personId: 'person-synthetic-revoked', nickname: 'RevokedNick', active: true },
      { personId: 'person-synthetic-deleted', nickname: 'DeletedNick', active: true },
      { personId: 'person-synthetic-retained', nickname: 'RetainedNick', active: true },
    ],
    grants: [
      { personId: 'person-synthetic-revoked', grant: 'memberProfile', active: true },
      { personId: 'person-synthetic-retained', grant: 'memberProfile', active: true },
    ],
    matches: [{ matchId: 'match-synthetic-snapshot', revision: 'match-r8', participants: [
      { personId: 'person-synthetic-deleted', nickname: 'DeletedNick', kills: 8 },
      { personId: 'person-synthetic-retained', nickname: 'RetainedNick', kills: 12 },
    ] }],
    contributions: [
      { matchId: 'match-synthetic-snapshot', revision: 'match-r8', personId: 'person-synthetic-deleted', kills: 8 },
      { matchId: 'match-synthetic-snapshot', revision: 'match-r8', personId: 'person-synthetic-retained', kills: 12 },
    ],
    obligations: [{ operationId: 'operation-synthetic-pending', state: 'pending' }],
  };
  return { ...payload, digest: digest(payload) };
}

/** Pure fixture oracle for migration ancestry: applied versions must be an unchanged prefix. */
export function checkMigrationLineage(expected, applied) {
  if (applied.length > expected.length) return { status: 'diverged', reason: 'unknown-applied-version' };
  for (let index = 0; index < applied.length; index += 1) {
    if (applied[index].version !== expected[index].version) return { status: 'diverged', reason: 'non-prefix-lineage' };
    if (applied[index].checksum !== expected[index].checksum) return { status: 'diverged', reason: 'checksum-mismatch' };
  }
  return { status: 'compatible-prefix', pending: expected.slice(applied.length).map(item => item.version) };
}

/** Pure logical replay/restore boundary. The current policy overlay always wins over a saved view. */
export function restoreSyntheticSnapshot(snapshot, currentPolicy) {
  const { digest: savedDigest, ...payload } = snapshot;
  if (digest(payload) !== savedDigest) return { status: 'invalid-snapshot' };
  const revoked = new Set(currentPolicy.revokedPersonIds);
  const deleted = new Set(currentPolicy.deletedPersonIds);
  return {
    status: 'restored-closed',
    accessRevision: currentPolicy.accessRevision,
    members: payload.members.filter(member => !deleted.has(member.personId)),
    grants: payload.grants.filter(grant => grant.active && !revoked.has(grant.personId) && !deleted.has(grant.personId)),
    matches: payload.matches.map(match => ({ ...match, participants: match.participants.filter(person => !deleted.has(person.personId)) })),
    contributions: payload.contributions.filter(row => !deleted.has(row.personId)),
    obligations: payload.obligations,
    statisticsState: deleted.size ? 'stale-rebuild-required' : 'restored',
    internalAccessOpen: false,
  };
}
