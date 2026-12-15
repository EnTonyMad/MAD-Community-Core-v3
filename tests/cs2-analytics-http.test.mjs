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
  assert.equal(personal.statistics.matches, archive.knownOutcomeMatches);
  assert.equal(personalSecond.statistics.matches, archive.knownOutcomeMatches);
  assert.equal(personal.statistics.wins + personal.statistics.draws + personal.statistics.losses, archive.knownOutcomeMatches);
  assert.equal(archive.unknownOutcomeMatches, 1); // Unknown outcome stays in the archive bucket, outside profile game statistics.
  assert.equal(personal.statistics.winPercent.status, 'confirmed');
  assert.equal(personal.statistics.winPercent.numerator / personal.statistics.winPercent.denominator * 100, archive.winPercent);
  assert.equal(personal.statistics.matches + personalSecond.statistics.matches, 8);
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


test('personal Wrapped shares the authorized profile read and stays internal', async t => {
  const fixture = createSyntheticMatchesHttpHarness({ scenario: 'archive' });
  t.after(() => fixture.close());
  const base = await fixture.start();
  const reference = await fixture.repository.profileReferenceFor('person-private-a');
  const profilePath = '/api/matches/profiles/' + encodeURIComponent(reference);
  const readProfileService = input => fixture.readProfileService(reference, input);
  const all = { period: 'all' };
  const readRows = fixture.repository.recordsForPerson.bind(fixture.repository);
  fixture.repository.recordsForPerson = async personId => {
    const rows = await readRows(personId);
    return [...rows, structuredClone(rows[0])]; // Equivalent replay of one canonical row.
  };
  const result = await readProfileService(all);
  assert.equal(result.status, 'found');
  assert.equal(result.fields.statistics.matches, 4);
  assert.deepEqual(result.personalWrapped, {
    period: 'all', eligibleMatches: 5, confirmedOutcomes: { wins: 2, draws: 1, losses: 1 },
    unknownOutcomeMatches: 1, winPercent: 50, coverage: 'partial',
  });
  assert.deepEqual(fixture.readProfileReadMetrics(), { profileReferenceReads: 1, personReads: 1, personRows: 7 });
  const metrics = fixture.readMatchReadMetrics();
  assert.equal(metrics.snapshotReads, 0);
  assert.equal(metrics.cardChecks, 12);
  t.diagnostic('one reference lookup, one person read (7 rows including a replay), zero archive snapshots, 12 card checks for six distinct matches');

  const period = { period: 'custom', from: '2026-12-01', to: '2026-12-03' };
  const bounded = await readProfileService(period);
  assert.deepEqual(bounded.personalWrapped, {
    ...period, eligibleMatches: 3, confirmedOutcomes: { wins: 1, draws: 0, losses: 1 },
    unknownOutcomeMatches: 1, winPercent: 50, coverage: 'partial',
  });

  assert.equal(fixture.acceptSyntheticCorrection({
    matchId: 'canonical-match-private-a', expectedRevision: 'match-r1', revision: 'wrapped-r2',
    personId: 'person-private-a', statistics: { kills: 12, deaths: 4, assists: 4 },
  }), true);
  const corrected = await readProfileService(all);
  assert.equal(corrected.fields.statistics.kills, 42);
  assert.deepEqual(corrected.personalWrapped, result.personalWrapped);

  const revised = fixture.records.map(record => record.matchId === 'canonical-match-private-f'
    ? { ...record, revision: 'wrapped-outcome-r2', outcome: 'draw', statistics: 'eligible' }
    : record);
  fixture.repository.replaceSnapshot(revised, 'wrapped-view-r3');
  const outcomeConfirmed = await readProfileService(all);
  assert.deepEqual(outcomeConfirmed.personalWrapped, {
    ...result.personalWrapped, confirmedOutcomes: { wins: 2, draws: 2, losses: 1 },
    unknownOutcomeMatches: 0, winPercent: 40,
  });
  fixture.setMatchVisible('canonical-match-private-f', false);
  const hidden = await readProfileService(all);
  assert.deepEqual(hidden.personalWrapped, {
    ...result.personalWrapped, eligibleMatches: 4, unknownOutcomeMatches: 0,
  });

  const wireProfile = await fetch(base + profilePath);
  assert.equal(wireProfile.status, 200);
  assert.equal('personalWrapped' in await wireProfile.json(), false);
  const rosterProfile = await fixture.rosterProfileReference('person-private-a');
  const wireAnalytics = await fetch(base + '/api/roster/profiles/' + encodeURIComponent(rosterProfile));
  assert.equal(wireAnalytics.status, 200);
  assert.equal('personalWrapped' in await wireAnalytics.json(), false);

  fixture.setGrant({ revision: 'access-r2', fields: ['memberProfile', 'profileStatistics'] });
  const withoutOutcomeGrant = await readProfileService(all);
  assert.equal(withoutOutcomeGrant.status, 'found');
  assert.equal('personalWrapped' in withoutOutcomeGrant, false);

  fixture.setGrant({ revision: 'access-r3', fields: ['memberProfile', 'profileStatistics', 'result', 'completeness'] });
  assert.equal('personalWrapped' in await readProfileService(period), false);
  fixture.revokeAfterRead('profile');
  assert.deepEqual(await readProfileService(all), { status: 'not-found' });
  const denied = await fetch(base + profilePath);
  assert.equal(denied.status, 404); // Existing profile contract conceals presence.
  assert.deepEqual(await denied.json(), { error: 'not_found' });
  const deniedArchive = await fetch(base + '/api/matches/summary');
  assert.equal(deniedArchive.status, 403);
  assert.deepEqual(await deniedArchive.json(), { error: 'restricted' });
});

test('personal Wrapped leaves WIN% unknown when the authorized sample has no confirmed outcome', async () => {
  const fixture = createSyntheticMatchesHttpHarness({ scenario: 'archive' });
  const reference = await fixture.repository.profileReferenceFor('person-private-a');
  fixture.repository.replaceSnapshot(fixture.records.filter(row => row.matchId === 'canonical-match-private-f'), 'wrapped-only-unknown');
  const result = await fixture.readProfileService(reference, { period: 'all' });
  assert.equal(result.fields.statistics.matches, 0);
  assert.deepEqual(result.personalWrapped, {
    period: 'all', eligibleMatches: 1, confirmedOutcomes: { wins: 0, draws: 0, losses: 0 },
    unknownOutcomeMatches: 1, winPercent: null, coverage: 'partial',
  });
});
