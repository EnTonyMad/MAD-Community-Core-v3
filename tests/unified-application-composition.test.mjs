import assert from 'node:assert/strict';
import test from 'node:test';
import { createUnifiedApplicationComposition } from '../apps/api/src/application-composition.ts';
import productionEntry from '../apps/api/src/index.ts';
import { startConnectedMatchesDemo } from '../tools/demo-connected-matches.mjs';
import { createSyntheticMatchesHttpHarness } from './support/matches-http-harness.mjs';

test('production Worker entry stays health-only when trusted Access and persistence are not injected', async () => {
  const health = await productionEntry.fetch(new Request('https://worker.invalid/health'));
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: 'ok' });

  const matches = await productionEntry.fetch(new Request('https://worker.invalid/api/matches?limit=10'));
  assert.equal(matches.status, 404);
  assert.deepEqual(await matches.json(), { error: 'not_found' });
  assert.match(matches.headers.get('cache-control') ?? '', /no-store/);
});

test('shared composition refuses to mount without its protected match Application and trusted resolver', () => {
  assert.throws(() => createUnifiedApplicationComposition({ reads: {} }), /requires a match Application and trusted principal resolver/);
  assert.throws(() => createUnifiedApplicationComposition({ reads: { matches: { application: {}, resolvePrincipal: null } } }), /requires a match Application and trusted principal resolver/);
});

test('the injected unified local composition serves protected match, roster, and community reads over loopback', async () => {
  const demo = await startConnectedMatchesDemo({
    port: 0,
    fixtureFactory: createSyntheticMatchesHttpHarness,
    fixtureOptions: { scenario: 'archive' },
  });
  try {
    const clientIdentityHeaders = {
      'x-mad-role': 'Administrator',
      'x-mad-principal': 'client-forged-principal',
      authorization: 'Bearer client-forged-token',
    };

    const listResponse = await fetch(new URL('/api/matches?limit=10', demo.url), { headers: clientIdentityHeaders });
    assert.equal(listResponse.status, 200);
    assert.match(listResponse.headers.get('cache-control') ?? '', /no-store/);
    const list = await listResponse.json();
    assert.ok(list.items.length > 0);
    const plainList = await (await fetch(new URL('/api/matches?limit=10', demo.url))).json();
    assert.deepEqual(list, plainList, 'client role/principal headers do not expand or change the fixed server grant');

    const cardRef = list.items[0].cardRef;
    const cardResponse = await fetch(new URL(`/api/matches/${encodeURIComponent(cardRef)}`, demo.url), { headers: clientIdentityHeaders });
    assert.equal(cardResponse.status, 200);
    assert.match(cardResponse.headers.get('cache-control') ?? '', /no-store/);
    const card = await cardResponse.json();
    assert.equal(typeof card.revision, 'string');
    const plainCard = await (await fetch(new URL(`/api/matches/${encodeURIComponent(cardRef)}`, demo.url))).json();
    assert.deepEqual(card, plainCard, 'client role/principal headers do not change protected detail projection');

    const rosterResponse = await fetch(new URL('/api/roster', demo.url));
    assert.equal(rosterResponse.status, 200);
    assert.match(rosterResponse.headers.get('cache-control') ?? '', /no-store/);
    const communityResponse = await fetch(new URL('/api/community-life/home', demo.url));
    assert.equal(communityResponse.status, 200);
    assert.match(communityResponse.headers.get('cache-control') ?? '', /no-store/);

    assert.equal(demo.fixture.accessState.active, true, 'client headers did not mutate trusted access state');
    const writeAttempt = await fetch(new URL('/api/matches', demo.url), { method: 'POST', body: '{}' });
    assert.equal(writeAttempt.status, 405, 'the unified composition mounts approved reads only');
  } finally {
    await demo.close();
  }
});

test('unified loopback read composition fails closed after grant revocation and hides missing cards identically', async () => {
  const demo = await startConnectedMatchesDemo({
    port: 0,
    fixtureFactory: createSyntheticMatchesHttpHarness,
    fixtureOptions: { scenario: 'archive' },
  });
  try {
    const list = await (await fetch(new URL('/api/matches?limit=10', demo.url))).json();
    const previouslyAllowedCardRef = list.items[0].cardRef;
    const beforeRevoke = await fetch(new URL(`/api/matches/${encodeURIComponent(previouslyAllowedCardRef)}`, demo.url));
    assert.equal(beforeRevoke.status, 200);

    demo.fixture.setGrant({ active: false, revision: 'access-revoked-r2' });
    const deniedList = await fetch(new URL('/api/matches?limit=10', demo.url));
    assert.equal(deniedList.status, 403);
    assert.deepEqual(await deniedList.json(), { error: 'restricted' });
    assert.match(deniedList.headers.get('cache-control') ?? '', /no-store/);

    const revokedCard = await fetch(new URL(`/api/matches/${encodeURIComponent(previouslyAllowedCardRef)}`, demo.url));
    const absentCard = await fetch(new URL('/api/matches/no-such-card', demo.url));
    assert.equal(revokedCard.status, 404);
    assert.equal(absentCard.status, 404);
    assert.deepEqual(await revokedCard.json(), await absentCard.json());
    assert.match(revokedCard.headers.get('cache-control') ?? '', /no-store/);
    assert.match(absentCard.headers.get('cache-control') ?? '', /no-store/);
  } finally {
    await demo.close();
  }
});
