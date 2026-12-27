import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFile } from 'node:fs/promises';
import { createD1SteamCommunityReaders } from '../modules/community/src/persistence/d1-steam-readers.ts';
import { createCloudflareApiWorker, createD1SteamAccessComposition } from '../apps/api/src/index.ts';
import { fetchPublicPreview } from '../apps/api/src/preview-worker.ts';

const PERSON = 'person:pm02-member';
const SUBJECT = '76561198000000000';
const NOW = Date.parse('2026-12-15T19:42:00.000Z');

function d1Adapter(db) {
  return {
    async batch(statements) { return Promise.all(statements.map(statement => statement.run())); },
    prepare(query) {
      let values = [];
      const statement = {
        bind(...next) { values = next; return statement; },
        async first() { return db.prepare(query).get(...values) ?? null; },
        async all() { return { success: true, results: db.prepare(query).all(...values) }; },
        async run() { const result = db.prepare(query).run(...values); return { success: true, meta: { changes: Number(result.changes) } }; },
      };
      return statement;
    },
  };
}

async function makeDatabase() {
  const db = new DatabaseSync(':memory:');
  for (const name of [
    '0001_foundation_event_receipts.sql', '0002_matches_d1_core.sql', '0003_matches_read_view_revision.sql',
    '0004_identity_sessions.sql', '0005_community_identity_reads.sql', '0010_community_lobby_play_intents.sql',
    '0011_community_nickname_periods.sql', '0012_community_charter_revisions.sql', '0013_community_media_items.sql',
    '0014_community_assembly_threads.sql', '0015_community_chronicle_entries.sql', '0016_community_admin_controls.sql',
    '0017_community_lobby_invitations.sql', '0018_community_achievements.sql', '0019_community_remediation_guards.sql',
    '0020_community_ag05_security_remediation.sql', '0021_match_read_cursor_filter_scope.sql',
  ]) db.exec(await readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8'));
  db.prepare(`INSERT INTO community_external_account_links (account_link_id, provider, subject, person_ref, status, evidence_ref, confirmed_by, valid_from, valid_until)
    VALUES ('link:pm02', 'steam', ?, ?, 'confirmed', 'proof:pm02', 'person:approver', '2026-12-01T00:00:00.000Z', NULL)`).run(SUBJECT, PERSON);
  db.prepare(`INSERT INTO community_roster_members (person_ref, revision, identity_status, membership_status, role_status, role_value)
    VALUES (?, 'community-pm02-r1', 'confirmed', 'active', 'confirmed', 'Candidate')`).run(PERSON);
  return db;
}

test('PM-02 gates the isolated shell by current confirmed internal membership', async () => {
  const db = await makeDatabase();
  const database = d1Adapter(db);
  const assets = new Map([
    ['/index.html', await readFile(new URL('../apps/web/index.html', import.meta.url), 'utf8')],
    ['/public-card.html', await readFile(new URL('../apps/web/public-card.html', import.meta.url), 'utf8')],
  ]);
  const assetPaths = [];
  const options = {
    publicOrigin: 'https://mad.example', startPath: '/auth/steam/start', callbackPath: '/auth/steam/callback',
    successPath: '/', sessionCookieName: '__Host-mad_session', now: () => NOW,
  };
  const composition = createD1SteamAccessComposition(database, options);
  const worker = createCloudflareApiWorker(() => composition.dependencies);
  const bindings = {
    DB: database,
    ASSETS: { async fetch(request) {
      const path = new URL(request.url).pathname;
      assetPaths.push(path);
      const body = assets.get(path);
      return body ? new Response(body, { headers: { 'content-type': 'text/html; charset=utf-8' } }) : new Response('asset', { status: 200 });
    } },
    MAD_ISOLATED_WEB_ENABLED: 'true', MAD_PUBLIC_ORIGIN: options.publicOrigin,
    MAD_STEAM_START_PATH: options.startPath, MAD_STEAM_CALLBACK_PATH: options.callbackPath,
    MAD_STEAM_SUCCESS_PATH: options.successPath, MAD_SESSION_COOKIE_NAME: options.sessionCookieName,
  };
  const root = cookie => worker.fetch(new Request('https://mad.example/', { headers: cookie ? { cookie: `__Host-mad_session=${cookie}` } : {} }), bindings);
  const assertPublicCard = async response => {
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control') ?? '', /private, no-store/);
    assert.equal(response.headers.get('vary'), 'cookie');
    const html = await response.text();
    assert.match(html, /<title>MAD Gaming Community<\/title>/);
    assert.doesNotMatch(html, /<script\s+type="module"[^>]+src=/i);
    assert.doesNotMatch(html, /\/src\/main\.tsx|\/assets\/(?:index|main)[^"']*\.js/i);
    assert.match(html, /id="mad-runtime-bootstrap"/);
    return html;
  };
  try {
    await assertPublicCard(await root());

    const community = createD1SteamCommunityReaders(database);
    const identity = await community.accountLinks.resolveConfirmed({ provider: 'steam', subject: SUBJECT, at: NOW });
    assert.equal(identity.status, 'confirmed');
    const candidateSession = await composition.access.binding.sessions.issueSession({
      personRef: PERSON, provider: 'steam', subject: SUBJECT, authenticationMethod: 'steam-openid-2.0',
      identityRevision: identity.identityRevision, expectedCommunityRevision: 'community-pm02-r1', notAfter: NOW + 60_000,
    });
    assert.equal(candidateSession.status, 'issued');
    if (candidateSession.status !== 'issued') throw new Error('Candidate session fixture was not issued');
    await assertPublicCard(await root(candidateSession.token));

    for (const path of ['/index.html', '/public-preview.html', '/cs2-analytics.html', '/community-life-preview.html']) {
      const response = await worker.fetch(new Request(`https://mad.example${path}`), bindings);
      assert.equal(response.status, 404, `${path} cannot bypass the root shell gate`);
    }
    for (const path of ['/public-preview.html', '/cs2-analytics.html']) {
      const response = await fetchPublicPreview(new Request(`https://mad.example${path}`), bindings);
      assert.equal(response.status, 404, `preview Worker routes ${path} through the isolated shell gate`);
    }

    db.prepare('UPDATE community_roster_members SET revision = ?, role_value = ? WHERE person_ref = ?')
      .run('community-pm02-r2', 'Member', PERSON);
    const memberSession = await composition.access.binding.sessions.issueSession({
      personRef: PERSON, provider: 'steam', subject: SUBJECT, authenticationMethod: 'steam-openid-2.0',
      identityRevision: identity.identityRevision, expectedCommunityRevision: 'community-pm02-r2', notAfter: NOW + 60_000,
    });
    assert.equal(memberSession.status, 'issued');
    if (memberSession.status !== 'issued') throw new Error('Member session fixture was not issued');
    const internal = await root(memberSession.token);
    assert.equal(internal.status, 200);
    assert.equal(internal.headers.get('cache-control'), 'private, no-store');
    assert.equal(internal.headers.get('vary'), 'cookie');
    assert.match(await internal.text(), /\/src\/main\.tsx/);

    db.prepare('UPDATE community_roster_members SET membership_status = ?, revision = ? WHERE person_ref = ?')
      .run('former', 'community-pm02-r3', PERSON);
    await assertPublicCard(await root(memberSession.token));
    assert.deepEqual(assetPaths, ['/public-card.html', '/public-card.html', '/index.html', '/public-card.html']);
  } finally { db.close(); }
});
