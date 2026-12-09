import test from 'node:test';
import assert from 'node:assert/strict';
import { createSyntheticMatchesHttpHarness, requestHttp } from './support/matches-http-harness.mjs';

const assertNoStore = response => {
  assert.match(response.headers['cache-control'], /private/);
  assert.match(response.headers['cache-control'], /no-store/);
  assert.equal(response.headers.pragma, 'no-cache');
  assert.equal(response.headers.expires, '0');
};

test('localhost HTTP validates method, query multiplicity, limits, and rejects client-supplied privilege hints', async () => {
  const fixture = createSyntheticMatchesHttpHarness();
  const baseUrl = await fixture.start();
  try {
    for (const path of [
      '/api/matches',
      '/api/matches?limit=0',
      '/api/matches?limit=101',
      '/api/matches?limit=1.5',
      '/api/matches?limit=1&limit=2',
      '/api/matches?limit=1&role=admin',
    ]) {
      const response = await requestHttp(baseUrl, path, { headers: { 'x-role': 'President', 'x-principal-id': 'test-member' } });
      assert.equal(response.status, 400, path);
      assert.equal(response.body.error, 'invalid_query', path);
      assertNoStore(response);
    }

    fixture.setPrincipal('guest');
    const spoofed = await requestHttp(baseUrl, '/api/matches?limit=1', {
      headers: { 'x-role': 'Member', 'x-principal-id': 'test-member', authorization: 'Bearer fake-member-token' },
    });
    assert.equal(spoofed.status, 403);
    assert.deepEqual(spoofed.body, { error: 'restricted' });
    assertNoStore(spoofed);

    const bodyAttempt = await requestHttp(baseUrl, '/api/matches', { method: 'POST', body: '{"role":"President","principalId":"test-member"}' });
    assert.equal(bodyAttempt.status, 405);
    assert.equal(bodyAttempt.headers.allow, 'GET');
    assert.deepEqual(bodyAttempt.body, { error: 'method_not_allowed' });
    assertNoStore(bodyAttempt);

    const unsupportedMethod = await requestHttp(baseUrl, '/api/matches?limit=1', { method: 'DELETE' });
    assert.equal(unsupportedMethod.status, 405);
    assert.equal(unsupportedMethod.headers.allow, 'GET');
    assert.deepEqual(unsupportedMethod.body, { error: 'method_not_allowed' });
    assertNoStore(unsupportedMethod);
  } finally { await fixture.close(); }
});

test('localhost list and opaque card link return only the authorized projection without raw identifiers', async () => {
  const fixture = createSyntheticMatchesHttpHarness();
  const baseUrl = await fixture.start();
  try {
    const list = await requestHttp(baseUrl, '/api/matches?limit=1', {
      headers: { 'x-role': 'Guest', 'x-principal-id': 'attacker-controlled' },
    });
    assert.equal(list.status, 200);
    assertNoStore(list);
    assert.deepEqual(Object.keys(list.body).sort(), ['items', 'nextCursor']);
    assert.equal(list.body.items.length, 1);
    const item = list.body.items[0];
    assert.deepEqual(Object.keys(item).sort(), ['cardRef', 'completeness', 'result', 'revision']);
    assert.equal(item.result, 'win');
    assert.equal(item.completeness, 'incomplete');
    assert.equal(item.cardRef.includes('canonical-match-private'), false);
    for (const secret of ['canonical-match-private', 'person-private', 'team-private', 'source-private', 'source-v9', 'sha256:', 'evidence-private', 'diagnostic', 'statistics']) {
      assert.equal(list.raw.includes(secret), false, `list leaked ${secret}`);
    }

    const card = await requestHttp(baseUrl, `/api/matches/${encodeURIComponent(item.cardRef)}`);
    assert.equal(card.status, 200);
    assertNoStore(card);
    assert.deepEqual(card.body, { revision: 'match-r1', result: 'win', completeness: 'incomplete' });
    for (const secret of ['canonical-match-private', 'person-private', 'team-private', 'source-private', 'source-v9', 'sha256:', 'evidence-private', 'diagnostic', 'statistics']) {
      assert.equal(card.raw.includes(secret), false, `card leaked ${secret}`);
    }

    const rawId = await requestHttp(baseUrl, '/api/matches/canonical-match-private-a');
    assert.equal(rawId.status, 404);
    assert.deepEqual(rawId.body, { error: 'not_found' });
    assertNoStore(rawId);
  } finally { await fixture.close(); }
});

test('localhost cursor continuation succeeds; malformed and stale cursors return safe explicit errors', async () => {
  const fixture = createSyntheticMatchesHttpHarness();
  const baseUrl = await fixture.start();
  try {
    const first = await requestHttp(baseUrl, '/api/matches?limit=1');
    assert.equal(first.status, 200);
    assertNoStore(first);
    assert.ok(first.body.nextCursor);
    const continuation = await requestHttp(baseUrl, `/api/matches?limit=1&cursor=${encodeURIComponent(first.body.nextCursor)}`);
    assert.equal(continuation.status, 200);
    assert.equal(continuation.body.items.length, 1);
    assert.equal(continuation.body.items[0].result, 'unknown');
    assertNoStore(continuation);

    const malformed = await requestHttp(baseUrl, '/api/matches?limit=1&cursor=unknown-cursor');
    assert.equal(malformed.status, 400);
    assert.deepEqual(malformed.body, { error: 'invalid_cursor' });
    assertNoStore(malformed);

    fixture.advanceView();
    const stale = await requestHttp(baseUrl, `/api/matches?limit=1&cursor=${encodeURIComponent(first.body.nextCursor)}`);
    assert.equal(stale.status, 409);
    assert.deepEqual(stale.body, { error: 'stale_cursor' });
    assertNoStore(stale);
  } finally { await fixture.close(); }
});

test('localhost reads fail closed after revocation; hidden and missing cards are identical and uncached', async () => {
  const fixture = createSyntheticMatchesHttpHarness();
  const baseUrl = await fixture.start();
  try {
    fixture.revokeAfterRead('list');
    const revokedList = await requestHttp(baseUrl, '/api/matches?limit=2');
    assert.equal(revokedList.status, 403);
    assert.deepEqual(revokedList.body, { error: 'restricted' });
    assertNoStore(revokedList);

    fixture.setGrant({ active: true, revision: 'access-r3', fields: ['result', 'completeness'] });
    const list = await requestHttp(baseUrl, '/api/matches?limit=1');
    const cardRef = list.body.items[0].cardRef;
    fixture.revokeAfterRead('card');
    const revokedCard = await requestHttp(baseUrl, `/api/matches/${encodeURIComponent(cardRef)}`);
    assert.equal(revokedCard.status, 404);
    assert.deepEqual(revokedCard.body, { error: 'not_found' });
    assertNoStore(revokedCard);

    fixture.setGrant({ active: true, revision: 'access-r5', fields: ['result', 'completeness'] });
    const missingCard = await requestHttp(baseUrl, '/api/matches/not-a-known-reference');
    assert.equal(missingCard.status, revokedCard.status);
    assert.deepEqual(missingCard.body, revokedCard.body);
    assertNoStore(missingCard);
  } finally { await fixture.close(); }
});

test('backend list failure returns a retryable no-store error distinct from restricted access', async () => {
  const fixture = createSyntheticMatchesHttpHarness();
  const baseUrl = await fixture.start();
  try {
    fixture.failNextRead('list');
    const response = await requestHttp(baseUrl, '/api/matches?limit=1');
    assert.equal(response.status, 500);
    assert.deepEqual(response.body, { error: 'internal_error' });
    assertNoStore(response);
  } finally { await fixture.close(); }
});
