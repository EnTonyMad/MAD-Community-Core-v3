import test from 'node:test';
import assert from 'node:assert/strict';
import { RosterReadApplication } from '../modules/community/src/roster-application.ts';
import { MatchReadApplication } from '../modules/matches/src/application.ts';
import { aggregateMatchStatistics } from '../modules/matches/src/domain.ts';
import { contributionsForMatch, EXPECTED_PERSISTENCE_OUTPUTS, makeSyntheticSnapshot, restoreSyntheticSnapshot, checkMigrationLineage, SYNTHETIC_ACCESS_REVISION, SYNTHETIC_MATCH_RECORDS, SYNTHETIC_ROSTER_MEMBERS, SYNTHETIC_ROSTER_REVISION } from './support/persistence/persistence-foundation-fixtures.mjs';
import { createReferencePersistenceAdapter } from './support/persistence/reference-persistence-adapter.mjs';
import { SYNTHETIC_PERSON_ID } from './support/persistence/match-read-repository-fixtures.mjs';

const adapter = () => createReferencePersistenceAdapter({
  rosterRevision: SYNTHETIC_ROSTER_REVISION,
  rosterMembers: SYNTHETIC_ROSTER_MEMBERS,
  matchViewRevision: 'match-view-r1',
  matches: SYNTHETIC_MATCH_RECORDS,
});

function rosterAccess() {
  const fields = ['memberProfile', 'currentMadNickname', 'organizationRole', 'profileNickname', 'profileRole', 'matchHistory'];
  return {
    async authorizeRoster() { return { allowed: true, accessRevision: SYNTHETIC_ACCESS_REVISION, fields }; },
    async authorizeProfile() { return { allowed: true, accessRevision: SYNTHETIC_ACCESS_REVISION, fields }; },
  };
}

function matchAccess() {
  const fields = ['memberProfile', 'profileNickname', 'matchHistory', 'profileStatistics', 'matchDate', 'result', 'map'];
  return {
    async authorizeList() { return { allowed: true, accessRevision: SYNTHETIC_ACCESS_REVISION, fields }; },
    async authorizeCard() { return { allowed: true, accessRevision: SYNTHETIC_ACCESS_REVISION, fields }; },
  };
}

function assertStatistics(actual, expected) {
  for (const key of Object.keys(expected)) assert.deepEqual(actual[key], expected[key], `statistics.${key}`);
}

test('roster reads return one confirmed active snapshot and reject a mixed revision', async () => {
  const reference = adapter();
  const app = new RosterReadApplication(rosterAccess(), reference.roster, { async profile() { return { status: 'not-found' }; } });
  const result = await app.list({ principalId: 'synthetic-member', sessionId: 'synthetic-session' });
  assert.equal(result.status, 'ok');
  if (result.status !== 'ok') return;
  assert.deepEqual(result.value.items.map(({ nickname, role }) => ({ nickname, role })), EXPECTED_PERSISTENCE_OUTPUTS.activeRoster);
  assert.ok(result.value.items.every(item => item.profileRef && !item.profileRef.includes(SYNTHETIC_PERSON_ID)));
  assert.equal(result.value.items.length, 2, 'former and identity-unknown synthetic members are not listed as active members');

  let listCount = 0;
  const racingDirectory = {
    listMembers: async () => {
      const snapshot = await reference.roster.listMembers();
      listCount += 1;
      if (listCount === 1) reference.roster.replaceSnapshot({ revision: 'roster-view-r2', items: SYNTHETIC_ROSTER_MEMBERS });
      return snapshot;
    },
    getMember: personId => reference.roster.getMember(personId),
    profileReferenceFor: personId => reference.roster.profileReferenceFor(personId),
    resolveProfileReference: token => reference.roster.resolveProfileReference(token),
  };
  const racingApp = new RosterReadApplication(rosterAccess(), racingDirectory, { async profile() { return { status: 'not-found' }; } });
  assert.deepEqual(await racingApp.list({ principalId: 'synthetic-member', sessionId: 'synthetic-session' }), { status: 'restricted' });
});

test('roster profile joins only a stable member revision and current match-profile projection', async () => {
  const reference = adapter();
  const principal = { principalId: 'synthetic-member', sessionId: 'synthetic-session' };
  const profileRef = await reference.roster.profileReferenceFor(SYNTHETIC_PERSON_ID);
  const matchingReader = { async profile() { return { status: 'found', fields: { nickname: 'CurrentNickA', role: null, history: [{ result: 'win' }] } }; } };
  const app = new RosterReadApplication(rosterAccess(), reference.roster, matchingReader);
  const profile = await app.profile(principal, profileRef, { period: 'all' });
  assert.equal(profile.status, 'found');
  if (profile.status === 'found') assert.deepEqual({ nickname: profile.value.nickname, role: profile.value.role, history: profile.value.history }, {
    nickname: 'CurrentNickA', role: 'Participant', history: [{ result: 'win' }],
  }, 'an unknown aggregate role does not overwrite the confirmed current Community role');

  const mutatingReader = { async profile() {
    reference.roster.replaceSnapshot({ revision: 'roster-view-r2', items: SYNTHETIC_ROSTER_MEMBERS.map(item => item.personId === SYNTHETIC_PERSON_ID ? { ...item, revision: 'person-r2' } : item) });
    return { status: 'found', fields: { nickname: 'stale nickname', history: [{ result: 'win' }] } };
  } };
  const race = new RosterReadApplication(rosterAccess(), reference.roster, mutatingReader);
  assert.deepEqual(await race.profile(principal, profileRef, { period: 'all' }), { status: 'not-found' });
});

test('match profile history and statistics agree with an independent expected oracle', async () => {
  const reference = adapter();
  const profileRef = await reference.matchReads.profileReferenceFor(SYNTHETIC_PERSON_ID);
  const application = new MatchReadApplication(matchAccess(), reference.matchReads);
  const result = await application.profile({ principalId: 'synthetic-member', sessionId: 'synthetic-session' }, profileRef, { period: 'all' });
  assert.equal(result.status, 'found');
  if (result.status !== 'found') return;
  assert.deepEqual(result.fields.history?.map(row => row.date?.status === 'confirmed' && row.date.precision === 'date-time' ? row.date.instant.slice(0, 10) : null), ['2026-03-03', '2026-03-01']);
  assert.deepEqual(result.fields.history?.map(row => row.result), ['win', 'win']);
  assertStatistics(result.fields.statistics, EXPECTED_PERSISTENCE_OUTPUTS.personAStatistics);
});

test('contributions replace by canonical revision, replay idempotently, and reject stale writes', async () => {
  const reference = adapter();
  for (const match of SYNTHETIC_MATCH_RECORDS) {
    const result = await reference.statistics.replaceForCanonicalRevision({
      matchId: match.matchId,
      expectedCanonicalRevision: match.revision,
      contributions: contributionsForMatch(match),
    });
    assert.equal(result.status, 'replaced');
  }

  const p1Rows = await reference.statistics.forPerson(SYNTHETIC_PERSON_ID);
  const callerCopy = await reference.statistics.forPerson(SYNTHETIC_PERSON_ID);
  callerCopy[0].statistics.kills = 999;
  assert.equal((await reference.statistics.forPerson(SYNTHETIC_PERSON_ID))[0].statistics.kills, 13, 'repository reads cannot mutate stored contributions');
  const aggregate = aggregateMatchStatistics(p1Rows.map(({ personId, ...row }) => row));
  assertStatistics(aggregate, EXPECTED_PERSISTENCE_OUTPUTS.personAStatistics);

  const original = SYNTHETIC_MATCH_RECORDS.find(match => match.matchId === 'match-synthetic-001');
  const revised = {
    ...original,
    revision: 'match-revision-a2',
    participants: original.participants.map(participant => participant.personId === SYNTHETIC_PERSON_ID
      ? { ...participant, statistics: { ...participant.statistics, kills: 17 } }
      : participant),
  };
  reference.matchReads.replaceSnapshot(SYNTHETIC_MATCH_RECORDS.map(match => match.matchId === revised.matchId ? revised : match), 'match-view-r2');
  reference.statisticsTransactions.setCanonicalRevision(revised.matchId, revised.revision);
  const replacement = await reference.statistics.replaceForCanonicalRevision({
    matchId: revised.matchId,
    expectedCanonicalRevision: revised.revision,
    contributions: contributionsForMatch(revised),
  });
  assert.deepEqual(replacement, { status: 'replaced', count: 2 });
  assert.deepEqual(await reference.statistics.replaceForCanonicalRevision({
    matchId: revised.matchId,
    expectedCanonicalRevision: revised.revision,
    contributions: contributionsForMatch(revised),
  }), { status: 'unchanged', count: 2 });

  const stale = await reference.statistics.replaceForCanonicalRevision({
    matchId: original.matchId,
    expectedCanonicalRevision: original.revision,
    contributions: contributionsForMatch(original),
  });
  assert.deepEqual(stale, { status: 'revision-conflict', currentRevision: revised.revision });
  const after = await reference.statistics.forPerson(SYNTHETIC_PERSON_ID);
  assert.equal(after.filter(row => row.canonicalMatchId === revised.matchId).length, 1);
  assert.equal(after.find(row => row.canonicalMatchId === revised.matchId).revision, revised.revision);
  assertStatistics(aggregateMatchStatistics(after.map(({ personId, ...row }) => row)), EXPECTED_PERSISTENCE_OUTPUTS.correctedPersonAStatistics);

  const profileRef = await reference.matchReads.profileReferenceFor(SYNTHETIC_PERSON_ID);
  const currentProfile = await new MatchReadApplication(matchAccess(), reference.matchReads).profile(
    { principalId: 'synthetic-member', sessionId: 'synthetic-session' }, profileRef, { period: 'all' },
  );
  assert.equal(currentProfile.status, 'found');
  if (currentProfile.status === 'found') assertStatistics(currentProfile.fields.statistics, EXPECTED_PERSISTENCE_OUTPUTS.correctedPersonAStatistics);

  const beforeRollback = await reference.statisticsTransactions.snapshot();
  await assert.rejects(reference.statisticsTransactions.run(async transaction => {
    await transaction.replaceContributionsForMatch(revised.matchId, revised.revision, contributionsForMatch(original));
    throw new Error('synthetic abort before transaction completion');
  }), /synthetic abort/);
  assert.deepEqual(await reference.statisticsTransactions.snapshot(), beforeRollback);
});

test('migration lineage is an unchanged prefix; snapshot replay checks digest and restore overlays newer privacy/access state', () => {
  const expectedMigrations = [
    { version: '0001', checksum: 'sha256:synthetic-migration-a' },
    { version: '0002', checksum: 'sha256:synthetic-migration-b' },
  ];
  assert.deepEqual(checkMigrationLineage(expectedMigrations, [expectedMigrations[0]]), { status: 'compatible-prefix', pending: ['0002'] });
  assert.deepEqual(checkMigrationLineage(expectedMigrations, [{ ...expectedMigrations[0], checksum: 'sha256:changed' }]), { status: 'diverged', reason: 'checksum-mismatch' });
  assert.deepEqual(checkMigrationLineage(expectedMigrations, [expectedMigrations[1]]), { status: 'diverged', reason: 'non-prefix-lineage' });

  const snapshot = makeSyntheticSnapshot();
  const currentPolicy = {
    accessRevision: 'access-r9',
    revokedPersonIds: ['person-synthetic-revoked'],
    deletedPersonIds: ['person-synthetic-deleted'],
  };
  const restored = restoreSyntheticSnapshot(snapshot, currentPolicy);
  assert.equal(restored.status, 'restored-closed');
  assert.equal(restored.internalAccessOpen, false);
  assert.equal(restored.accessRevision, 'access-r9');
  assert.deepEqual(restored.grants.map(grant => grant.personId), ['person-synthetic-retained']);
  assert.deepEqual(restored.members.map(member => member.personId), ['person-synthetic-revoked', 'person-synthetic-retained']);
  assert.deepEqual(restored.matches[0].participants.map(person => person.personId), ['person-synthetic-retained']);
  assert.deepEqual(restored.contributions.map(row => row.personId), ['person-synthetic-retained']);
  assert.deepEqual(restored.obligations, [{ operationId: 'operation-synthetic-pending', state: 'pending' }]);
  assert.equal(restored.statisticsState, 'stale-rebuild-required');
  assert.deepEqual(restoreSyntheticSnapshot(snapshot, currentPolicy), restored, 'same verified snapshot and current policy replay to the same logical state');
  assert.deepEqual(restoreSyntheticSnapshot({ ...snapshot, digest: 'sha256:tampered' }, currentPolicy), { status: 'invalid-snapshot' });
});
