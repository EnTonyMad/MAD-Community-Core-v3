import test from 'node:test';
import assert from 'node:assert/strict';
import { createRosterReadHttpAdapter } from '../apps/api/src/roster-read-adapter.ts';
import { RosterReadApplication } from '../modules/community/src/roster-application.ts';
import { MatchReadApplication } from '../modules/matches/src/application.ts';
import { InMemoryMatchReadRepository } from '../modules/matches/src/testing/in-memory-match-read-repository.ts';

test('analytics profile projection omits card-reference and membership-history reads while preserving normal and denied paths', async () => {
  const personId = 'synthetic-person';
  const fields = ['memberProfile', 'profileNickname', 'profileRole', 'membershipHistory', 'matchHistory', 'profileStatistics', 'matchDate', 'result', 'map'];
  let permitted = true;
  let existingReferenceReads = 0;
  let referenceAllocations = 0;
  let membershipHistoryReads = 0;
  const match = {
    matchId: 'synthetic-match', revision: 'match-r1',
    matchDate: { status: 'confirmed', precision: 'day', day: '2026-12-01', evidenceRef: 'synthetic-date' },
    format: { status: 'unknown' }, map: { status: 'confirmed', value: 'Synthetic Map', evidenceRef: 'synthetic-map' },
    outcome: 'win', completeness: 'incomplete', statisticalScope: 'unknown', statistics: 'unknown',
    participants: [{ personId, identityStatus: 'confirmed', membershipAtMatch: 'unknown', teamAssignment: 'unknown', teamId: null, result: 'win', statistics: {} }],
    teams: { status: 'unknown' }, sourceAssociations: [],
  };
  const repository = new InMemoryMatchReadRepository([match]);
  const profileRef = await repository.profileReferenceFor(personId);
  repository.existingMatchReferencesForPerson = async () => {
    existingReferenceReads += 1;
    return new Map([['synthetic-match', 'opaque-card-ref']]);
  };
  repository.referenceFor = async () => {
    referenceAllocations += 1;
    return 'allocated-card-ref';
  };
  const matchReads = new MatchReadApplication({
    async authorizeList() { return { allowed: permitted, accessRevision: permitted ? 'access-r1' : 'access-r2', fields }; },
    async authorizeCard() { return { allowed: permitted, accessRevision: permitted ? 'access-r1' : 'access-r2', fields }; },
    async authorizeCards(_context, ids) { return ids.map(() => ({ allowed: permitted, accessRevision: permitted ? 'access-r1' : 'access-r2', fields })); },
  }, repository);
  const member = { personId, revision: 'member-r1', identityStatus: 'confirmed', membershipStatus: 'active', nickname: { status: 'confirmed', value: 'Synthetic' }, role: { status: 'unknown' } };
  const rosterReads = new RosterReadApplication({
    async authorizeRoster() { return permitted ? { allowed: true, accessRevision: 'access-r1', fields } : { allowed: false, accessRevision: 'access-r2' }; },
    async authorizeProfile() { return permitted ? { allowed: true, accessRevision: 'access-r1', fields } : { allowed: false, accessRevision: 'access-r2' }; },
  }, {
    async listMembers() { return { revision: 'roster-r1', items: [member] }; },
    async getMember() { return member; },
    async readMembershipHistory() { membershipHistoryReads += 1; return [{ from: { status: 'unknown' }, to: null }]; },
    async profileReferenceFor() { return profileRef; },
    async resolveProfileReference(ref) { return ref === profileRef ? personId : null; },
  }, {
    async profile(context, ref, range) {
      const result = await matchReads.profile(context, ref, {
        ...range,
        admittedRosterArchive: true,
        ...(range.projection === 'analytics' ? { referenceMode: 'none' } : {}),
      });
      return result.status === 'found' ? { status: 'found', fields: result.fields } : { status: result.status };
    },
  });
  const app = createRosterReadHttpAdapter(rosterReads, async request => request.headers.get('cookie') === 'session=synthetic'
    ? { principalId: 'synthetic-principal', sessionId: 'synthetic-session' } : null);
  const request = projection => app.request(`/roster/profiles/${encodeURIComponent(profileRef)}?period=all&scope=all${projection ? `&projection=${projection}` : ''}`, { headers: { cookie: 'session=synthetic' } });

  const analytics = await request('analytics');
  assert.equal(analytics.status, 200);
  const analyticsBody = await analytics.json();
  assert.equal(analyticsBody.history.length, 1, 'analytics retains the profile history row');
  assert.deepEqual(analyticsBody.history[0], { date: { status: 'confirmed', precision: 'day', day: '2026-12-01' }, result: 'win', map: { status: 'confirmed', name: 'Synthetic Map' } });
  assert.equal('membershipHistory' in analyticsBody, false);
  assert.equal(existingReferenceReads, 0);
  assert.equal(referenceAllocations, 0);
  assert.equal(membershipHistoryReads, 0);

  const ordinary = await request(undefined);
  assert.equal(ordinary.status, 200);
  const ordinaryBody = await ordinary.json();
  assert.equal(ordinaryBody.history[0].cardRef, 'opaque-card-ref');
  assert.equal(ordinaryBody.membershipHistory.length, 1);
  assert.equal(existingReferenceReads, 1, 'ordinary profile retains its existing reference lookup');
  assert.equal(membershipHistoryReads, 1, 'ordinary profile retains its membership-history read');

  permitted = false;
  const denied = await request('analytics');
  assert.equal(denied.status, 404);
  assert.deepEqual(await denied.json(), { error: 'not_found' }, 'analytics projection does not bypass profile authorization');
  const invalid = await app.request(`/roster/profiles/${encodeURIComponent(profileRef)}?projection=other`, { headers: { cookie: 'session=synthetic' } });
  assert.equal(invalid.status, 400, 'unsupported projection values fail closed');
});
