import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { fetchPublicPreview } from '../apps/api/src/preview-worker.ts';
import { previewMatchReadRepository } from '../apps/api/src/preview-fixtures.ts';
import { fileURLToPath } from 'node:url';
import {
  assertCandidatePreviewUrl,
  assertBootstrapBindings,
  assertCurrentPullRequest,
  assertPreviewBindings,
  assertBootstrapSmoke,
  assertPreviewRobotsHeader,
  parseVersionUploadOutput,
  parseVersionView,
  parseVersionsList,
  parseWorkerPresence,
  classifyStableVersion,
  promoteAfterSmoke,
  selectStableVersion,
  shouldBootstrapWorker,
  stableUrlFromVersionUrl,
  waitForStableVersion,
} from '../tools/deploy-mad-preview.mjs';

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

test('public Preview paginates synthetic canonical matches newest first without cursor gaps', async () => {
  const worker = fileURLToPath(new URL('./support/persistence/public-preview-read-page-worker.mjs', import.meta.url));
  const fetchPageFromFreshProcess = cursor => JSON.parse(execFileSync(process.execPath, [worker, cursor ?? ''], { encoding: 'utf8' }));
  const firstResponse = fetchPageFromFreshProcess(null);
  const first = firstResponse.body;
  assert.equal(firstResponse.status, 200);
  assert.equal(first.items.length, 1);
  assert.equal(first.items[0].cardRef, 'preview-match-2', 'later confirmed match time is first regardless of fixture ID');
  assert.equal(first.items[0].matchDate.precision, 'date-time');
  assert.ok(first.nextCursor);

  // The adapter cursor is bound to its immutable view and carries the offset, so a fresh
  // request/worker invocation resumes the same page without in-process cursor state.
  const secondResponse = fetchPageFromFreshProcess(first.nextCursor);
  const second = secondResponse.body;
  assert.equal(secondResponse.status, 200);
  assert.equal(second.items.length, 1);
  assert.equal(second.items[0].cardRef, 'preview-match-1');
  assert.equal(second.nextCursor, null);
  assert.equal(new Set([first.items[0].cardRef, second.items[0].cardRef]).size, 2);

  const profileRecords = await previewMatchReadRepository.recordsForPerson('preview-person-shared');
  const archiveSnapshot = await previewMatchReadRepository.readCanonicalSnapshot();
  assert.deepEqual(profileRecords.map(record => record.matchId), archiveSnapshot.items.map(record => record.matchId));
  assert.deepEqual(archiveSnapshot.items.map(record => record.matchId), ['preview-match-002', 'preview-match-001']);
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
    candidate: { versionId: 'candidate', buildSha: 'new-build', bootstrap: false },
    previous: { versionId: 'stable', buildSha: 'old-build', bootstrap: false },
    smokeCandidate: async identity => { calls.push(`candidate-smoke:${identity.buildSha}`); throw new Error('synthetic smoke failure'); },
    verifyFreshHead: async () => calls.push('verify-head'),
    promote: async () => calls.push('promote'),
    smokeStable: async identity => calls.push(`stable-smoke:${identity.buildSha}`),
    rollback: async () => calls.push('rollback'),
  }), /synthetic smoke failure/);
  assert.deepEqual(calls, ['candidate-smoke:new-build']);
});

test('candidate smoke failure on initial bootstrap leaves the placeholder stable', async () => {
  const calls = [];
  await assert.rejects(promoteAfterSmoke({
    candidate: { versionId: 'candidate', buildSha: 'new-build', bootstrap: false },
    previous: { versionId: 'bootstrap-version', buildSha: null, bootstrap: true },
    smokeCandidate: async () => { calls.push('candidate-version-smoke'); throw new Error('candidate failed'); },
    verifyFreshHead: async () => calls.push('verify-head'),
    promote: async () => calls.push('promote-candidate'),
    smokeStable: async identity => calls.push(`stable:${identity.bootstrap ? 'placeholder' : identity.buildSha}`),
    rollback: async () => calls.push('rollback'),
  }), /candidate failed/);
  assert.deepEqual(calls, ['candidate-version-smoke']);
  assert.equal(shouldBootstrapWorker(true, true), true);
  assert.throws(() => shouldBootstrapWorker(true, false), /explicit bootstrap/);
  assert.equal(shouldBootstrapWorker(false, true), false);
  assert.throws(() => shouldBootstrapWorker(undefined, true), /existence could not be established/);
});

test('bootstrap promotes only after candidate smoke and retains a no-binding rollback target', async () => {
  const calls = [];
  const candidate = { versionId: 'candidate', buildSha: 'new-build-sha', bootstrap: false };
  const bootstrap = { versionId: 'placeholder-version', buildSha: null, bootstrap: true };
  assert.doesNotThrow(() => assertBootstrapBindings({ id: bootstrap.versionId, resources: { bindings: [] } }));
  await promoteAfterSmoke({
    candidate,
    previous: bootstrap,
    smokeCandidate: async () => calls.push('candidate-version-smoke'),
    verifyFreshHead: async () => calls.push('verify-head'),
    promote: async versionId => calls.push(`promote:${versionId}`),
    smokeStable: async identity => calls.push(`stable:${identity.bootstrap ? 'placeholder' : identity.buildSha}`),
    rollback: async versionId => calls.push(`rollback:${versionId}`),
  });
  assert.deepEqual(calls, ['candidate-version-smoke', 'verify-head', 'promote:candidate', 'stable:new-build-sha']);
});

test('post-promotion failure rolls back and smokes the recorded prior build SHA', async () => {
  const calls = [];
  const candidate = { versionId: 'candidate', buildSha: 'new-build-sha', bootstrap: false };
  const previous = { versionId: 'stable', buildSha: 'old-build-sha', bootstrap: false };
  await assert.rejects(promoteAfterSmoke({
    candidate, previous,
    smokeCandidate: async identity => calls.push(`candidate-smoke:${identity.buildSha}`),
    verifyFreshHead: async () => calls.push('verify-head'),
    promote: async version => calls.push(`promote:${version}`),
    smokeStable: async identity => { calls.push(`stable-smoke:${identity.buildSha}`); if (identity === candidate) throw new Error('Preview X-Robots-Tag must include noindex, nofollow, and noarchive; diagnostic-secret-must-not-escape'); },
    rollback: async version => calls.push(`rollback:${version}`),
  }), error => {
    assert.match(error.message, /post-promotion stable smoke \(stable crawler response header\).*previous version was restored/);
    assert.doesNotMatch(error.message, /diagnostic-secret-must-not-escape/);
    return true;
  });
  assert.deepEqual(calls, ['candidate-smoke:new-build-sha', 'verify-head', 'promote:candidate', 'stable-smoke:new-build-sha', 'rollback:stable', 'stable-smoke:old-build-sha']);
});

test('stable version wait accepts only the expected candidate after a verified prior SHA', async () => {
  let time = 0;
  const prior = { bootstrap: false, buildSha: 'prior-build-sha' };
  const candidate = { bootstrap: false, buildSha: 'candidate-build-sha' };
  const readings = [prior, prior, candidate];
  const timeouts = [];
  const result = await waitForStableVersion({
    expected: candidate,
    previous: prior,
    timeoutMs: 5_000,
    now: () => time,
    probe: async timeoutMs => { timeouts.push(timeoutMs); return readings.shift(); },
    sleep: async milliseconds => { time += milliseconds; },
  });
  assert.deepEqual(result, candidate);
  assert.equal(time, 3_000);
  assert.deepEqual(timeouts, [5_000, 3_500, 2_000]);
});

test('stable version wait exits immediately for the expected version and fails closed on unrelated state', async () => {
  const expected = { bootstrap: false, buildSha: 'expected-sha' };
  const previous = { bootstrap: true, buildSha: null };
  let sleeps = 0;
  await waitForStableVersion({ expected, previous, probe: async () => expected, sleep: async () => { sleeps++; } });
  assert.equal(sleeps, 0);
  await assert.rejects(waitForStableVersion({
    expected,
    previous,
    probe: async () => ({ bootstrap: false, buildSha: 'unrelated-sha' }),
    sleep: async () => { sleeps++; },
  }), /other than the expected version or its verified predecessor/);
  assert.equal(sleeps, 0);
});

test('stable version wait has a hard timeout while the verified bootstrap remains active', async () => {
  let time = 0;
  const bootstrap = { bootstrap: true, buildSha: null };
  const timeoutValues = [];
  await assert.rejects(waitForStableVersion({
    expected: { bootstrap: false, buildSha: 'candidate-sha' },
    previous: bootstrap,
    timeoutMs: 2_500,
    now: () => time,
    probe: async timeoutMs => { timeoutValues.push(timeoutMs); return bootstrap; },
    sleep: async milliseconds => { time += milliseconds; },
  }), /did not converge to the expected version within its bounded wait/);
  assert.equal(time, 2_500);
  assert.deepEqual(timeoutValues, [2_500, 1_000]);

  let lateTime = 0;
  await assert.rejects(waitForStableVersion({
    expected: { bootstrap: false, buildSha: 'late-candidate-sha' },
    previous: bootstrap,
    timeoutMs: 2_500,
    now: () => lateTime,
    probe: async () => { lateTime = 2_501; return { bootstrap: false, buildSha: 'late-candidate-sha' }; },
    sleep: async milliseconds => { lateTime += milliseconds; },
  }), /did not converge to the expected version within its bounded wait/);
});

test('rollback version wait tolerates only the confirmed candidate until the prior SHA returns', async () => {
  let time = 0;
  const prior = { bootstrap: false, buildSha: 'prior-sha' };
  const candidate = { bootstrap: false, buildSha: 'candidate-sha' };
  const readings = [candidate, candidate, prior];
  await waitForStableVersion({
    expected: prior,
    previous: candidate,
    timeoutMs: 5_000,
    now: () => time,
    probe: async () => readings.shift(),
    sleep: async milliseconds => { time += milliseconds; },
  });
  assert.equal(time, 3_000);
});

test('a stale PR head after candidate smoke blocks promotion', async () => {
  const calls = [];
  await assert.rejects(promoteAfterSmoke({
    candidate: { versionId: 'candidate', buildSha: 'expected-sha', bootstrap: false },
    previous: { versionId: 'stable', buildSha: 'prior-sha', bootstrap: false },
    smokeCandidate: async () => calls.push('candidate-smoke'),
    verifyFreshHead: async () => { calls.push('verify-current-head'); throw new Error('PR #39 is stale.'); },
    promote: async () => calls.push('promote'),
    smokeStable: async () => calls.push('stable-smoke'),
    rollback: async () => calls.push('rollback'),
  }), /PR #39 is stale/);
  assert.deepEqual(calls, ['candidate-smoke', 'verify-current-head']);
});

test('bootstrap and stable deployment parsing fail closed on ambiguous state', () => {
  assert.equal(parseWorkerPresence(404, { success: false, errors: [{ code: 10007 }] }), true);
  assert.throws(() => parseWorkerPresence(404, { success: false, errors: [{ code: 7003 }] }), /unrecognized 404/);
  assert.equal(parseWorkerPresence(200, { success: true, result: { default_environment: {} } }), false);
  assert.throws(() => parseWorkerPresence(200, { success: false, result: {} }), /existence check failed/);
  assert.equal(selectStableVersion([]), null);
  assert.throws(() => selectStableVersion([{ created_on: '2026-01-01', versions: [{ version_id: 'a', percentage: 50 }, { version_id: 'b', percentage: 50 }] }]), /single 100% stable/);
  assert.equal(selectStableVersion([{ created_on: '2026-01-01', versions: [{ version_id: 'stable-id', percentage: 100 }] }]), 'stable-id');
  assert.throws(() => assertBootstrapBindings({ resources: { bindings: [{ type: 'assets', name: 'ASSETS' }] } }), /unexpected bindings/);
});

test('an existing zero-binding Preview is a rollback target only after strict stable-host bootstrap smoke', async () => {
  const stableUrl = 'https://mad-30-preview.account-hash.workers.dev';
  const bootstrapResponse = {
    status: 503,
    body: 'MAD Preview bootstrap placeholder; not ready',
    headers: new Headers({
      'cache-control': 'private, no-store, no-cache, max-age=0, must-revalidate',
      'content-type': 'text/plain; charset=utf-8',
      'x-content-type-options': 'nosniff',
      'x-mad-preview-state': 'bootstrap-placeholder',
      'x-robots-tag': 'noindex, nofollow, noarchive',
    }),
  };
  const priorVersion = { id: 'existing-bootstrap-version', resources: { bindings: [] } };
  assert.equal(classifyStableVersion(priorVersion), 'bootstrap');
  assert.equal(stableUrlFromVersionUrl('https://version-mad-30-preview.account-hash.workers.dev/'), stableUrl);
  assert.doesNotThrow(() => assertBootstrapSmoke(stableUrl, bootstrapResponse));

  const calls = [];
  const candidate = { versionId: 'candidate', buildSha: 'candidate-build', bootstrap: false };
  const previous = { versionId: priorVersion.id, buildSha: null, bootstrap: true };
  await assert.rejects(promoteAfterSmoke({
    candidate,
    previous,
    smokeCandidate: async () => calls.push('candidate-smoke'),
    verifyFreshHead: async () => calls.push('verify-head'),
    promote: async versionId => calls.push(`promote:${versionId}`),
    smokeStable: async identity => {
      if (identity.bootstrap) {
        calls.push(`bootstrap-smoke:${identity.versionId}`);
        assert.doesNotThrow(() => assertBootstrapSmoke(stableUrl, bootstrapResponse));
      } else {
        calls.push(`candidate-stable-smoke:${identity.versionId}`);
        throw new Error('candidate stable failed');
      }
    },
    rollback: async versionId => calls.push(`rollback:${versionId}`),
  }), /previous version was restored/);
  assert.deepEqual(calls, [
    'candidate-smoke', 'verify-head', 'promote:candidate', 'candidate-stable-smoke:candidate',
    'rollback:existing-bootstrap-version', 'bootstrap-smoke:existing-bootstrap-version',
  ]);
});

test('bootstrap smoke rejects arbitrary 503s and anything outside the exact stable Preview host', () => {
  const stableUrl = 'https://mad-30-preview.account-hash.workers.dev';
  const valid = {
    status: 503,
    body: 'MAD Preview bootstrap placeholder; not ready',
    headers: new Headers({
      'cache-control': 'private, no-store, no-cache, max-age=0, must-revalidate',
      'content-type': 'text/plain; charset=utf-8',
      'x-content-type-options': 'nosniff',
      'x-mad-preview-state': 'bootstrap-placeholder',
      'x-robots-tag': 'noindex, nofollow, noarchive',
    }),
  };
  assert.doesNotThrow(() => assertBootstrapSmoke(stableUrl, valid));
  assert.throws(() => assertBootstrapSmoke('https://other-worker.account-hash.workers.dev', valid), /stable mad-30-preview HTTPS host/);
  assert.throws(() => assertBootstrapSmoke('https://mad-30-preview.account-hash.workers.dev.attacker.test', valid), /stable mad-30-preview HTTPS host/);
  assert.throws(() => assertBootstrapSmoke('http://mad-30-preview.account-hash.workers.dev', valid), /stable mad-30-preview HTTPS host/);
  assert.throws(() => assertBootstrapSmoke(stableUrl, { ...valid, body: 'Service unavailable' }), /expected bootstrap marker, headers, and body/);
  assert.throws(() => assertBootstrapSmoke(stableUrl, { ...valid, headers: new Headers({ 'x-mad-preview-state': 'bootstrap-placeholder' }) }), /expected bootstrap marker, headers, and body/);
  assert.throws(() => assertBootstrapSmoke(stableUrl, { ...valid, status: 200 }), /expected bootstrap marker, headers, and body/);
  assert.throws(() => assertBootstrapSmoke(stableUrl, { ...valid, headers: new Headers([...valid.headers, ['location', '/redirect']]) }), /expected bootstrap marker, headers, and body/);
});

test('Cloudflare candidate noindex is normalized and accepted only for its exact stable Preview host', () => {
  const candidateUrl = 'https://c22aaf9d-mad-30-preview.mad-3-0-preview.workers.dev/';
  const stableUrl = 'https://mad-30-preview.mad-3-0-preview.workers.dev';
  const edgeHeaders = new Headers({ 'X-Robots-Tag': ' noindex ' });

  assert.doesNotThrow(() => assertCandidatePreviewUrl(candidateUrl, stableUrl));
  assert.doesNotThrow(() => assertPreviewRobotsHeader(candidateUrl, edgeHeaders, { candidateStableUrl: stableUrl }));
  assert.throws(() => assertPreviewRobotsHeader(candidateUrl, new Headers(), { candidateStableUrl: stableUrl }), /candidate Preview must return X-Robots-Tag: noindex/);
  assert.throws(() => assertPreviewRobotsHeader(candidateUrl, new Headers({ 'X-Robots-Tag': 'noindex, nofollow, noarchive' }), { candidateStableUrl: stableUrl }), /candidate Preview must return X-Robots-Tag: noindex/);
  assert.throws(() => assertCandidatePreviewUrl(candidateUrl, 'https://other-worker.mad-3-0-preview.workers.dev'), /stable mad-30-preview HTTPS host/);
  assert.throws(() => assertPreviewRobotsHeader('https://c22aaf9d-mad-30-preview.attacker.workers.dev/', edgeHeaders, { candidateStableUrl: stableUrl }), /not a version URL/);

  assert.doesNotThrow(() => assertPreviewRobotsHeader(stableUrl, new Headers({ 'X-Robots-Tag': 'noindex, nofollow, noarchive' })));
  assert.throws(() => assertPreviewRobotsHeader(stableUrl, edgeHeaders), /must include noindex, nofollow, and noarchive/);
});

test('stable version classification preserves the strict ASSETS requirement', () => {
  assert.equal(classifyStableVersion({ id: 'healthy', resources: { bindings: [{ type: 'assets', name: 'ASSETS' }] } }), 'assets');
  assert.throws(() => classifyStableVersion({ id: 'wrong-binding', resources: { bindings: [{ type: 'kv_namespace', name: 'OTHER' }] } }), /exactly the ASSETS binding/);
  assert.throws(() => classifyStableVersion({ id: 'uninspectable', resources: {} }), /bindings/);
});

test('versions list is used as an ID index while versions view supplies bindings', () => {
  const listed = parseVersionsList(JSON.stringify([{ id: 'candidate-id', metadata: { created_on: '2026-12-11T00:00:00Z' } }]));
  assert.equal(listed.some(version => version.id === 'candidate-id'), true);
  assert.equal('resources' in listed[0], false);
  const viewed = parseVersionView(JSON.stringify({ id: 'candidate-id', resources: { bindings: [{ type: 'assets', name: 'ASSETS' }] } }), 'candidate-id');
  assert.doesNotThrow(() => assertPreviewBindings(viewed));
  assert.throws(() => parseVersionsList(JSON.stringify({ items: [{ id: 'candidate-id' }] })), /documented version array/);
  assert.throws(() => parseVersionView(JSON.stringify({ id: 'candidate-id', metadata: {} }), 'candidate-id'), /requested version and its bindings/);
  assert.throws(() => assertPreviewBindings({ id: 'candidate-id', resources: { bindings: [] } }), /exactly the ASSETS binding/);
  assert.deepEqual(parseVersionUploadOutput('{"type":"version-upload","version_id":"candidate-id","preview_url":"https://version-mad-30-preview.example.workers.dev"}\n'), {
    type: 'version-upload', version_id: 'candidate-id', preview_url: 'https://version-mad-30-preview.example.workers.dev',
  });
  assert.throws(() => parseVersionUploadOutput('{"type":"version-upload","version_id":"candidate-id"}\n'), /candidate version ID and preview URL/);
});

test('exact PR validation rejects a head advanced after checkout', () => {
  const sha = 'a'.repeat(40);
  const event = { pull_request: { number: 39, head: { ref: 'feat/mad-03-3-connected-matches', sha, repo: { full_name: 'EnTonyMad/MAD-Community-Core-v3' } }, base: { ref: 'main' } } };
  const current = { state: 'open', head: { ref: event.pull_request.head.ref, sha, repo: { full_name: 'EnTonyMad/MAD-Community-Core-v3' } } };
  assert.doesNotThrow(() => assertCurrentPullRequest({ expectedSha: sha, checkedOutSha: sha, repository: 'EnTonyMad/MAD-Community-Core-v3', event, current }));
  assert.throws(() => assertCurrentPullRequest({ expectedSha: sha, checkedOutSha: sha, repository: 'EnTonyMad/MAD-Community-Core-v3', event, current: { ...current, head: { ...current.head, sha: 'b'.repeat(40) } } }), /stale or changed/);
});
