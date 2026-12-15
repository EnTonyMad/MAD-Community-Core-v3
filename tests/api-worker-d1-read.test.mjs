import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { createCloudflareApiWorker, createD1SteamMatchComposition } from '../apps/api/src/index.ts';
import { canonicalMatchRecencyKey } from '../modules/matches/src/application.ts';
import { createD1SteamCommunityReaders } from '../modules/community/src/persistence/d1-steam-readers.ts';
import { createSyntheticCommunityLifeContent } from '../modules/community/src/community-life-synthetic-content.ts';

const NOW = Date.parse('2026-12-15T10:00:00Z');
const SESSION_COOKIE = '__Host-mad_session';
const STEAM_SUBJECT = '76561198000000001';
const PERSON_REF = 'server-resolved-person';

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

async function applyMigration(database, source) {
  const statements = source.trim().split(/;(?=\s*(?:CREATE|INSERT)\b)/i).map(statement => statement.trim()).filter(Boolean);
  for (const statement of statements) await database.prepare(statement).run();
}

test('Cloudflare Worker composes an authorized D1 match read with the server session resolver and denies a revoked session', { timeout: 15000 }, async t => {
  const resourcePersistencePath = await mkdtemp(join(tmpdir(), 'mad-api-worker-d1-'));
  let miniflare;
  t.after(async () => {
    await miniflare?.dispose();
    await rm(resourcePersistencePath, { recursive: true, force: true });
  });
  miniflare = new Miniflare(convertV4MiniflareOptions({
    workers: [{
      name: 'mad-api-worker-d1-read-test',
      modules: true,
      script: 'export default { fetch() { return new Response("local-d1-test"); } };',
      d1Databases: { DB: 'mad-api-worker-d1-synthetic-id' },
    }],
    resourcePersistencePath,
  }));
  const database = await miniflare.getD1Database('DB');
  const foundationMigration = await readFile(new URL('../migrations/0001_foundation_event_receipts.sql', import.meta.url), 'utf8');
  const matchesMigration = await readFile(new URL('../migrations/0002_matches_d1_core.sql', import.meta.url), 'utf8');
  const identityMigration = await readFile(new URL('../migrations/0004_identity_sessions.sql', import.meta.url), 'utf8');
  const communityMigration = await readFile(new URL('../migrations/0005_community_identity_reads.sql', import.meta.url), 'utf8');
  const calendarMigration = await readFile(new URL('../migrations/0007_community_calendar_creations.sql', import.meta.url), 'utf8');
  await applyMigration(database, foundationMigration);
  await applyMigration(database, matchesMigration);
  await applyMigration(database, identityMigration);
  await applyMigration(database, communityMigration);
  await applyMigration(database, calendarMigration);
  await database.prepare(`INSERT INTO community_external_account_links (
    account_link_id, provider, subject, person_ref, status, evidence_ref, confirmed_by, valid_from, valid_until
  ) VALUES (?, 'steam', ?, ?, 'confirmed', ?, ?, ?, NULL)`)
    .bind('link:synthetic-01', STEAM_SUBJECT, PERSON_REF, 'evidence:synthetic-link', 'person:synthetic-admin', '2026-12-01T00:00:00.000Z').run();
  await database.prepare(`INSERT INTO community_roster_members (
    person_ref, revision, identity_status, membership_status, role_status, role_value
  ) VALUES (?, 'community-r1', 'confirmed', 'active', 'confirmed', 'Member')`).bind(PERSON_REF).run();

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
  const community = createD1SteamCommunityReaders(database);
  const sessionAuthorization = {
    async authorizeNewSession({ personRef, identityRevision, communityRevision, organizationalRole, accessScope }) {
      assert.equal(personRef, PERSON_REF);
      assert.match(identityRevision, /^identity-[0-9a-f]{64}$/);
      assert.equal(communityRevision, 'community-r1');
      assert.deepEqual(organizationalRole, { status: 'confirmed', value: 'Member' });
      assert.equal(accessScope.system, 'member');
      return { status: 'allowed', principalId: PERSON_REF, accessRevision: 'access-r1' };
    },
    async authorizeCurrentSession(input) {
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
  const worker = createCloudflareApiWorker(bindings => {
    compositionCalls++;
    composition = createD1SteamMatchComposition(bindings.DB, {
      authorization: sessionAuthorization,
      matchAccess: access,
      publicOrigin: 'https://mad.example',
      startPath: '/auth/steam/start',
      callbackPath: '/auth/steam/callback',
      successPath: '/',
      sessionCookieName: SESSION_COOKIE,
      now: () => NOW,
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
        now: () => NOW,
        createId: () => 'synthetic-calendar-api-worker-event',
      },
    });
    return composition.dependencies;
  });
  const bindings = { DB: database };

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
    notAfter: NOW + 60_000,
  });
  assert.equal(issued.status, 'issued');
  const cookie = `${SESSION_COOKIE}=${issued.token}`;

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
});
