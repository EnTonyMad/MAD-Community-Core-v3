import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { chromium } from 'playwright';
import defaultApiWorker from '../apps/api/src/index.ts';
import { createCloudflareApiWorker, createD1SteamAccessComposition, createD1SteamMatchComposition } from '../apps/api/src/index.ts';
import { canonicalMatchRecencyKey } from '../modules/matches/src/application.ts';
import { createD1SteamCommunityReaders } from '../modules/community/src/persistence/d1-steam-readers.ts';
import { createSyntheticCommunityLifeContent } from '../modules/community/src/community-life-synthetic-content.ts';

const NOW = Date.parse('2026-12-15T10:00:00Z');
const SESSION_COOKIE = '__Host-mad_session';
const STEAM_SUBJECT = '76561198000000001';
const PERSON_REF = 'server-resolved-person';
const SECOND_PERSON_REF = 'second-synthetic-player';
const TECHNICAL_STEAM_SUBJECT = '76561198000000002';
const TECHNICAL_PERSON_REF = 'technical-only-principal';

function matchRecord() {
  return {
    matchId: 'canonical-match-private-d1-test',
    revision: 'match-revision-r1',
    statisticalScope: 'eligible',
    playedAt: { status: 'confirmed', value: { instant: '2026-12-01T18:30:00Z', precision: 'date-time' }, evidenceRef: 'private-time-evidence' },
    matchDate: { status: 'confirmed', precision: 'date-time', instant: '2026-12-01T18:30:00Z', evidenceRef: 'private-date-evidence' },
    format: { status: 'confirmed', value: 'CS2', evidenceRef: 'private-format-evidence' },
    map: { status: 'confirmed', value: 'Synthetic Map', evidenceRef: 'private-map-evidence' },
    outcome: 'unknown',
    completeness: 'incomplete',
    statistics: 'unknown',
    teams: { status: 'unknown' },
    participants: [{ personId: 'canonical-person-private-d1-test', identityStatus: 'confirmed', teamId: 'team-private', teamAssignment: 'confirmed', membershipAtMatch: 'confirmed' }],
    sourceAssociations: [],
  };
}

function canonicalAnalyticsMatch({ matchId, outcome, killsA, killsB, excluded = false, duplicateSourceAssociation = false }) {
  const date = '2026-12-10T18:30:00.000Z';
  const evidence = `evidence:${matchId}`;
  const participant = (personId, nickname, kills) => ({
    personId,
    identityStatus: 'confirmed',
    teamId: 'team-analytics-mad',
    teamAssignment: 'confirmed',
    membershipAtMatch: 'confirmed',
    currentMadNickname: { status: 'confirmed', value: nickname, evidenceRef: `${evidence}:${personId}:nickname` },
    membershipPeriods: [{
      startsAt: { status: 'confirmed', precision: 'date-time', instant: '2020-01-01T00:00:00.000Z', evidenceRef: 'evidence:membership-start' },
      endsAt: null,
    }],
    statistics: { kills, deaths: 5, assists: 3, damage: 500, roundsPlayed: 20, headshotKills: 2 },
  });
  const association = (sourceId, sourceRecordId) => ({
    sourceId,
    sourceRecordId,
    sourceRecordVersion: 'v1',
    payloadDigest: `sha256:${'a'.repeat(64)}`,
  });
  return {
    matchId,
    revision: `revision-${matchId}`,
    statisticalScope: excluded ? 'excluded' : 'eligible',
    playedAt: { status: 'confirmed', value: { instant: date, precision: 'date-time' }, evidenceRef: `${evidence}:time` },
    matchDate: { status: 'confirmed', precision: 'date-time', instant: date, evidenceRef: `${evidence}:date` },
    format: { status: 'confirmed', value: 'CS2', evidenceRef: `${evidence}:format` },
    map: { status: 'confirmed', value: 'de_mirage', evidenceRef: `${evidence}:map` },
    outcome,
    completeness: excluded || outcome === 'unknown' ? 'incomplete' : 'complete',
    statistics: excluded ? 'excluded' : outcome === 'unknown' ? 'unknown' : 'eligible',
    teams: { status: 'confirmed', value: [
      { teamId: 'team-analytics-mad', rosterSize: 5, displayName: { status: 'confirmed', value: 'MAD', evidenceRef: `${evidence}:team-mad` } },
      { teamId: 'team-analytics-opponent', rosterSize: 5, displayName: { status: 'confirmed', value: 'Opponent', evidenceRef: `${evidence}:team-opponent` } },
    ], evidenceRef: `${evidence}:teams` },
    concession: excluded ? { status: 'confirmed', teamId: 'team-analytics-opponent' } : { status: 'unknown' },
    participants: [participant(PERSON_REF, 'Player A', killsA), participant(SECOND_PERSON_REF, 'Player B', killsB)],
    sourceAssociations: duplicateSourceAssociation
      ? [association('source-synthetic-a', `${matchId}-a`), association('source-synthetic-b', `${matchId}-b`)]
      : [association('source-synthetic-a', `${matchId}-a`)],
  };
}

async function applyMigration(database, source) {
  const statements = source.trim().split(/;(?=\s*(?:CREATE|INSERT)\b)/i).map(statement => statement.trim()).filter(Boolean);
  for (const statement of statements) await database.prepare(statement).run();
}

async function startWorkerUiServer(worker, getBindings) {
  const webRoot = resolve(fileURLToPath(new URL('../apps/web/dist/', import.meta.url)));
  const contentTypes = new Map([['.html', 'text/html; charset=utf-8'], ['.js', 'text/javascript; charset=utf-8'], ['.css', 'text/css; charset=utf-8'], ['.svg', 'image/svg+xml'], ['.woff2', 'font/woff2']]);
  const server = createServer(async (incoming, outgoing) => {
    try {
      const url = new URL(incoming.url ?? '/', 'http://127.0.0.1');
      if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
        const headers = new Headers();
        for (const [name, value] of Object.entries(incoming.headers)) {
          if (Array.isArray(value)) for (const item of value) headers.append(name, item);
          else if (value !== undefined) headers.set(name, value);
        }
        const chunks = [];
        if (!['GET', 'HEAD'].includes(incoming.method ?? 'GET')) for await (const chunk of incoming) chunks.push(Buffer.from(chunk));
        const body = Buffer.concat(chunks);
        const request = new Request(`https://worker.invalid${url.pathname}${url.search}`, {
          method: incoming.method ?? 'GET', headers, ...(body.length ? { body, duplex: 'half' } : {}),
        });
        const response = await worker.fetch(request, getBindings());
        outgoing.writeHead(response.status, Object.fromEntries(response.headers.entries()));
        outgoing.end(Buffer.from(await response.arrayBuffer()));
        return;
      }
      const requested = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
      let filename = resolve(webRoot, `.${requested}`);
      if (!filename.startsWith(`${webRoot}${process.platform === 'win32' ? '\\' : '/'}`)) { outgoing.writeHead(404); outgoing.end(); return; }
      try { if ((await stat(filename)).isDirectory()) filename = join(filename, 'index.html'); }
      catch { filename = join(webRoot, 'index.html'); }
      outgoing.writeHead(200, { 'content-type': contentTypes.get(extname(filename)) ?? 'application/octet-stream', 'x-content-type-options': 'nosniff' });
      outgoing.end(await readFile(filename));
    } catch {
      outgoing.writeHead(500, { 'content-type': 'application/json', 'cache-control': 'private, no-store' });
      outgoing.end('{"error":"test_worker_failure"}');
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Worker UI server did not bind a local TCP port');
  return { server, url: `http://127.0.0.1:${address.port}` };
}

test('Cloudflare Worker composes D1 match and Lobby flows with current session Access', { timeout: 30000 }, async t => {
  const resourcePersistencePath = await mkdtemp(join(tmpdir(), 'mad-api-worker-d1-'));
  let miniflare;
  let uiServer;
  let browser;
  let browserPage;
  const lobbyMutations = [];
  t.after(async () => {
    await browser?.close();
    if (uiServer) {
      const closed = new Promise((resolve, reject) => uiServer.server.close(error => error ? reject(error) : resolve()));
      uiServer.server.closeAllConnections();
      await closed;
    }
    await miniflare?.dispose();
    await rm(resourcePersistencePath, { recursive: true, force: true });
  });
  try {
  const startMiniflare = () => new Miniflare(convertV4MiniflareOptions({
    workers: [{
      name: 'mad-api-worker-d1-read-test',
      modules: true,
      script: 'export default { fetch() { return new Response("local-d1-test"); } };',
      d1Databases: { DB: 'mad-api-worker-d1-synthetic-id' },
    }],
    resourcePersistencePath,
  }));
  miniflare = startMiniflare();
  let database = await miniflare.getD1Database('DB');
  const foundationMigration = await readFile(new URL('../migrations/0001_foundation_event_receipts.sql', import.meta.url), 'utf8');
  const matchesMigration = await readFile(new URL('../migrations/0002_matches_d1_core.sql', import.meta.url), 'utf8');
  const identityMigration = await readFile(new URL('../migrations/0004_identity_sessions.sql', import.meta.url), 'utf8');
  const communityMigration = await readFile(new URL('../migrations/0005_community_identity_reads.sql', import.meta.url), 'utf8');
  const calendarMigration = await readFile(new URL('../migrations/0007_community_calendar_creations.sql', import.meta.url), 'utf8');
  const lobbyMigration = await readFile(new URL('../migrations/0010_community_lobby_play_intents.sql', import.meta.url), 'utf8');
  const nicknameMigration = await readFile(new URL('../migrations/0011_community_nickname_periods.sql', import.meta.url), 'utf8');
  await applyMigration(database, foundationMigration);
  await applyMigration(database, matchesMigration);
  await applyMigration(database, identityMigration);
  await applyMigration(database, communityMigration);
  await applyMigration(database, calendarMigration);
  await applyMigration(database, lobbyMigration);
  await applyMigration(database, nicknameMigration);
  await database.prepare(`INSERT INTO community_external_account_links (
    account_link_id, provider, subject, person_ref, status, evidence_ref, confirmed_by, valid_from, valid_until
  ) VALUES (?, 'steam', ?, ?, 'confirmed', ?, ?, ?, NULL)`)
    .bind('link:synthetic-01', STEAM_SUBJECT, PERSON_REF, 'evidence:synthetic-link', 'person:synthetic-admin', '2026-12-01T00:00:00.000Z').run();
  await database.prepare(`INSERT INTO community_roster_members (
    person_ref, revision, identity_status, membership_status, role_status, role_value
  ) VALUES (?, 'community-r1', 'confirmed', 'active', 'confirmed', 'Member')`).bind(PERSON_REF).run();
  await database.prepare(`INSERT INTO community_external_account_links (
    account_link_id, provider, subject, person_ref, status, evidence_ref, confirmed_by, valid_from, valid_until
  ) VALUES (?, 'steam', ?, ?, 'confirmed', ?, ?, ?, NULL)`)
    .bind('link:synthetic-technical', TECHNICAL_STEAM_SUBJECT, TECHNICAL_PERSON_REF, 'evidence:technical-link', 'person:synthetic-admin', '2026-12-01T00:00:00.000Z').run();
  await database.prepare(`INSERT INTO community_roster_members (
    person_ref, revision, identity_status, membership_status, role_status, role_value
  ) VALUES (?, 'community-tech-r1', 'confirmed', 'active', 'confirmed', 'Warden')`).bind(TECHNICAL_PERSON_REF).run();

  const record = matchRecord();
  await database.batch([
    database.prepare('INSERT INTO match_canonical_revisions(match_id, revision, expected_revision, record_json, evidence_ref) VALUES(?, ?, NULL, ?, ?)')
      .bind(record.matchId, record.revision, JSON.stringify(record), 'private-revision-evidence'),
    database.prepare('INSERT INTO match_canonical_records(match_id, revision, date_sort_key, record_json) VALUES(?, ?, ?, ?)')
      .bind(record.matchId, record.revision, canonicalMatchRecencyKey(record), JSON.stringify(record)),
    database.prepare('INSERT INTO match_participations(match_id, person_id) VALUES(?, ?)')
      .bind(record.matchId, record.participants[0].personId),
  ]);

  let sessionAllowed = true;
  let clock = NOW;
  const community = createD1SteamCommunityReaders(database);
  const sessionAuthorization = {
    async authorizeNewSession({ personRef, identityRevision, communityRevision, organizationalRole, accessScope }) {
      if (personRef === TECHNICAL_PERSON_REF) {
        assert.match(identityRevision, /^identity-[0-9a-f]{64}$/);
        assert.equal(communityRevision, 'community-tech-r1');
        assert.deepEqual(organizationalRole, { status: 'confirmed', value: 'Warden' });
        assert.equal(accessScope.system, 'policy-managed');
        return { status: 'allowed', principalId: TECHNICAL_PERSON_REF, accessRevision: 'access-technical-r1' };
      }
      assert.equal(personRef, PERSON_REF);
      assert.match(identityRevision, /^identity-[0-9a-f]{64}$/);
      assert.equal(communityRevision, 'community-r1');
      assert.deepEqual(organizationalRole, { status: 'confirmed', value: 'Member' });
      assert.equal(accessScope.system, 'member');
      return { status: 'allowed', principalId: PERSON_REF, accessRevision: 'access-r1' };
    },
    async authorizeCurrentSession(input) {
      if (input.personRef === TECHNICAL_PERSON_REF) {
        assert.deepEqual(input.organizationalRole, { status: 'confirmed', value: 'Warden' });
        assert.equal(input.accessScope.system, 'policy-managed');
        return sessionAllowed
          ? { status: 'allowed', principalId: TECHNICAL_PERSON_REF, accessRevision: 'access-technical-r1' }
          : { status: 'denied' };
      }
      assert.equal(input.personRef, PERSON_REF);
      assert.deepEqual(input.organizationalRole, { status: 'confirmed', value: 'Member' });
      assert.equal(input.accessScope.system, 'member');
      return sessionAllowed
        ? { status: 'allowed', principalId: 'server-resolved-person', accessRevision: 'access-r1' }
        : { status: 'denied' };
    },
  };
  let matchAllowed = true;
  let calendarReadAllowed = true;
  let calendarCommandAllowed = true;
  let calendarAudienceAllowed = true;
  const calendarAudience = 'synthetic-event-audience';
  const access = {
    async authorizeList(context) {
      assert.equal(context.principalId, 'server-resolved-person');
      return matchAllowed
        ? { allowed: true, accessRevision: 'access-r1', fields: ['result', 'completeness', 'map', 'matchDate', 'matchFormat'] }
        : { allowed: false, accessRevision: 'access-r2' };
    },
    async authorizeCard(context, matchId) {
      assert.equal(context.principalId, 'server-resolved-person');
      assert.equal(matchId, record.matchId);
      return matchAllowed
        ? { allowed: true, accessRevision: 'access-r1', fields: ['result', 'completeness', 'map', 'matchDate', 'matchFormat'] }
        : { allowed: false, accessRevision: 'access-r2' };
    },
  };
  let composition;
  let compositionCalls = 0;
  const createWorker = () => createCloudflareApiWorker(bindings => {
    compositionCalls++;
    composition = createD1SteamMatchComposition(bindings.DB, {
      authorization: sessionAuthorization,
      matchAccess: access,
      publicOrigin: 'https://mad.example',
      startPath: '/auth/steam/start',
      callbackPath: '/auth/steam/callback',
      successPath: '/',
      sessionCookieName: SESSION_COOKIE,
      now: () => clock,
      communityLife: {
        content: createSyntheticCommunityLifeContent(),
        access: {
          async authorize(context, area) {
            const allowed = context.principalId === 'server-resolved-person'
              && area === 'calendar' && calendarReadAllowed;
            return allowed
              ? { allowed: true, accessRevision: 'calendar-access-r1', fields: ['date', 'title', 'description', 'time'] }
              : { allowed: false, accessRevision: 'calendar-access-r2' };
          },
        },
        calendarCommandAccess: {
          async authorizeEventOrganization(context, event) {
            const allowed = context.principalId === 'server-resolved-person'
              && sessionAllowed && calendarCommandAllowed && event.audience === calendarAudience;
            return { allowed, accessRevision: allowed ? 'calendar-access-r1' : 'calendar-access-r2' };
          },
        },
        canReadAudience(audience) {
          return calendarAudienceAllowed && audience === calendarAudience;
        },
        now: () => clock,
        createId: () => 'synthetic-calendar-api-worker-event',
      },
    });
    return composition.dependencies;
  });
  let worker = createWorker();
  let bindings = { DB: database };

  const health = await worker.fetch(new Request('https://worker.invalid/health'));
  assert.equal(health.status, 200);
  const ready = await worker.fetch(new Request('https://worker.invalid/ready'), bindings);
  assert.equal(ready.status, 200);
  assert.equal(compositionCalls, 1);
  assert.ok(composition);

  const begin = await worker.fetch(new Request('https://mad.example/auth/steam/start'), bindings);
  assert.equal(begin.status, 303, await begin.clone().text());
  assert.match(begin.headers.get('cache-control') ?? '', /no-store/);
  assert.match(begin.headers.get('location') ?? '', /^https:\/\/steamcommunity\.com\/openid\/login\?/);
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM steam_sign_in_states').first()).count, 1);
  const wrongCallbackMethod = await worker.fetch(new Request('https://mad.example/auth/steam/callback', { method: 'POST' }), bindings);
  assert.equal(wrongCallbackMethod.status, 405);

  const confirmedLink = await community.accountLinks.resolveConfirmed({ provider: 'steam', subject: STEAM_SUBJECT, at: NOW });
  assert.equal(confirmedLink.status, 'confirmed');
  if (confirmedLink.status !== 'confirmed') return;
  const issued = await composition.binding.sessions.issueSession({
    personRef: PERSON_REF,
    provider: 'steam',
    subject: STEAM_SUBJECT,
    authenticationMethod: 'steam-openid-2.0',
    identityRevision: confirmedLink.identityRevision,
    expectedCommunityRevision: 'community-r1',
    notAfter: NOW + 24 * 60 * 60_000,
  });
  assert.equal(issued.status, 'issued');
  const cookie = `${SESSION_COOKIE}=${issued.token}`;
  const technicalLink = await community.accountLinks.resolveConfirmed({ provider: 'steam', subject: TECHNICAL_STEAM_SUBJECT, at: clock });
  assert.equal(technicalLink.status, 'confirmed');
  if (technicalLink.status !== 'confirmed') return;
  const technicalSession = await composition.binding.sessions.issueSession({
    personRef: TECHNICAL_PERSON_REF, provider: 'steam', subject: TECHNICAL_STEAM_SUBJECT,
    authenticationMethod: 'steam-openid-2.0', identityRevision: technicalLink.identityRevision,
    expectedCommunityRevision: 'community-tech-r1', notAfter: NOW + 24 * 60 * 60_000,
  });
  assert.equal(technicalSession.status, 'issued');
  const technicalLobby = await worker.fetch(new Request('https://worker.invalid/api/community-life/lobby/intent', {
    headers: { cookie: `${SESSION_COOKIE}=${technicalSession.token}` },
  }), bindings);
  assert.equal(technicalLobby.status, 403, 'an active technical-only role is not made a Lobby member by its administrative scope');

  const lobbyPath = 'https://worker.invalid/api/community-life/lobby/intent';
  const lobbyRequest = (method = 'GET', body, requestCookie = cookie, extraHeaders = {}) => worker.fetch(new Request(lobbyPath, {
    method,
    headers: { ...(requestCookie ? { cookie: requestCookie } : {}), ...extraHeaders, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }), bindings);
  const anonymousLobby = await lobbyRequest('GET', undefined, null);
  assert.equal(anonymousLobby.status, 401, 'Lobby state requires a current trusted session');
  const forgedLobby = await lobbyRequest('POST', { personRef: 'attacker', expiresAt: '2099-01-01T00:00:00Z' }, null, {
    'x-mad-principal': PERSON_REF, 'x-mad-role': 'Member',
  });
  assert.equal(forgedLobby.status, 401, 'request identity and role headers cannot authorize a Lobby write');
  const invalidLobby = await lobbyRequest('POST', { personRef: 'attacker' });
  assert.equal(invalidLobby.status, 400, 'the command accepts no caller-selected participant or expiry');
  const ownLobbyBefore = await lobbyRequest();
  assert.equal(ownLobbyBefore.status, 200);
  assert.deepEqual(await ownLobbyBefore.json(), { status: 'ready', intent: { status: 'none' } });
  const joinedLobby = await lobbyRequest('POST', {});
  assert.equal(joinedLobby.status, 200);
  assert.match(joinedLobby.headers.get('cache-control') ?? '', /no-store/);
  const firstLobbyIntent = await joinedLobby.json();
  assert.equal(firstLobbyIntent.status, 'ready');
  assert.deepEqual(firstLobbyIntent.intent, { status: 'active', expiresAt: new Date(clock + 7_200_000).toISOString() });
  assert.doesNotMatch(JSON.stringify(firstLobbyIntent), new RegExp(`${PERSON_REF}|${STEAM_SUBJECT}`));
  clock += 15 * 60_000;
  const repeatedLobby = await lobbyRequest('POST', {});
  assert.deepEqual((await repeatedLobby.json()).intent, firstLobbyIntent.intent,
    'a repeated active intent keeps its original expiry instead of extending it');
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM community_lobby_play_intents').first()).count, 1,
    'one member can have at most one durable current intent row');
  clock = Date.parse(firstLobbyIntent.intent.expiresAt);
  const expiredLobby = await lobbyRequest();
  assert.deepEqual((await expiredLobby.json()).intent, { status: 'expired', expiresAt: firstLobbyIntent.intent.expiresAt });
  const renewedLobby = await lobbyRequest('POST', {});
  const renewedIntent = (await renewedLobby.json()).intent;
  assert.deepEqual(renewedIntent, { status: 'active', expiresAt: new Date(clock + 7_200_000).toISOString() },
    'an explicit action after expiry starts a new two-hour intent');
  const withdrawnLobby = await lobbyRequest('DELETE');
  assert.deepEqual((await withdrawnLobby.json()).intent, { status: 'withdrawn', expiresAt: renewedIntent.expiresAt });

  // Replace the Worker composition while retaining its durable D1 binding.
  worker = createWorker();
  const lobbyAfterWorkerRestart = await lobbyRequest();
  assert.equal(lobbyAfterWorkerRestart.status, 200, 'the authenticated worker starts against the same isolated D1 file');
  assert.deepEqual((await lobbyAfterWorkerRestart.json()).intent, { status: 'withdrawn', expiresAt: renewedIntent.expiresAt },
    'the own intent and withdrawal state survive Worker restart');

  const anonymous = await worker.fetch(new Request('https://worker.invalid/api/matches?limit=1'), bindings);
  assert.equal(anonymous.status, 403);
  assert.match(anonymous.headers.get('cache-control') ?? '', /no-store/);

  const listResponse = await worker.fetch(new Request('https://worker.invalid/api/matches?limit=1', {
    headers: { cookie, 'x-mad-role': 'Administrator', 'x-mad-principal': 'forged-client-principal' },
  }), bindings);
  assert.equal(listResponse.status, 200);
  assert.match(listResponse.headers.get('cache-control') ?? '', /no-store/);
  const list = await listResponse.json();
  assert.equal(list.items.length, 1);
  assert.equal(list.items[0].result, 'unknown');
  assert.equal(list.items[0].matchDate.instant, '2026-12-01T18:30:00.000Z');
  assert.equal(list.items[0].matchFormat, 'CS2');
  assert.doesNotMatch(JSON.stringify(list), /canonical-match-private-d1-test|canonical-person-private-d1-test|private-.*evidence/);

  const cardResponse = await worker.fetch(new Request(`https://worker.invalid/api/matches/${encodeURIComponent(list.items[0].cardRef)}`, { headers: { cookie } }), bindings);
  assert.equal(cardResponse.status, 200);
  assert.match(cardResponse.headers.get('cache-control') ?? '', /no-store/);
  assert.equal((await cardResponse.json()).result, 'unknown');

  const calendarInput = {
    title: 'Synthetic API composition event',
    time: '2026-12-20T23:30:00+02:00',
    description: 'Synthetic Worker composition check',
    audience: calendarAudience,
  };
  const unauthenticatedCalendarWrite = await worker.fetch(new Request('https://worker.invalid/api/community-life/calendar/events', {
    method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': 'calendar-anonymous' }, body: JSON.stringify(calendarInput),
  }), bindings);
  assert.equal(unauthenticatedCalendarWrite.status, 401);
  assert.match(unauthenticatedCalendarWrite.headers.get('cache-control') ?? '', /no-store/);
  const forgedCalendarWrite = await worker.fetch(new Request('https://worker.invalid/api/community-life/calendar/events', {
    method: 'POST', headers: {
      'content-type': 'application/json', 'idempotency-key': 'calendar-forged',
      'x-mad-role': 'President', 'x-mad-principal': 'server-resolved-person',
    }, body: JSON.stringify(calendarInput),
  }), bindings);
  assert.equal(forgedCalendarWrite.status, 401, 'client role/principal headers cannot create a server session');
  const createdCalendar = await worker.fetch(new Request('https://worker.invalid/api/community-life/calendar/events', {
    method: 'POST', headers: { cookie, 'content-type': 'application/json', 'idempotency-key': 'calendar-worker-create' },
    body: JSON.stringify(calendarInput),
  }), bindings);
  assert.equal(createdCalendar.status, 201, await createdCalendar.clone().text());
  assert.match(createdCalendar.headers.get('cache-control') ?? '', /no-store/);
  const calendarEvent = (await createdCalendar.json()).event;
  assert.equal(calendarEvent.id, 'synthetic-calendar-api-worker-event');
  const replayedCalendar = await worker.fetch(new Request('https://worker.invalid/api/community-life/calendar/events', {
    method: 'POST', headers: { cookie, 'content-type': 'application/json', 'idempotency-key': 'calendar-worker-create' },
    body: JSON.stringify(calendarInput),
  }), bindings);
  assert.equal(replayedCalendar.status, 200);
  assert.equal((await replayedCalendar.json()).event.id, calendarEvent.id);
  const home = await worker.fetch(new Request('https://worker.invalid/api/community-life/home', { headers: { cookie } }), bindings);
  assert.equal(home.status, 200);
  assert.match(home.headers.get('cache-control') ?? '', /no-store/);
  const homeBody = await home.json();
  assert.equal(homeBody.calendar.status, 'ready');
  assert.equal(homeBody.calendar.items.some(item => item.key === calendarEvent.id && item.date === '2026-12-20'), true);
  assert.equal(homeBody.calendar.items.find(item => item.key === calendarEvent.id).revision, 'synthetic-r1',
    'the D1-owned event carries its server revision through the protected read projection');
  assert.equal(homeBody.calendar.items.some(item => item.key === 'synthetic-calendar-2026-a'), true,
    'D1-created rows are appended to, not substituted for, the existing calendar source');

  const withoutCalendarPolicy = createCloudflareApiWorker(noCalendarBindings => createD1SteamMatchComposition(noCalendarBindings.DB, {
    authorization: sessionAuthorization,
    matchAccess: access,
    publicOrigin: 'https://mad.example',
    startPath: '/auth/steam/start',
    callbackPath: '/auth/steam/callback',
    successPath: '/',
    sessionCookieName: SESSION_COOKIE,
    now: () => NOW,
  }).dependencies);
  const uncomposedCalendarRead = await withoutCalendarPolicy.fetch(new Request('https://worker.invalid/api/community-life/home', { headers: { cookie } }), bindings);
  assert.equal(uncomposedCalendarRead.status, 404, 'the Calendar route is absent without explicit trusted read/write/audience policy');
  const uncomposedCalendarWrite = await withoutCalendarPolicy.fetch(new Request('https://worker.invalid/api/community-life/calendar/events', {
    method: 'POST', headers: { cookie, 'content-type': 'application/json', 'idempotency-key': 'calendar-no-policy' }, body: JSON.stringify(calendarInput),
  }), bindings);
  assert.equal(uncomposedCalendarWrite.status, 404);

  calendarAudienceAllowed = false;
  const audienceFiltered = await worker.fetch(new Request('https://worker.invalid/api/community-life/home', { headers: { cookie } }), bindings);
  const audienceBody = await audienceFiltered.json();
  assert.equal(audienceBody.calendar.items.some(item => item.key === calendarEvent.id), false);
  assert.equal(audienceBody.calendar.items.some(item => item.key === 'synthetic-calendar-2026-a'), true);
  calendarAudienceAllowed = true;
  calendarCommandAllowed = false;
  const deniedCalendarWrite = await worker.fetch(new Request('https://worker.invalid/api/community-life/calendar/events', {
    method: 'POST', headers: { cookie, 'content-type': 'application/json', 'idempotency-key': 'calendar-denied' },
    body: JSON.stringify({ ...calendarInput, title: 'Denied synthetic event' }),
  }), bindings);
  assert.equal(deniedCalendarWrite.status, 403);
  calendarCommandAllowed = true;

  uiServer = await startWorkerUiServer(worker, () => bindings);
  browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
  browserPage = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  browserPage.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname === '/api/community-life/lobby/intent' && request.method() !== 'GET') lobbyMutations.push(request.method());
  });
  await browserPage.route('**/api/**', route => route.fetch({
    headers: { ...route.request().headers(), cookie },
  }).then(response => route.fulfill({ response })));
  await browserPage.goto(`${uiServer.url}/#calendar`, { waitUntil: 'domcontentloaded' });
  await browserPage.getByRole('button', { name: 'Повестка' }).click();
  await browserPage.getByRole('button', { name: 'Synthetic API composition event' }).click();
  try { await browserPage.getByRole('button', { name: 'Изменить событие', exact: true }).waitFor({ timeout: 3000 }); }
  catch { throw new Error(`Calendar edit was not rendered; feed=${JSON.stringify(homeBody.calendar)}; page=${await browserPage.locator('body').innerText()}`); }
  await browserPage.getByRole('button', { name: 'Изменить событие', exact: true }).click();
  const editForm = browserPage.locator('form.community-life__create-form');
  await editForm.locator('input').nth(0).fill('Synthetic event edited in Worker UI');
  await editForm.locator('textarea').fill('Updated through the authorized calendar form');
  await editForm.locator('input[type="datetime-local"]').fill('2026-12-22T18:15');
  const editedResponse = browserPage.waitForResponse(response => new URL(response.url()).pathname === `/api/community-life/calendar/events/${calendarEvent.id}`
    && response.request().method() === 'PATCH');
  await browserPage.getByRole('button', { name: 'Сохранить изменения', exact: true }).click();
  const editResponse = await editedResponse;
  const editBody = await editResponse.json();
  assert.equal(editResponse.status(), 200, JSON.stringify(editBody));
  assert.equal(editBody.event.revision, 'synthetic-r2');
  try { await browserPage.getByText('Изменение сохранено', { exact: true }).waitFor({ timeout: 3000 }); }
  catch { throw new Error(`Calendar edit result was not shown; response=${JSON.stringify(editBody)}; page=${await browserPage.locator('body').innerText()}`); }
  await browserPage.reload();
  await browserPage.getByRole('button', { name: 'Повестка' }).click();
  await browserPage.getByRole('button', { name: /Synthetic event edited in Worker UI/ }).waitFor();
  await browserPage.getByRole('button', { name: /Synthetic event edited in Worker UI/ }).click();
  assert.equal(await browserPage.getByText('Updated through the authorized calendar form', { exact: true }).count(), 1,
    'the D1-backed edit is shown once after reloading the normal app');
  assert.equal(new URL(browserPage.url()).hash, '#calendar', 'the internal event reference is not added to browser navigation');

  calendarCommandAllowed = false;
  await browserPage.getByRole('button', { name: 'Изменить событие', exact: true }).click();
  await editForm.locator('input').nth(0).fill('Denied edit must not persist');
  const deniedEditResponse = browserPage.waitForResponse(response => new URL(response.url()).pathname === `/api/community-life/calendar/events/${calendarEvent.id}`
    && response.request().method() === 'PATCH');
  await browserPage.getByRole('button', { name: 'Сохранить изменения', exact: true }).click();
  assert.equal((await deniedEditResponse).status(), 403);
  await browserPage.getByRole('alert').filter({ hasText: 'Нет права менять это событие' }).waitFor();
  calendarCommandAllowed = true;
  const storedCalendarHistory = await database.prepare(`
    SELECT actor_id, event_json FROM community_calendar_creations
    WHERE json_extract(event_json, '$.id') = ?
    ORDER BY CAST(substr(json_extract(event_json, '$.revision'), 12) AS INTEGER)
  `).bind(calendarEvent.id).all();
  assert.equal(storedCalendarHistory.results.length, 2, 'one creation and one authorized update are persisted');
  assert.ok(storedCalendarHistory.results.every(row => row.actor_id === PERSON_REF
    && JSON.parse(row.event_json).audience === calendarAudience));
  assert.equal(JSON.parse(storedCalendarHistory.results[1].event_json).revision, 'synthetic-r2');
  assert.equal(JSON.parse(storedCalendarHistory.results[1].event_json).title, 'Synthetic event edited in Worker UI',
    'the denied edit did not alter the canonical D1 record');

  await browserPage.goto(`${uiServer.url}/public-preview.html#calendar`, { waitUntil: 'domcontentloaded' });
  await browserPage.getByRole('heading', { name: 'Календарь', exact: true }).waitFor();
  assert.equal(await browserPage.getByRole('button', { name: 'Изменить событие', exact: true }).count(), 0,
    'the public read-only Preview has no calendar edit action');
  assert.equal(await browserPage.locator('form.community-life__create-form').count(), 0,
    'the public read-only Preview has no calendar write form');

  await browserPage.goto(`${uiServer.url}/community-life-preview.html`, { waitUntil: 'domcontentloaded' });
  const previewLobby = browserPage.locator('section[aria-label="MAD Lobby"]');
  await previewLobby.waitFor();
  assert.equal(await previewLobby.getByRole('button').count(), 0, 'the public read-only Preview has no Lobby write form');
  assert.deepEqual(lobbyMutations, [], 'the public Preview does not send Lobby mutations');

  await browserPage.goto(`${uiServer.url}/#home`, { waitUntil: 'domcontentloaded' });
  const lobby = browserPage.locator('section[aria-label="MAD Lobby"]');
  await lobby.getByText(/Намерение отозвано/).waitFor();
  await lobby.getByRole('button', { name: 'Хочу играть' }).click();
  await lobby.getByText(/Ваше намерение активно до/).waitFor();
  await lobby.getByRole('button', { name: 'Отозвать намерение' }).click();
  await lobby.getByText('Намерение отозвано', { exact: true }).waitFor();
  assert.deepEqual(lobbyMutations, ['POST', 'DELETE'], 'the member UI sends one join and one self-withdrawal');
  await browserPage.reload();
  await browserPage.locator('section[aria-label="MAD Lobby"]').getByText('Намерение отозвано', { exact: true }).waitFor();
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM community_lobby_play_intents').first()).count, 1);
  assert.notEqual((await database.prepare('SELECT withdrawn_at FROM community_lobby_play_intents WHERE person_ref = ?').bind(PERSON_REF).first()).withdrawn_at, null,
    'the browser withdrawal is persisted in the isolated D1 row');

  matchAllowed = false;
  const forbidden = await worker.fetch(new Request('https://worker.invalid/api/matches?limit=1', { headers: { cookie } }), bindings);
  assert.equal(forbidden.status, 403);
  assert.deepEqual(await forbidden.json(), { error: 'restricted' });
  assert.match(forbidden.headers.get('cache-control') ?? '', /no-store/);

  calendarReadAllowed = false;
  const restrictedHome = await worker.fetch(new Request('https://worker.invalid/api/community-life/home', { headers: { cookie } }), bindings);
  assert.equal(restrictedHome.status, 200);
  assert.deepEqual((await restrictedHome.json()).calendar, { status: 'restricted' });
  calendarReadAllowed = true;

  matchAllowed = true;
  sessionAllowed = false;
  const revoked = await worker.fetch(new Request('https://worker.invalid/api/matches?limit=1', { headers: { cookie } }), bindings);
  assert.equal(revoked.status, 403);
  assert.match(revoked.headers.get('cache-control') ?? '', /no-store/);
  const revokedCommunityLife = await worker.fetch(new Request('https://worker.invalid/api/community-life/home', { headers: { cookie } }), bindings);
  assert.equal(revokedCommunityLife.status, 403);
  assert.deepEqual(await revokedCommunityLife.json(), { error: 'restricted' });
  sessionAllowed = true;
  await database.prepare(`UPDATE community_roster_members SET membership_status = 'former' WHERE person_ref = ?`).bind(PERSON_REF).run();
  const removedMember = await worker.fetch(new Request('https://worker.invalid/api/matches?limit=1', { headers: { cookie } }), bindings);
  assert.equal(removedMember.status, 403);

  await database.prepare(`UPDATE community_roster_members SET membership_status = 'active', revision = 'community-r2' WHERE person_ref = ?`).bind(PERSON_REF).run();
  await database.prepare(`UPDATE community_external_account_links SET status = 'disputed', evidence_ref = NULL, confirmed_by = NULL WHERE provider = 'steam' AND subject = ?`).bind(STEAM_SUBJECT).run();
  const unconfirmedLink = await worker.fetch(new Request('https://worker.invalid/api/matches?limit=1', { headers: { cookie } }), bindings);
  assert.equal(unconfirmedLink.status, 403, 'an unknown or disputed current Steam link cannot continue an old session');
  assert.match(unconfirmedLink.headers.get('cache-control') ?? '', /no-store/);
  const revokedLobby = browserPage.locator('section[aria-label="MAD Lobby"]');
  await revokedLobby.getByText('Доступ ограничен.', { exact: true }).waitFor({ timeout: 8000 });
  assert.equal(await revokedLobby.getByRole('button', { name: 'Отозвать намерение' }).count(), 0,
    'a current-session denial clears the protected intent and removes its action');
  } catch (error) {
    console.error('D1 Worker test failed:', error);
    throw error;
  }
});

test('default Worker returns F05/F06/F21 from unique current D1 canonical matches', { timeout: 30000 }, async t => {
  const resourcePersistencePath = await mkdtemp(join(tmpdir(), 'mad-cs2-d1-worker-'));
  const miniflare = new Miniflare(convertV4MiniflareOptions({
    workers: [{ name: 'mad-cs2-d1-worker-synthetic', modules: true, script: 'export default { fetch() { return new Response("ready"); } };', d1Databases: { DB: 'mad-cs2-d1-worker-synthetic-id' } }],
    resourcePersistencePath,
  }));
  t.after(async () => { await miniflare.dispose(); await rm(resourcePersistencePath, { recursive: true, force: true }); });
  const database = await miniflare.getD1Database('DB');
  const scenarioNow = Date.now();
  const migrationNames = [
    '0001_foundation_event_receipts.sql',
    '0002_matches_d1_core.sql',
    '0003_matches_read_view_revision.sql',
    '0004_identity_sessions.sql',
    '0005_community_identity_reads.sql',
    '0010_community_lobby_play_intents.sql',
  ];
  for (const name of migrationNames) await applyMigration(database, await readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8'));

  await database.batch([
    database.prepare(`INSERT INTO community_external_account_links (
      account_link_id, provider, subject, person_ref, status, evidence_ref, confirmed_by, valid_from, valid_until
    ) VALUES (?, 'steam', ?, ?, 'confirmed', ?, ?, ?, NULL)`)
      .bind('link:cs2-synthetic-member', STEAM_SUBJECT, PERSON_REF, 'evidence:cs2-synthetic-link', 'person:synthetic-admin', new Date(scenarioNow - 1000).toISOString()),
    database.prepare(`INSERT INTO community_roster_members (
      person_ref, revision, identity_status, membership_status, role_status, role_value
    ) VALUES (?, 'community-r1', 'confirmed', 'active', 'confirmed', 'Member')`).bind(PERSON_REF),
    database.prepare(`INSERT INTO community_roster_members (
      person_ref, revision, identity_status, membership_status, role_status, role_value
    ) VALUES (?, 'community-r1', 'confirmed', 'active', 'confirmed', 'Member')`).bind(SECOND_PERSON_REF),
  ]);

  const workerConfig = {
    DB: database,
    MAD_PUBLIC_ORIGIN: 'https://mad.example',
    MAD_STEAM_START_PATH: '/auth/steam/start',
    MAD_STEAM_CALLBACK_PATH: '/auth/steam/callback',
    MAD_STEAM_SUCCESS_PATH: '/',
    MAD_SESSION_COOKIE_NAME: SESSION_COOKIE,
  };
  const sessionComposition = createD1SteamAccessComposition(database, {
    publicOrigin: workerConfig.MAD_PUBLIC_ORIGIN,
    startPath: workerConfig.MAD_STEAM_START_PATH,
    callbackPath: workerConfig.MAD_STEAM_CALLBACK_PATH,
    successPath: workerConfig.MAD_STEAM_SUCCESS_PATH,
    sessionCookieName: SESSION_COOKIE,
    now: () => scenarioNow,
  });
  const community = createD1SteamCommunityReaders(database);
  const account = await community.accountLinks.resolveConfirmed({ provider: 'steam', subject: STEAM_SUBJECT, at: scenarioNow });
  assert.equal(account.status, 'confirmed');
  if (account.status !== 'confirmed') return;
  const issued = await sessionComposition.access.binding.sessions.issueSession({
    personRef: PERSON_REF,
    provider: 'steam',
    subject: STEAM_SUBJECT,
    authenticationMethod: 'steam-openid-2.0',
    identityRevision: account.identityRevision,
    expectedCommunityRevision: 'community-r1',
    notAfter: scenarioNow + 24 * 60 * 60_000,
  });
  assert.equal(issued.status, 'issued');
  if (issued.status !== 'issued') return;
  const cookie = `${SESSION_COOKIE}=${issued.token}`;
  const analyticsMatches = [
    canonicalAnalyticsMatch({ matchId: 'canonical-analytics-win-a', outcome: 'win', killsA: 12, killsB: 8, duplicateSourceAssociation: true }),
    canonicalAnalyticsMatch({ matchId: 'canonical-analytics-win-b', outcome: 'win', killsA: 25, killsB: 9 }),
    canonicalAnalyticsMatch({ matchId: 'canonical-analytics-draw', outcome: 'draw', killsA: 16, killsB: 14 }),
    canonicalAnalyticsMatch({ matchId: 'canonical-analytics-loss', outcome: 'loss', killsA: 11, killsB: 10 }),
    canonicalAnalyticsMatch({ matchId: 'canonical-analytics-unknown', outcome: 'unknown', killsA: 99, killsB: 98 }),
    canonicalAnalyticsMatch({ matchId: 'canonical-analytics-closed', outcome: 'loss', killsA: 120, killsB: 118, excluded: true }),
  ];
  await database.batch(analyticsMatches.flatMap(analyticsMatch => [
    database.prepare('INSERT INTO match_canonical_revisions(match_id, revision, expected_revision, record_json, evidence_ref) VALUES(?, ?, NULL, ?, ?)')
      .bind(analyticsMatch.matchId, analyticsMatch.revision, JSON.stringify(analyticsMatch), `evidence:${analyticsMatch.matchId}:revision`),
    database.prepare('INSERT INTO match_canonical_records(match_id, revision, date_sort_key, record_json) VALUES(?, ?, ?, ?)')
      .bind(analyticsMatch.matchId, analyticsMatch.revision, canonicalMatchRecencyKey(analyticsMatch), JSON.stringify(analyticsMatch)),
    ...analyticsMatch.participants.map(person => database.prepare('INSERT INTO match_participations(match_id, person_id) VALUES(?, ?)')
      .bind(analyticsMatch.matchId, person.personId)),
    ...analyticsMatch.sourceAssociations.map(source => database.prepare(`INSERT INTO match_source_associations
      (source_id, source_record_id, match_id, source_record_version, payload_digest) VALUES(?, ?, ?, ?, ?)`)
      .bind(source.sourceId, source.sourceRecordId, analyticsMatch.matchId, source.sourceRecordVersion, source.payloadDigest)),
  ]));

  const worker = defaultApiWorker;
  const ready = await worker.fetch(new Request('https://mad.example/ready'), workerConfig);
  assert.equal(ready.status, 200, await ready.clone().text());
  const summaryResponse = await worker.fetch(new Request('https://mad.example/api/matches/summary', { headers: { cookie } }), workerConfig);
  assert.equal(summaryResponse.status, 200, await summaryResponse.clone().text());
  const summary = await summaryResponse.json();
  assert.equal(summary.eligibleMatches, 5, 'two source records associated to one canonical match yield one eligible match');
  assert.equal(summary.knownOutcomeMatches, 4);
  assert.equal(summary.unknownOutcomeMatches, 1);
  assert.deepEqual(summary.confirmedOutcomes, { wins: 2, draws: 1, losses: 1 }, 'unknown is not a loss');
  assert.equal(summary.maximumKills.kills, 25, 'unknown-statistics and excluded concession rows cannot set the F06 record');
  assert.deepEqual(summary.maximumKills.holders, ['Player A']);
  assert.deepEqual(summary.chemistry, [{
    members: ['Player A', 'Player B'], eligibleMatches: 5,
    confirmedOutcomes: { wins: 2, draws: 1, losses: 1 }, unknownOutcomeMatches: 1,
    winPercent: 50, coverage: 'unknown',
  }], 'F21 counts current eligible canonical matches once and excludes the concession');

  const rosterResponse = await worker.fetch(new Request('https://mad.example/api/roster', { headers: { cookie } }), workerConfig);
  assert.equal(rosterResponse.status, 200, await rosterResponse.clone().text());
  const roster = await rosterResponse.json();
  assert.equal(roster.items.length, 2);
  for (const member of roster.items) {
    const profileResponse = await worker.fetch(new Request(`https://mad.example/api/roster/profiles/${encodeURIComponent(member.profileRef)}?period=all`, { headers: { cookie } }), workerConfig);
    assert.equal(profileResponse.status, 200, await profileResponse.clone().text());
    const profile = await profileResponse.json();
    assert.equal(profile.statistics.matches, 4, 'F05 counts four known-statistics canonical matches per player, without source duplicates');
    assert.deepEqual([profile.statistics.wins, profile.statistics.draws, profile.statistics.losses], [2, 1, 1]);
    assert.equal(profile.history.filter(row => row.result === 'unknown').length, 1);
    assert.equal(profile.history.length, 6, 'the excluded match remains history context but is not part of the statistics result');
  }
  assert.doesNotMatch(JSON.stringify(summary), /server-resolved-person|second-synthetic-player|sourceAssociations|evidence:/);
});
