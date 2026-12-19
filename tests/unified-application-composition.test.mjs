import assert from 'node:assert/strict';
import test from 'node:test';
import { createUnifiedApplicationComposition } from '../apps/api/src/application-composition.ts';
import productionEntry, { createApiEntrypoint, createCloudflareApiWorker } from '../apps/api/src/index.ts';
import { startConnectedMatchesDemo } from '../tools/demo-connected-matches.mjs';
import { SYNTHETIC_IDENTITY_HTTP_PATHS } from '../tools/identity-admin/local-http-contract.mjs';
import { createSyntheticMatchesHttpHarness } from './support/matches-http-harness.mjs';

test('public Worker exposes liveness, reports not-ready, and fails closed without real composition dependencies', async () => {
  assert.throws(() => createApiEntrypoint({ fetch: async () => new Response() }), /explicitly composed application/);
  const health = await productionEntry.fetch(new Request('https://worker.invalid/health'));
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: 'ok' });
  assert.match(health.headers.get('cache-control') ?? '', /no-store/);

  const readiness = await productionEntry.fetch(new Request('https://worker.invalid/ready'));
  assert.equal(readiness.status, 503);
  assert.deepEqual(await readiness.json(), { status: 'not_ready' });
  assert.match(readiness.headers.get('cache-control') ?? '', /no-store/);

  const matches = await productionEntry.fetch(new Request('https://worker.invalid/api/matches?limit=10'));
  assert.equal(matches.status, 503);
  assert.deepEqual(await matches.json(), { error: 'service_unavailable' });
  assert.match(matches.headers.get('cache-control') ?? '', /no-store/);

  const syntheticSignIn = await productionEntry.fetch(new Request(`https://worker.invalid${SYNTHETIC_IDENTITY_HTTP_PATHS.session}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fixtureId: 'member' }),
  }));
  assert.equal(syntheticSignIn.status, 404, 'public Worker has no synthetic sign-in route');
});

test('default Worker requires the complete isolated D1/Steam/assets binding set before serving the shell', async () => {
  let assetReads = 0;
  const bindings = {
    DB: { prepare() { throw new Error('invalid settings must be rejected before D1 reads'); }, batch() { return []; } },
    ASSETS: { async fetch() { assetReads++; return new Response('<html><head></head></html>', { headers: { 'content-type': 'text/html' } }); } },
    MAD_ISOLATED_WEB_ENABLED: 'true',
    MAD_PUBLIC_ORIGIN: 'https://mad.example',
    MAD_STEAM_START_PATH: '//attacker.example/auth/steam/start',
    MAD_STEAM_CALLBACK_PATH: '/auth/steam/callback',
    MAD_STEAM_SUCCESS_PATH: '/',
    MAD_SESSION_COOKIE_NAME: '__Host-mad_session',
  };

  assert.equal((await productionEntry.fetch(new Request('https://mad.example/health'), bindings)).status, 200);
  const ready = await productionEntry.fetch(new Request('https://mad.example/ready'), bindings);
  assert.equal(ready.status, 503);
  const api = await productionEntry.fetch(new Request('https://mad.example/api/matches'), bindings);
  assert.equal(api.status, 503);
  const shell = await productionEntry.fetch(new Request('https://mad.example/'), bindings);
  assert.notEqual(shell.status, 200);
  assert.equal(assetReads, 0, 'invalid trusted route binding cannot expose the isolated shell');
});

test('Cloudflare composition accepts only a valid server D1 binding and reuses the authorized Application factory', async () => {
  const fixture = createSyntheticMatchesHttpHarness({ scenario: 'archive' });
  let factoryCalls = 0;
  let readinessQueries = 0;
  const db = {
    prepare(sql) {
      assert.equal(sql, 'SELECT 1 AS ready');
      return { async first() { readinessQueries++; return { ready: 1 }; } };
    },
    async batch() { return []; },
  };
  const worker = createCloudflareApiWorker(bindings => {
    factoryCalls++;
    assert.equal(bindings.DB, db);
    return fixture.compositionDependencies;
  });

  const missingBinding = await worker.fetch(new Request('https://worker.invalid/api/matches'), {});
  assert.equal(missingBinding.status, 503);
  assert.equal(factoryCalls, 0, 'no D1 binding means dependencies are not composed');

  const bindings = { DB: db };
  const ready = await worker.fetch(new Request('https://worker.invalid/ready'), bindings);
  assert.equal(ready.status, 200);
  assert.deepEqual(await ready.json(), { status: 'ready' });
  assert.equal(factoryCalls, 1, 'the environment is composed once per Worker isolate');
  assert.equal(readinessQueries, 1);

  const list = await worker.fetch(new Request('https://worker.invalid/api/matches?limit=1', {
    headers: { 'x-mad-role': 'Administrator', 'x-mad-principal': 'forged' },
  }), bindings);
  assert.equal(list.status, 200);
  assert.match(list.headers.get('cache-control') ?? '', /no-store/);
  assert.equal((await list.json()).items.length, 1);

  fixture.setPrincipal('guest');
  const denied = await worker.fetch(new Request('https://worker.invalid/api/matches?limit=1'), bindings);
  assert.equal(denied.status, 403);
  assert.deepEqual(await denied.json(), { error: 'restricted' });
  assert.match(denied.headers.get('cache-control') ?? '', /no-store/);

  const invalidDb = await worker.fetch(new Request('https://worker.invalid/ready'), { DB: { prepare() {} } });
  assert.equal(invalidDb.status, 503);
  assert.equal(factoryCalls, 1, 'malformed D1 bindings cannot invoke the composition factory');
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

test('the ordinary API entry accepts only an explicitly injected composed runtime for local HTTP reads', async () => {
  const fixture = createSyntheticMatchesHttpHarness({ scenario: 'archive' });
  const entrypoint = createApiEntrypoint(fixture.composition);
  const demo = await startConnectedMatchesDemo({
    port: 0,
    privatePaths: ['/health', SYNTHETIC_IDENTITY_HTTP_PATHS.session],
    fixture: {
      fetch: request => entrypoint.fetch(request),
      close: () => fixture.close(),
    },
  });
  try {
    const health = await fetch(new URL('/health', demo.url));
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { status: 'ok' });

    const allowed = await fetch(new URL('/api/matches?limit=1', demo.url));
    assert.equal(allowed.status, 200);
    assert.match(allowed.headers.get('cache-control') ?? '', /no-store/);
    const list = await allowed.json();
    assert.equal(list.items.length, 1);
    assert.equal(typeof list.items[0].cardRef, 'string');

    fixture.setPrincipal('guest');
    const denied = await fetch(new URL('/api/matches?limit=1', demo.url));
    assert.equal(denied.status, 403);
    assert.deepEqual(await denied.json(), { error: 'restricted' });
    assert.match(denied.headers.get('cache-control') ?? '', /no-store/);

    fixture.setPrincipal('anonymous');
    const unauthenticated = await fetch(new URL('/api/matches?limit=1', demo.url));
    assert.equal(unauthenticated.status, 403);
    assert.deepEqual(await unauthenticated.json(), { error: 'restricted' });
    assert.match(unauthenticated.headers.get('cache-control') ?? '', /no-store/);

    const noSyntheticLogin = await fetch(new URL(SYNTHETIC_IDENTITY_HTTP_PATHS.session, demo.url), { method: 'POST' });
    assert.equal(noSyntheticLogin.status, 404, 'the injected read runtime still does not mount synthetic sign-in');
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
