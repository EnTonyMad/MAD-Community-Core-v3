import assert from 'node:assert/strict';
import test from 'node:test';
import { createSyntheticMatchesHttpHarness } from './support/matches-http-harness.mjs';

test('same-origin Community Life GET is field-projected, read-only and uncached', async () => {
  const harness = createSyntheticMatchesHttpHarness();
  try {
    const response = await harness.fetch(new Request('http://127.0.0.1/api/community-life/home', {
      headers: { 'x-role': 'admin', 'x-principal-id': 'forged-user' },
    }));
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control') ?? '', /no-store/);
    const body = await response.json();
    assert.equal(body.chronicle.status, 'ready');
    assert.equal(body.calendar.status, 'ready');
    assert.deepEqual(body.calendar.items[0].time, { status: 'unknown' });
    assert.equal(body.assembly.status, 'ready');
    assert.deepEqual(body.lobby, { status: 'unavailable' });
    const projected = JSON.stringify(body);
    for (const forbidden of ['test-member', 'synthetic-test-principal', 'accessRevision', 'voteCount', 'ballot', 'privateField', 'personId', 'evidenceRef']) {
      assert.equal(projected.includes(forbidden), false, `projection leaked ${forbidden}`);
    }
  } finally { await harness.close(); }
});

test('Community Life HTTP rejects mutations and unknown query parameters', async () => {
  const harness = createSyntheticMatchesHttpHarness();
  try {
    const post = await harness.fetch(new Request('http://127.0.0.1/api/community-life/home', { method: 'POST', body: '{}' }));
    assert.equal(post.status, 405);
    assert.match(post.headers.get('cache-control') ?? '', /no-store/);
    assert.deepEqual(await post.json(), { error: 'method_not_allowed' });
    const query = await harness.fetch(new Request('http://127.0.0.1/api/community-life/home?principal=admin'));
    assert.equal(query.status, 400);
    assert.deepEqual(await query.json(), { error: 'invalid_query' });
  } finally { await harness.close(); }
});

test('Community Life returns only restricted states when grants are revoked', async () => {
  const harness = createSyntheticMatchesHttpHarness();
  try {
    harness.setGrant({ active: false });
    const response = await harness.fetch(new Request('http://127.0.0.1/api/community-life/home'));
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control') ?? '', /no-store/);
    const body = await response.json();
    assert.equal(body.chronicle.status, 'restricted');
    assert.equal(body.calendar.status, 'restricted');
    assert.equal(body.assembly.status, 'restricted');
    assert.deepEqual(body.lobby, { status: 'unavailable' });
    assert.equal('items' in body.chronicle, false);
    assert.equal('items' in body.calendar, false);
    assert.equal('items' in body.assembly, false);
  } finally { await harness.close(); }
});

test('Community Life invalidates a projection when revocation lands during the HTTP content read', async () => {
  const harness = createSyntheticMatchesHttpHarness();
  try {
    harness.revokeAfterRead('community-life');
    const response = await harness.fetch(new Request('http://127.0.0.1/api/community-life/home'));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.chronicle.status, 'restricted');
    assert.equal(body.calendar.status, 'restricted');
    assert.equal(body.assembly.status, 'restricted');
    assert.equal(JSON.stringify(body).includes('Синтетическое событие MAD'), false);
  } finally { await harness.close(); }
});
