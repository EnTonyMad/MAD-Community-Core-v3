import assert from 'node:assert/strict';
import test from 'node:test';
import { isRosterList, isRosterProfile, rosterPeriodQuery } from '../apps/web/src/roster-projection.ts';
import { createSyntheticMatchesHttpHarness } from './support/matches-http-harness.mjs';

test('roster profile uses the actual read adapters and drops access after revocation', async () => {
  const fixture = createSyntheticMatchesHttpHarness({ scenario: 'archive' });
  const read = async path => fixture.fetch(new Request('http://localhost' + path));
  try {
    const roster = await read('/api/roster');
    assert.equal(roster.status, 200);
    const body = await roster.json();
    assert.ok(isRosterList(body));
    const member = body.items.find(row => row.profileRef);
    assert.ok(member);
    const query = rosterPeriodQuery('custom', '2026-01-01', '2027-01-01');
    const profilePath = '/api/roster/profiles/' + encodeURIComponent(member.profileRef) + '?' + query;
    const profile = await read(profilePath);
    assert.equal(profile.status, 200);
    const projection = await profile.json();
    assert.ok(isRosterProfile(projection));
    assert.ok(isRosterProfile({ projectionContext: projection.projectionContext }));
    assert.equal(isRosterProfile({ ...projection, internalPersonId: 'synthetic-raw-id' }), false);
    assert.equal(isRosterProfile({ ...projection, statistics: {} }), false);
    assert.equal(isRosterProfile({ ...projection, history: [{ date: { status: 'confirmed', precision: 'day', day: '2026-02-31' } }] }), false);
    assert.equal(isRosterProfile({ ...projection, membershipHistory: [null] }), false);
    fixture.setGrant({ active: false });
    assert.equal((await read('/api/roster')).status, 403);
    const denied = await read(profilePath);
    assert.equal(denied.status, 404);
    assert.deepEqual(await denied.json(), { error: 'not_found' });
  } finally { await fixture.close(); }
});

test('custom date range is half-open and invalid input is rejected before a request', () => {
  assert.equal(rosterPeriodQuery('all', '2026-01-01', '2026-01-02').toString(), 'period=all');
  assert.equal(rosterPeriodQuery('custom', '2024-02-29', '2024-03-01').toString(), 'period=custom&from=2024-02-29&to=2024-03-01');
  for (const [from, to] of [['', '2026-01-02'], ['2026-01-02', '2026-01-02'], ['2026-01-03', '2026-01-02'], ['2026-02-29', '2026-03-01']]) {
    assert.equal(rosterPeriodQuery('custom', from, to), null);
  }
});
