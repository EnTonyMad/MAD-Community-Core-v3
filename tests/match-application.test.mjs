import test from 'node:test';
import assert from 'node:assert/strict';
import { MatchReadApplication } from '../modules/matches/src/application.ts';
import { InMemoryMatchReadRepository } from '../modules/matches/src/testing/in-memory-match-read-repository.ts';

const syntheticCard = {
  matchId: 'match-synthetic-001', revision: 'match-r3',
  playedAt: { status: 'unknown' }, format: { status: 'confirmed', value: 'CS2', evidenceRef: 'format-evidence' },
  outcome: 'unknown', completeness: 'incomplete', statistics: 'unknown',
  teams: { status: 'confirmed', value: [{ teamId: 'mad', rosterSize: 5 }, { teamId: 'opponents', rosterSize: 5 }], evidenceRef: 'teams-evidence' },
  participants: [
    { personId: 'person-synthetic-a', identityStatus: 'confirmed', teamId: 'mad', teamAssignment: 'confirmed', membershipAtMatch: 'confirmed' },
    { personId: 'person-synthetic-b', identityStatus: 'confirmed', teamId: 'mad', teamAssignment: 'confirmed', membershipAtMatch: 'confirmed' },
  ],
  sourceAssociations: [{ sourceId: 'source-synthetic-a', sourceRecordId: 'record-001', sourceRecordVersion: 'rev-2', payloadDigest: 'sha256:synthetic123' }],
};
const allowed = { principalId: 'member-synthetic', sessionId: 'session-synthetic' };
const denied = { principalId: 'guest-synthetic', sessionId: 'session-synthetic-guest' };
const authFor = current => ({
  async authorizeList(context) { return { allowed: current(context), accessRevision: 'access-r8' }; },
  async authorizeCard(context) { return { allowed: current(context), accessRevision: 'access-r8' }; },
});

test('repository port returns bounded stable list and canonical card, preserving unknowns and independent versions', async () => {
  const repository = new InMemoryMatchReadRepository([syntheticCard]);
  const app = new MatchReadApplication(authFor(context => context.principalId === allowed.principalId), repository);
  assert.deepEqual(await app.list(allowed, { limit: 1 }), {
    status: 'ok', items: [{ matchId: 'match-synthetic-001', revision: 'match-r3', playedAt: { status: 'unknown' }, format: { status: 'confirmed', value: 'CS2', evidenceRef: 'format-evidence' }, outcome: 'unknown', completeness: 'incomplete', statistics: 'unknown' }],
    nextCursor: null, viewRevision: 'synthetic-view-r3', watermark: 'synthetic-watermark-r3', accessRevision: 'access-r8',
  });
  assert.deepEqual(await app.card(allowed, 'match-synthetic-001'), { status: 'found', match: syntheticCard, accessRevision: 'access-r8' });
  assert.equal(repository.calls.list, 1);
  assert.equal(repository.calls.getById, 1);
  assert.equal(syntheticCard.sourceAssociations[0].sourceRecordVersion, 'rev-2');
  assert.equal(syntheticCard.sourceAssociations[0].payloadDigest, 'sha256:synthetic123');
});

test('authorization runs for each read and a hidden existing card is indistinguishable from an absent ID', async () => {
  const repository = new InMemoryMatchReadRepository([syntheticCard]);
  let enabled = true;
  let listChecks = 0;
  let cardChecks = 0;
  const access = {
    async authorizeList(context) { listChecks += 1; return { allowed: enabled && context.principalId === allowed.principalId, accessRevision: enabled ? 'access-r8' : 'access-r9' }; },
    async authorizeCard(context) { cardChecks += 1; return { allowed: enabled && context.principalId === allowed.principalId, accessRevision: enabled ? 'access-r8' : 'access-r9' }; },
  };
  const app = new MatchReadApplication(access, repository);
  assert.equal((await app.card(allowed, syntheticCard.matchId)).status, 'found');
  enabled = false; // Simulate access revocation between reads.
  const deniedList = await app.list(allowed, { limit: 10 });
  const deniedExisting = await app.card(allowed, syntheticCard.matchId);
  const deniedAbsent = await app.card(allowed, 'match-synthetic-absent');
  assert.deepEqual(deniedList, { status: 'restricted' });
  assert.deepEqual(deniedExisting, { status: 'not-found' });
  assert.deepEqual(deniedAbsent, deniedExisting);
  assert.equal(listChecks, 1);
  assert.equal(cardChecks, 3);
  assert.equal(repository.calls.list, 0);
  assert.equal(repository.calls.getById, 1);
});

test('invalid page size is rejected only after access policy is checked', async () => {
  const repository = new InMemoryMatchReadRepository([syntheticCard]);
  let checks = 0;
  const app = new MatchReadApplication({
    async authorizeList() { checks += 1; return { allowed: true, accessRevision: 'access-r8' }; },
    async authorizeCard() { checks += 1; return { allowed: true, accessRevision: 'access-r8' }; },
  }, repository);
  assert.deepEqual(await app.list(allowed, { limit: 101 }), { status: 'invalid-query' });
  assert.equal(checks, 1);
  assert.equal(repository.calls.list, 0);
});
