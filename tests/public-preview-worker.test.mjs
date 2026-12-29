import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { promisify } from 'node:util';
import { fetchPublicPreview, fetchSteamAvatar } from '../apps/api/src/preview-worker.ts';
import { previewMatchReadRepository } from '../apps/api/src/preview-fixtures.ts';
import { fileURLToPath } from 'node:url';
import {
  assertCandidatePreviewUrl,
  assertExistingWorker,
  assertCurrentPullRequest,
  assertPreviewBindings,
  assertPreviewLabel,
  classifyPreviewStatusSmoke,
  assertCandidatePreviewBindings,
  assertPreviewConfig,
  assertPreviewRobotsHeader,
  previewSmokeFailureMessage,
  parseVersionUploadOutput,
  parseVersionView,
  parseVersionsList,
  waitForUploadedCandidate,
  parseWorkerPresence,
  classifyStableVersion,
  requiresStableSteamBootstrap,
  isApprovedSteamStartHref,
  promoteAfterSmoke,
  selectStableVersion,
  StablePreviewIdentityError,
  RollbackProfilePropagationError,
  assertPreviewRootIdentity,
  stableUrlFromVersionUrl,
  waitForStableVersion,
  assertAppleTouchIconResponse,
  assertPublicCardShellContract,
  previewManifestPath,
  previewAppleIconPath,
  isPublicCardShell,
  assertAnonymousProfileConcealment,
  assertCandidateAnonymousProfileConcealment,
  assertPreviewResponseBuildSha,
  assertAnonymousApiClosed,
  stableSmokeMode,
  stableSmokeFailureClass,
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

test('isolated-auth public-card shell contract accepts only exact isolated build identity', () => {
  const expected = { buildSha: 'a'.repeat(40), buildDate: '2026-12-27T00:00:00Z' };
  const body = `<html data-mad-shell="public-card"><meta name="robots" content="noindex,nofollow,noarchive"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="MAD"><link rel="apple-touch-icon" type="image/png" sizes="180x180" href="/apple-touch-icon.png?v=${expected.buildSha}"><link rel="manifest" href="/manifest.json?v=${expected.buildSha}"><p>MAD Gaming Community</p><a id="mad-steam-signin" href="#" hidden>Sign in</a><script id="mad-runtime-bootstrap" type="application/json">{"publicOrigin":"https://mad-30-preview.mad-3-0-preview.workers.dev","steamStartPath":"/auth/steam/start","steamLogoutPath":"/auth/steam/logout"}</script><footer>Build SHA <code>${expected.buildSha}</code> · <time>${expected.buildDate}</time> UTC</footer></html>`;
  assert.equal(isPublicCardShell(body), true);
  assert.deepEqual(assertPublicCardShellContract(body, 200, expected), expected);
  assert.deepEqual(assertPublicCardShellContract(body, 200, expected, { requireSteamBootstrap: true }), expected);
  assert.equal(previewManifestPath(body, expected), `/manifest.json?v=${expected.buildSha}`);
  assert.equal(previewAppleIconPath(body, expected.buildSha), `/apple-touch-icon.png?v=${expected.buildSha}`);
  assert.throws(() => previewAppleIconPath(body.replace(expected.buildSha, 'b'.repeat(40)), expected.buildSha), /Apple icon link did not declare/);
  assert.throws(() => previewManifestPath(body.replace(`href="/manifest.json?v=${expected.buildSha}"`, `href="/manifest.json?v=${'b'.repeat(40)}"`), expected), /manifest link did not declare/);
  assert.equal(isPublicCardShell(body.replace('MAD Gaming Community', 'Community')), false);
  assert.equal(isPublicCardShell(`${body}<script src="/assets/main-a.js"></script>`), false);
  assert.equal(isPublicCardShell(`${body}<p class="public-preview-banner">Public Preview</p>`), false);
  assert.throws(() => assertPublicCardShellContract(body, 401, expected), /exact HTTP/);
  assert.throws(() => assertPublicCardShellContract(body, 200, { ...expected, buildDate: '2026-12-26T00:00:00Z' }), /exact HTTP/);
  assert.throws(() => assertPublicCardShellContract(body.replace('noindex,nofollow,noarchive', 'noindex, nofollow'), 200, expected), /exact HTTP/);
  assert.throws(() => assertPublicCardShellContract(body.replace('/manifest.json', '/other.json'), 200, expected), /manifest link did not declare/);
  assert.throws(() => assertPublicCardShellContract(body.replace('/auth/steam/start', '//attacker.invalid'), 200, expected, { requireSteamBootstrap: true }), /trusted Steam sign-in bootstrap/);
  assert.throws(() => assertPublicCardShellContract(body.replace('https://mad-30-preview.mad-3-0-preview.workers.dev', 'https://candidate.invalid'), 200, expected, { requireSteamBootstrap: true }), /trusted Steam sign-in bootstrap/);
});

test('public Preview does not return synthetic or private data without a protected reader', async () => {
  const assets = fixtureAssets();
  const response = await fetchPublicPreview(new Request('https://preview.invalid/api/matches?limit=2', {
    headers: { 'x-mad-role': 'Admin', 'x-mad-principal': 'production-owner', authorization: 'Bearer client-supplied-value' },
  }), { ASSETS: assets });
  const body = await response.json();
  assert.equal(response.status, 503);
  assert.deepEqual(body, { error: 'unavailable' });
  assert.match(response.headers.get('cache-control') ?? '', /no-store/);
  assert.equal(response.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive');
  assert.equal(JSON.stringify(body).includes('Synthetic '), false);
  assert.equal(JSON.stringify(body).includes('production-owner'), false);
  assert.equal(JSON.stringify(body).includes('client-supplied-value'), false);
});

test('Preview status reports only aggregate D1 availability and never queries rows', async () => {
  const assets = fixtureAssets();
  const buildSha = 'f'.repeat(40);
  let query = '';
  const ready = await fetchPublicPreview(new Request('https://preview.invalid/api/preview/status'), {
    ASSETS: assets,
    MAD_PREVIEW_BUILD_SHA: buildSha,
    DB: { prepare(sql) { query = sql; return { async first() { return { value: 1 }; } }; } },
  });
  assert.equal(query, 'SELECT 1');
  assert.equal(ready.headers.get('x-mad-preview-build-sha'), buildSha, 'the release marker is server-owned response metadata');
  assert.deepEqual(await ready.json(), { status: 'ready', preview: 'mad-30-preview' });
  const unavailable = await fetchPublicPreview(new Request('https://preview.invalid/api/preview/status'), { ASSETS: assets });
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.headers.get('x-mad-preview-build-sha'), null, 'legacy versions without a marker remain headerless');
  assert.deepEqual(await unavailable.json(), { status: 'unavailable', preview: 'mad-30-preview' });
  const root = await fetchPublicPreview(new Request('https://preview.invalid/'), { ASSETS: assets, MAD_PREVIEW_BUILD_SHA: buildSha });
  assert.equal(root.headers.get('x-mad-preview-build-sha'), buildSha, 'the same server-owned marker covers the shell response');
});

test('public Preview match routes are unavailable without an approved data projection', async () => {
  const response = await fetchPublicPreview(new Request('https://preview.invalid/api/matches?limit=2'), { ASSETS: fixtureAssets() });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: 'unavailable' });
});

test('public Preview denies roster and profile without D1 and rejects non-read requests', async () => {
  const assets = fixtureAssets();
  for (const path of ['/api/roster', '/api/roster/profiles/preview-profile-disabled?period=all', '/api/matches/profiles/preview-profile-disabled?period=all']) {
    const response = await fetchPublicPreview(new Request(`https://preview.invalid${path}`, { headers: { 'x-mad-role': 'Admin' } }), { ASSETS: assets });
    assert.equal(response.status, 503, path);
    assert.match(response.headers.get('cache-control') ?? '', /no-store/);
  }
  const write = await fetchPublicPreview(new Request('https://preview.invalid/api/matches', { method: 'POST', body: '{}' }), { ASSETS: assets });
  assert.equal(write.status, 405);
  assert.equal((await write.json()).error, 'method_not_allowed');
});

test('owner-approved roster returns only public display fields from D1', async () => {
  const personRef = 'person:private-canonical-reference';
  const DB = { prepare(sql) {
    if (sql.startsWith('SELECT state')) return { async first() { return { state: 'open' }; } };
    if (sql.includes('match_read_state')) return { bind() { return { async first() { return { revision: 1 }; } }; } };
    if (sql.includes('match_participations')) return { bind() { return { async all() { return { results: [] }; } }; } };
    assert.match(sql, /community_processing_restrictions/);
    return { async all() { return { results: [{ personRef, nickname: 'Example', role: 'Member' }] }; } };
  } };
  const env = { ASSETS: fixtureAssets(), DB };
  const response = await fetchPublicPreview(new Request('https://preview.invalid/api/roster'), env);
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.items.length, 1);
  assert.deepEqual(Object.keys(payload.items[0]).sort(), ['nickname', 'profileRef', 'role']);
  assert.ok(!JSON.stringify(payload).includes(personRef));
  const profile = await fetchPublicPreview(new Request('https://preview.invalid/api/roster/profiles/' + payload.items[0].profileRef), env);
  assert.equal(profile.status, 200);
  const profileBody = await profile.json();
  assert.equal(profileBody.nickname, 'Example');
  assert.equal(profileBody.projectionContext, payload.projectionContext);
});

test('public Preview serves real D1 matches, card detail, summary, and profile history without leaking internal IDs', async () => {
  const memberRef = 'person:active-member-1';
  const restrictedRef = 'person:restricted-member-2';
  const record1 = {
    matchId: 'match-internal-001',
    revision: 'rev-1',
    statisticalScope: 'eligible',
    playedAt: { status: 'confirmed', value: { instant: '2026-11-15T18:00:00Z', precision: 'date-time' }, evidenceRef: 'ev:secret-1' },
    format: { status: 'unknown' },
    map: { status: 'confirmed', value: 'Mirage', evidenceRef: 'ev:secret-map' },
    outcome: 'unknown',
    completeness: 'incomplete',
    statistics: 'unknown',
    teams: { status: 'unknown' },
    participants: [
      { personId: memberRef, identityStatus: 'confirmed', teamId: null, teamAssignment: 'unknown', membershipAtMatch: 'confirmed', matchNickname: { status: 'confirmed', value: 'OldNick', evidenceRef: 'ev:nick' }, statistics: { kills: 21, deaths: 14, assists: 5 } },
      { personId: restrictedRef, identityStatus: 'confirmed', teamId: null, teamAssignment: 'unknown', membershipAtMatch: 'confirmed', matchNickname: { status: 'confirmed', value: 'HiddenNick', evidenceRef: 'ev:hidden' }, statistics: { kills: 99 } },
    ],
    sourceAssociations: [{ sourceId: 'mad22', sourceRecordId: 'src-1', sourceRecordVersion: null, payloadDigest: 'sha256:' + '0'.repeat(64) }],
  };
  const record2 = {
    matchId: 'match-internal-002',
    revision: 'rev-1',
    statisticalScope: 'eligible',
    playedAt: { status: 'unknown' },
    format: { status: 'unknown' },
    map: { status: 'unknown' },
    outcome: 'win',
    completeness: 'incomplete',
    statistics: 'unknown',
    teams: { status: 'unknown' },
    participants: [],
    sourceAssociations: [],
  };
  const rows = [
    { match_id: record1.matchId, revision: record1.revision, record_json: JSON.stringify(record1) },
    { match_id: record2.matchId, revision: record2.revision, record_json: JSON.stringify(record2) },
  ];
  let gateState = 'open';
  const DB = {
    prepare(sql) {
      const execute = (args = []) => ({
        async first() {
          if (sql.includes('community_recovery_gate')) return { state: gateState };
          if (sql.includes('match_read_state')) return { revision: 42 };
          if (sql.includes('canonicalIncompleteMatches')) return { canonicalMatches: 2036, canonicalIncompleteMatches: 2036, eligibleMatches: 0, unknownScopeMatches: 2036 };
          if (sql.includes('quarantinedMatches')) return { quarantinedMatches: 397 };
          if (sql.includes('WHERE match_id = ?')) return rows.find(r => r.match_id === args[0]) ?? null;
          return null;
        },
        async all() {
          if (sql.includes('community_roster_members')) return { results: [{ personRef: memberRef, role: 'MAD DAD', nickname: 'En_Tony' }] };
          if (sql.includes('SELECT match_id FROM match_canonical_records')) return { results: rows.map(r => ({ match_id: r.match_id })) };
          if (sql.includes('SELECT record_json FROM match_canonical_records')) return { results: rows.map(r => ({ record_json: r.record_json })) };
          if (sql.includes('match_participations')) return { results: [{ record_json: rows[0].record_json }] };
          if (sql.includes('FROM match_canonical_records AS m')) {
            const limit = Number(args.at(-2));
            const offset = Number(args.at(-1));
            return { results: rows.slice(offset, offset + limit) };
          }
          return { results: [] };
        },
      });
      return { ...execute(), bind: (...args) => execute(args) };
    },
  };
  const env = { ASSETS: fixtureAssets(), DB };

  const listRes = await fetchPublicPreview(new Request('https://preview.invalid/api/matches?limit=1'), env);
  assert.equal(listRes.status, 200);
  const list = await listRes.json();
  assert.equal(list.items.length, 1);
  assert.match(list.items[0].cardRef, /^preview-match-[0-9a-f]{64}$/);
  assert.equal(list.items[0].result, 'unknown');
  assert.equal(list.items[0].completeness, 'incomplete');
  assert.equal('participants' in list.items[0], false);
  assert.ok(list.nextCursor?.startsWith('pcur-'));
  const listRaw = JSON.stringify(list);
  for (const secret of [memberRef, restrictedRef, 'match-internal-001', 'ev:secret-1', 'HiddenNick', 'mad22']) {
    assert.equal(listRaw.includes(secret), false, `leaked ${secret}`);
  }

  const page2Res = await fetchPublicPreview(new Request(`https://preview.invalid/api/matches?limit=1&cursor=${encodeURIComponent(list.nextCursor)}`), env);
  assert.equal(page2Res.status, 200);
  const page2 = await page2Res.json();
  assert.equal(page2.projectionContext, list.projectionContext);
  assert.equal(page2.items.length, 1);
  assert.equal(page2.items[0].result, 'win');
  assert.equal(page2.nextCursor, null);

  const cardRes = await fetchPublicPreview(new Request(`https://preview.invalid/api/matches/${list.items[0].cardRef}`), env);
  assert.equal(cardRes.status, 200);
  const card = await cardRes.json();
  assert.equal(card.projectionContext, list.projectionContext);
  assert.equal(card.participants.length, 2);
  assert.equal(card.participants[0].currentMadNickname, 'En_Tony');
  assert.equal(card.participants[1].currentMadNickname, undefined);
  assert.equal(card.participants[1].matchNickname, undefined);
  assert.equal(JSON.stringify(card).includes('HiddenNick'), false);
  assert.equal(JSON.stringify(card).includes('ev:secret'), false);

  const summaryRes = await fetchPublicPreview(new Request('https://preview.invalid/api/matches/summary?period=all'), env);
  assert.equal(summaryRes.status, 200);
  const summary = await summaryRes.json();
  assert.equal(summary.eligibleMatches, 2);
  assert.equal(summary.knownOutcomeMatches, 1);
  assert.equal(summary.unknownOutcomeMatches, 1);
  assert.deepEqual(summary.confirmedOutcomes, { wins: 1, draws: 0, losses: 0 });
  assert.equal(summary.winPercent, 100);
  assert.equal(summary.coverage, 'unknown');
  assert.deepEqual(summary.maximumKills, { status: 'confirmed', kills: 21, holders: ['En_Tony'], coverage: 'unknown' });

  const profileRes = await fetchPublicPreview(new Request(`https://preview.invalid/api/roster/profiles/${card.participants[0].profileRef}?period=all`), env);
  assert.equal(profileRes.status, 200);
  const profile = await profileRes.json();
  assert.equal(profile.history.length, 1);
  assert.equal(profile.statistics.matches, 1);
  assert.equal(profile.statistics.kills, 21);
  assert.equal(profile.statistics.wrapped.unknownOutcomeMatches, 1);

  const coverageRes = await fetchPublicPreview(new Request('https://preview.invalid/api/matches/coverage'), env);
  assert.equal(coverageRes.status, 200);
  assert.deepEqual(await coverageRes.json(), {
    canonicalMatches: 2036,
    canonicalIncompleteMatches: 2036,
    quarantinedMatches: 397,
    eligibleMatches: 0,
    unknownScopeMatches: 2036,
    coverage: 'incomplete',
  });

  gateState = 'closed';
  const blocked = await fetchPublicPreview(new Request('https://preview.invalid/api/matches?limit=1'), env);
  assert.equal(blocked.status, 503);
  const blockedSummary = await fetchPublicPreview(new Request('https://preview.invalid/api/matches/summary?period=all'), env);
  assert.equal(blockedSummary.status, 503);
  const blockedCoverage = await fetchPublicPreview(new Request('https://preview.invalid/api/matches/coverage'), env);
  assert.equal(blockedCoverage.status, 503);
});

test('public Preview supports all/historical/strict scope modes without double counting or collapsing MAD-vs-MAD results', async () => {
  const memberRef = 'person:scope-member-1';
  const rows = [
    {
      match_id: 'm-hist-win', revision: 'r1',
      record_json: JSON.stringify({
        matchId: 'm-hist-win', revision: 'r1', statisticalScope: 'unknown', historicalEligibility: 'eligible-historical',
        playedAt: { status: 'confirmed', value: { instant: '2026-11-10T18:00:00Z', precision: 'date-time' }, evidenceRef: 'e1' },
        format: { status: 'unknown' }, outcome: 'win', completeness: 'incomplete', statistics: 'unknown', teams: { status: 'unknown' },
        participants: [{ personId: memberRef, identityStatus: 'confirmed', teamId: null, teamAssignment: 'unknown', membershipAtMatch: 'unknown', result: 'win', statistics: { kills: 20, deaths: 10, assists: 4 } }],
        sourceAssociations: [],
      }),
    },
    {
      match_id: 'm-hist-draw', revision: 'r1',
      record_json: JSON.stringify({
        matchId: 'm-hist-draw', revision: 'r1', statisticalScope: 'unknown', historicalEligibility: 'eligible-historical',
        playedAt: { status: 'confirmed', value: { instant: '2026-11-11T18:00:00Z', precision: 'date-time' }, evidenceRef: 'e2' },
        format: { status: 'unknown' }, outcome: 'draw', completeness: 'incomplete', statistics: 'unknown', teams: { status: 'unknown' },
        participants: [{ personId: memberRef, identityStatus: 'confirmed', teamId: null, teamAssignment: 'unknown', membershipAtMatch: 'unknown', result: 'draw', statistics: { kills: 10, deaths: 10, assists: 2 } }],
        sourceAssociations: [],
      }),
    },
    {
      match_id: 'm-civil', revision: 'r1',
      record_json: JSON.stringify({
        matchId: 'm-civil', revision: 'r1', statisticalScope: 'unknown', historicalEligibility: 'mixed-sides-conflict', opposingResults: true,
        playedAt: { status: 'confirmed', value: { instant: '2026-11-12T18:00:00Z', precision: 'date-time' }, evidenceRef: 'e3' },
        format: { status: 'unknown' }, outcome: 'unknown', completeness: 'incomplete', statistics: 'unknown', teams: { status: 'unknown' },
        participants: [{ personId: memberRef, identityStatus: 'confirmed', teamId: null, teamAssignment: 'unknown', membershipAtMatch: 'unknown', result: 'loss', statistics: { kills: 8, deaths: 12, assists: 1 } }],
        sourceAssociations: [],
      }),
    },
  ];
  const DB = {
    prepare(sql) {
      const execute = () => ({
        async first() {
          if (sql.includes('community_recovery_gate')) return { state: 'open' };
          if (sql.includes('match_read_state')) return { revision: 7 };
          return null;
        },
        async all() {
          if (sql.includes('community_roster_members')) return { results: [{ personRef: memberRef, role: 'Member', nickname: 'Player1' }] };
          if (sql.includes('SELECT record_json FROM match_canonical_records')) return { results: [...rows, rows[0]] }; // duplicate row verifies dedup
          if (sql.includes('match_participations')) return { results: [...rows, rows[0]].map(r => ({ record_json: r.record_json })) };
          return { results: [] };
        },
      });
      return { ...execute(), bind: () => execute() };
    },
  };
  const env = { ASSETS: fixtureAssets(), DB };

  // Default scope='all': includes all 3 unique matches (deduped), opposing civil-war stays unknown in summary.
  const sumAll = await (await fetchPublicPreview(new Request('https://preview.invalid/api/matches/summary?period=all'), env)).json();
  assert.equal(sumAll.eligibleMatches, 3);
  assert.deepEqual(sumAll.confirmedOutcomes, { wins: 1, draws: 1, losses: 0 });
  assert.equal(sumAll.unknownOutcomeMatches, 1);
  assert.equal(sumAll.winPercent, 50); // W / (W + D + L) = 1 / 2 * 100

  // scope='historical': only 2 eligible-historical matches.
  const sumHist = await (await fetchPublicPreview(new Request('https://preview.invalid/api/matches/summary?period=all&scope=historical'), env)).json();
  assert.equal(sumHist.eligibleMatches, 2);
  assert.deepEqual(sumHist.confirmedOutcomes, { wins: 1, draws: 1, losses: 0 });
  assert.equal(sumHist.unknownOutcomeMatches, 0);

  // scope='strict': 0 strict CS2 5x5 matches.
  const sumStrict = await (await fetchPublicPreview(new Request('https://preview.invalid/api/matches/summary?period=all&scope=strict'), env)).json();
  assert.equal(sumStrict.eligibleMatches, 0);
  assert.equal(sumStrict.winPercent, null);

  // Invalid scope fails closed with 400.
  const badScope = await fetchPublicPreview(new Request('https://preview.invalid/api/matches/summary?period=all&scope=bogus'), env);
  assert.equal(badScope.status, 400);

  // Profile default scope='all': preserves individual 'loss' in m-civil and sums real K/D/A across all 3 unique matches!
  const roster = await (await fetchPublicPreview(new Request('https://preview.invalid/api/roster'), env)).json();
  const ref = roster.items[0].profileRef;
  const profAll = await (await fetchPublicPreview(new Request(`https://preview.invalid/api/roster/profiles/${ref}?period=all`), env)).json();
  assert.equal(profAll.statistics.matches, 3);
  assert.equal(profAll.statistics.wins, 1);
  assert.equal(profAll.statistics.draws, 1);
  assert.equal(profAll.statistics.losses, 1);
  assert.equal(profAll.statistics.kills, 38);
  assert.equal(profAll.statistics.deaths, 32);
  assert.equal(profAll.statistics.assists, 7);
  // WIN% = W / (W + D + L) = 1 / 3 * 100
  assert.ok(Math.abs(profAll.statistics.wrapped.winPercent - (100 / 3)) < 1e-9);

  const profHist = await (await fetchPublicPreview(new Request(`https://preview.invalid/api/roster/profiles/${ref}?period=all&scope=historical`), env)).json();
  assert.equal(profHist.statistics.matches, 2);
  assert.equal(profHist.statistics.kills, 30);

  const profStrict = await (await fetchPublicPreview(new Request(`https://preview.invalid/api/roster/profiles/${ref}?period=all&scope=strict`), env)).json();
  assert.equal(profStrict.statistics.matches, 0);
});


test('Steam avatar reads public XML and allows only the Steam image origin', async () => {
  const steamId = '76561197968575517';
  const hash = 'a'.repeat(40);
  const profile = url => new Response('<profile><steamID64>' + steamId + '</steamID64><avatarFull><![CDATA[' + url + ']]></avatarFull></profile>');
  const calls = [];
  const image = 'https://avatars.steamstatic.com/' + hash + '_full.jpg';
  const result = await fetchSteamAvatar(steamId, async url => {
    calls.push(url);
    return calls.length === 1 ? profile(image) : new Response(new Uint8Array([255,216,255,217]), { headers: { 'content-type': 'image/jpeg' } });
  });
  assert.equal(result?.status, 200);
  assert.equal(result?.headers.get('content-type'), 'image/jpeg');
  assert.equal(calls[1], image);
  assert.equal(await fetchSteamAvatar(steamId, async () => profile('https://example.com/' + hash + '_full.jpg')), null);
  assert.equal(await fetchSteamAvatar('invalid', async () => { throw new Error('must not fetch'); }), null);
});

test('Preview roster avatar without a confirmed Steam link remains a fallback', async () => {
  const env = { ASSETS: fixtureAssets(), DB: { prepare(sql) {
    if (sql.startsWith('SELECT state')) return { async first() { return { state: 'open' }; } };
    if (sql.includes('match_read_state')) return { bind() { return { async first() { return { revision: 1 }; } }; } };
    return { async all() { return { results: [{ personRef: 'person:example', nickname: 'Example', role: 'Member' }] }; } };
  } } };
  const roster = await fetchPublicPreview(new Request('https://preview.invalid/api/roster'), env);
  const {items} = await roster.json();
  const avatar = await fetchPublicPreview(new Request('https://preview.invalid/api/roster/avatars/' + items[0].profileRef), env);
  assert.equal(avatar.status, 404);
  assert.equal(avatar.headers.get('cache-control').includes('no-store'), true);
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
  assert.equal(status.status, 503);
  assert.deepEqual(await status.json(), { status: 'unavailable', preview: 'mad-30-preview' });
  assert.match(status.headers.get('cache-control') ?? '', /no-store/);
});

test('built MAD iOS touch icon is exact and all HTML entry points use the release SHA', async () => {
  const expectedBuildSha = process.env.MAD_PREVIEW_BUILD_SHA ?? execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  assert.match(expectedBuildSha, /^[0-9a-f]{40}$/);
  const webRoot = fileURLToPath(new URL('../apps/web/', import.meta.url));
  const originalIcon = readFileSync(join(webRoot, 'public/icons/apple-touch-icon.png'));
  const rootIcon = readFileSync(join(webRoot, 'public/apple-touch-icon.png'));
  const builtIcon = readFileSync(join(webRoot, 'dist/apple-touch-icon.png'));
  assert.deepEqual(rootIcon, originalIcon, 'the canonical root path is an exact copy of the approved icon');
  assert.deepEqual(builtIcon, originalIcon, 'Vite copies the exact icon into the deployable asset');
  assert.deepEqual([...builtIcon.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(builtIcon.readUInt32BE(16), 180);
  assert.equal(builtIcon.readUInt32BE(20), 180);

  const assetNames = new Map([
    ['/public-preview.html', 'public-preview.html'],
    ['/public-card.html', 'public-card.html'],
    ['/index.html', 'index.html'],
    ['/apple-touch-icon.png', 'apple-touch-icon.png'],
    ['/manifest.json', 'manifest.json'],
  ]);
  const assets = { async fetch(request) {
    const pathname = new URL(request.url).pathname;
    const name = assetNames.get(pathname);
    if (!name) return new Response('not found', { status: 404, headers: { 'content-type': 'text/plain' } });
    const bytes = readFileSync(join(webRoot, 'dist', name));
    const contentType = name.endsWith('.png') ? 'image/png' : name.endsWith('.json') ? 'application/manifest+json' : 'text/html; charset=utf-8';
    return new Response(request.method === 'HEAD' ? null : bytes, { status: 200, headers: { 'content-type': contentType } });
  } };

  for (const path of ['/', '/public-card.html', '/index.html']) {
    const html = await fetchPublicPreview(new Request(`https://preview.invalid${path}`), { ASSETS: assets });
    assert.equal(html.status, 200);
    assert.match(html.headers.get('content-type') ?? '', /^text\/html/i);
    const body = await html.text();
    assert.ok(body.includes(`rel="apple-touch-icon" type="image/png" sizes="180x180" href="/apple-touch-icon.png?v=${expectedBuildSha}"`),
      'the icon URL is fingerprinted with the exact Preview build SHA');
    assert.match(body, /name="apple-mobile-web-app-title" content="MAD"/);
    assert.match(body, /name="apple-mobile-web-app-capable" content="yes"/);
    assert.ok(body.includes(`rel="manifest" href="/manifest.json?v=${expectedBuildSha}"`),
      'the manifest URL is fingerprinted with the exact Preview build SHA');
  }

  const icon = await fetchPublicPreview(new Request('https://preview.invalid/apple-touch-icon.png?v=mad-pwa-2'), { ASSETS: assets });
  assert.equal(icon.status, 200);
  assert.equal(icon.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await icon.arrayBuffer()), originalIcon, 'the HTTP asset is the exact PNG, not an HTML fallback');
  const manifestResponse = await fetchPublicPreview(new Request('https://preview.invalid/manifest.json'), { ASSETS: assets });
  assert.equal(manifestResponse.status, 200);
  const manifest = await manifestResponse.json();
  assert.equal(manifest.name, 'MAD');
  assert.equal(manifest.short_name, 'MAD');
  assert.equal(manifest.display, 'standalone');
  assert.deepEqual(manifest.icons.map(icon => icon.sizes).sort(), ['192x192', '512x512']);
});

test('candidate smoke failure stops before changing the stable deployment', async () => {
  const calls = [];
  await assert.rejects(promoteAfterSmoke({
    candidate: { versionId: 'candidate', buildSha: 'new-build' },
    previous: { versionId: 'stable', buildSha: 'old-build' },
    smokeCandidate: async identity => { calls.push(`candidate-smoke:${identity.buildSha}`); throw new Error('synthetic smoke failure'); },
    verifyFreshHead: async () => calls.push('verify-head'),
    promote: async () => calls.push('promote'),
    smokeStable: async identity => calls.push(`stable-smoke:${identity.buildSha}`),
    rollback: async () => calls.push('rollback'),
  }), /synthetic smoke failure/);
  assert.deepEqual(calls, ['candidate-smoke:new-build']);
});

test('post-promotion failure rolls back and smokes the recorded prior build SHA', async () => {
  const calls = [];
  const candidate = { versionId: 'candidate', buildSha: 'new-build-sha' };
  const previous = { versionId: 'stable', buildSha: 'old-build-sha' };
  await assert.rejects(promoteAfterSmoke({
    candidate, previous,
    smokeCandidate: async identity => calls.push(`candidate-smoke:${identity.buildSha}`),
    verifyFreshHead: async () => calls.push('verify-head'),
    promote: async version => calls.push(`promote:${version}`),
    smokeStable: async identity => { calls.push(`stable-smoke:${identity.buildSha}`); if (identity === candidate) throw new Error('Preview X-Robots-Tag must include noindex, nofollow, and noarchive; diagnostic-secret-must-not-escape'); },
    rollback: async version => calls.push(`rollback:${version}`),
  }), error => {
    assert.match(error.message, /post-promotion stable verification \(stable crawler response header\).*previous version was restored/);
    assert.doesNotMatch(error.message, /diagnostic-secret-must-not-escape/);
    return true;
  });
  assert.deepEqual(calls, ['candidate-smoke:new-build-sha', 'verify-head', 'promote:candidate', 'stable-smoke:new-build-sha', 'rollback:stable', 'stable-smoke:old-build-sha']);
});

test('stable smoke preserves candidate auth checks and classifies predecessor auth for baseline and rollback', () => {
  const candidate = { versionId: 'candidate', buildSha: 'b'.repeat(40), buildDate: '2026-12-29T05:00:00Z' };
  const previous = { versionId: 'previous', buildSha: 'a'.repeat(40), buildDate: '2026-12-28T05:00:00Z', bindingClass: 'isolated-auth' };
  assert.deepEqual(stableSmokeMode(candidate, candidate, previous), { stage: 'promoted stable', requireSteamSignIn: true, requireBuildShaHeader: true });
  assert.deepEqual(stableSmokeMode(previous, candidate, previous), {
    stage: 'rollback stable', requireSteamSignIn: true, requireBuildShaHeader: false, allowLegacyPredecessorBootstrap: true, allowLegacyManifest: true, allowLegacyInstallAssets: true,
  });
  const shaStampedPredecessor = { ...previous, bindingClass: 'isolated-auth-sha-stamped' };
  assert.deepEqual(stableSmokeMode(shaStampedPredecessor, candidate, shaStampedPredecessor), {
    stage: 'rollback stable', requireSteamSignIn: true, requireBuildShaHeader: false, allowLegacyPredecessorBootstrap: true, allowLegacyManifest: true, allowLegacyInstallAssets: true,
  });
  assert.deepEqual(stableSmokeMode({ ...previous, bindingClass: 'isolated-d1' }, candidate, { ...previous, bindingClass: 'isolated-d1' }), {
    stage: 'rollback stable', requireSteamSignIn: false, requireBuildShaHeader: false, allowLegacyPredecessorBootstrap: false, allowLegacyManifest: true, allowLegacyInstallAssets: true,
  });
  assert.equal(requiresStableSteamBootstrap('isolated-auth'), true);
  assert.equal(requiresStableSteamBootstrap('isolated-auth-sha-stamped'), true);
  assert.equal(requiresStableSteamBootstrap('isolated-d1'), false);
  assert.equal(requiresStableSteamBootstrap('assets'), false);
  assert.equal(isApprovedSteamStartHref('/auth/steam/start'), true);
  const publicOrigin = 'https://mad-30-preview.mad-3-0-preview.workers.dev';
  assert.equal(isApprovedSteamStartHref(`${publicOrigin}/auth/steam/start`), true);
  assert.equal(isApprovedSteamStartHref(`${publicOrigin}/auth/steam/start?next=/`), false);
  assert.equal(isApprovedSteamStartHref(`${publicOrigin}/auth/steam/start#fragment`), false);
  assert.equal(isApprovedSteamStartHref('https://other.example/auth/steam/start'), false);
  assert.equal(isApprovedSteamStartHref(`${publicOrigin}/auth/steam/start/extra`), false);
  const expected = { buildSha: 'c'.repeat(40), buildDate: '2026-12-28T05:00:00Z' };
  const legacyBootstrapBody = `<html data-mad-shell="public-card"><meta name="robots" content="noindex,nofollow,noarchive"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="MAD"><link rel="apple-touch-icon" href="/apple-touch-icon.png?v=mad-pwa-2"><link rel="manifest" href="/manifest.json"><p>MAD Gaming Community</p><a id="mad-steam-signin" href="#" hidden>Sign in</a><script id="mad-runtime-bootstrap" type="application/json">{"steamStartPath":"/auth/steam/start","steamLogoutPath":"/auth/steam/logout"}</script><footer>Build SHA <code>${expected.buildSha}</code> · <time>${expected.buildDate}</time> UTC</footer></html>`;
  assert.deepEqual(assertPublicCardShellContract(legacyBootstrapBody, 200, expected, {
    requireSteamBootstrap: true, allowLegacyPredecessorBootstrap: true, allowLegacyManifest: true, allowLegacyInstallAssets: true, stage: 'previous stable',
  }), expected, 'the exact two-key bootstrap and legacy manifest are allowed for the verified predecessor baseline');
  assert.equal(previewManifestPath(legacyBootstrapBody, expected, { allowLegacyManifest: true, stage: 'previous stable' }), '/manifest.json');
  assert.equal(previewManifestPath(legacyBootstrapBody, expected, { allowLegacyManifest: true, stage: 'rollback stable' }), '/manifest.json');
  assert.equal(previewAppleIconPath(legacyBootstrapBody, expected.buildSha, { allowLegacyPaths: ['/apple-touch-icon.png?v=mad-pwa-2'], stage: 'previous stable' }), '/apple-touch-icon.png?v=mad-pwa-2');
  assert.throws(() => previewAppleIconPath(legacyBootstrapBody, expected.buildSha, { allowLegacyPaths: ['/apple-touch-icon.png?v=mad-pwa-2'], stage: 'promoted stable' }), /promoted stable: Apple icon link did not declare/);
  assert.throws(() => previewManifestPath(legacyBootstrapBody, expected, { stage: 'promoted stable' }), /promoted stable: manifest link did not declare/);
  const promotedLegacyBootstrapBody = legacyBootstrapBody
    .replace('href="/manifest.json"', `href="/manifest.json?v=${expected.buildSha}"`)
    .replace('href="/apple-touch-icon.png?v=mad-pwa-2"', `href="/apple-touch-icon.png?v=${expected.buildSha}"`);
  assert.throws(() => assertPublicCardShellContract(promotedLegacyBootstrapBody, 200, expected, {
    requireSteamBootstrap: true, allowLegacyPredecessorBootstrap: false, stage: 'promoted stable',
  }), /promoted stable: Stable public-card shell did not contain/, 'the candidate must supply publicOrigin');
  assert.throws(() => assertPublicCardShellContract(promotedLegacyBootstrapBody, 200, expected, {
    requireSteamBootstrap: true, allowLegacyPredecessorBootstrap: true, stage: 'promoted stable',
  }), /promoted stable: Stable public-card shell did not contain/, 'a predecessor exception cannot be enabled on the promoted candidate');
  assert.throws(() => stableSmokeMode({ ...previous, versionId: 'other' }, candidate, previous), /neither the exact candidate nor recorded rollback version/);
  assert.equal(stableSmokeFailureClass(new Error('Stable public-card shell did not contain the exact trusted Steam sign-in bootstrap.')), 'trusted Steam bootstrap');
  assert.equal(stableSmokeFailureClass(new Error('Headless Chromium did not render the expected isolated public-card shell and sign-in state.')), 'rendered Steam sign-in bootstrap');
  assert.equal(stableSmokeFailureClass(new Error('Promoted stable Preview did not serve the isolated public-card shell.')), 'stable public-card access gate');
  assert.equal(stableSmokeFailureClass(new Error('Isolated-auth public-card API route was not closed anonymously for /api/admin/overview.')), 'anonymous protected API access gate');
  assert.equal(stableSmokeFailureClass(new Error('Preview web manifest identity or install icon sizes are invalid.')), 'Preview web manifest');
  assert.equal(stableSmokeFailureClass(new Error('Preview Apple touch icon does not match the approved original PNG.')), 'Preview install icon');
  assert.equal(stableSmokeFailureClass(new Error('unrecognized detail with secret token')), 'unclassified smoke assertion');
});

test('stable smoke classifies a verified predecessor before applying candidate shell requirements', () => {
  const candidate = { buildSha: 'b'.repeat(40), buildDate: '2026-12-29T05:00:00Z' };
  const previous = { buildSha: 'a'.repeat(40), buildDate: '2026-12-28T05:00:00Z' };
  const root = identity => ({ status: 200, headers: new Headers(), body: `Build SHA <code>${identity.buildSha}</code> · <time>${identity.buildDate}</time> UTC` });
  assert.throws(() => assertPreviewRootIdentity(root(previous), candidate, 'promoted stable'), error => {
    assert.ok(error instanceof StablePreviewIdentityError);
    assert.deepEqual(error.actualIdentity, previous);
    assert.equal(error.reason, 'build identity mismatch');
    return true;
  });
  assert.deepEqual(assertPreviewRootIdentity(root(candidate), candidate, 'promoted stable'), candidate,
    'an exact candidate root proceeds to its separate public-card and Steam-bootstrap checks');
  assert.throws(() => assertPreviewRootIdentity(root({ buildSha: 'c'.repeat(40), buildDate: candidate.buildDate }), candidate, 'promoted stable'), StablePreviewIdentityError);
});

test('anonymous profile smoke accepts only the exact concealed not_found response', () => {
  const headers = new Headers({ 'cache-control': 'private, no-store, no-cache, max-age=0, must-revalidate' });
  assert.equal(assertAnonymousProfileConcealment(404, headers, JSON.stringify({ error: 'not_found' })), true);
  assert.throws(() => assertAnonymousProfileConcealment(200, headers, JSON.stringify({ error: 'not_found' })), /HTTP 200\); expected exact 404 not_found with no-store/);
  assert.throws(() => assertAnonymousProfileConcealment(404, headers, JSON.stringify({ error: 'unavailable' })), /HTTP 404\); expected exact 404 not_found with no-store/);
  assert.throws(() => assertAnonymousProfileConcealment(404, new Headers(), JSON.stringify({ error: 'not_found' })), /HTTP 404\); expected exact 404 not_found with no-store/);
  assert.throws(() => assertAnonymousApiClosed(404, headers, 'matches-profile', 'Candidate anonymous profile'), /HTTP 404.*no-store=present/,
    'the exact 404 exception is limited to the opaque profile concealment probe');
  for (const status of [401, 403, 503]) {
    assert.equal(assertCandidateAnonymousProfileConcealment(status, headers, JSON.stringify({ error: 'unavailable' })), true,
      'candidate explicit denial responses remain valid with no-store');
  }
  assert.equal(assertCandidateAnonymousProfileConcealment(404, headers, JSON.stringify({ error: 'not_found' })), true,
    'candidate may also use the exact concealed not_found response');
  assert.throws(() => assertCandidateAnonymousProfileConcealment(200, headers, JSON.stringify({ error: 'not_found' })), /HTTP 200/);
  assert.throws(() => assertCandidateAnonymousProfileConcealment(404, headers, JSON.stringify({ error: 'unavailable' })), /expected exact 404 not_found/);
  assert.throws(() => assertCandidateAnonymousProfileConcealment(401, new Headers(), JSON.stringify({ error: 'unavailable' })), /HTTP 401.*no-store=missing/);
  assert.equal(stableSmokeFailureClass(new Error('Anonymous matches-profile concealment probe failed for /api/matches/profiles/preview-profile-disabled?period=all (HTTP 403); expected exact 404 not_found with no-store.')), 'anonymous profile concealment');
  assert.equal(stableSmokeFailureClass(new Error('Candidate anonymous matches-profile probe failed for /api/matches/profiles/preview-profile-disabled?period=all (HTTP 404); expected 401, 403, or 503 with no-store.')), 'candidate profile access gate');
});

test('version-specific Preview origin does not receive stable Steam shell bootstrap', async () => {
  const assets = fixtureAssets();
  const response = await fetchPublicPreview(new Request('https://0123456789abcdef-mad-30-preview.mad-3-0-preview.workers.dev/'), {
    ASSETS: assets,
    DB: {},
    MAD_ISOLATED_WEB_ENABLED: 'true',
    MAD_PUBLIC_ORIGIN: 'https://mad-30-preview.mad-3-0-preview.workers.dev',
    MAD_STEAM_START_PATH: '/auth/steam/start',
    MAD_STEAM_CALLBACK_PATH: '/auth/steam/callback',
    MAD_STEAM_SUCCESS_PATH: '/',
    MAD_SESSION_COOKIE_NAME: '__Host-mad_session',
  });
  assert.equal(response.status, 200);
  assert.deepEqual(assets.paths, ['/public-preview.html']);
  assert.doesNotMatch(await response.text(), /mad-runtime-bootstrap|mad-steam-signin/);
});

test('public-card activates Steam only on the exact configured origin', () => {
  const html = readFileSync(new URL('../apps/web/public-card.html', import.meta.url), 'utf8');
  const script = /<script>\s*([\s\S]*?)\s*<\/script>/i.exec(html)?.[1];
  assert.ok(script, 'the standalone card keeps its small inline bootstrap gate');
  const config = {
    publicOrigin: 'https://mad-30-preview.mad-3-0-preview.workers.dev',
    steamStartPath: '/auth/steam/start', steamLogoutPath: '/auth/steam/logout',
  };
  const render = origin => {
    const bootstrap = { textContent: JSON.stringify(config) };
    const link = { href: '#', hidden: true };
    runInNewContext(script, {
      document: { getElementById: id => id === 'mad-runtime-bootstrap' ? bootstrap : id === 'mad-steam-signin' ? link : null },
      location: { origin }, URL,
    });
    return link;
  };
  assert.deepEqual(render(config.publicOrigin), {
    href: `${config.publicOrigin}/auth/steam/start`, hidden: false,
  });
  assert.deepEqual(render('https://0123456789abcdef-mad-30-preview.mad-3-0-preview.workers.dev'), {
    href: '#', hidden: true,
  });
});

test('stable version wait requires three consecutive exact SHA/date responses and resets on the verified predecessor', async () => {
  let time = 0;
  const prior = { buildSha: 'a'.repeat(40), buildDate: '2026-12-18T10:00:00Z' };
  const candidate = { buildSha: 'b'.repeat(40), buildDate: '2026-12-19T10:00:00Z' };
  const readings = [prior, candidate, prior, candidate, candidate, candidate];
  const timeouts = [];
  const result = await waitForStableVersion({
    expected: candidate,
    previous: prior,
    timeoutMs: 10_000,
    now: () => time,
    probe: async timeoutMs => { timeouts.push(timeoutMs); return readings.shift(); },
    sleep: async milliseconds => { time += milliseconds; },
  });
  assert.deepEqual(result, candidate);
  assert.equal(time, 7_500);
  assert.deepEqual(timeouts, [5_000, 5_000, 5_000, 5_000, 4_000, 2_500]);
});

test('stable version wait fails closed on unknown SHA or a candidate SHA with an unexpected date', async () => {
  const expected = { buildSha: 'a'.repeat(40), buildDate: '2026-12-19T10:00:00Z' };
  const previous = { buildSha: 'b'.repeat(40), buildDate: '2026-12-18T10:00:00Z' };
  let sleeps = 0;
  let reads = 0;
  await waitForStableVersion({ expected, previous, probe: async () => { reads++; return expected; }, sleep: async () => { sleeps++; }, intervalMs: 10 });
  assert.equal(reads, 3);
  assert.equal(sleeps, 2);
  await assert.rejects(waitForStableVersion({
    expected,
    previous,
    probe: async () => ({ buildSha: 'c'.repeat(40), buildDate: expected.buildDate }),
    sleep: async () => { sleeps++; },
  }), /neither the expected build nor its verified predecessor/);
  await assert.rejects(waitForStableVersion({
    expected,
    previous,
    probe: async () => ({ buildSha: expected.buildSha, buildDate: previous.buildDate }),
    sleep: async () => { sleeps++; },
  }), /neither the expected build nor its verified predecessor/);
});

test('stable version wait has a hard timeout while the verified previous SHA remains active', async () => {
  let time = 0;
  const previous = { buildSha: 'b'.repeat(40), buildDate: '2026-12-18T10:00:00Z' };
  const timeoutValues = [];
  await assert.rejects(waitForStableVersion({
    expected: { buildSha: 'a'.repeat(40), buildDate: '2026-12-19T10:00:00Z' },
    previous,
    timeoutMs: 2_500,
    now: () => time,
    probe: async timeoutMs => { timeoutValues.push(timeoutMs); return previous; },
    sleep: async milliseconds => { time += milliseconds; },
  }), /bounded wait expired/);
  assert.equal(time, 2_500);
  assert.deepEqual(timeoutValues, [2_500, 1_000]);

  let lateTime = 0;
  await assert.rejects(waitForStableVersion({
    expected: { buildSha: 'c'.repeat(40), buildDate: '2026-12-19T11:00:00Z' },
    previous,
    timeoutMs: 2_500,
    now: () => lateTime,
    probe: async () => { lateTime = 2_501; return { buildSha: 'c'.repeat(40), buildDate: '2026-12-19T11:00:00Z' }; },
    sleep: async milliseconds => { lateTime += milliseconds; },
  }), /bounded wait expired/);
});

test('rollback version wait tolerates only the confirmed candidate until the prior SHA returns', async () => {
  let time = 0;
  const prior = { buildSha: 'a'.repeat(40), buildDate: '2026-12-18T10:00:00Z' };
  const candidate = { buildSha: 'b'.repeat(40), buildDate: '2026-12-19T10:00:00Z' };
  const readings = [candidate, candidate, prior, prior, prior];
  await waitForStableVersion({
    expected: prior,
    previous: candidate,
    timeoutMs: 10_000,
    now: () => time,
    probe: async () => readings.shift(),
    sleep: async milliseconds => { time += milliseconds; },
  });
  assert.equal(time, 6_000);
});

test('promotion retries only a predecessor race within one shared deadline, then verifies ordinary smoke', async () => {
  let time = 0;
  const previous = { versionId: 'stable-v1', buildSha: 'a'.repeat(40), buildDate: '2026-12-18T10:00:00Z' };
  const candidate = { versionId: 'candidate-v2', buildSha: 'b'.repeat(40), buildDate: '2026-12-19T10:00:00Z' };
  const readings = [candidate, candidate, previous, candidate, candidate, candidate, candidate, previous, candidate, candidate, candidate];
  const events = [];
  const waitForStable = async input => waitForStableVersion({
    ...input, timeoutMs: 40_000, now: () => time, intervalMs: 1_000,
    probe: async () => readings.shift(), sleep: async ms => { time += ms; },
  });
  let stableSmokes = 0;
  await promoteAfterSmoke({
    candidate, previous,
    smokeCandidate: async () => events.push('candidate-smoke'),
    verifyFreshHead: async () => events.push('fresh-head'),
    promote: async () => events.push('promote'),
    waitForStable,
    now: () => time,
    stableWaitMs: 20_000,
    smokeStable: async identity => {
      stableSmokes += 1;
      events.push(`stable-smoke-${identity.buildSha}`);
      if (stableSmokes === 1) throw new StablePreviewIdentityError({ stage: 'promoted stable', expected: candidate, actual: previous, status: 200 });
      assert.deepEqual(identity, candidate);
    },
    rollback: async () => events.push('rollback'),
  });
  assert.deepEqual(events, ['candidate-smoke', 'fresh-head', 'promote', `stable-smoke-${candidate.buildSha}`, `stable-smoke-${candidate.buildSha}`]);
  assert.equal(time, 9_000);
  assert.equal(readings.length, 0);
});

test('candidate propagation gets one fresh bounded window only after timeout on exact candidate identity', async () => {
  const previous = { versionId: 'old', buildSha: 'a'.repeat(40), buildDate: '2026-12-18T10:00:00Z' };
  const candidate = { versionId: 'new', buildSha: 'b'.repeat(40), buildDate: '2026-12-19T10:00:00Z' };
  let time = 0;
  const deadlines = [];
  let waits = 0;
  const events = [];
  await promoteAfterSmoke({
    candidate, previous, smokeCandidate: async () => {}, verifyFreshHead: async () => {}, promote: async () => {},
    now: () => time, stableWaitMs: 100,
    waitForStable: async ({ deadlineAt }) => {
      deadlines.push(deadlineAt);
      waits++;
      if (waits === 1) {
        time = deadlineAt;
        throw new StablePreviewIdentityError({ stage: 'stable propagation', expected: candidate, actual: candidate, reason: 'bounded wait expired before consecutive confirmation' });
      }
    },
    smokeStable: async () => events.push('smoke'), rollback: async () => events.push('rollback'),
  });
  assert.equal(waits, 2);
  assert.deepEqual(deadlines, [100, 200]);
  assert.deepEqual(events, ['smoke']);
});

test('predecessor discovered after full smoke gets a fresh bounded reconvergence window', async () => {
  const previous = { versionId: 'old', buildSha: 'a'.repeat(40), buildDate: '2026-12-28T05:00:00Z' };
  const candidate = { versionId: 'new', buildSha: 'b'.repeat(40), buildDate: '2026-12-29T05:00:00Z' };
  let time = 0;
  let waits = 0;
  let smokes = 0;
  const deadlines = [];
  await promoteAfterSmoke({
    candidate, previous, smokeCandidate: async () => {}, verifyFreshHead: async () => {}, promote: async () => {},
    now: () => time, stableWaitMs: 10,
    waitForStable: async ({ deadlineAt }) => {
      deadlines.push(deadlineAt);
      waits++;
      if (waits === 1) {
        time = deadlineAt;
        throw new StablePreviewIdentityError({ stage: 'stable propagation', expected: candidate, actual: candidate, reason: 'bounded wait expired before consecutive confirmation' });
      }
    },
    smokeStable: async () => {
      smokes++;
      if (smokes === 1) {
        time = 25;
        throw new StablePreviewIdentityError({ stage: 'promoted stable', expected: candidate, actual: previous, status: 200 });
      }
    },
    rollback: async () => {},
  });
  assert.deepEqual(deadlines, [10, 20, 35]);
  assert.equal(smokes, 2);
});

test('missing route SHA in promoted stable smoke reconverges once, then requires exact candidate proof', async () => {
  const previous = { versionId: 'old', buildSha: 'a'.repeat(40), buildDate: '2026-12-28T05:00:00Z', responseBuildSha: null };
  const candidate = { versionId: 'new', buildSha: 'b'.repeat(40), buildDate: '2026-12-29T05:00:00Z', responseBuildSha: 'b'.repeat(40) };
  let smokes = 0;
  let waits = 0;
  await promoteAfterSmoke({
    candidate, previous, smokeCandidate: async () => {}, verifyFreshHead: async () => {}, promote: async () => {},
    waitForStable: async ({ expected, previous: predecessor }) => {
      waits++;
      assert.deepEqual(expected, candidate);
      assert.deepEqual(predecessor, previous);
    },
    smokeStable: async identity => {
      smokes++;
      if (smokes === 1) {
        assertPreviewResponseBuildSha(new Headers(), identity, 'roster', {
          required: true, predecessorIdentity: previous, stage: 'promoted stable', status: 200,
        });
      }
      assertPreviewResponseBuildSha(new Headers({ 'x-mad-preview-build-sha': candidate.buildSha }), identity, 'roster', {
        required: true, predecessorIdentity: previous, stage: 'promoted stable', status: 200,
      });
    },
    rollback: async () => assert.fail('known missing marker should be bounded and retried before rollback'),
  });
  assert.equal(smokes, 2);
  assert.equal(waits, 2, 'one initial stability wait and one smoke reconvergence are bounded separately');
});

test('shared propagation timeout rolls back and verifies the recorded prior identity', async () => {
  let time = 0;
  const previous = { versionId: 'stable-v1', buildSha: 'a'.repeat(40), buildDate: '2026-12-18T10:00:00Z' };
  const candidate = { versionId: 'candidate-v2', buildSha: 'b'.repeat(40), buildDate: '2026-12-19T10:00:00Z' };
  const events = [];
  await assert.rejects(promoteAfterSmoke({
    candidate, previous,
    smokeCandidate: async () => events.push('candidate-smoke'),
    verifyFreshHead: async () => events.push('fresh-head'),
    promote: async () => events.push('promote'),
    waitForStable: async input => waitForStableVersion({
      ...input, timeoutMs: 2_500, intervalMs: 1_500, now: () => time,
      probe: async () => previous,
      sleep: async ms => { time += ms; },
    }),
    now: () => time,
    stableWaitMs: 2_500,
    smokeStable: async identity => events.push(`stable-smoke-${identity.buildSha}`),
    rollback: async () => events.push('rollback'),
  }), error => {
    assert.match(error.message, /bounded wait expired/);
    assert.match(error.message, /recorded previous version was restored and its smoke passed/);
    return true;
  });
  assert.deepEqual(events, ['candidate-smoke', 'fresh-head', 'promote', 'rollback', `stable-smoke-${previous.buildSha}`]);
});

test('rollback smoke retries once only for the exact rejected candidate after bounded predecessor reconvergence', async () => {
  const previous = { versionId: 'stable-v1', buildSha: 'a'.repeat(40), buildDate: '2026-12-18T10:00:00Z' };
  const candidate = { versionId: 'candidate-v2', buildSha: 'b'.repeat(40), buildDate: '2026-12-19T10:00:00Z' };
  const events = [];
  let stableReads = 0;
  await assert.rejects(promoteAfterSmoke({
    candidate, previous,
    smokeCandidate: async () => {}, verifyFreshHead: async () => {}, promote: async () => {},
    waitForStable: async ({ expected, previous: prior }) => {
      events.push(`wait:${expected.buildSha}:${prior.buildSha}`);
      if (expected === candidate) throw new Error('candidate propagation timeout');
    },
    smokeStable: async identity => {
      stableReads++;
      if (identity === previous && stableReads === 1) {
        assertPreviewResponseBuildSha(new Headers({ 'x-mad-preview-build-sha': candidate.buildSha }), previous, 'roster', {
          required: false, predecessorIdentity: candidate, stage: 'rollback stable', status: 403,
        });
      }
    },
    rollback: async () => events.push('rollback'),
  }), /recorded previous version was restored and its smoke passed/);
  assert.deepEqual(events, ['wait:' + candidate.buildSha + ':' + previous.buildSha, 'rollback', 'wait:' + previous.buildSha + ':' + candidate.buildSha]);
  assert.equal(stableReads, 2);
});

test('rollback retries a transient public-profile 404 only after exact prior-root reconvergence and full smoke', async () => {
  const previous = { versionId: 'stable-v1', buildSha: 'a'.repeat(40), buildDate: '2026-12-28T05:00:00Z' };
  const candidate = { versionId: 'candidate-v2', buildSha: 'b'.repeat(40), buildDate: '2026-12-29T05:00:00Z' };
  const events = [];
  let priorSmokes = 0;
  await assert.rejects(promoteAfterSmoke({
    candidate, previous, smokeCandidate: async () => {}, verifyFreshHead: async () => {}, promote: async () => {},
    waitForStable: async ({ expected, previous: predecessor }) => {
      events.push(`wait:${expected.buildSha}:${predecessor.buildSha}`);
    },
    smokeStable: async identity => {
      if (identity === candidate) throw new Error('synthetic candidate stable failure');
      priorSmokes++;
      events.push(`full-prior-smoke:${priorSmokes}`);
      if (priorSmokes === 1) throw new RollbackProfilePropagationError(previous);
      assert.deepEqual(identity, previous);
    },
    rollback: async () => events.push('rollback'),
  }), /recorded previous version was restored and its smoke passed/);
  assert.deepEqual(events, [
    `wait:${candidate.buildSha}:${previous.buildSha}`,
    'rollback',
    `full-prior-smoke:1`,
    `wait:${previous.buildSha}:${candidate.buildSha}`,
    'full-prior-smoke:2',
  ]);
  assert.equal(priorSmokes, 2, 'the 404 is never counted as a successful rollback smoke');

  await assert.rejects(promoteAfterSmoke({
    candidate, previous, smokeCandidate: async () => {}, verifyFreshHead: async () => {}, promote: async () => {},
    waitForStable: async () => {},
    smokeStable: async identity => {
      if (identity === candidate) throw new Error('synthetic candidate stable failure');
      throw new RollbackProfilePropagationError({ ...previous, buildSha: 'c'.repeat(40) });
    },
    rollback: async () => {},
  }), /rollback to the recorded previous version could not be verified \(rollback public-profile propagation\)/,
  'a transition for an unknown root identity is not retried or accepted');
});

test('a stale PR head after candidate smoke blocks promotion', async () => {
  const calls = [];
  await assert.rejects(promoteAfterSmoke({
    candidate: { versionId: 'candidate', buildSha: 'expected-sha' },
    previous: { versionId: 'stable', buildSha: 'prior-sha' },
    smokeCandidate: async () => calls.push('candidate-smoke'),
    verifyFreshHead: async () => { calls.push('verify-current-head'); throw new Error('PR #44 is stale.'); },
    promote: async () => calls.push('promote'),
    smokeStable: async () => calls.push('stable-smoke'),
    rollback: async () => calls.push('rollback'),
  }), /PR #44 is stale/);
  assert.deepEqual(calls, ['candidate-smoke', 'verify-current-head']);
});

test('stable deployment parsing and existing-worker gate fail closed on ambiguous state', () => {
  assert.equal(parseWorkerPresence(404, { success: false, errors: [{ code: 10007 }] }), true);
  assert.throws(() => parseWorkerPresence(404, { success: false, errors: [{ code: 7003 }] }), /unrecognized 404/);
  assert.equal(parseWorkerPresence(200, { success: true, result: { default_environment: {} } }), false);
  assert.throws(() => parseWorkerPresence(200, { success: false, result: {} }), /existence check failed/);
  assert.equal(selectStableVersion([]), null);
  assert.throws(() => selectStableVersion([{ created_on: '2026-01-01', versions: [{ version_id: 'a', percentage: 50 }, { version_id: 'b', percentage: 50 }] }]), /single 100% stable/);
  assert.equal(selectStableVersion([{ created_on: '2026-01-01', versions: [{ version_id: 'stable-id', percentage: 100 }] }]), 'stable-id');
  assert.doesNotThrow(() => assertExistingWorker(false));
  assert.throws(() => assertExistingWorker(true), /bootstrap creation is disabled/);
  assert.throws(() => assertExistingWorker(undefined), /existence could not be established/);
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

test('only the legacy ASSETS-only or exact isolated-D1 stable version qualifies for Preview promotion and rollback', () => {
  assert.equal(classifyStableVersion({ id: 'healthy', resources: { bindings: [{ type: 'assets', name: 'ASSETS' }] } }), 'assets');
  const approved = { id: 'approved-foundation', resources: { bindings: [
    { type: 'assets', name: 'ASSETS' },
    { type: 'd1', name: 'DB', id: '50d2ebda-2d58-4552-96c6-2dd7442fca1d' },
  ] } };
  assert.equal(classifyStableVersion(approved), 'isolated-d1');
  assert.throws(() => classifyStableVersion({ id: 'wrong-binding', resources: { bindings: [{ type: 'kv_namespace', name: 'OTHER' }] } }), /unapproved binding set/);
  assert.throws(() => classifyStableVersion({ id: 'wrong-d1', resources: { bindings: [
    { type: 'assets', name: 'ASSETS' }, { type: 'd1', name: 'DB', id: 'wrong' },
  ] } }), /unapproved binding set/);
  assert.throws(() => classifyStableVersion({ id: 'extra-binding', resources: { bindings: [
    ...approved.resources.bindings, { type: 'kv_namespace', name: 'OTHER' },
  ] } }), /unapproved binding set/);
  assert.throws(() => classifyStableVersion({ id: 'bootstrap', resources: { bindings: [] } }), /unapproved binding set/);
  assert.throws(() => classifyStableVersion({ id: 'uninspectable', resources: {} }), /unapproved binding set/);
});

test('legacy stable rollback keeps its old label while candidate and promoted smoke require v0.1', () => {
  assert.doesNotThrow(() => assertPreviewLabel('Public Preview · synthetic-only', { requireFoundation: false }));
  assert.doesNotThrow(() => assertPreviewLabel('ПУБЛИЧНЫЙ PREVIEW · only synthetic data', { requireFoundation: false }));
  assert.doesNotThrow(() => assertPreviewLabel('Public Preview · MAD 3.0 v0.1 Preview', { requireFoundation: true }));
  assert.throws(() => assertPreviewLabel('Public Preview · synthetic-only', { requireFoundation: true }), /version stage/);
});

test('only prior stable baseline smoke accepts the exact old synthetic status shape', () => {
  const old = { status: 'ok', preview: 'mad-30-preview', data: 'synthetic-only' };
  assert.equal(classifyPreviewStatusSmoke(200, old, { allowLegacySynthetic: true }), 'legacy-synthetic-baseline');
  assert.throws(() => classifyPreviewStatusSmoke(200, old), /ready\/unavailable contract/);
  assert.equal(classifyPreviewStatusSmoke(503, { status: 'unavailable', preview: 'mad-30-preview' }), 'isolated-d1');
  assert.throws(() => classifyPreviewStatusSmoke(200, { status: 'ready', preview: 'mad-30-preview', data: 'synthetic-only' }), /ready\/unavailable contract/);
});

test('candidate requires the exact isolated D1, ASSETS, auth variables, and injected build SHA while old rollback baselines remain accepted', () => {
  const assetsOnly = { id: 'old-stable', resources: { bindings: [{ type: 'assets', name: 'ASSETS' }] } };
  assert.doesNotThrow(() => classifyStableVersion(assetsOnly));
  const d1Only = { id: 'old-d1-stable', resources: { bindings: [
    { type: 'assets', name: 'ASSETS' },
    { type: 'd1', name: 'DB', id: '50d2ebda-2d58-4552-96c6-2dd7442fca1d' },
  ] } };
  assert.doesNotThrow(() => classifyStableVersion(d1Only));
  const candidateSha = 'c'.repeat(40);
  const authBindings = [
    ...d1Only.resources.bindings,
    { type: 'plain_text', name: 'MAD_ISOLATED_WEB_ENABLED', text: 'true' },
    { type: 'plain_text', name: 'MAD_PUBLIC_ORIGIN', text: 'https://mad-30-preview.mad-3-0-preview.workers.dev' },
    { type: 'plain_text', name: 'MAD_STEAM_START_PATH', text: '/auth/steam/start' },
    { type: 'plain_text', name: 'MAD_STEAM_CALLBACK_PATH', text: '/auth/steam/callback' },
    { type: 'plain_text', name: 'MAD_STEAM_SUCCESS_PATH', text: '/' },
    { type: 'plain_text', name: 'MAD_SESSION_COOKIE_NAME', text: '__Host-mad_session' },
  ];
  const approvedLegacyAuth = { id: 'previous-auth', resources: { bindings: authBindings } };
  const approved = { id: 'candidate', resources: { bindings: [
    ...authBindings, { type: 'plain_text', name: 'MAD_PREVIEW_BUILD_SHA', text: candidateSha },
  ] } };
  assert.doesNotThrow(() => assertCandidatePreviewBindings(approved, candidateSha));
  assert.equal(classifyStableVersion(approved), 'isolated-auth-sha-stamped');
  assert.equal(classifyStableVersion(approvedLegacyAuth), 'isolated-auth', 'previous approved versions without a release marker remain eligible rollback baselines');
  assert.throws(() => assertCandidatePreviewBindings(approved, 'd'.repeat(40)), /candidate D1 binding/);
  for (const bindings of [
    [...approved.resources.bindings, { type: 'kv_namespace', name: 'EXTRA' }],
    approved.resources.bindings.map(binding => binding.name === 'MAD_PUBLIC_ORIGIN' ? { ...binding, text: 'https://wrong.invalid' } : binding),
    approved.resources.bindings.map(binding => binding.name === 'MAD_SESSION_COOKIE_NAME' ? { type: 'secret_text', name: binding.name } : binding),
    approved.resources.bindings.filter(binding => binding.name !== 'MAD_STEAM_CALLBACK_PATH'),
    approved.resources.bindings.map(binding => binding.name === 'DB' ? { ...binding, id: 'wrong' } : binding),
  ]) {
    assert.throws(() => assertCandidatePreviewBindings({ resources: { bindings } }, candidateSha), /candidate|binding/i);
    assert.throws(() => assertPreviewBindings({ resources: { bindings } }), /unapproved binding set/);
  }
  const mismatchedMarker = approved.resources.bindings.map(binding => binding.name === 'MAD_PREVIEW_BUILD_SHA' ? { ...binding, text: 'd'.repeat(40) } : binding);
  assert.throws(() => assertCandidatePreviewBindings({ resources: { bindings: mismatchedMarker } }, candidateSha), /candidate D1 binding/);
  assert.equal(classifyStableVersion({ resources: { bindings: mismatchedMarker } }), 'isolated-auth-sha-stamped',
    'a prior SHA-stamped release can remain a rollback baseline but cannot qualify as this candidate');
  const oldWithoutMarker = approved.resources.bindings.filter(binding => binding.name !== 'MAD_PREVIEW_BUILD_SHA');
  assert.throws(() => assertCandidatePreviewBindings({ resources: { bindings: oldWithoutMarker } }, candidateSha), /candidate must expose exactly/);
  assert.equal(classifyStableVersion({ resources: { bindings: oldWithoutMarker } }), 'isolated-auth');
  assert.throws(() => assertCandidatePreviewBindings(assetsOnly, candidateSha), /candidate must expose exactly/);
});

test('per-response build SHA proof rejects missing or mismatched candidate markers and keeps predecessor statuses distinct', () => {
  const candidate = { buildSha: 'b'.repeat(40), buildDate: '2026-12-29T05:00:00Z' };
  const previous = { buildSha: 'a'.repeat(40), buildDate: '2026-12-28T05:00:00Z', responseBuildSha: null };
  assert.equal(assertPreviewResponseBuildSha(new Headers({ 'x-mad-preview-build-sha': candidate.buildSha }), candidate, 'matches-list'), true);
  assert.throws(() => assertPreviewResponseBuildSha(new Headers(), candidate, 'matches-list'), /expected sha=.*received sha=missing-or-invalid/);
  assert.throws(() => assertPreviewResponseBuildSha(new Headers({ 'x-mad-preview-build-sha': 'd'.repeat(40) }), candidate, 'matches-list'), /received sha=d{40}/);
  assert.throws(() => assertPreviewResponseBuildSha(new Headers(), candidate, 'matches-list', {
    required: true, predecessorIdentity: previous, stage: 'promoted stable', status: 200,
  }), error => error instanceof StablePreviewIdentityError && assert.deepEqual(error.actualIdentity, previous) === undefined);
  assert.equal(assertPreviewResponseBuildSha(new Headers(), previous, 'roster', { required: false, stage: 'rollback stable' }), true,
    'a headerless recorded old baseline is distinguishable and does not impersonate the candidate');
});

test('anonymous protected endpoints still reject a candidate-stamped 200 and require no-store', () => {
  const noStore = new Headers({ 'cache-control': 'private, no-store' });
  for (const status of [401, 403, 503]) assert.equal(assertAnonymousApiClosed(status, noStore, 'roster'), true);
  assert.throws(() => assertAnonymousApiClosed(200, noStore, 'roster'), /roster; HTTP 200/);
  assert.throws(() => assertAnonymousApiClosed(403, new Headers(), 'matches-profile'), /HTTP 403.*no-store=missing/);
});

test('candidate SHA on an anonymous 200 remains a terminal authorization failure', async () => {
  const previous = { versionId: 'old', buildSha: 'a'.repeat(40), buildDate: '2026-12-28T05:00:00Z' };
  const candidate = { versionId: 'new', buildSha: 'b'.repeat(40), buildDate: '2026-12-29T05:00:00Z' };
  const calls = [];
  await assert.rejects(promoteAfterSmoke({
    candidate, previous, smokeCandidate: async () => {}, verifyFreshHead: async () => {}, promote: async () => calls.push('promote'),
    waitForStable: async () => calls.push('reconverge'),
    smokeStable: async identity => {
      if (identity === previous) return;
      assertPreviewResponseBuildSha(new Headers({ 'x-mad-preview-build-sha': candidate.buildSha }), candidate, 'matches-list');
      assertAnonymousApiClosed(200, new Headers({ 'cache-control': 'private, no-store' }), 'matches-list');
    },
    rollback: async () => calls.push('rollback'),
  }), /post-promotion stable verification \(anonymous protected API access gate\).*previous version was restored/);
  assert.deepEqual(calls, ['promote', 'reconverge', 'rollback'], 'a candidate-stamped forbidden 200 gets no second smoke reconvergence');
});

test('preview config pins the isolated D1 target and exactly six approved auth variables', () => {
  const config = `name = "mad-30-preview"\n[assets]\ndirectory = "./apps/web/dist"\nbinding = "ASSETS"\n[[d1_databases]]\nbinding = "DB"\ndatabase_name = "mad-30-data-isolated"\ndatabase_id = "50d2ebda-2d58-4552-96c6-2dd7442fca1d"\n[vars]\nMAD_ISOLATED_WEB_ENABLED = "true"\nMAD_PUBLIC_ORIGIN = "https://mad-30-preview.mad-3-0-preview.workers.dev"\nMAD_STEAM_START_PATH = "/auth/steam/start"\nMAD_STEAM_CALLBACK_PATH = "/auth/steam/callback"\nMAD_STEAM_SUCCESS_PATH = "/"\nMAD_SESSION_COOKIE_NAME = "__Host-mad_session"\n`;
  assert.doesNotThrow(() => assertPreviewConfig(config));
  assert.throws(() => assertPreviewConfig(config.replace('50d2ebda-2d58-4552-96c6-2dd7442fca1d', 'wrong')), /exact approved isolated D1/);
  assert.throws(() => assertPreviewConfig(`${config}[[d1_databases]]\nbinding = "OTHER"\n`), /exactly ASSETS and the approved isolated D1/);
  assert.throws(() => assertPreviewConfig(config.replace('MAD_PUBLIC_ORIGIN = "https://mad-30-preview.mad-3-0-preview.workers.dev"', 'MAD_PUBLIC_ORIGIN = "https://wrong.invalid"')), /exact approved isolated auth/);
  assert.throws(() => assertPreviewConfig(`${config}MAD_EXTRA = "true"\n`), /exact approved isolated auth/);
  assert.throws(() => assertPreviewConfig(config.replace('MAD_STEAM_CALLBACK_PATH = "/auth/steam/callback"\n', '')), /exact approved isolated auth/);
});

test('versions list is used as an ID index while versions view supplies bindings', () => {
  const versionId = '123e4567-e89b-12d3-a456-426614174000';
  const listed = parseVersionsList(JSON.stringify([{ id: versionId, metadata: { created_on: '2026-12-11T00:00:00Z' } }]));
  assert.equal(listed.some(version => version.id === versionId), true);
  assert.equal('resources' in listed[0], false);
  const viewed = parseVersionView(JSON.stringify({ id: versionId, resources: { bindings: [{ type: 'assets', name: 'ASSETS' }] } }), versionId);
  assert.doesNotThrow(() => assertPreviewBindings(viewed));
  assert.throws(() => parseVersionsList(JSON.stringify({ items: [{ id: 'candidate-id' }] })), /documented version array/);
  assert.throws(() => parseVersionView(JSON.stringify({ id: versionId, metadata: {} }), versionId), /requested version and its bindings/);
  assert.throws(() => assertPreviewBindings({ id: versionId, resources: { bindings: [] } }), /unapproved binding set/);
  assert.deepEqual(parseVersionUploadOutput(`{"type":"version-upload","version_id":"${versionId}","preview_url":"https://version-mad-30-preview.example.workers.dev"}\n`), {
    type: 'version-upload', version_id: versionId, preview_url: 'https://version-mad-30-preview.example.workers.dev',
  });
  assert.throws(() => parseVersionUploadOutput('{"type":"version-upload","version_id":"candidate-id","preview_url":"https://version-mad-30-preview.example.workers.dev"}\n'), /candidate version ID and preview URL/);
  assert.throws(() => parseVersionUploadOutput('{"type":"version-upload","version_id":"","preview_url":"https://version-mad-30-preview.example.workers.dev"}\n'), /candidate version ID and preview URL/);
});

test('uploaded Preview candidate confirmation retries only the read-only listing within one deadline', async () => {
  const candidateId = '123e4567-e89b-12d3-a456-426614174000';
  let clock = 0;
  let lists = 0;
  const sleeps = [];
  await waitForUploadedCandidate({
    candidateId,
    timeoutMs: 4000,
    intervalMs: 1000,
    now: () => clock,
    sleep: async milliseconds => { sleeps.push(milliseconds); clock += milliseconds; },
    listVersions: async () => {
      lists += 1;
      return lists < 3 ? [] : [{ id: candidateId }];
    },
  });
  assert.equal(lists, 3);
  assert.deepEqual(sleeps, [1000, 1000]);

  let invalidIdLists = 0;
  await assert.rejects(waitForUploadedCandidate({ candidateId: 'not-a-version', listVersions: async () => { invalidIdLists += 1; return []; } }), /invalid ID or wait bounds/);
  assert.equal(invalidIdLists, 0, 'invalid upload IDs do not trigger another Cloudflare read');

  let failedLists = 0;
  await assert.rejects(waitForUploadedCandidate({ candidateId, listVersions: async () => { failedLists += 1; throw new Error('sensitive CLI detail'); } }), /versions listing failed/);
  assert.equal(failedLists, 1, 'a listing error fails closed without retry');

  let lateClock = 0;
  await assert.rejects(waitForUploadedCandidate({
    candidateId,
    timeoutMs: 2500,
    intervalMs: 1000,
    now: () => lateClock,
    sleep: async milliseconds => { lateClock += milliseconds; },
    listVersions: async () => [],
  }), /before the bounded deadline/);
  assert.equal(lateClock, 2500, 'the single deadline bounds all read-only retries');
});

test('exact PR validation accepts only the current open same-repository Draft #106 head', () => {
  const sha = 'a'.repeat(40);
  const event = { pull_request: { number: 106, draft: true, head: { ref: 'feat/preview-steam-auth-activation', sha, repo: { full_name: 'EnTonyMad/MAD-Community-Core-v3' } }, base: { ref: 'main' } } };
  const current = { state: 'open', draft: true, base: { ref: 'main' }, head: { ref: event.pull_request.head.ref, sha, repo: { full_name: 'EnTonyMad/MAD-Community-Core-v3' } } };
  assert.doesNotThrow(() => assertCurrentPullRequest({ expectedSha: sha, checkedOutSha: sha, repository: 'EnTonyMad/MAD-Community-Core-v3', event, current }));
  assert.throws(() => assertCurrentPullRequest({ expectedSha: sha, checkedOutSha: sha, repository: 'EnTonyMad/MAD-Community-Core-v3', event, current: { ...current, head: { ...current.head, sha: 'b'.repeat(40) } } }), /PR #106/);
  assert.throws(() => assertCurrentPullRequest({ expectedSha: sha, checkedOutSha: sha, repository: 'EnTonyMad/MAD-Community-Core-v3', event: { pull_request: { ...event.pull_request, number: 44 } }, current }), /PR #106/);
  assert.throws(() => assertCurrentPullRequest({ expectedSha: sha, checkedOutSha: sha, repository: 'EnTonyMad/MAD-Community-Core-v3', event: { pull_request: { ...event.pull_request, draft: false } }, current }), /PR #106/);
  assert.throws(() => assertCurrentPullRequest({ expectedSha: sha, checkedOutSha: sha, repository: 'EnTonyMad/MAD-Community-Core-v3', event, current: { ...current, draft: false } }), /PR #106/);
  assert.throws(() => assertCurrentPullRequest({ expectedSha: sha, checkedOutSha: sha, repository: 'EnTonyMad/MAD-Community-Core-v3', event, current: { ...current, base: { ref: 'feat/mad-03-3-connected-matches' } } }), /PR #106/);
  assert.throws(() => assertCurrentPullRequest({ expectedSha: sha, checkedOutSha: sha, repository: 'EnTonyMad/MAD-Community-Core-v3', event: { pull_request: { ...event.pull_request, base: { ref: 'feat/mad-03-3-connected-matches' } } }, current }), /PR #106/);
  assert.throws(() => assertCurrentPullRequest({ expectedSha: sha, checkedOutSha: sha, repository: 'EnTonyMad/MAD-Community-Core-v3', event: { pull_request: { ...event.pull_request, base: { ref: 'release' } } }, current }), /PR #106/);
  assert.throws(() => assertCurrentPullRequest({ expectedSha: sha, checkedOutSha: sha, repository: 'EnTonyMad/MAD-Community-Core-v3', event: { pull_request: { ...event.pull_request, head: { ...event.pull_request.head, ref: 'other-branch' } } }, current }), /PR #106/);
  assert.throws(() => assertCurrentPullRequest({ expectedSha: sha, checkedOutSha: sha, repository: 'EnTonyMad/MAD-Community-Core-v3', event: { pull_request: { ...event.pull_request, head: { ...event.pull_request.head, repo: { full_name: 'attacker/MAD-Community-Core-v3' } } } }, current }), /PR #106/);
  assert.throws(() => assertCurrentPullRequest({ expectedSha: sha, checkedOutSha: sha, repository: 'EnTonyMad/MAD-Community-Core-v3', event, current: { ...current, head: { ...current.head, repo: { full_name: 'attacker/MAD-Community-Core-v3' } } } }), /PR #106/);
  assert.throws(() => assertCurrentPullRequest({ expectedSha: sha, checkedOutSha: sha, repository: 'EnTonyMad/MAD-Community-Core-v3', event, current: { ...current, head: { ...current.head, ref: 'other-branch' } } }), /PR #106/);
  assert.throws(() => assertCurrentPullRequest({ expectedSha: sha, checkedOutSha: sha, repository: 'EnTonyMad/MAD-Community-Core-v3', event: { pull_request: { ...event.pull_request, head: { ...event.pull_request.head, sha: 'c'.repeat(40) } } }, current }), /PR #106/);
  assert.throws(() => assertCurrentPullRequest({ expectedSha: sha, checkedOutSha: 'b'.repeat(40), repository: 'EnTonyMad/MAD-Community-Core-v3', event, current }), /PR #106/);
});

test('Preview HTTP smoke diagnostics identify the phase and classify errors without printing response bodies', () => {
  const secretMarker = 'private-response-content-that-must-not-be-logged';
  const message = previewSmokeFailureMessage({
    url: 'https://mad-30-preview.mad-3-0-preview.workers.dev/',
    expectedStatus: 200,
    status: 500,
    headers: new Headers({ 'content-type': 'text/html', server: 'cloudflare', 'cf-ray': 'abc123-LHR', 'cf-cache-status': 'DYNAMIC' }),
    body: `Error 1101: Worker threw exception ${secretMarker}`,
    stage: 'previous stable',
  });
  assert.match(message, /^previous stable root HTTP smoke expected 200 and received 500/);
  assert.match(message, /cf-ray=abc123-LHR/);
  assert.match(message, /response-class=cloudflare-worker-exception-1101/);
  assert.equal(message.includes(secretMarker), false);
  const opaque = previewSmokeFailureMessage({
    url: 'https://mad-30-preview.mad-3-0-preview.workers.dev/api/roster/profiles/preview-a-private-looking-reference?period=all',
    expectedStatus: 200, status: 403, headers: new Headers(), body: 'private details', stage: 'rollback stable',
  });
  assert.match(opaque, /rollback stable roster-profile HTTP smoke expected 200 and received 403/);
  assert.doesNotMatch(opaque, /preview-a-private-looking-reference|private details|https?:/);
});

test('Preview smoke accepts only the versioned canonical 180x180 PNG response', () => {
  const icon = readFileSync(new URL('../apps/web/public/apple-touch-icon.png', import.meta.url));
  assertAppleTouchIconResponse(200, new Headers({ 'content-type': 'image/png' }), icon, icon);
  assert.throws(() => assertAppleTouchIconResponse(200, new Headers({ 'content-type': 'image/png' }), icon, Buffer.from('different')), /does not match the approved original PNG/);
  assert.throws(() => assertAppleTouchIconResponse(200, new Headers({ 'content-type': 'text/html; charset=utf-8' }), Buffer.from('<html>fallback</html>')), /HTTP 200 image\/png/);
  assert.throws(() => assertAppleTouchIconResponse(200, new Headers({ 'content-type': 'image/png' }), Buffer.from('not png')), /valid 180x180 PNG/);
});

test('Preview root retries a transport failure once and reports HTTP failures without retrying', async t => {
  let attempts = 0;
  const server = createServer((_request, response) => {
    attempts += 1;
    if (attempts === 1) {
      response.destroy();
      return;
    }
    if (attempts === 2) {
      response.end('Synthetic Preview');
      return;
    }
    response.writeHead(500).end('Error 1101: private-response-content');
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const origin = `http://127.0.0.1:${server.address().port}`;
  const scriptUrl = new URL('../tools/deploy-mad-preview.mjs', import.meta.url).href;
  const run = () => promisify(execFile)(process.execPath, ['--input-type=module', '--eval', `
    import { requestPreviewRoot } from ${JSON.stringify(scriptUrl)};
    console.log(requestPreviewRoot(${JSON.stringify(origin)}, 'previous stable', true).body);
  `]);

  const result = await run();
  assert.match(result.stdout, /Synthetic Preview/);
  assert.match(result.stderr, /previous stable root HTTP smoke transport failed.*curl exit 52.*Retrying once/);
  assert.equal(attempts, 2);

  await assert.rejects(run(), error => {
    assert.match(error.stderr, /previous stable root HTTP smoke expected 200 and received 500/);
    assert.match(error.stderr, /response-class=cloudflare-worker-exception-1101/);
    assert.doesNotMatch(error.stderr, /private-response-content|Retrying once/);
    return true;
  });
  assert.equal(attempts, 3);
});

test('stable identity probes revalidate canonical responses, recognize only exact legacy rollback roots, and wait past stale cached predecessors', async t => {
  const previous = { versionId: 'legacy', buildSha: 'a'.repeat(40), buildDate: '2026-12-28T05:00:00Z', responseBuildSha: null };
  const candidate = { versionId: 'candidate', buildSha: 'b'.repeat(40), buildDate: '2026-12-29T05:00:00Z', responseBuildSha: 'b'.repeat(40) };
  let mode = 'predecessor';
  const receivedHeaders = [];
  const server = createServer((request, response) => {
    receivedHeaders.push({ cacheControl: request.headers['cache-control'], pragma: request.headers.pragma });
    const identity = mode === 'candidate' ? candidate : previous;
    response.setHeader('content-type', 'text/html; charset=utf-8');
    response.setHeader('cf-cache-status', 'HIT');
    if (mode !== 'headerless-legacy') response.setHeader('x-mad-preview-build-sha', mode === 'mismatched-marker' ? candidate.buildSha : identity.buildSha);
    response.end(`<html><meta name="robots" content="noindex,nofollow,noarchive"><body>PUBLIC PREVIEW Build SHA <code>${identity.buildSha}</code> · <time>${identity.buildDate}</time> UTC</body></html>`);
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const origin = `http://127.0.0.1:${server.address().port}`;
  const scriptUrl = new URL('../tools/deploy-mad-preview.mjs', import.meta.url).href;
  const runProbe = async (expected, predecessor) => {
    const result = await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', `
      import { stablePreviewIdentity } from ${JSON.stringify(scriptUrl)};
      console.log(JSON.stringify(stablePreviewIdentity(${JSON.stringify(origin)}, 5_000, ${JSON.stringify(expected)}, ${JSON.stringify(predecessor)})));
    `]);
    return JSON.parse(result.stdout.trim());
  };

  const stale = await runProbe(candidate, previous);
  assert.deepEqual(stale, previous, 'an exact cached predecessor remains a predecessor, never candidate confirmation');
  assert.deepEqual(receivedHeaders.at(-1), { cacheControl: 'no-cache, no-store', pragma: 'no-cache' });

  mode = 'candidate';
  const current = await runProbe(candidate, previous);
  assert.deepEqual({ buildSha: current.buildSha, buildDate: current.buildDate }, {
    buildSha: candidate.buildSha, buildDate: candidate.buildDate,
  }, 'the exact candidate response is distinct from the stale predecessor');
  assert.equal(receivedHeaders.slice(1).every(headers => headers.cacheControl === 'no-cache, no-store' && headers.pragma === 'no-cache'), true);

  mode = 'headerless-legacy';
  const rollback = await runProbe(previous, candidate);
  assert.equal(rollback.buildSha, previous.buildSha, 'a headerless baseline is accepted only for its exact recorded HTML identity');
  assert.equal(rollback.buildDate, previous.buildDate);
  assert.equal(receivedHeaders.at(-1).cacheControl, 'no-cache, no-store');

  mode = 'mismatched-marker';
  await assert.rejects(runProbe(previous, candidate), error => {
    assert.match(error.stderr, /response marker did not match its exact HTML SHA\/date identity/);
    return true;
  }, 'a candidate marker paired with the predecessor HTML is rejected');
});
