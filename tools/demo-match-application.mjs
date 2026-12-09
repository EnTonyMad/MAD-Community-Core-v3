import { MatchReadApplication } from '../modules/matches/src/application.ts';
import { InMemoryMatchReadRepository } from '../modules/matches/src/testing/in-memory-match-read-repository.ts';

const makeRecord = (matchId, revision, outcome) => ({
  matchId, revision,
  playedAt: { status: 'unknown' }, format: { status: 'confirmed', value: 'CS2', evidenceRef: 'synthetic-format-evidence' },
  outcome, completeness: 'incomplete', statistics: 'unknown',
  teams: { status: 'confirmed', value: [{ teamId: 'synthetic-mad-team', rosterSize: 5 }, { teamId: 'synthetic-opponent-team', rosterSize: 5 }], evidenceRef: 'synthetic-team-evidence' },
  participants: [
    { personId: 'person-synthetic-a', identityStatus: 'confirmed', teamId: 'synthetic-mad-team', teamAssignment: 'confirmed', membershipAtMatch: 'confirmed' },
    { personId: 'person-synthetic-b', identityStatus: 'confirmed', teamId: 'synthetic-mad-team', teamAssignment: 'confirmed', membershipAtMatch: 'confirmed' },
  ],
  sourceAssociations: [{ sourceId: 'source-synthetic', sourceRecordId: matchId, sourceRecordVersion: 'source-v2', payloadDigest: 'sha256:synthetic-digest' }],
  internalDiagnostic: 'never-projected',
});
const records = [makeRecord('private-match-a', 'match-r1', 'win'), makeRecord('private-match-b', 'match-r2', 'unknown')];
const repository = new InMemoryMatchReadRepository(records, 'synthetic-view-r3');
const state = { allowed: true, revision: 'access-r8', fields: ['result', 'completeness'] };
const access = {
  async authorizeList() { return state.allowed ? { allowed: true, accessRevision: state.revision, fields: state.fields } : { allowed: false, accessRevision: state.revision }; },
  async authorizeCard() { return state.allowed ? { allowed: true, accessRevision: state.revision, fields: state.fields } : { allowed: false, accessRevision: state.revision }; },
};
const app = new MatchReadApplication(access, repository);
const member = { principalId: 'principal-synthetic-member', sessionId: 'session-synthetic-member' };
const guest = { principalId: 'principal-synthetic-guest', sessionId: 'session-synthetic-guest' };

const firstPage = await app.list(member, { limit: 1 });
const continuation = firstPage.status === 'ok'
  ? await app.list(member, { limit: 1, cursor: firstPage.nextCursor })
  : firstPage;
const card = await app.card(member, 'private-match-a');
const malformedCursor = await app.list(member, { limit: 1, cursor: 'not-a-port-cursor' });
const staleCursor = firstPage.status === 'ok' && firstPage.nextCursor !== null
  ? (() => {
      repository.replaceSnapshot([makeRecord('private-match-a', 'match-r4', 'win'), makeRecord('private-match-b', 'match-r5', 'unknown')], 'synthetic-view-r4');
      return app.list(member, { limit: 1, cursor: firstPage.nextCursor });
    })()
  : Promise.resolve({ status: 'not-demonstrated' });
const staleCursorResult = await staleCursor;

state.allowed = false;
state.revision = 'access-r9';
console.log(JSON.stringify({
  permitted: { firstPage, continuation, card },
  cursorFailures: { malformed: malformedCursor, stale: staleCursorResult },
  denied: {
    list: await app.list(guest, { limit: 10 }),
    hiddenExistingCard: await app.card(guest, 'private-match-a'),
    absentCard: await app.card(guest, 'private-match-absent'),
  },
}, null, 2));
