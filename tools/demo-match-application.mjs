import { MatchReadApplication } from '../modules/matches/src/application.ts';
import { InMemoryMatchReadRepository } from '../modules/matches/src/testing/in-memory-match-read-repository.ts';

const card = {
  matchId: 'match-synthetic-001', revision: 'match-r3',
  playedAt: { status: 'unknown' }, format: { status: 'confirmed', value: 'CS2', evidenceRef: 'fixture-format-evidence' },
  outcome: 'unknown', completeness: 'incomplete', statistics: 'unknown',
  teams: { status: 'confirmed', value: [{ teamId: 'mad', rosterSize: 5 }, { teamId: 'opponents', rosterSize: 5 }], evidenceRef: 'fixture-teams-evidence' },
  participants: [
    { personId: 'person-synthetic-a', identityStatus: 'confirmed', teamId: 'mad', teamAssignment: 'confirmed', membershipAtMatch: 'confirmed' },
    { personId: 'person-synthetic-b', identityStatus: 'confirmed', teamId: 'mad', teamAssignment: 'confirmed', membershipAtMatch: 'confirmed' },
  ],
  sourceAssociations: [{ sourceId: 'source-synthetic-a', sourceRecordId: 'record-001', sourceRecordVersion: 'rev-2', payloadDigest: 'sha256:synthetic123' }],
};
const repository = new InMemoryMatchReadRepository([card]);
const access = {
  async authorizeList(context) { return { allowed: context.principalId === 'member', accessRevision: 'access-r8' }; },
  async authorizeCard(context) { return { allowed: context.principalId === 'member', accessRevision: 'access-r8' }; },
};
const app = new MatchReadApplication(access, repository);
const member = { principalId: 'member', sessionId: 'session-synthetic-member' };
const guest = { principalId: 'guest', sessionId: 'session-synthetic-guest' };

console.log(JSON.stringify({
  permitted: {
    list: await app.list(member, { limit: 10 }),
    card: await app.card(member, card.matchId),
  },
  denied: {
    list: await app.list(guest, { limit: 10 }),
    hiddenExistingCard: await app.card(guest, card.matchId),
    absentCard: await app.card(guest, 'match-synthetic-absent'),
  },
  repositoryCalls: repository.calls,
}, null, 2));
