import assert from 'node:assert/strict';
import { createUnifiedApplicationComposition } from '../apps/api/src/application-composition.ts';
import { MatchReadApplication } from '../modules/matches/src/application.ts';
import { createUnifiedImportHttpFixture } from '../tests/support/persistence/unified-import-http-fixture.mjs';
import { SqlitePersistenceTestAdapter } from '../tests/support/persistence/sqlite-reference-adapter.mjs';
import { startConnectedMatchesDemo } from './demo-connected-matches.mjs';
import { createSyntheticIdentityAdmin } from './identity-admin/synthetic.mjs';
import { createSyntheticIdentityAdminLocalHttpAdapter } from './identity-admin/local-http-adapter.mjs';
import { SYNTHETIC_IDENTITY_HTTP_PATHS as paths } from './identity-admin/local-http-contract.mjs';

// Private, fixed member. The Identity app and its cookie never reach the listener.
async function bindMember(identity) {
  const sessions = createSyntheticIdentityAdminLocalHttpAdapter(identity, { enabled: true });
  const fixtureId = 'member';
  const login = await sessions.request(paths.session, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fixtureId }),
  });
  assert.equal(login.status, 200);
  assert.deepEqual(await login.json(), { status: 'signed-in', fixtureId });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const { context } = identity.asServerPrincipal(fixtureId);
  async function resolvePrincipal() {
    const response = await sessions.request(paths.session, { headers: { cookie } });
    return response.status === 200 && (await response.json()).status === 'active' ? context : null;
  }

  // Separate, explicit synthetic grant for this member and this one-record archive.
  const fields = ['result', 'memberProfile', 'profileStatistics'];
  async function authorize(candidate) {
    const { accessRevision } = identity.revisions();
    if (candidate !== context || !await resolvePrincipal() || identity.revisions().accessRevision !== accessRevision) {
      return { allowed: false, accessRevision };
    }
    return { allowed: true, accessRevision, fields };
  }
  return { resolvePrincipal, access: { authorizeList: authorize, authorizeCard: authorize } };
}

const identity = createSyntheticIdentityAdmin();
const { resolvePrincipal, access } = await bindMember(identity);
const persistenceAdapter = new SqlitePersistenceTestAdapter(':memory:');
let source, demo;
try {
  source = await createUnifiedImportHttpFixture({ persistenceAdapter });
  assert.equal(source.persistence, persistenceAdapter);
  assert.deepEqual(source.importResultTrace, ['accepted', 'replay']);
  const repository = source.repository;
  const worker = createUnifiedApplicationComposition({
    reads: {
      matches: { application: new MatchReadApplication(access, repository), resolvePrincipal },
      roster: { application: identity.rosterReads, resolvePrincipal },
    },
  });
  demo = await startConnectedMatchesDemo({ port: 0, fixture: { fetch: worker.fetch, close() {} } });

  async function check(path, status, method = 'GET') {
    const response = await fetch(new URL(path, demo.url), { method, headers: {
      'x-mad-role': 'President', 'x-mad-principal': 'other', cookie: 'mad_synthetic_identity_session=forged',
    } });
    assert.equal(response.status, status);
    assert.match(response.headers.get('cache-control'), /no-store/);
    assert.equal(response.headers.has('set-cookie'), false);
    const body = await response.json();
    assert.doesNotMatch(JSON.stringify(body), /principalId|sessionId|personId|accessRevision|payloadDigest|evidenceRef/);
    if (status !== 200) assert.deepEqual(body, { error: status === 403 ? 'restricted' : status === 405 ? 'method_not_allowed' : 'not_found' });
    return body;
  }

  const listPath = '/api/matches?limit=2';
  const { items } = await check(listPath, 200);
  assert.equal(items.length, 1);
  const cardPath = '/api/matches/' + encodeURIComponent(items[0].cardRef);
  const card = await check(cardPath, 200);
  assert.equal(card.revision, items[0].revision);
  assert.equal(card.result, 'win');
  assert.equal('map' in card, false);
  const ref = card.participants.find(row => row.profileRef).profileRef;
  const profilePath = '/api/matches/profiles/' + encodeURIComponent(ref) + '?period=all';
  const { statistics } = await check(profilePath, 200);
  assert.equal(statistics.matches, 1);
  assert.equal(statistics.kills, 18);
  await check('/api/roster', 200);
  await check('/api/matches', 405, 'POST');
  console.log('Loopback list/card/profile/roster 200, replay counted once, kills=18, POST 405');

  // Revoke after the card's first authorization and before the final Access check.
  const getById = repository.getById.bind(repository);
  repository.getById = async id => {
    const record = await getById(id);
    assert.equal(identity.revokePrincipal('member'), true);
    return record;
  };
  await check(cardPath, 404);
  assert.equal(await resolvePrincipal(), null);
  await check(listPath, 403);
  await check(cardPath, 404);
  await check('/api/matches/absent', 404);
  await check(profilePath, 404);
  await check('/api/roster', 403);
  console.log('Revoked in flight: card 404, list/roster 403, card/absent/profile 404, all no-store');
} finally {
  await demo?.close();
  await source?.close();
  persistenceAdapter.close();
}
