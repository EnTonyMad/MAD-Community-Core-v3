import assert from 'node:assert/strict';
import test from 'node:test';
import { startConnectedMatchesDemo } from '../tools/demo-connected-matches.mjs';

test('loopback demo builds its HTTP composition from an injected fixture factory', async () => {
  const fixtureOptions = { scenario: 'synthetic-import-case' };
  let receivedOptions;
  let closed = false;
  const fixture = {
    async fetch(request) {
      assert.equal(request.method, 'GET');
      return Response.json({ path: new URL(request.url).pathname, synthetic: true }, {
        headers: { 'cache-control': 'private, no-store' },
      });
    },
    async close() { closed = true; },
  };
  const demo = await startConnectedMatchesDemo({
    port: 0,
    fixtureOptions,
    async fixtureFactory(options) {
      receivedOptions = options;
      return fixture;
    },
  });

  try {
    assert.deepEqual(receivedOptions, fixtureOptions);
    const response = await fetch(new URL('/api/synthetic-import-case', demo.url));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(await response.json(), { path: '/api/synthetic-import-case', synthetic: true });
    assert.equal(demo.fixture, fixture);
  } finally {
    await demo.close();
  }
  assert.equal(closed, true);
});
