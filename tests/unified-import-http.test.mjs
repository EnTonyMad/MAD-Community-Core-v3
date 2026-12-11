import assert from 'node:assert/strict';
import test from 'node:test';
import { startConnectedMatchesDemo } from '../tools/demo-connected-matches.mjs';
import { createUnifiedImportHttpFixture } from './support/persistence/unified-import-http-fixture.mjs';

const cases = [
  { name: 'replay', trace: ['accepted', 'replay'], result: 'win', revision: 'match-r1', kills: 18 },
  { name: 'correction', trace: ['accepted', 'accepted'], result: 'win', revision: 'match-r2', kills: 21 },
  { name: 'conflict', trace: ['accepted', 'receipt-conflict'], result: 'win', revision: 'match-r1', kills: 18 },
  { name: 'unknown', trace: ['incomplete'], result: 'unknown', revision: 'match-unknown-r1', kills: null },
];

for (const expected of cases) {
  test(`loopback import case ${expected.name} projects its imported canonical record to archive and profile`, async () => {
    const demo = await startConnectedMatchesDemo({
      port: 0,
      fixtureFactory: createUnifiedImportHttpFixture,
      fixtureOptions: { importCase: expected.name },
    });
    try {
      assert.deepEqual(demo.fixture.importResultTrace, expected.trace, 'the raw fixture importer ran for this demo instance');

      const listResponse = await fetch(new URL('/api/matches?limit=10', demo.url));
      assert.equal(listResponse.status, 200);
      assert.match(listResponse.headers.get('cache-control') ?? '', /no-store/);
      const list = await listResponse.json();
      assert.equal(list.items.length, 1);
      assert.equal(list.items[0].result, expected.result);
      assert.equal(list.items[0].revision, expected.revision);
      assert.deepEqual(list.items[0].map, { status: 'confirmed', name: 'de_mirage' });
      assert.equal(typeof list.items[0].cardRef, 'string');

      const cardResponse = await fetch(new URL(`/api/matches/${encodeURIComponent(list.items[0].cardRef)}`, demo.url));
      assert.equal(cardResponse.status, 200);
      assert.match(cardResponse.headers.get('cache-control') ?? '', /no-store/);
      const card = await cardResponse.json();
      assert.equal(card.revision, expected.revision);
      assert.deepEqual(card.score, { status: 'unknown' });
      const participant = card.participants.find(row => row.profileRef);
      assert.ok(participant, 'the authorized imported member links to an opaque profile reference');

      const matchProfileResponse = await fetch(new URL(`/api/matches/profiles/${encodeURIComponent(participant.profileRef)}?period=all`, demo.url));
      assert.equal(matchProfileResponse.status, 200);
      assert.match(matchProfileResponse.headers.get('cache-control') ?? '', /no-store/);
      const matchProfile = await matchProfileResponse.json();
      assert.equal(matchProfile.statistics?.kills, expected.kills);
      assert.equal(matchProfile.statistics?.matches, expected.name === 'unknown' ? 0 : 1);
      assert.deepEqual(matchProfile.history?.map(row => row.result), [expected.result]);

      const rosterResponse = await fetch(new URL('/api/roster', demo.url));
      assert.equal(rosterResponse.status, 200);
      assert.match(rosterResponse.headers.get('cache-control') ?? '', /no-store/);
      const roster = await rosterResponse.json();
      const rosterMember = roster.items.find(row => row.profileRef);
      assert.ok(rosterMember);
      const rosterProfileResponse = await fetch(new URL(`/api/roster/profiles/${encodeURIComponent(rosterMember.profileRef)}?period=all`, demo.url));
      assert.equal(rosterProfileResponse.status, 200);
      assert.match(rosterProfileResponse.headers.get('cache-control') ?? '', /no-store/);
      const rosterProfile = await rosterProfileResponse.json();
      assert.equal(rosterProfile.statistics?.kills, expected.kills);

      const projected = JSON.stringify([list, card, matchProfile, roster, rosterProfile]);
      for (const internal of ['match-stable-opaque-unified', 'person-a', 'source-approved-synthetic', 'payloadDigest', 'sha256:', 'evidence:', 'diagnostic', 'personId', 'canonicalMatchId']) {
        assert.equal(projected.includes(internal), false, `HTTP projection leaked ${internal}`);
      }
    } finally {
      await demo.close();
    }
  });
}
