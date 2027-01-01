import test from 'node:test';
import assert from 'node:assert/strict';
import { MatchReadApplication } from '../modules/matches/src/application.ts';
import { InMemoryMatchReadRepository } from '../modules/matches/src/testing/in-memory-match-read-repository.ts';
import { createCommunityAchievementsCandidateReadPort, projectCommunityAchievementCandidateProgress } from '../apps/api/src/community-achievements-candidate-read.ts';
import { isCommunityAchievementsListResponse } from '../modules/community/src/community-achievements.ts';

function match(matchId, outcome, kills) {
  return {
    matchId, revision: 'rev-1', playedAt: { status: 'unknown' },
    matchDate: { status: 'confirmed', precision: 'day', day: '2026-11-24', evidenceRef: 'synthetic' },
    format: { status: 'confirmed', value: 'CS2', evidenceRef: 'synthetic' },
    map: { status: 'unknown' }, outcome, completeness: kills === undefined ? 'incomplete' : 'complete',
    statisticalScope: 'eligible', historicalEligibility: 'eligible', statistics: 'eligible',
    teams: { status: 'unknown' },
    participants: [{ personId: 'self-person', identityStatus: 'confirmed', membershipAtMatch: 'confirmed', teamAssignment: 'unknown', teamId: null,
      result: outcome, membershipPeriods: [{ startsAt: { status: 'confirmed', precision: 'date-time', instant: '2020-01-01T00:00:00Z', evidenceRef: 'synthetic' }, endsAt: null }], statistics: kills === undefined ? {} : { kills } }],
    sourceAssociations: [], evidenceRef: 'synthetic',
  };
}

test('MAD LEGACY candidate progress uses protected historical profile without allocating opaque match references', async () => {
  const repo = new InMemoryMatchReadRepository([
    match('m1', 'win', 30), match('m2', 'win', 0), match('m3', 'loss', 50), match('m4', 'unknown', undefined),
  ]);
  const profileRef = await repo.profileReferenceFor('self-person');
  let allocated = 0;
  const allocate = repo.referenceFor.bind(repo);
  repo.referenceFor = async id => { allocated++; return allocate(id); };
  let existingReferenceReads = 0;
  repo.existingMatchReferencesForPerson = async () => { existingReferenceReads++; return new Map(); };
  const fields = ['memberProfile', 'profileStatistics', 'matchHistory', 'matchDate', 'result', 'map', 'playerStatistics'];
  let revoked = false;
  const access = {
    async authorizeList() { return { allowed: true, accessRevision: 'same', fields }; },
    async authorizeCard() { return { allowed: true, accessRevision: 'same', fields }; },
    async authorizeCards(_context, ids) { return ids.map(() => revoked ? { allowed: false, accessRevision: 'revoked' } : { allowed: true, accessRevision: 'same', fields }); },
  };
  const app = new MatchReadApplication(access, repo);
  const port = createCommunityAchievementsCandidateReadPort(app, {
    async existingProfileReferenceFor(personId) { assert.equal(personId, 'self-person'); return profileRef; },
  });
  const result = await port.readOwnCandidateProgress({ principalId: 'self-person', sessionId: 's' });
  assert.equal(result.status, 'available');
  assert.equal(result.scope, 'historical');
  assert.deepEqual(result.p02Matches, { status: 'observed', value: 4, knownMatches: 4, totalMatches: 4 });
  assert.deepEqual(result.p03Wins, { status: 'observed', value: 2, knownMatches: 3, totalMatches: 4 }, 'unknown outcomes stay out of wins and known outcomes');
  assert.deepEqual(result.s07MaximumObservedKills, { status: 'observed', value: 50, knownMatches: 3, totalMatches: 4 });
  assert.equal(existingReferenceReads, 1);
  assert.equal(allocated, 0, 'existing-only profile mode does not call INSERT-capable referenceFor');

  revoked = true;
  const denied = await port.readOwnCandidateProgress({ principalId: 'self-person', sessionId: 's' });
  assert.equal(denied.status, 'unknown', 'revoked protected reads return no candidate data');
  assert.equal(allocated, 0);

  const inconsistent = projectCommunityAchievementCandidateProgress({ statistics: { matches: 2, wins: 3, draws: 0, losses: 0, sampleCoverage: { killsMatches: 1 } }, history: [{ kills: 30 }] });
  assert.equal(inconsistent.p03Wins.status, 'unknown', 'wins exceeding total match outcomes fail closed');
  assert.equal(inconsistent.s07MaximumObservedKills.status, 'unknown', 'inconsistent P03 aggregates do not leak adjacent candidate statistics');
  assert.equal(inconsistent.p02Matches.value, 2);
  const invalidProgress = { ...inconsistent, p03Wins: { status: 'observed', value: 4, knownMatches: 3, totalMatches: 2 } };
  const response = { status: 'empty', items: [], permissions: { canManage: false }, candidateProgress: invalidProgress };
  assert.equal(isCommunityAchievementsListResponse(response), false, 'consumer rejects wins > known outcomes > total');
  assert.equal(isCommunityAchievementsListResponse({ status: 'empty', items: [], permissions: { canManage: false } }), true, 'older response fixtures without optional candidate fields remain valid');
});

test('P08 reports only a fully dated protected historical win streak and leaves unknown outcomes as breaks', () => {
  const dated = (instant, result) => ({ date: { status: 'confirmed', precision: 'date-time', instant }, result });
  assert.equal(projectCommunityAchievementCandidateProgress(null).p08LongestWinStreak.status, 'unknown', 'unavailable profile response includes the required P08 DTO metric');
  const base = { statistics: { matches: 4, wins: 3, draws: 0, losses: 0, sampleCoverage: { killsMatches: 0 } } };
  const progress = projectCommunityAchievementCandidateProgress({
    ...base,
    history: [dated('2026-11-20T00:00:00Z', 'win'), dated('2026-11-21T00:00:00Z', 'win'), dated('2026-11-22T00:00:00Z', 'unknown'), dated('2026-11-23T00:00:00Z', 'win')],
  });
  assert.deepEqual(progress.p08LongestWinStreak, { status: 'observed', value: 2, knownMatches: 3, totalMatches: 4 });
  const inconsistent = projectCommunityAchievementCandidateProgress({
    ...base,
    statistics: { ...base.statistics, losses: 1 },
    history: [dated('2026-11-20T00:00:00Z', 'win'), dated('2026-11-21T00:00:00Z', 'win'), dated('2026-11-22T00:00:00Z', 'unknown'), dated('2026-11-23T00:00:00Z', 'win')],
  });
  assert.equal(inconsistent.p08LongestWinStreak.status, 'unknown', 'history unknown outcomes cannot substitute for aggregate losses');
  const partial = projectCommunityAchievementCandidateProgress({
    ...base,
    history: [dated('2026-11-20T00:00:00Z', 'win'), dated('2026-11-21T00:00:00Z', 'win'), { ...dated('2026-11-22T00:00:00Z', 'win'), date: { status: 'unknown' } }, dated('2026-11-23T00:00:00Z', 'loss')],
  });
  assert.equal(partial.p08LongestWinStreak.status, 'unknown', 'coarse or unavailable chronology cannot support a streak');
  const tied = projectCommunityAchievementCandidateProgress({
    ...base,
    history: [dated('2026-11-20T00:00:00Z', 'win'), dated('2026-11-20T00:00:00Z', 'win'), dated('2026-11-22T00:00:00Z', 'win'), dated('2026-11-23T00:00:00Z', 'loss')],
  });
  assert.equal(tied.p08LongestWinStreak.status, 'unknown', 'same-instant matches have no proven order');
  const invalidDate = projectCommunityAchievementCandidateProgress({
    ...base,
    history: [dated('2026-02-30T00:00:00Z', 'win'), dated('2026-03-01T00:00:00Z', 'win'), dated('2026-03-02T00:00:00Z', 'loss'), dated('2026-03-03T00:00:00Z', 'win')],
  });
  assert.equal(invalidDate.p08LongestWinStreak.status, 'unknown', 'invalid calendar dates cannot order the sequence');
});

// P08 is observed candidate evidence only; an unknown outcome breaks the sequence without becoming a loss.
