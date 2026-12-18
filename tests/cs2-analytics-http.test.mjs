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
  assert.ok(dated.eligibleMatches > 0);
  assert.ok(dated.dateUncertainMatches > 0);
  assert.ok((await read(profile + period)).statistics.matches > 0);

  fixture.setGrant({
    revision: 'access-r2',
    fields: ['result', 'completeness', 'playerStatistics', 'memberProfile', 'profileStatistics', 'matchHistory', 'profileNickname'],
  });
  const all = await read('/api/matches/summary');
  assert.equal(all.eligibleMatches, archive.eligibleMatches);
  assert.equal(all.dateUncertainMatches, 0);
  const filtered = await fetch(base + '/api/matches/summary' + period);
  assert.equal(filtered.status, 403);
  assert.match(filtered.headers.get('cache-control') ?? '', /\bno-store\b/);
  assert.deepEqual(await filtered.json(), { error: 'restricted' });
  const restrictedWindow = await read(profile + period);
  assert.equal('statistics' in restrictedWindow, false);
  assert.equal('history' in restrictedWindow, false);
  assert.ok((await read(profile + '?period=all')).statistics.matches > 0);
});
