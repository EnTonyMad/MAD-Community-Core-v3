import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchPublicPreview } from '../apps/api/src/preview-worker.ts';
import { promoteAfterSmoke } from '../tools/deploy-mad-preview.mjs';

function fixtureAssets() {
  const paths = [];
  return {
    paths,
    async fetch(request) {
      const url = new URL(request.url);
      paths.push(url.pathname);
      return new Response(url.pathname === '/public-preview.html' ? '<html><meta name="robots" content="noindex,nofollow,noarchive"><body>PUBLIC PREVIEW</body></html>' : 'asset', {
        status: url.pathname === '/missing' ? 404 : 200,
        headers: { 'content-type': url.pathname.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8' },
      });
    },
  };
}

test('public Preview serves only the explicit synthetic match projection regardless of client role headers', async () => {
  const assets = fixtureAssets();
  const response = await fetchPublicPreview(new Request('https://preview.invalid/api/matches?limit=2', {
    headers: { 'x-mad-role': 'Admin', 'x-mad-principal': 'production-owner', authorization: 'Bearer client-supplied-value' },
  }), { ASSETS: assets });
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control') ?? '', /no-store/);
  assert.equal(response.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive');
  assert.equal(body.items.length, 2);
  for (const item of body.items) {
    assert.deepEqual(Object.keys(item).sort(), ['cardRef', 'completeness', 'composition', 'map', 'matchDate', 'matchFormat', 'result', 'revision', 'score', 'teams'].sort());
    assert.match(item.cardRef, /^preview-match-/);
    assert.equal('participants' in item, false);
    assert.equal(item.teams.status, 'confirmed');
    assert.ok(item.teams.sides.every(side => side.name.startsWith('Synthetic ')));
  }
  assert.equal(JSON.stringify(body).includes('production-owner'), false);
  assert.equal(JSON.stringify(body).includes('client-supplied-value'), false);
});

test('public Preview never opens roster or profile projections and rejects non-read requests', async () => {
  const assets = fixtureAssets();
  for (const path of ['/api/roster', '/api/roster/profiles/preview-profile-disabled?period=all', '/api/matches/profiles/preview-profile-disabled?period=all']) {
    const response = await fetchPublicPreview(new Request(`https://preview.invalid${path}`, { headers: { 'x-mad-role': 'Admin' } }), { ASSETS: assets });
    assert.equal(response.status, 404, path);
    assert.match(response.headers.get('cache-control') ?? '', /no-store/);
  }
  const write = await fetchPublicPreview(new Request('https://preview.invalid/api/matches', { method: 'POST', body: '{}' }), { ASSETS: assets });
  assert.equal(write.status, 405);
  assert.equal((await write.json()).error, 'method_not_allowed');
});

test('public Preview applies crawler controls and cache denial to every entry point', async () => {
  const assets = fixtureAssets();
  const home = await fetchPublicPreview(new Request('https://preview.invalid/'), { ASSETS: assets });
  assert.equal(home.status, 200);
  assert.deepEqual(assets.paths, ['/public-preview.html']);
  assert.match(await home.text(), /PUBLIC PREVIEW/);
  assert.equal(home.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive');
  assert.match(home.headers.get('cache-control') ?? '', /no-store/);

  const robots = await fetchPublicPreview(new Request('https://preview.invalid/robots.txt'), { ASSETS: assets });
  assert.equal(robots.status, 200);
  assert.match(await robots.text(), /Disallow: \/\s*$/);
  assert.equal(robots.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive');

  const status = await fetchPublicPreview(new Request('https://preview.invalid/api/preview/status'), { ASSETS: assets });
  assert.deepEqual(await status.json(), { status: 'ok', preview: 'mad-30-preview', data: 'synthetic-only' });
  assert.match(status.headers.get('cache-control') ?? '', /no-store/);
});

test('candidate smoke failure stops before changing the stable deployment', async () => {
  const calls = [];
  await assert.rejects(promoteAfterSmoke({
    candidateVersion: 'candidate', previousVersion: 'stable',
    smokeCandidate: async () => { calls.push('candidate-smoke'); throw new Error('synthetic smoke failure'); },
    promote: async () => calls.push('promote'),
    smokeStable: async () => calls.push('stable-smoke'),
    rollback: async () => calls.push('rollback'),
  }), /synthetic smoke failure/);
  assert.deepEqual(calls, ['candidate-smoke']);
});

test('post-promotion stable smoke failure restores and verifies the previous version', async () => {
  const calls = [];
  await assert.rejects(promoteAfterSmoke({
    candidateVersion: 'candidate', previousVersion: 'stable',
    smokeCandidate: async () => calls.push('candidate-smoke'),
    promote: async version => calls.push(`promote:${version}`),
    smokeStable: async () => { calls.push('stable-smoke'); if (calls.filter(call => call === 'stable-smoke').length === 1) throw new Error('synthetic post-smoke failure'); },
    rollback: async version => calls.push(`rollback:${version}`),
  }), /prior version was restored/);
  assert.deepEqual(calls, ['candidate-smoke', 'promote:candidate', 'stable-smoke', 'rollback:stable', 'stable-smoke']);
});
