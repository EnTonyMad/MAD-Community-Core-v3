import { createSyntheticMatchesHttpHarness, requestHttp } from '../tests/support/matches-http-harness.mjs';

const fixture = createSyntheticMatchesHttpHarness();
const baseUrl = await fixture.start();
const trace = [];
async function show(method, path, options) {
  const response = await requestHttp(baseUrl, path, options);
  trace.push({
    request: `${method} ${path}`,
    response: {
      status: response.status,
      cacheControl: response.headers['cache-control'],
      body: response.body,
    },
  });
  return response;
}

try {
  const list = await show('GET', '/api/matches?limit=1');
  const reference = list.body?.items?.[0]?.cardRef;
  if (reference) await show('GET', `/api/matches/${encodeURIComponent(reference)}`);
  await show('GET', '/api/matches?limit=1&cursor=not-a-port-cursor');
  fixture.setPrincipal('guest');
  await show('GET', '/api/matches?limit=1', { headers: { 'x-role': 'President', 'x-principal-id': 'test-member' } });
  if (reference) await show('GET', `/api/matches/${encodeURIComponent(reference)}`);
  await show('GET', '/api/matches/not-a-known-reference');
  console.log(JSON.stringify({ baseUrl, trace }, null, 2));
} finally {
  await fixture.close();
}
