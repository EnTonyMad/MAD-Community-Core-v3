import test from 'node:test';
import assert from 'node:assert/strict';
import { RosterReadApplication } from '../modules/community/src/roster-application.ts';

test('analytics profile validators return 304 only for a held, same-session projection and re-read on change', async () => {
  let accessRevision = 'access-1';
  let allowed = true;
  let heavyProfileReads = 0;
  let conditionalCalls = 0;
  const fields = ['memberProfile', 'profileNickname', 'profileRole', 'matchHistory', 'profileStatistics'];
  const directory = {
    async resolveProfileReference(reference) { return reference === 'profile-opaque' ? 'person:synthetic' : null; },
    async getMember(personId) { return personId === 'person:synthetic' ? { personId, revision: 'member-1', identityStatus: 'confirmed', membershipStatus: 'active', nickname: { status: 'confirmed', value: 'Synthetic' }, role: { status: 'confirmed', value: 'Member' } } : null; },
    async listMembers() { return { revision: 'roster-1', items: [] }; },
    async profileReferenceFor() { return 'profile-opaque'; },
  };
  const access = {
    async authorizeRoster() { return { allowed, accessRevision, fields }; },
    async authorizeProfile() { return { allowed, accessRevision, fields }; },
  };
  const profiles = {
    async profile(_context, _reference, range) {
      if (!allowed) return { status: 'not-found' };
      if (range.conditional) conditionalCalls += 1;
      const etag = `"synthetic-${accessRevision}-${range.scope}-${range.period}"`;
      if (range.conditional?.ifNoneMatch === etag) return { status: 'unchanged', etag };
      heavyProfileReads += 1;
      return { status: 'found', etag, fields: { statistics: { matches: 1, wins: 1, draws: 0, losses: 0, kills: null, deaths: null, assists: null } } };
    },
  };
  const reads = new RosterReadApplication(access, directory, profiles);
  const request = etag => reads.profile({ principalId: 'principal:synthetic', sessionId: 'session:synthetic' }, 'profile-opaque', {
    period: 'all', scope: 'all', scopeProvided: true, projection: 'analytics',
  }, etag ?? null);

  const first = await request();
  assert.equal(first.status, 'found');
  const firstTag = first.etag;
  assert.ok(firstTag);
  assert.equal(heavyProfileReads, 1);
  const unchanged = await request(firstTag);
  assert.equal(unchanged.status, 'unchanged');
  assert.equal(heavyProfileReads, 1, 'a stable conditional read avoids the profile aggregate');

  accessRevision = 'access-2';
  const changed = await request(firstTag);
  assert.equal(changed.status, 'found');
  assert.notEqual(changed.etag, firstTag);
  assert.equal(heavyProfileReads, 2, 'a changed access revision forces a fresh profile aggregate');

  allowed = false;
  const denied = await request(changed.etag);
  assert.equal(denied.status, 'not-found');
  assert.equal(heavyProfileReads, 2, 'revocation cannot be converted into 304');

  allowed = true;
  const ordinary = await reads.profile({ principalId: 'principal:synthetic', sessionId: 'session:synthetic' }, 'profile-opaque', { period: 'all', scope: 'all' }, changed.etag);
  assert.equal(ordinary.status, 'found');
  assert.equal(conditionalCalls, 3, 'ordinary profiles do not receive an analytics validator');
});
