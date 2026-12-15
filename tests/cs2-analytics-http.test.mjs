import assert from 'node:assert/strict';
import test from 'node:test';
import { createSyntheticMatchesHttpHarness } from './support/matches-http-harness.mjs';

test('analytics filters on authorized dates and omits restricted period projections', async t => {
  const fixture = createSyntheticMatchesHttpHarness({ scenario: 'archive' });
  t.after(() => fixture.close());
  const base = await fixture.start();
  const read = async path => {
    const response = await fetch(new URL(path, base));
    assert.match(response.headers.get('cache-control') ?? '', /\bno-store\b/);
    assert.equal(response.status, 200);
    return response.json();
  };
  const roster = await read('/api/roster');
  const player = roster.items.find(item => item.nickname === 'CurrentNickA');
  assert.ok(player?.profileRef);
  const profile = '/api/roster/profiles/' + encodeURIComponent(player.profileRef);
  const period = '?period=custom&from=2026-12-01&to=2026-12-03';

  const archive = await read('/api/matches/summary');
  const dated = await read('/api/matches/summary' + period);
  assert.equal(archive.eligibleMatches, 5);
  assert.equal(archive.knownOutcomeMatches, 4);
  assert.equal(archive.unknownOutcomeMatches, 1);
  assert.deepEqual(archive.confirmedOutcomes, { wins: 2, draws: 1, losses: 1 });
  assert.equal(archive.winPercent, 50);
  assert.equal(archive.coverage, 'unknown');
  assert.equal(archive.maximumKills.status, 'confirmed');
  assert.equal(archive.maximumKills.kills, 10);
  assert.deepEqual(archive.maximumKills.holders, ['CurrentNickA']);
  const sameSidePair = archive.chemistry.find(pair => pair.members.join('|') === 'CurrentNickA|CurrentNickB');
  assert.ok(sameSidePair);
  assert.equal(sameSidePair.eligibleMatches, 5);
  assert.equal(sameSidePair.unknownOutcomeMatches, 1);
  assert.deepEqual(sameSidePair.confirmedOutcomes, { wins: 2, draws: 1, losses: 1 });
  assert.equal(sameSidePair.winPercent, 50);
  assert.equal(archive.maximumKills.coverage, 'unknown');
  assert.equal(sameSidePair.coverage, 'unknown');
  assert.doesNotMatch(JSON.stringify(archive), /person-private|canonical-match-private|evidence-private/);
  assert.ok(dated.eligibleMatches > 0);
  assert.ok(dated.dateUncertainMatches > 0);
  assert.ok((await read(profile + period)).statistics.matches > 0);
  const personal = await read(profile + '?period=all');
  const secondPlayer = roster.items.find(item => item.nickname === 'CurrentNickB');
  assert.ok(secondPlayer?.profileRef);
  const personalSecond = await read('/api/roster/profiles/' + encodeURIComponent(secondPlayer.profileRef) + '?period=all');
  assert.equal(personal.statistics.matches, archive.eligibleMatches);
  assert.equal(personalSecond.statistics.matches, archive.eligibleMatches);
  assert.equal(personal.statistics.wins + personal.statistics.draws + personal.statistics.losses, archive.knownOutcomeMatches);
  assert.equal(personal.statistics.matches - personal.statistics.wins - personal.statistics.draws - personal.statistics.losses, archive.unknownOutcomeMatches);
  assert.equal(personal.statistics.winPercent.status, 'confirmed');
  assert.equal(personal.statistics.winPercent.numerator / personal.statistics.winPercent.denominator * 100, archive.winPercent);
  assert.equal(personal.statistics.matches + personalSecond.statistics.matches, 10);
  assert.equal(archive.eligibleMatches, 5); // Community Wrapped reads canonical matches once; it is not a sum of profiles.

  // A current correction can create a tie; every record holder is included without exposing person IDs.
  assert.equal(fixture.acceptSyntheticCorrection({
    matchId: 'canonical-match-private-a', expectedRevision: 'match-r1', revision: 'match-r1-tie',
    personId: 'person-private-b', statistics: { kills: 10, deaths: 3, assists: 2, damage: 500, roundsPlayed: 20, headshotKills: 3 },
  }), true);
  const tiedSummary = await read('/api/matches/summary');
  assert.equal(tiedSummary.maximumKills.kills, 10);
  assert.deepEqual(tiedSummary.maximumKills.holders, ['CurrentNickA', 'CurrentNickB']);

  // A later current canonical correction replaces the maximum; replayed reads do not double count.
  const corrected = fixture.acceptSyntheticCorrection({
    matchId: 'canonical-match-private-b', expectedRevision: 'match-r2', revision: 'match-r2-corrected',
    personId: 'person-private-b', statistics: { kills: 11, deaths: 3, assists: 2, damage: 500, roundsPlayed: 20, headshotKills: 3 },
  });
  assert.equal(corrected, true);
  const correctedSummary = await read('/api/matches/summary');
  assert.equal(correctedSummary.maximumKills.kills, 11);
  assert.deepEqual(correctedSummary.maximumKills.holders, ['CurrentNickB']);
  assert.deepEqual(await read('/api/matches/summary'), correctedSummary);

  fixture.setGrant({
    revision: 'access-r2',
    fields: ['result', 'completeness', 'playerStatistics', 'memberProfile', 'profileStatistics', 'matchHistory', 'profileNickname'],
  });
  const all = await read('/api/matches/summary');
  assert.equal(all.eligibleMatches, archive.eligibleMatches);
  assert.equal(all.dateUncertainMatches, 0);
  assert.deepEqual(all.maximumKills, { status: 'unknown' });
  assert.equal('chemistry' in all, false);
  const filtered = await fetch(base + '/api/matches/summary' + period);
  assert.equal(filtered.status, 403);
  assert.match(filtered.headers.get('cache-control') ?? '', /\bno-store\b/);
  assert.deepEqual(await filtered.json(), { error: 'restricted' });
  const restrictedWindow = await read(profile + period);
  assert.equal('statistics' in restrictedWindow, false);
  assert.equal('history' in restrictedWindow, false);
  assert.ok((await read(profile + '?period=all')).statistics.matches > 0);

  fixture.setGrant({ active: false, revision: 'access-r3' });
  const revokedSummary = await fetch(base + '/api/matches/summary');
  assert.equal(revokedSummary.status, 403);
  assert.match(revokedSummary.headers.get('cache-control') ?? '', /\bno-store\b/);
  assert.deepEqual(await revokedSummary.json(), { error: 'restricted' });
  const revokedProfile = await fetch(base + profile + '?period=all');
  assert.equal(revokedProfile.status, 404);
  assert.match(revokedProfile.headers.get('cache-control') ?? '', /\bno-store\b/);
  assert.deepEqual(await revokedProfile.json(), { error: 'not_found' });
});
