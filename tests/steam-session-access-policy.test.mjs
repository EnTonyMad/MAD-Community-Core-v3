import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFile } from 'node:fs/promises';
import { createD1SteamCommunityReaders } from '../modules/community/src/persistence/d1-steam-readers.ts';
import { canonicalMatchRecencyKey } from '../modules/matches/src/application.ts';
import productionWorker, { createCloudflareApiWorker, createD1SteamAccessComposition, createD1SteamMatchComposition } from '../apps/api/src/index.ts';
import { fetchPublicPreview } from '../apps/api/src/preview-worker.ts';
import { OPENID_2_NAMESPACE, STEAM_OPENID_ENDPOINT } from '../apps/api/src/steam-openid-adapter.ts';
import { D1SteamIdentityStore } from '../apps/api/src/identity/steam-openid-d1-store.ts';
import {
  ApprovedSteamSessionAuthorization,
  createD1SteamAccessBinding,
  MAD_ACCESS_POLICY_REVISION,
  SteamInternalMatchReadAccess,
} from '../apps/api/src/identity/steam-session-access-policy.ts';

const NOW = Date.parse('2026-12-15T19:42:00.000Z');
const SUBJECT = '76561198000000000';
const PERSON = 'person:policy-fixture-01';

function d1Adapter(db) {
  return {
    async batch(statements) { return Promise.all(statements.map(statement => statement.run())); },
    prepare(query) {
      let values = [];
      const statement = {
        bind(...next) { values = next; return statement; },
        async first() { return db.prepare(query).get(...values) ?? null; },
        async all() { return { success: true, results: db.prepare(query).all(...values) }; },
        async run() {
          const result = db.prepare(query).run(...values);
          return { success: true, meta: { changes: Number(result.changes) } };
        },
      };
      return statement;
    },
  };
}

async function databaseWithMember(role = 'Member', revision = 'community-policy-r1') {
  const db = new DatabaseSync(':memory:');
  for (const name of [
    '0001_foundation_event_receipts.sql',
    '0002_matches_d1_core.sql',
    '0003_matches_read_view_revision.sql',
    '0004_identity_sessions.sql',
    '0005_community_identity_reads.sql',
    '0010_community_lobby_play_intents.sql',
    '0011_community_nickname_periods.sql',
    '0012_community_charter_revisions.sql',
    '0013_community_media_items.sql',
    '0014_community_assembly_threads.sql',
    '0015_community_chronicle_entries.sql',
    '0016_community_admin_controls.sql',
    '0017_community_lobby_invitations.sql',
    '0018_community_achievements.sql',
    '0019_community_remediation_guards.sql',
    '0020_community_ag05_security_remediation.sql',
    '0021_match_read_cursor_filter_scope.sql',
  ]) db.exec(await readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8'));
  db.prepare(`INSERT INTO community_external_account_links (
    account_link_id, provider, subject, person_ref, status, evidence_ref, confirmed_by, valid_from, valid_until
  ) VALUES (?, 'steam', ?, ?, 'confirmed', ?, ?, ?, NULL)`).run(
    'link:policy-fixture-01', SUBJECT, PERSON, 'evidence:policy-fixture-01',
    'person:synthetic-confirmer-01', '2026-12-01T00:00:00.000Z',
  );
  db.prepare(`INSERT INTO community_roster_members (
    person_ref, revision, identity_status, membership_status, role_status, role_value
  ) VALUES (?, ?, 'confirmed', 'active', 'confirmed', ?)`).run(PERSON, revision, role);
  return db;
}

function storeFor(db, { now = NOW } = {}) {
  const database = d1Adapter(db);
  const community = createD1SteamCommunityReaders(database);
  const authorization = new ApprovedSteamSessionAuthorization();
  return {
    community,
    authorization,
    sessions: new D1SteamIdentityStore({ db: database, ...community, authorization, now: () => now }),
    matchAccess(nowValue = now) { return new SteamInternalMatchReadAccess(this.sessions, () => nowValue); },
  };
}

async function issue(sessions, community, expectedCommunityRevision = 'community-policy-r1') {
  const link = await community.accountLinks.resolveConfirmed({ provider: 'steam', subject: SUBJECT, at: NOW });
  assert.equal(link.status, 'confirmed');
  return sessions.issueSession({
    personRef: PERSON,
    provider: 'steam',
    subject: SUBJECT,
    authenticationMethod: 'steam-openid-2.0',
    identityRevision: link.identityRevision,
    expectedCommunityRevision,
    notAfter: NOW + 60_000,
  });
}

test('approved member session policy grants current internal match reads and binds policy, identity, and roster revisions', async () => {
  const db = await databaseWithMember();
  try {
    const f = storeFor(db);
    assert.equal(MAD_ACCESS_POLICY_REVISION, 'mad-access-policy-1.0');
    const issued = await issue(f.sessions, f.community);
    assert.equal(issued.status, 'issued');
    const principal = await f.sessions.resolveCurrentSession(issued.token, NOW + 1);
    assert.ok(principal);
    const context = { principalId: principal.principalId, sessionId: principal.sessionId };
    const access = f.matchAccess(NOW + 1);
    const list = await access.authorizeList(context);
    assert.equal(list.allowed, true);
    assert.equal(list.accessRevision, principal.accessRevision);
    assert.ok(list.fields.includes('result'));
    assert.ok(list.fields.includes('playerStatistics'));
    assert.deepEqual(await access.authorizeCard(context, 'match-canonical-01'), list);
    assert.deepEqual(await access.authorizeCards(context, ['match-canonical-01', '', 'match-canonical-02']), [list, { allowed: false, accessRevision: 'access-denied' }, list]);
    assert.deepEqual(await access.authorizeCard(context, ''), { allowed: false, accessRevision: 'access-denied' });

    // A change to the canonical membership revision makes the session's access revision stale.
    db.prepare('UPDATE community_roster_members SET revision = ? WHERE person_ref = ?')
      .run('community-policy-r2', PERSON);
    assert.deepEqual(await access.authorizeList(context), { allowed: false, accessRevision: 'access-denied' });
    assert.deepEqual(await access.authorizeCards(context, ['match-canonical-01']), [{ allowed: false, accessRevision: 'access-denied' }]);
    const persisted = db.prepare('SELECT revoked_at FROM access_sessions WHERE session_id = ?').get(principal.sessionId);
    assert.equal(persisted.revoked_at, NOW + 1);
  } finally { db.close(); }
});

test('candidate access and technical permission do not become match access; policy-managed roles fail closed', async () => {
  const candidateDb = await databaseWithMember('Candidate');
  try {
    const f = storeFor(candidateDb);
    const issued = await issue(f.sessions, f.community);
    assert.equal(issued.status, 'issued');
    const principal = await f.sessions.resolveCurrentSession(issued.token, NOW + 1);
    assert.ok(principal);
    assert.equal(principal.accessScope.system, 'public-card');
    assert.deepEqual(await f.matchAccess(NOW + 1).authorizeList({ principalId: principal.principalId, sessionId: principal.sessionId }), {
      allowed: false,
      accessRevision: principal.accessRevision,
    });
  } finally { candidateDb.close(); }

  const leadershipDb = await databaseWithMember('Vice-President');
  try {
    const f = storeFor(leadershipDb);
    const issued = await issue(f.sessions, f.community);
    assert.equal(issued.status, 'issued');
    const principal = await f.sessions.resolveCurrentSession(issued.token, NOW + 1);
    assert.ok(principal);
    assert.equal(principal.accessScope.system, 'policy-managed');
    assert.deepEqual(await f.matchAccess(NOW + 1).authorizeList({ principalId: principal.principalId, sessionId: principal.sessionId }), {
      allowed: false,
      accessRevision: principal.accessRevision,
    });
  } finally { leadershipDb.close(); }

  const technicalOnly = new SteamInternalMatchReadAccess({
    async resolveCurrentSessionForTrustedContext(context) {
      return {
        principalId: context.principalId,
        sessionId: context.sessionId,
        accessRevision: 'access-technical-only',
        accessScope: { system: 'policy-managed', technical: 'full', organizationalProcedures: 'separate', privateTelegram: 'policy-managed' },
      };
    },
  });
  assert.deepEqual(await technicalOnly.authorizeList({ principalId: 'person:x', sessionId: 'session:x' }), {
    allowed: false,
    accessRevision: 'access-technical-only',
  });
});

test('stale policy revision is revoked and an altered client identity cannot resolve a server session', async () => {
  const db = await databaseWithMember();
  try {
    const f = storeFor(db);
    const issued = await issue(f.sessions, f.community);
    assert.equal(issued.status, 'issued');
    const principal = await f.sessions.resolveCurrentSession(issued.token, NOW + 1);
    assert.ok(principal);
    db.prepare('UPDATE access_sessions SET access_revision = ? WHERE session_id = ?')
      .run('access-from-obsolete-policy', principal.sessionId);
    assert.deepEqual(await f.matchAccess(NOW + 2).authorizeList({ principalId: PERSON, sessionId: principal.sessionId }), {
      allowed: false,
      accessRevision: 'access-denied',
    });
    assert.equal(db.prepare('SELECT revoked_at FROM access_sessions WHERE session_id = ?').get(principal.sessionId).revoked_at, NOW + 2);

    assert.equal(await f.sessions.resolveCurrentSessionForTrustedContext({ principalId: 'person:attacker', sessionId: principal.sessionId }, NOW + 3), null);
  } finally { db.close(); }
});

test('C production binding exposes only existing Steam routes and shares its durable store with match Access', async () => {
  const db = await databaseWithMember();
  try {
    const binding = createD1SteamAccessBinding({
      db: d1Adapter(db),
      publicOrigin: 'https://mad.example',
      startPath: '/auth/steam',
      callbackPath: '/auth/steam/callback',
      successPath: '/matches',
      sessionCookieName: '__Host-mad_session',
      now: () => NOW,
    });
    assert.deepEqual(binding.binding.privateRoutes.paths, ['/auth/steam', '/auth/steam/callback', '/auth/steam/logout']);
    const issued = await issue(binding.binding.sessions, createD1SteamCommunityReaders(d1Adapter(db)));
    assert.equal(issued.status, 'issued');
    const principal = await binding.binding.sessions.resolveCurrentSession(issued.token, NOW + 1);
    assert.ok(principal);
    assert.equal((await binding.matchAccess.authorizeList({
      principalId: principal.principalId, sessionId: principal.sessionId,
    })).allowed, true);
  } finally { db.close(); }
});

test('C binding composes through the existing Worker entry with D1 session reads and current member revocation', async () => {
  const db = await databaseWithMember();
  try {
    const database = d1Adapter(db);
    const options = {
      publicOrigin: 'https://mad.example',
      startPath: '/auth/steam',
      callbackPath: '/auth/steam/callback',
      successPath: '/matches',
      sessionCookieName: '__Host-mad_session',
      now: () => NOW,
    };
    assert.throws(() => createD1SteamAccessComposition(database, { ...options, publicOrigin: 'http://mad.example' }), /configured HTTPS origin only/);

    const record = {
      matchId: 'match:synthetic-authorized-read',
      revision: 'match-r1',
      statisticalScope: 'eligible',
      playedAt: { status: 'confirmed', value: { instant: '2026-12-01T18:30:00Z', precision: 'date-time' }, evidenceRef: 'private-time-evidence' },
      matchDate: { status: 'confirmed', precision: 'date-time', instant: '2026-12-01T18:30:00Z', evidenceRef: 'private-date-evidence' },
      format: { status: 'confirmed', value: 'CS2', evidenceRef: 'private-format-evidence' },
      map: { status: 'confirmed', value: 'Synthetic Map', evidenceRef: 'private-map-evidence' },
      outcome: 'win', completeness: 'complete', statistics: 'eligible',
      teams: { status: 'unknown' },
      participants: [{ personId: PERSON, identityStatus: 'confirmed', teamId: null, teamAssignment: 'unknown', membershipAtMatch: 'confirmed' }],
      sourceAssociations: [],
    };
    db.prepare('INSERT INTO match_canonical_revisions(match_id, revision, expected_revision, record_json, evidence_ref) VALUES(?, ?, NULL, ?, ?)')
      .run(record.matchId, record.revision, JSON.stringify(record), 'private-revision-evidence');
    db.prepare('INSERT INTO match_canonical_records(match_id, revision, date_sort_key, record_json) VALUES(?, ?, ?, ?)')
      .run(record.matchId, record.revision, canonicalMatchRecencyKey(record), JSON.stringify(record));
    db.prepare('INSERT INTO match_participations(match_id, person_id) VALUES(?, ?)').run(record.matchId, PERSON);

    const composition = createD1SteamAccessComposition(database, options);
    const worker = createCloudflareApiWorker(() => composition.dependencies);
    const trustedIdentity = await createD1SteamCommunityReaders(database).accountLinks.resolveConfirmed({
      provider: 'steam', subject: SUBJECT, at: NOW,
    });
    assert.equal(trustedIdentity.status, 'confirmed');
    if (trustedIdentity.status !== 'confirmed') throw new Error('synthetic identity fixture was not confirmed');
    const session = await composition.access.binding.sessions.issueSession({
      personRef: PERSON, provider: 'steam', subject: SUBJECT, authenticationMethod: 'steam-openid-2.0',
      identityRevision: trustedIdentity.identityRevision, expectedCommunityRevision: 'community-policy-r1',
      notAfter: NOW + 60_000,
    });
    assert.equal(session.status, 'issued');
    if (session.status !== 'issued') throw new Error('confirmed Member did not receive a test D1 session');

    const health = await worker.fetch(new Request('https://worker.invalid/health'), { DB: database });
    assert.equal(health.status, 200);
    const openIdStart = await worker.fetch(new Request('https://mad.example/auth/steam'), { DB: database });
    assert.equal(openIdStart.status, 303, 'the existing OpenID start route remains mounted without following its provider redirect');
    assert.match(openIdStart.headers.get('location') ?? '', /^https:\/\/steamcommunity\.com\/openid\/login\?/);

    const request = () => worker.fetch(new Request('https://worker.invalid/api/matches?limit=10', {
      headers: { cookie: `__Host-mad_session=${session.token}` },
    }), { DB: database });
    const forgedIdentity = await worker.fetch(new Request('https://worker.invalid/api/matches?limit=10', {
      headers: { 'x-mad-principal': PERSON, 'x-mad-role': 'President' },
    }), { DB: database });
    assert.equal(forgedIdentity.status, 403, 'request identity and role hints cannot replace a server session');
    const allowed = await request();
    assert.equal(allowed.status, 200);
    assert.match(allowed.headers.get('cache-control') ?? '', /no-store/);
    const body = await allowed.json();
    assert.equal(body.items.length, 1, JSON.stringify(body));
    assert.equal(body.items[0].result, 'win');

    db.prepare('UPDATE community_roster_members SET membership_status = ?, revision = ? WHERE person_ref = ?')
      .run('former', 'community-policy-r2', PERSON);
    const revoked = await request();
    assert.equal(revoked.status, 403);
    assert.deepEqual(await revoked.json(), { error: 'restricted' });
    assert.match(revoked.headers.get('cache-control') ?? '', /no-store/);
  } finally { db.close(); }
});

test('ordinary Worker entry completes controlled OpenID callback, and serves authorized match and canonical roster reads until membership revocation', async () => {
  const db = await databaseWithMember();
  const originalFetch = globalThis.fetch;
  const originalDateNow = Date.now;
  const providerCalls = [];
  const assetRequests = [];
  Date.now = () => NOW;
  globalThis.fetch = async (url, init) => {
    providerCalls.push({ url, mode: new URLSearchParams(init.body).get('openid.mode') });
    assert.equal(url, STEAM_OPENID_ENDPOINT);
    assert.equal(init.method, 'POST');
    assert.equal(init.redirect, 'manual', 'legacy Workers must not follow provider redirects');
    return new Response(`ns:${OPENID_2_NAMESPACE}\nis_valid:true\n`, {
      status: 200, headers: { 'content-type': 'text/plain' },
    });
  };
  try {
    db.prepare(`INSERT INTO community_roster_members (
      person_ref, revision, identity_status, membership_status, role_status, role_value
    ) VALUES (?, ?, 'confirmed', 'active', 'unknown', NULL)`).run('person:policy-fixture-02', 'community-policy-r1');
    db.prepare(`INSERT INTO community_nickname_periods (
      nickname_period_id, person_ref, nickname, status, source_kind, start_status, effective_from,
      effective_from_evidence_ref, end_status, effective_until, end_evidence_ref, evidence_ref,
      identity_link_evidence_ref, confirmed_by, confirmed_at
    ) VALUES (?, ?, ?, 'confirmed', 'roster-entry', 'unknown', NULL, NULL, 'open', NULL, NULL, ?, ?, ?, ?)`)
      .run('nickname-period:synthetic-01', PERSON, 'Canonical Current Nick',
        'proof:nickname', 'proof:identity-link', 'person:synthetic-president', new Date(NOW).toISOString());
    const database = d1Adapter(db);
    const sessionCookieName = '__Host-mad_session';
    const worker = productionWorker;
    const previewFetch = request => fetchPublicPreview(request, bindings);
    const html = await readFile(new URL('../apps/web/index.html', import.meta.url), 'utf8');
    const bindings = {
      DB: database,
      ASSETS: {
        async fetch(request) {
          assetRequests.push(new URL(request.url).pathname);
          return new Response(html, { headers: {
            'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=3600', etag: '"cached-shell"',
          } });
        },
      },
      MAD_ISOLATED_WEB_ENABLED: 'true',
      MAD_PUBLIC_ORIGIN: 'https://mad.example',
      MAD_STEAM_START_PATH: '/auth/steam/start',
      MAD_STEAM_CALLBACK_PATH: '/auth/steam/callback',
      MAD_STEAM_SUCCESS_PATH: '/',
      MAD_SESSION_COOKIE_NAME: sessionCookieName,
    };
    const missingConfiguration = { DB: database, ASSETS: bindings.ASSETS };
    const noConfigHealth = await worker.fetch(new Request('https://mad.example/health'), missingConfiguration);
    assert.equal(noConfigHealth.status, 200, 'the unconfigured default Worker remains health-only');
    assert.equal((await worker.fetch(new Request('https://mad.example/ready'), missingConfiguration)).status, 503);
    assert.equal((await worker.fetch(new Request('https://mad.example/api/matches?limit=10'), missingConfiguration)).status, 503);
    const noConfigShell = await worker.fetch(new Request('https://mad.example/'), missingConfiguration);
    assert.notEqual(noConfigShell.status, 200, 'the unconfigured default Worker does not serve the HTML shell');
    assert.deepEqual(assetRequests, [], 'unconfigured bindings cannot reach static assets');

    const apiOnlyBindings = { ...bindings, ASSETS: undefined, MAD_ISOLATED_WEB_ENABLED: undefined };
    const apiOnlyReady = await worker.fetch(new Request('https://mad.example/ready'), apiOnlyBindings);
    assert.equal(apiOnlyReady.status, 200, 'valid D1/Steam bindings compose the ordinary Worker without the isolated web opt-in');
    const apiOnlyDenied = await worker.fetch(new Request('https://mad.example/api/matches?limit=10'), apiOnlyBindings);
    assert.equal(apiOnlyDenied.status, 403, 'ordinary Worker API is mounted and denies an anonymous request');
    const apiOnlyShell = await worker.fetch(new Request('https://mad.example/'), apiOnlyBindings);
    assert.notEqual(apiOnlyShell.status, 200, 'valid API bindings alone do not serve assets or HTML');
    assert.deepEqual(assetRequests, [], 'assets are reachable only in isolated web mode');

    const record = {
      matchId: 'match:synthetic-openid-read', revision: 'match-openid-r1', statisticalScope: 'eligible',
      playedAt: { status: 'confirmed', value: { instant: '2026-12-01T18:30:00Z', precision: 'date-time' }, evidenceRef: 'private-time-evidence' },
      matchDate: { status: 'confirmed', precision: 'date-time', instant: '2026-12-01T18:30:00Z', evidenceRef: 'private-date-evidence' },
      format: { status: 'confirmed', value: 'CS2', evidenceRef: 'private-format-evidence' },
      map: { status: 'confirmed', value: 'Synthetic Map', evidenceRef: 'private-map-evidence' },
      outcome: 'win', completeness: 'complete', statistics: 'eligible', teams: { status: 'unknown' },
      participants: [{ personId: PERSON, identityStatus: 'confirmed', teamId: null, teamAssignment: 'unknown', membershipAtMatch: 'confirmed',
        membershipPeriods: [{ startsAt: { status: 'confirmed', precision: 'day', day: '2022-01-01', evidenceRef: 'private-membership-proof' }, endsAt: null }] }],
      sourceAssociations: [],
    };
    db.prepare('INSERT INTO match_canonical_revisions(match_id, revision, expected_revision, record_json, evidence_ref) VALUES(?, ?, NULL, ?, ?)')
      .run(record.matchId, record.revision, JSON.stringify(record), 'private-revision-evidence');
    db.prepare('INSERT INTO match_canonical_records(match_id, revision, date_sort_key, record_json) VALUES(?, ?, ?, ?)')
      .run(record.matchId, record.revision, canonicalMatchRecencyKey(record), JSON.stringify(record));
    db.prepare('INSERT INTO match_participations(match_id, person_id) VALUES(?, ?)').run(record.matchId, PERSON);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM access_sessions').get().count, 0, 'no session is pre-seeded');

    const health = await worker.fetch(new Request('https://mad.example/health'), bindings);
    assert.equal(health.status, 200);
    const ready = await worker.fetch(new Request('https://mad.example/ready'), bindings);
    assert.equal(ready.status, 200);
    assert.deepEqual(await ready.json(), { status: 'ready' });
    const shell = await worker.fetch(new Request('https://mad.example/'), bindings);
    assert.equal(shell.status, 200);
    assert.match(shell.headers.get('cache-control') ?? '', /no-store/);
    assert.equal(shell.headers.get('etag'), null, 'the transformed HTML cannot reuse the static cache validator');
    assert.deepEqual(assetRequests, ['/public-card.html'], 'anonymous root requests receive the standalone public card');
    const shellText = await shell.text();
    const bootstrap = shellText.match(/<script id="mad-runtime-bootstrap" type="application\/json">([^<]*)<\/script>/);
    assert.ok(bootstrap, 'the shell receives a non-executable JSON bootstrap');
    assert.deepEqual(JSON.parse(bootstrap[1]), { publicOrigin: 'https://mad.example', steamStartPath: '/auth/steam/start', steamLogoutPath: '/auth/steam/logout' });
    assert.doesNotMatch(shellText, new RegExp(PERSON), 'HTML contains no protected identity data');
    assert.equal(shell.headers.get('set-cookie'), null);
    const previewShell = await previewFetch(new Request('https://mad.example/'));
    assert.equal(previewShell.status, 200, 'isolated Preview serves the existing application shell');
    assert.match(await previewShell.text(), /mad-runtime-bootstrap/);
    const requestFlagShell = await worker.fetch(new Request('https://mad.example/?steamStartPath=/forged'), bindings);
    const requestFlagText = await requestFlagShell.text();
    const requestFlagBootstrap = requestFlagText.match(/<script id="mad-runtime-bootstrap" type="application\/json">([^<]*)<\/script>/);
    assert.deepEqual(JSON.parse(requestFlagBootstrap[1]), { publicOrigin: 'https://mad.example', steamStartPath: '/auth/steam/start', steamLogoutPath: '/auth/steam/logout' }, 'request query cannot override the trusted origin or routes');
    const crossOriginShell = await worker.fetch(new Request('https://attacker.example/'), bindings);
    assert.notEqual(crossOriginShell.status, 200);
    assert.deepEqual(assetRequests, ['/public-card.html', '/public-card.html', '/public-card.html'], 'cross-origin requests cannot reach the asset binding');

    const beforeLogin = await worker.fetch(new Request('https://mad.example/api/matches?limit=10', {
      headers: { 'x-mad-principal': PERSON, 'x-mad-role': 'President' },
    }), bindings);
    assert.equal(beforeLogin.status, 403, 'client identity claims do not create a principal');
    const rosterBeforeLogin = await worker.fetch(new Request('https://mad.example/api/roster'), bindings);
    assert.equal(rosterBeforeLogin.status, 403, 'the canonical roster is unavailable without a current trusted session');
    assert.deepEqual(await rosterBeforeLogin.json(), { error: 'restricted' }, 'anonymous callers receive no nickname data');
    const previewBeforeLogin = await previewFetch(new Request('https://mad.example/api/matches?limit=10'));
    assert.equal(previewBeforeLogin.status, 403, 'the isolated Preview API still rejects guests');
    assert.deepEqual(await previewBeforeLogin.json(), { error: 'restricted' });

    const start = await previewFetch(new Request('https://mad.example/auth/steam/start'));
    assert.equal(start.status, 303);
    const providerRedirect = new URL(start.headers.get('location'));
    assert.equal(providerRedirect.origin, 'https://steamcommunity.com');
    assert.equal(providerRedirect.searchParams.get('openid.mode'), 'checkid_setup');
    const returnTo = providerRedirect.searchParams.get('openid.return_to');
    assert.ok(returnTo);
    const stateCookie = (start.headers.get('set-cookie') ?? '').split(';', 1)[0];
    assert.match(stateCookie, /^__Host-mad_steam_state=[A-Za-z0-9_-]{43}$/);

    const callback = new URL(returnTo);
    const openIdAssertion = {
      'openid.ns': OPENID_2_NAMESPACE,
      'openid.mode': 'id_res',
      'openid.op_endpoint': STEAM_OPENID_ENDPOINT,
      'openid.claimed_id': `https://steamcommunity.com/openid/id/${SUBJECT}`,
      'openid.identity': `https://steamcommunity.com/openid/id/${SUBJECT}`,
      'openid.return_to': returnTo,
      'openid.response_nonce': `${new Date(NOW).toISOString().replace(/\.\d{3}Z$/, 'Z')}nonce-worker-callback`,
      'openid.assoc_handle': 'synthetic-association',
      'openid.signed': 'op_endpoint,claimed_id,identity,return_to,response_nonce',
      'openid.sig': 'synthetic-provider-assertion',
    };
    const loginAnotherSession = async (targetWorker, suffix) => {
      const nextStart = await targetWorker.fetch(new Request('https://mad.example/auth/steam/start'), bindings);
      assert.equal(nextStart.status, 303);
      const nextReturnTo = new URL(nextStart.headers.get('location')).searchParams.get('openid.return_to');
      const nextStateCookie = (nextStart.headers.get('set-cookie') ?? '').split(';', 1)[0];
      assert.ok(nextReturnTo);
      const nextCallback = new URL(nextReturnTo);
      const nextAssertion = {
        ...openIdAssertion,
        'openid.return_to': nextReturnTo,
        'openid.response_nonce': `${new Date(NOW).toISOString().replace(/\.\d{3}Z$/, 'Z')}${suffix}`,
      };
      for (const [key, value] of Object.entries(nextAssertion)) nextCallback.searchParams.set(key, value);
      const nextFinish = await targetWorker.fetch(new Request(nextCallback, { headers: { cookie: nextStateCookie } }), bindings);
      assert.equal(nextFinish.status, 303);
      const nextCookies = nextFinish.headers.getSetCookie?.() ?? [nextFinish.headers.get('set-cookie') ?? ''];
      const nextCookie = nextCookies.find(cookie => cookie.startsWith(`${sessionCookieName}=`))?.split(';', 1)[0];
      assert.ok(nextCookie);
      return nextCookie;
    };
    for (const [key, value] of Object.entries(openIdAssertion)) callback.searchParams.set(key, value);
    const finish = await previewFetch(new Request(callback, { headers: { cookie: stateCookie } }));
    assert.equal(finish.status, 303);
    assert.equal(finish.headers.get('location'), 'https://mad.example/');
    const responseCookies = finish.headers.getSetCookie?.() ?? [finish.headers.get('set-cookie') ?? ''];
    const sessionCookie = responseCookies.find(cookie => cookie.startsWith(`${sessionCookieName}=`))?.split(';', 1)[0];
    assert.ok(sessionCookie, 'ordinary callback issued the Secure HttpOnly D1 session cookie');
    assert.ok((finish.headers.get('set-cookie') ?? '').includes('__Host-mad_steam_state=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0'));
    const savedSession = db.prepare('SELECT token_digest, revoked_at FROM access_sessions').get();
    assert.equal(typeof savedSession.token_digest, 'string');
    assert.equal(savedSession.revoked_at, null);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM access_sessions').get().count, 1);
    assert.deepEqual(providerCalls, [{ url: STEAM_OPENID_ENDPOINT, mode: 'check_authentication' }]);

    const listWithCookie = () => worker.fetch(new Request('https://mad.example/api/matches?limit=10', {
      headers: { cookie: sessionCookie },
    }), bindings);
    const previewMatches = await previewFetch(new Request('https://mad.example/api/matches?limit=10', {
      headers: { cookie: sessionCookie },
    }));
    assert.equal(previewMatches.status, 200, 'Preview uses the existing server-owned session and match Access policy');
    assert.equal((await previewMatches.json()).items.length, 1);
    const ordinaryAuthorized = await worker.fetch(new Request('https://mad.example/api/matches?limit=10', {
      headers: { cookie: sessionCookie },
    }), apiOnlyBindings);
    assert.equal(ordinaryAuthorized.status, 200, 'the ordinary default Worker uses the same server-owned D1 session and Access readers');
    assert.match(ordinaryAuthorized.headers.get('cache-control') ?? '', /no-store/);
    const ordinaryRoster = await worker.fetch(new Request('https://mad.example/api/roster', { headers: { cookie: sessionCookie } }), apiOnlyBindings);
    assert.equal(ordinaryRoster.status, 200, 'the default Worker exposes the canonical D1 roster through current Steam Access');
    assert.match(ordinaryRoster.headers.get('cache-control') ?? '', /no-store/);
    const rosterBody = await ordinaryRoster.json();
    assert.equal(rosterBody.items.length, 2);
    const memberRow = rosterBody.items.find(row => row.role === 'Member');
    const unknownRoleRow = rosterBody.items.find(row => row.role === null);
    assert.ok(memberRow, 'the current canonical organizational role is displayed');
    assert.ok(unknownRoleRow, 'an unknown role remains unknown instead of being inferred');
    assert.equal(memberRow.nickname, 'Canonical Current Nick', 'the D1 canonical confirmed nickname reaches the authorized Worker roster');
    assert.equal(unknownRoleRow.nickname, null, 'an identity without a confirmed NickPeriod remains unknown');
    assert.match(memberRow.profileRef, /^[0-9a-f-]{36}$/i, 'profile navigation uses the existing opaque reference');
    assert.match(unknownRoleRow.profileRef, /^[0-9a-f-]{36}$/i);
    assert.equal(rosterBody.items.some(row => Object.hasOwn(row, 'personId')), false, 'internal person IDs never reach the response');
    assert.equal(JSON.stringify(rosterBody).includes(PERSON), false);
    assert.doesNotMatch(JSON.stringify(rosterBody), /proof:|person:synthetic-president|nickname-period:/,
      'the roster response excludes nickname actor, evidence and storage references');
    const rosterProfile = await worker.fetch(new Request(`https://mad.example/api/roster/profiles/${encodeURIComponent(memberRow.profileRef)}?period=all`, {
      headers: { cookie: sessionCookie },
    }), apiOnlyBindings);
    assert.equal(rosterProfile.status, 200, 'the existing authorized profile application serves the roster-linked profile');
    const rosterProfileBody = await rosterProfile.json();
    assert.equal(rosterProfileBody.role, 'Member');
    assert.equal(rosterProfileBody.nickname, 'Canonical Current Nick', 'the same authorized current projection reaches the existing profile screen');
    assert.deepEqual(rosterProfileBody.history, [{
      date: { status: 'confirmed', precision: 'date-time', instant: '2026-12-01T18:30:00.000Z' },
      result: 'win', map: { status: 'confirmed', name: 'Synthetic Map' },
    }]);
    assert.equal(JSON.stringify(rosterProfileBody).includes(PERSON), false);
    assert.doesNotMatch(JSON.stringify(rosterProfileBody), /proof:|person:synthetic-president|nickname-period:/,
      'profile projection excludes nickname evidence and actor references');
    db.prepare('UPDATE community_roster_members SET membership_status = ?, revision = ? WHERE person_ref = ?')
      .run('former', 'community-policy-r2', 'person:policy-fixture-02');
    const updatedRoster = await worker.fetch(new Request('https://mad.example/api/roster', { headers: { cookie: sessionCookie } }), apiOnlyBindings);
    assert.equal(updatedRoster.status, 200);
    assert.equal((await updatedRoster.json()).items.length, 1, 'current membership removal disappears from the live roster read');
    const allowed = await listWithCookie();
    assert.equal(allowed.status, 200);
    assert.match(allowed.headers.get('cache-control') ?? '', /no-store/);
    const body = await allowed.json();
    assert.equal(body.items.length, 1);
    assert.equal(body.items[0].result, 'win');
    const deniedWrite = await worker.fetch(new Request('https://mad.example/api/matches', {
      method: 'POST', headers: { cookie: sessionCookie, 'content-type': 'application/json' }, body: '{}',
    }), bindings);
    assert.equal(deniedWrite.status, 405, 'composition remains read-only');

    const otherSessionCookie = await loginAnotherSession(worker, 'nonce-worker-other-session');
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM access_sessions WHERE revoked_at IS NULL').get().count, 2);
    const logout = await previewFetch(new Request('https://mad.example/auth/steam/logout', {
      method: 'POST', headers: { origin: 'https://mad.example', 'sec-fetch-site': 'same-origin', cookie: sessionCookie },
    }));
    assert.equal(logout.status, 204, 'only the server-confirmed current session receives success');
    assert.match(logout.headers.get('cache-control') ?? '', /no-store/);
    assert.match(logout.headers.get('set-cookie') ?? '', new RegExp(`${sessionCookieName}=; Path=\\/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`));
    const oldToken = sessionCookie.slice(sessionCookie.indexOf('=') + 1);
    const firstSessionRow = db.prepare('SELECT session_id, revoked_at FROM access_sessions WHERE token_digest = ?')
      .get(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(oldToken)).then(bytes => Buffer.from(bytes).toString('hex')));
    assert.equal(firstSessionRow?.revoked_at, NOW, 'the current D1 session was durably marked revoked');
    const previewAfterLogout = await previewFetch(new Request('https://mad.example/api/matches?limit=10', {
      headers: { cookie: sessionCookie },
    }));
    assert.equal(previewAfterLogout.status, 403, 'logout immediately removes Preview access to protected reads');

    const restartedWorker = createCloudflareApiWorker(workerBindings => createD1SteamAccessComposition(workerBindings.DB, {
      publicOrigin: 'https://mad.example', startPath: '/auth/steam/start', callbackPath: '/auth/steam/callback',
      successPath: '/', sessionCookieName, now: () => NOW,
    }).dependencies);
    const restartBindings = { ...bindings };
    const oldCookieAfterRestart = await restartedWorker.fetch(new Request('https://mad.example/api/matches?limit=10', {
      headers: { cookie: sessionCookie },
    }), restartBindings);
    assert.equal(oldCookieAfterRestart.status, 403, 'the revoked cookie cannot access protected data after Worker restart');
    const otherSessionAfterRestart = await restartedWorker.fetch(new Request('https://mad.example/api/matches?limit=10', {
      headers: { cookie: otherSessionCookie },
    }), restartBindings);
    assert.equal(otherSessionAfterRestart.status, 200, 'signing out one device leaves another current session active');
    const freshSessionCookie = await loginAnotherSession(restartedWorker, 'nonce-worker-relogin');
    const signedInAgain = await restartedWorker.fetch(new Request('https://mad.example/api/matches?limit=10', {
      headers: { cookie: freshSessionCookie },
    }), restartBindings);
    assert.equal(signedInAgain.status, 200, 'a new controlled Steam callback can establish a fresh session after sign out');

    db.prepare('UPDATE community_roster_members SET membership_status = ?, revision = ? WHERE person_ref = ?')
      .run('former', 'community-policy-r2', PERSON);
    const revoked = await restartedWorker.fetch(new Request('https://mad.example/api/matches?limit=10', { headers: { cookie: otherSessionCookie } }), restartBindings);
    assert.equal(revoked.status, 403);
    assert.deepEqual(await revoked.json(), { error: 'restricted' });
    assert.match(revoked.headers.get('cache-control') ?? '', /no-store/);
    const revokedRoster = await restartedWorker.fetch(new Request('https://mad.example/api/roster', { headers: { cookie: otherSessionCookie } }), restartBindings);
    assert.equal(revokedRoster.status, 403, 'current membership removal also removes the canonical roster after the session store is reopened');
    assert.deepEqual(await revokedRoster.json(), { error: 'restricted' });
    assert.notEqual(db.prepare('SELECT revoked_at FROM access_sessions').get().revoked_at, null);
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalDateNow;
    db.close();
  }
});

test('default Worker readiness is fail-closed until mounted D1 Identity, Community, Match, and Lobby schema exists', async () => {
  const db = new DatabaseSync(':memory:');
  const bindings = {
    DB: d1Adapter(db),
    MAD_PUBLIC_ORIGIN: 'https://mad.example',
    MAD_STEAM_START_PATH: '/auth/steam/start',
    MAD_STEAM_CALLBACK_PATH: '/auth/steam/callback',
    MAD_STEAM_SUCCESS_PATH: '/',
    MAD_SESSION_COOKIE_NAME: '__Host-mad_session',
  };
  try {
    const health = await productionWorker.fetch(new Request('https://mad.example/health'), bindings);
    assert.equal(health.status, 200, 'liveness is independent of schema readiness');
    const emptyReady = await productionWorker.fetch(new Request('https://mad.example/ready'), bindings);
    assert.equal(emptyReady.status, 503, 'a valid D1 handle alone does not mark the application ready');
    assert.deepEqual(await emptyReady.json(), { status: 'not_ready' });
    assert.match(emptyReady.headers.get('cache-control') ?? '', /no-store/);

    for (const name of [
      '0001_foundation_event_receipts.sql',
      '0002_matches_d1_core.sql',
      '0003_matches_read_view_revision.sql',
      '0004_identity_sessions.sql',
      '0005_community_identity_reads.sql',
      '0010_community_lobby_play_intents.sql',
    ]) db.exec(await readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8'));

    const missingNicknameSchema = await productionWorker.fetch(new Request('https://mad.example/ready'), bindings);
    assert.equal(missingNicknameSchema.status, 503, 'the Worker does not report ready before the canonical nickname reader schema is mounted');
    for (const name of [
      '0011_community_nickname_periods.sql',
      '0012_community_charter_revisions.sql',
      '0013_community_media_items.sql',
      '0014_community_assembly_threads.sql',
      '0015_community_chronicle_entries.sql',
      '0016_community_admin_controls.sql',
      '0017_community_lobby_invitations.sql',
      '0018_community_achievements.sql',
      '0019_community_remediation_guards.sql',
      '0020_community_ag05_security_remediation.sql',
    ]) db.exec(await readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8'));
    const readyResponse = await productionWorker.fetch(new Request('https://mad.example/ready'), bindings);
    assert.equal(readyResponse.status, 200, 'readiness follows the schema consumed by the real default adapters');
    assert.deepEqual(await readyResponse.json(), { status: 'ready' });
    const noSession = await productionWorker.fetch(new Request('https://mad.example/api/matches?limit=10'), bindings);
    assert.equal(noSession.status, 403, 'a ready Worker still denies protected reads without a server-owned session');
    assert.match(noSession.headers.get('cache-control') ?? '', /no-store/);
  } finally { db.close(); }
});

test('public Preview mounts only the existing Steam start route behind the isolated server binding', async () => {
  const db = await databaseWithMember();
  const assets = { async fetch() { return new Response('public asset'); } };
  const base = {
    DB: d1Adapter(db), ASSETS: assets,
    MAD_PUBLIC_ORIGIN: 'https://mad.example',
    MAD_STEAM_START_PATH: '/auth/steam/start',
    MAD_STEAM_CALLBACK_PATH: '/auth/steam/callback',
    MAD_STEAM_SUCCESS_PATH: '/',
    MAD_SESSION_COOKIE_NAME: '__Host-mad_session',
  };
  try {
    const unconfigured = await fetchPublicPreview(new Request('https://mad.example/auth/steam/start'), base);
    assert.equal(unconfigured.status, 503, 'the public Preview cannot start authentication without the isolated opt-in');
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM steam_sign_in_states').get().count, 0);

    const mounted = await fetchPublicPreview(new Request('https://mad.example/auth/steam/start'), {
      ...base, MAD_ISOLATED_WEB_ENABLED: 'true',
    });
    assert.equal(mounted.status, 303, 'the existing D1 Steam adapter handles the exact configured start route');
    assert.match(mounted.headers.get('location') ?? '', /^https:\/\/steamcommunity\.com\/openid\/login\?/);
    assert.match(mounted.headers.get('set-cookie') ?? '', /HttpOnly; Secure; SameSite=Lax/);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM steam_sign_in_states').get().count, 1);

    const unrelatedWrite = await fetchPublicPreview(new Request('https://mad.example/api/private', { method: 'POST' }), {
      ...base, MAD_ISOLATED_WEB_ENABLED: 'true',
    });
    assert.equal(unrelatedWrite.status, 404, 'mutating API requests reach the authenticated Worker and remain unavailable when no route is mounted');
  } finally { db.close(); }
});
