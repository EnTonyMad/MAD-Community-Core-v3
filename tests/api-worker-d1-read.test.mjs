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
import { resolveChromiumExecutablePath } from './support/chromium-executable.mjs';
import { createCloudflareApiWorker, createD1SteamMatchComposition } from '../apps/api/src/index.ts';
import { canonicalMatchRecencyKey } from '../modules/matches/src/application.ts';
import { createD1SteamCommunityReaders, D1SteamRosterDirectory } from '../modules/community/src/persistence/d1-steam-readers.ts';
import { RosterReadApplication } from '../modules/community/src/roster-application.ts';
import { D1MatchReadRepository } from '../modules/matches/src/persistence/d1-match-read-repository.ts';
import { createSyntheticCommunityLifeContent } from '../modules/community/src/community-life-synthetic-content.ts';

const NOW = Date.parse('2026-12-15T10:00:00Z');
const SESSION_COOKIE = '__Host-mad_session';
const STEAM_SUBJECT = '76561198000000001';
const PERSON_REF = 'server-resolved-person';
const JUNIOR_PERSON_REF = 'canonical-junior-person';
const TECHNICAL_STEAM_SUBJECT = '76561198000000002';
const TECHNICAL_PERSON_REF = 'technical-only-principal';
const GRANT_TARGET_B_REF = 'technical-grant-target-b';

function previousKyivMonthRange(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit' }).formatToParts(now);
  const year = Number(parts.find(part => part.type === 'year')?.value);
  const month = Number(parts.find(part => part.type === 'month')?.value);
  const previous = new Date(Date.UTC(year, month - 2, 1));
  const day = date => `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-01`;
  return { from: day(previous), to: `${year}-${String(month).padStart(2, '0')}-01` };
}

function previousKyivYearRange(now = new Date()) {
  const year = Number(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv', year: 'numeric' })
    .formatToParts(now).find(part => part.type === 'year')?.value);
  return { from: `${year - 1}-01-01`, to: `${year}-01-01` };
}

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

test('Cloudflare Worker composes D1 match and Lobby flows with current session Access', { timeout: 240000 }, async t => {
  const testNow = Date.now();
  const resourcePersistencePath = await mkdtemp(join(tmpdir(), 'mad-api-worker-d1-'));
  let miniflare;
  let uiServer;
  let browser;
  let browserPage;
  let lobbyRecipientPage;
  const lobbyMutations = [];
  const calendarPatches = [];
  const chroniclePatches = [];
  const mediaModerationRequests = [];
  const adminGrantRequests = [];
  let delayNextMediaModerationResponse = false;
  let mediaModerationResponseStartedResolve;
  let releaseMediaModerationResponseResolve;
  let delayedMediaModerationRelease;
  let delayNextCalendarPatch = false;
  let archiveChronicleBeforeNextReadId = null;
  let delayedPatchStartedResolve;
  let releaseDelayedPatchResolve;
  let delayedPatchRelease;
  t.after(async () => {
    await lobbyRecipientPage?.close();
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
  const cursorFilterScopeMigration = await readFile(new URL('../migrations/0021_match_read_cursor_filter_scope.sql', import.meta.url), 'utf8');
  const identityMigration = await readFile(new URL('../migrations/0004_identity_sessions.sql', import.meta.url), 'utf8');
  const communityMigration = await readFile(new URL('../migrations/0005_community_identity_reads.sql', import.meta.url), 'utf8');
  const calendarMigration = await readFile(new URL('../migrations/0007_community_calendar_creations.sql', import.meta.url), 'utf8');
  const lobbyMigration = await readFile(new URL('../migrations/0010_community_lobby_play_intents.sql', import.meta.url), 'utf8');
  const nicknameMigration = await readFile(new URL('../migrations/0011_community_nickname_periods.sql', import.meta.url), 'utf8');
  const charterMigration = await readFile(new URL('../migrations/0012_community_charter_revisions.sql', import.meta.url), 'utf8');
  const mediaMigration = await readFile(new URL('../migrations/0013_community_media_items.sql', import.meta.url), 'utf8');
  const assemblyMigration = await readFile(new URL('../migrations/0014_community_assembly_threads.sql', import.meta.url), 'utf8');
  const chronicleMigration = await readFile(new URL('../migrations/0015_community_chronicle_entries.sql', import.meta.url), 'utf8');
  const adminMigration = await readFile(new URL('../migrations/0016_community_admin_controls.sql', import.meta.url), 'utf8');
  const lobbyGroupMigration = await readFile(new URL('../migrations/0017_community_lobby_invitations.sql', import.meta.url), 'utf8');
  const achievementsMigration = await readFile(new URL('../migrations/0018_community_achievements.sql', import.meta.url), 'utf8');
  const remediationMigration = await readFile(new URL('../migrations/0019_community_remediation_guards.sql', import.meta.url), 'utf8');
  const ag05Migration = await readFile(new URL('../migrations/0020_community_ag05_security_remediation.sql', import.meta.url), 'utf8');
  const adminRevocationMigration = await readFile(new URL('../migrations/0024_community_technical_grant_revocation.sql', import.meta.url), 'utf8');
  await applyMigration(database, foundationMigration);
  await applyMigration(database, matchesMigration);
  await applyMigration(database, identityMigration);
  await applyMigration(database, communityMigration);
  await applyMigration(database, calendarMigration);
  await applyMigration(database, lobbyMigration);
  await applyMigration(database, nicknameMigration);
  await applyMigration(database, charterMigration);
  await applyMigration(database, mediaMigration);
  await applyMigration(database, assemblyMigration);
  await applyMigration(database, chronicleMigration);
  await applyMigration(database, adminMigration);
  await applyMigration(database, lobbyGroupMigration);
  await applyMigration(database, achievementsMigration);
  await applyMigration(database, remediationMigration);
  await applyMigration(database, ag05Migration);
  await applyMigration(database, cursorFilterScopeMigration);
  await applyMigration(database, adminRevocationMigration);
  await database.prepare(`INSERT INTO community_external_account_links (
    account_link_id, provider, subject, person_ref, status, evidence_ref, confirmed_by, valid_from, valid_until
  ) VALUES (?, 'steam', ?, ?, 'confirmed', ?, ?, ?, NULL)`)
    .bind('link:synthetic-01', STEAM_SUBJECT, PERSON_REF, 'evidence:synthetic-link', 'person:synthetic-admin', '2026-12-01T00:00:00.000Z').run();
  await database.prepare(`INSERT INTO community_roster_members (
    person_ref, revision, identity_status, membership_status, role_status, role_value
  ) VALUES (?, 'community-r1', 'confirmed', 'active', 'confirmed', 'Member')`).bind(PERSON_REF).run();
  await database.prepare(`INSERT INTO community_roster_members (
    person_ref, revision, identity_status, membership_status, role_status, role_value
  ) VALUES (?, 'community-junior-r1', 'confirmed', 'active', 'confirmed', 'MAD Junior')`).bind(JUNIOR_PERSON_REF).run();
  await database.prepare(`INSERT INTO community_nickname_periods (
    nickname_period_id, person_ref, nickname, status, source_kind, start_status, effective_from,
    effective_from_evidence_ref, end_status, effective_until, end_evidence_ref, evidence_ref,
    identity_link_evidence_ref, confirmed_by, confirmed_at
  ) VALUES ('np-worker-junior', ?, 'JuniorTest', 'confirmed', 'roster-entry', 'confirmed',
    '2020-01-01T00:00:00.000Z', 'ev-worker-junior-start', 'open', NULL, NULL, 'ev-worker-junior',
    'evidence:synthetic-junior-link', 'person:synthetic-admin', '2020-01-01T00:00:00.000Z')`).bind(JUNIOR_PERSON_REF).run();
  await database.prepare(`INSERT INTO community_external_account_links (
    account_link_id, provider, subject, person_ref, status, evidence_ref, confirmed_by, valid_from, valid_until
  ) VALUES (?, 'steam', ?, ?, 'confirmed', ?, ?, ?, NULL)`)
    .bind('link:synthetic-technical', TECHNICAL_STEAM_SUBJECT, TECHNICAL_PERSON_REF, 'evidence:technical-link', 'person:synthetic-admin', '2026-12-01T00:00:00.000Z').run();
  await database.prepare(`INSERT INTO community_roster_members (
    person_ref, revision, identity_status, membership_status, role_status, role_value
  ) VALUES (?, 'community-tech-r1', 'confirmed', 'active', 'confirmed', 'Warden')`).bind(TECHNICAL_PERSON_REF).run();
  await database.prepare(`INSERT INTO community_roster_members (
    person_ref, revision, identity_status, membership_status, role_status, role_value
  ) VALUES (?, 'community-grant-target-b-r1', 'confirmed', 'active', 'confirmed', 'Warden')`).bind(GRANT_TARGET_B_REF).run();
  await database.prepare(`INSERT INTO community_nickname_periods (
    nickname_period_id, person_ref, nickname, status, source_kind, start_status, effective_from,
    effective_from_evidence_ref, end_status, effective_until, end_evidence_ref, evidence_ref,
    identity_link_evidence_ref, confirmed_by, confirmed_at
  ) VALUES ('np-worker-grant-b', ?, 'GrantTargetB', 'confirmed', 'roster-entry', 'confirmed',
    '2020-01-01T00:00:00.000Z', 'ev-worker-grant-start', 'open', NULL, NULL, 'ev-worker-grant',
    'evidence:synthetic-grant-link', 'person:synthetic-admin', '2020-01-01T00:00:00.000Z')`).bind(GRANT_TARGET_B_REF).run();

  const record = matchRecord();
  const juniorRecord = {
    ...matchRecord(),
    matchId: 'canonical-junior-match-private-d1-test', revision: 'junior-match-r1',
    playedAt: { status: 'confirmed', value: { instant: '2026-11-30T18:30:00Z', precision: 'date-time' }, evidenceRef: 'private-junior-time-evidence' },
    matchDate: { status: 'confirmed', precision: 'date-time', instant: '2026-11-30T18:30:00Z', evidenceRef: 'private-junior-date-evidence' },
    map: { status: 'confirmed', value: 'Junior Test Map', evidenceRef: 'private-junior-map-evidence' },
    outcome: 'unknown',
    participants: [{
      personId: JUNIOR_PERSON_REF, identityStatus: 'confirmed', teamId: 'team-private', teamAssignment: 'confirmed', membershipAtMatch: 'confirmed',
      membershipPeriods: [{ startsAt: { status: 'confirmed', precision: 'date-time', instant: '2020-01-01T00:00:00Z', evidenceRef: 'private-junior-membership-start' }, endsAt: null }],
      currentMadNickname: { status: 'confirmed', value: 'JuniorTest', evidenceRef: 'private-junior-current-nickname' },
      organizationRole: { status: 'confirmed', value: 'MAD Junior', evidenceRef: 'private-junior-role-evidence' },
    }],
  };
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
        assert.match(communityRevision, /^community-tech-r[12]$/);
        assert.deepEqual(organizationalRole.status, 'confirmed');
        assert.ok(['Warden', 'Member'].includes(organizationalRole.value));
        assert.equal(accessScope.system, organizationalRole.value === 'Warden' ? 'policy-managed' : 'member');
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
        assert.equal(input.organizationalRole.status, 'confirmed');
        assert.ok(['Warden', 'Member', 'President'].includes(input.organizationalRole.value));
        const expectedSystem = input.organizationalRole.value === 'President' ? 'full'
          : input.organizationalRole.value === 'Warden' ? 'policy-managed' : 'member';
        assert.equal(input.accessScope.system, expectedSystem);
        return sessionAllowed
          ? { status: 'allowed', principalId: TECHNICAL_PERSON_REF, accessRevision: `access-technical-${input.organizationalRole.value}` }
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
  let matchStatisticsAllowed = false;
  const additionalMatchIds = new Set();
  let calendarReadAllowed = true;
  let calendarCommandAllowed = true;
  let calendarAudienceAllowed = true;
  let browserCookie;
  let browserCookieGeneration = 0;
  let browserNavigationGeneration = 0;
  const calendarAudience = 'synthetic-event-audience';
  const access = {
    async authorizeList(context) {
      assert.equal(context.principalId, 'server-resolved-person');
      return matchAllowed
        ? { allowed: true, accessRevision: 'access-r1', fields: ['result', 'completeness', 'map', 'matchDate', 'matchFormat', 'memberProfile', 'matchHistory', 'profileNickname', 'profileRole', 'currentMadNickname', 'organizationRole', ...(matchStatisticsAllowed ? ['playerStatistics', 'profileStatistics'] : [])] }
        : { allowed: false, accessRevision: 'access-r2' };
    },
    async authorizeCard(context, matchId) {
      assert.equal(context.principalId, 'server-resolved-person');
      assert.ok([record.matchId, juniorRecord.matchId, ...additionalMatchIds].includes(matchId));
      return matchAllowed
        ? { allowed: true, accessRevision: 'access-r1', fields: ['result', 'completeness', 'map', 'matchDate', 'matchFormat', 'memberProfile', 'matchHistory', 'profileNickname', 'profileRole', 'currentMadNickname', 'organizationRole', ...(matchStatisticsAllowed ? ['playerStatistics', 'profileStatistics'] : [])] }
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
    const matchRepository = new D1MatchReadRepository(bindings.DB);
    const rosterFields = [
      ['memberProfile', 'memberProfile'], ['currentMadNickname', 'currentMadNickname'], ['organizationRole', 'organizationRole'],
      ['profileNickname', 'profileNickname'], ['profileRole', 'profileRole'], ['membershipHistory', 'membershipHistory'],
      ['matchHistory', 'matchHistory'], ['profileStatistics', 'profileStatistics'],
    ];
    const toRosterDecision = async context => {
      const decision = await access.authorizeList(context);
      return decision.allowed
        ? { allowed: true, accessRevision: decision.accessRevision, fields: rosterFields.filter(([, field]) => decision.fields.includes(field)).map(([field]) => field) }
        : { allowed: false, accessRevision: decision.accessRevision };
    };
    const rosterApplication = new RosterReadApplication({
      authorizeRoster: toRosterDecision,
      authorizeProfile: toRosterDecision,
    }, new D1SteamRosterDirectory(bindings.DB, matchRepository), {
      async profile(context, profileRef, range) {
        return composition.dependencies.reads.matches.application.profile(context, profileRef, range);
      },
    });
    return {
      ...composition.dependencies,
      reads: {
        ...composition.dependencies.reads,
        roster: { application: rosterApplication, resolvePrincipal: composition.binding.resolvePrincipal },
      },
    };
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
  let cookie = `${SESSION_COOKIE}=${issued.token}`;
  browserCookie = cookie;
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

  const anonymousProfile = await worker.fetch(new Request('https://worker.invalid/api/matches/profiles/preview-profile-disabled?period=all'), bindings);
  assert.equal(anonymousProfile.status, 404, 'anonymous profile reads are concealed as not found');
  assert.match(anonymousProfile.headers.get('cache-control') ?? '', /no-store/);
  assert.deepEqual(await anonymousProfile.json(), { error: 'not_found' });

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

  await database.batch([
    database.prepare('INSERT INTO match_canonical_revisions(match_id, revision, expected_revision, record_json, evidence_ref) VALUES(?, ?, NULL, ?, ?)')
      .bind(juniorRecord.matchId, juniorRecord.revision, JSON.stringify(juniorRecord), 'private-junior-revision-evidence'),
    database.prepare('INSERT INTO match_canonical_records(match_id, revision, date_sort_key, record_json) VALUES(?, ?, ?, ?)')
      .bind(juniorRecord.matchId, juniorRecord.revision, canonicalMatchRecencyKey(juniorRecord), JSON.stringify(juniorRecord)),
    database.prepare('INSERT INTO match_participations(match_id, person_id) VALUES(?, ?)')
      .bind(juniorRecord.matchId, JUNIOR_PERSON_REF),
  ]);
  const juniorRosterResponse = await worker.fetch(new Request('https://worker.invalid/api/roster', { headers: { cookie } }), bindings);
  assert.equal(juniorRosterResponse.status, 200, `Worker must return the current roster for the Junior UI: ${await juniorRosterResponse.clone().text()}`);
  const juniorRosterBody = await juniorRosterResponse.json();
  assert.ok(juniorRosterBody.items.some(item => item.role === 'MAD Junior'), `Worker roster should contain the canonical Junior role: ${JSON.stringify(juniorRosterBody)}`);
  assert.doesNotMatch(JSON.stringify(juniorRosterBody), new RegExp(JUNIOR_PERSON_REF), 'the roster projection never exposes the canonical person identifier');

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
  const chromiumPath = resolveChromiumExecutablePath(chromium);
  browser = await chromium.launch({ headless: true, ...(chromiumPath ? { executablePath: chromiumPath } : {}) });
  browserPage = await browser.newPage({ viewport: { width: 390, height: 844 } });
  browserPage.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname === '/api/community-life/lobby/intent' && request.method() !== 'GET') lobbyMutations.push(request.method());
    if (url.pathname.startsWith('/api/community-life/calendar/events/') && request.method() === 'PATCH') calendarPatches.push(request);
    if (url.pathname.startsWith('/api/community-life/chronicle/') && request.method() === 'PATCH') chroniclePatches.push(request);
    if (url.pathname.startsWith('/api/community-life/media/') && url.pathname.endsWith('/moderation') && request.method() === 'POST') mediaModerationRequests.push(url.pathname);
    if (url.pathname === '/api/admin/technical-grants/site-administrator' && request.method() === 'POST') adminGrantRequests.push(request);
  });
  await browserPage.route('**/api/**', async route => {
    const requestBrowserCookie = browserCookie;
    const requestCookieGeneration = browserCookieGeneration;
    const requestNavigationGeneration = browserNavigationGeneration;
    const requestUrl = new URL(route.request().url());
    if (archiveChronicleBeforeNextReadId && requestUrl.pathname === '/api/community-life/chronicle' && route.request().method() === 'GET') {
      const entryId = archiveChronicleBeforeNextReadId;
      archiveChronicleBeforeNextReadId = null;
      const archived = await worker.fetch(new Request(`https://worker.invalid/api/community-life/chronicle/${entryId}`, {
        method: 'PATCH', headers: { cookie: adminUiCookie, 'content-type': 'application/json' },
        body: JSON.stringify({ expectedRevision: 1, status: 'archived', reason: 'archive between Home selection and fresh read' }),
      }), bindings);
      assert.equal(archived.status, 200, 'the isolated fixture archives the selected item before the fresh Chronicle read');
    }
    const fetchOptions = {
      headers: { ...route.request().headers(), cookie: requestBrowserCookie },
      ...(route.request().method() === 'GET' && requestUrl.pathname === '/api/matches/summary' ? { maxRetries: 1 } : {}),
    };
    return route.fetch(fetchOptions).then(async response => {
    const url = new URL(route.request().url());
    if (delayNextMediaModerationResponse && url.pathname.startsWith('/api/community-life/media/')
      && url.pathname.endsWith('/moderation') && route.request().method() === 'POST') {
      delayNextMediaModerationResponse = false;
      mediaModerationResponseStartedResolve?.(response.status());
      await delayedMediaModerationRelease;
    }
    if (delayNextCalendarPatch && url.pathname.startsWith('/api/community-life/calendar/events/') && route.request().method() === 'PATCH') {
      delayNextCalendarPatch = false;
      delayedPatchStartedResolve?.(response.status());
      await delayedPatchRelease;
    }
    await route.fulfill({ response, headers: {
      ...response.headers(),
      'x-test-cookie-generation': String(requestCookieGeneration),
      'x-test-navigation-generation': String(requestNavigationGeneration),
    } });
    });
  });
  await browserPage.goto(`${uiServer.url}/#matches`, { waitUntil: 'domcontentloaded' });
  const periodSelect = browserPage.locator('.archive-filters select').first();
  await periodSelect.selectOption('custom');
  const d1RangeRead = browserPage.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === '/api/matches' && url.searchParams.get('from') === '2026-12-01' && url.searchParams.get('to') === '2026-12-02';
  });
  await browserPage.locator('#archive-period-from').fill('2026-12-01');
  await browserPage.locator('#archive-period-to').fill('2026-12-02');
  const d1RangeResponse = await d1RangeRead;
  assert.equal(d1RangeResponse.status(), 200, 'the browser sends the custom Kyiv date range to the composed Worker');
  await browserPage.waitForFunction(() => document.querySelectorAll('article.match-card').length === 1);
  assert.match(await browserPage.locator('article.match-card').first().innerText(), /Synthetic Map/,
    'the D1-backed browser archive shows only the authorized match in the selected day');
  const allRangeRead = browserPage.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === '/api/matches' && !url.searchParams.has('from') && !url.searchParams.has('to');
  });
  await periodSelect.selectOption('all');
  await allRangeRead;
  await browserPage.getByLabel('Поиск по карте', { exact: true }).fill('NoSuchMapForHomeFilter');
  await browserPage.getByText('В доступном архиве нет совпадений по выбранным фильтрам.', { exact: true }).waitFor();
  await browserPage.locator('.mobile-nav-toggle').click();
  await browserPage.locator('#main-nav-list a[href="#home"]').click();
  await browserPage.locator('.home-match-link').filter({ hasText: 'Synthetic Map' }).waitFor();
  await browserPage.locator('.home-match-link').filter({ hasText: 'Synthetic Map' }).click();
  await browserPage.getByRole('heading', { name: 'Архив матчей', exact: true }).waitFor();
  const openedHomeMatch = browserPage.locator('article.match-card').filter({ hasText: 'Synthetic Map' });
  await openedHomeMatch.waitFor();
  assert.equal(await openedHomeMatch.count(), 1, 'the authorized card selected on Home is shown exactly once outside a filter that excludes it');
  assert.equal(await openedHomeMatch.getByRole('button', { name: 'Свернуть сведения', exact: true }).getAttribute('aria-expanded'), 'true',
    'the Home selection opens the matching authorized card details');
  assert.equal(await browserPage.getByLabel('Поиск по карте', { exact: true }).inputValue(), 'NoSuchMapForHomeFilter',
    'opening the selected Home card preserves the archive filter');
  assert.match(await browserPage.locator('.match-count').innerText(), /^Совпадений среди загруженных матчей: 0 из \d+$/,
    'the selected card is not counted as a result of the active filter');
  await browserPage.getByText('Выбранный матч открыт из карточки на Главной и не входит в текущий фильтр.', { exact: true }).waitFor();
  matchAllowed = false;
  await browserPage.locator('.mobile-nav-toggle').click();
  await browserPage.locator('#main-nav-list a[href="#roster"]').click();
  const revokedArchiveResponse = browserPage.waitForResponse(response => new URL(response.url()).pathname === '/api/matches');
  await browserPage.locator('.mobile-nav-toggle').click();
  await browserPage.locator('#main-nav-list a[href="#matches"]').click();
  assert.equal((await revokedArchiveResponse).status(), 403, 'the Worker refuses the archive read after the match grant is revoked');
  assert.equal(await browserPage.locator('article.match-card').count(), 0, 'revocation clears the selected protected card');
  assert.equal(await browserPage.getByText('Выбранный матч открыт из карточки на Главной и не входит в текущий фильтр.', { exact: true }).count(), 0,
    'revocation clears the separate Home-selection disclosure');
  matchAllowed = true;
  await browserPage.getByLabel('Поиск по карте', { exact: true }).fill('');
  await browserPage.locator('.match-result[data-result="unknown"]').first().waitFor();
  await browserPage.goto(`${uiServer.url}/#roster/junior`, { waitUntil: 'domcontentloaded' });
  await browserPage.getByRole('heading', { name: 'MAD Junior', exact: true }).waitFor();
  try { await browserPage.getByLabel('Участник MAD Junior').waitFor({ timeout: 5000 }); }
  catch { throw new Error(`Junior activity selector missing; page=${await browserPage.locator('body').innerText()}`); }
  const juniorActivitySelect = browserPage.getByLabel('Участник MAD Junior');
  const existingJuniorCardRef = await new D1MatchReadRepository(database).referenceFor(juniorRecord.matchId);
  const juniorProfileReadPromise = browserPage.waitForResponse(response => new URL(response.url()).pathname.startsWith('/api/roster/profiles/'));
  await juniorActivitySelect.selectOption({ label: 'JuniorTest' });
  const juniorProfileRead = await juniorProfileReadPromise;
  assert.equal(juniorProfileRead.status(), 200, 'selecting one current Junior member reads their existing protected profile through the Worker');
  const juniorProfileUrl = new URL(juniorProfileRead.url());
  assert.equal(juniorProfileUrl.searchParams.get('period'), 'all');
  assert.equal(juniorProfileUrl.searchParams.get('scope'), 'all', 'card links are requested only with explicit profile scope');
  const juniorProfilePayload = await juniorProfileRead.json();
  assert.ok(juniorProfilePayload.history?.length, `the canonical Junior profile history is expected from the isolated match fixture: ${JSON.stringify(juniorProfilePayload)}`);
  assert.deepEqual(juniorProfilePayload.history[0].map, { status: 'confirmed', name: 'Junior Test Map' });
  assert.ok(juniorProfilePayload.history.some(row => row.cardRef === existingJuniorCardRef), 'explicit all scope may return the already-existing authorized opaque card reference');
  assert.ok(juniorProfilePayload.history.every(row => row.cardRef === undefined || /^[A-Za-z0-9_-]{1,128}$/.test(row.cardRef)),
    'profile history card links use only the opaque reference format');
  assert.ok(juniorProfilePayload.history.every(row => !('matchId' in row) && !('personId' in row)),
    'profile history never exposes internal match or person identifiers');
  assert.doesNotMatch(JSON.stringify(juniorProfilePayload), new RegExp(`${JUNIOR_PERSON_REF}|${juniorRecord.matchId}`),
    'the response never includes raw canonical identity or match references');
  const legacyScopeProfile = await worker.fetch(new Request(`https://worker.invalid${juniorProfileUrl.pathname}?period=all`, { headers: { cookie } }), bindings);
  assert.equal(legacyScopeProfile.status, 200);
  const legacyScopePayload = await legacyScopeProfile.json();
  assert.ok(legacyScopePayload.history?.length);
  assert.ok(legacyScopePayload.history.every(row => !('cardRef' in row)), 'legacy no-scope reads do not expose card links');
  await browserPage.getByText(/Junior Test Map/).waitFor();
  await browserPage.getByText(/Исход неизвестен/).waitFor();
  assert.equal(await browserPage.getByText(/индивидуальная история выбранного участника/i).count(), 1,
    'the section labels the rows as individual authorized activity, with unknown archive completeness');
  await browserPage.reload();
  await browserPage.getByRole('heading', { name: 'MAD Junior', exact: true }).waitFor();
  assert.equal(await browserPage.getByText(/Junior Test Map/).count(), 0,
    'protected activity selection and projection are not restored from browser storage after reload');
  await browserPage.getByLabel('Участник MAD Junior').selectOption({ label: 'JuniorTest' });
  await browserPage.getByText(/Junior Test Map/).waitFor();
  await database.prepare(`UPDATE community_roster_members SET membership_status = 'former', revision = 'community-junior-revoked' WHERE person_ref = ?`).bind(JUNIOR_PERSON_REF).run();
  await browserPage.reload();
  await browserPage.getByText('Участников MAD Junior пока нет', { exact: true }).waitFor();
  assert.equal(await browserPage.getByText(/Junior Test Map/).count(), 0,
    'a fresh Worker roster read after Junior membership revocation removes the former member activity');
  assert.equal(await browserPage.getByLabel('Участник MAD Junior').count(), 0,
    'the revoked Junior is no longer offered as an activity selection');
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
  const concurrentEdit = await worker.fetch(new Request(`https://worker.invalid/api/community-life/calendar/events/${calendarEvent.id}`, {
    method: 'PATCH', headers: { cookie, 'content-type': 'application/json', 'idempotency-key': 'calendar-concurrent-edit' },
    body: JSON.stringify({
      expected: { revision: calendarEvent.revision, title: calendarEvent.title, description: calendarEvent.description, time: calendarEvent.time },
      title: 'Updated by concurrent organizer', description: 'Current server version', time: '2026-12-23T18:00:00Z',
    }),
  }), bindings);
  assert.equal(concurrentEdit.status, 200, 'the isolated Worker accepts a concurrent authorized update before the stale UI submit');
  const editedResponse = browserPage.waitForResponse(response => new URL(response.url()).pathname === `/api/community-life/calendar/events/${calendarEvent.id}`
    && response.request().method() === 'PATCH');
  await browserPage.getByRole('button', { name: 'Сохранить изменения', exact: true }).click();
  const editResponse = await editedResponse;
  assert.equal(editResponse.status(), 409, 'stale expected revision is rejected without overwriting the server version');
  await browserPage.getByText('Updated by concurrent organizer', { exact: true }).waitFor();
  assert.equal(await editForm.locator('input').nth(0).inputValue(), 'Synthetic event edited in Worker UI', 'the local draft survives the conflict');
  assert.equal(await editForm.locator('textarea').inputValue(), 'Updated through the authorized calendar form');
  assert.equal(await editForm.getByRole('button', { name: 'Сохранить изменения', exact: true }).isDisabled(), true,
    'stale draft cannot be resubmitted before an explicit rebase');
  await editForm.evaluate(form => form.requestSubmit());
  await browserPage.waitForTimeout(100);
  assert.equal(calendarPatches.length, 1, 'the UI sent only its original stale update before the user action');
  await editForm.getByRole('button', { name: 'Продолжить с текущей версией', exact: true }).click();
  assert.equal(await editForm.locator('input').nth(0).inputValue(), 'Synthetic event edited in Worker UI', 'rebasing preserves user-entered fields');
  const editedResponse2 = browserPage.waitForResponse(response => new URL(response.url()).pathname === `/api/community-life/calendar/events/${calendarEvent.id}`
    && response.request().method() === 'PATCH');
  await editForm.getByRole('button', { name: 'Сохранить изменения', exact: true }).click();
  const editResponse2 = await editedResponse2;
  const editBody = await editResponse2.json();
  assert.equal(editResponse2.status(), 200, JSON.stringify(editBody));
  assert.equal(editBody.event.revision, 'synthetic-r3');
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
  calendarReadAllowed = false;
  await browserPage.getByRole('button', { name: 'Изменить событие', exact: true }).click();
  await editForm.locator('input').nth(0).fill('Denied edit must not persist');
  const deniedEditResponse = browserPage.waitForResponse(response => new URL(response.url()).pathname === `/api/community-life/calendar/events/${calendarEvent.id}`
    && response.request().method() === 'PATCH');
  await browserPage.getByRole('button', { name: 'Сохранить изменения', exact: true }).click();
  assert.equal((await deniedEditResponse).status(), 403);
  await browserPage.getByText('Доступ ограничен.', { exact: true }).waitFor();
  assert.equal(await browserPage.getByRole('button', { name: 'Изменить событие', exact: true }).count(), 0,
    'after the refreshed read is restricted, unavailable calendar actions are removed');
  assert.equal(await browserPage.locator('form.community-life__create-form').count(), 0,
    'protected drafts are removed after access revocation');
  calendarCommandAllowed = true;
  calendarReadAllowed = true;
  const storedCalendarHistory = await database.prepare(`
    SELECT actor_id, event_json FROM community_calendar_creations
    WHERE json_extract(event_json, '$.id') = ?
    ORDER BY CAST(substr(json_extract(event_json, '$.revision'), 12) AS INTEGER)
  `).bind(calendarEvent.id).all();
  assert.equal(storedCalendarHistory.results.length, 3, 'one creation and two authorized updates are persisted; the denied update adds no row');
  assert.ok(storedCalendarHistory.results.every(row => row.actor_id === PERSON_REF
    && JSON.parse(row.event_json).audience === calendarAudience));
  assert.equal(JSON.parse(storedCalendarHistory.results[1].event_json).title, 'Updated by concurrent organizer', 'the winning concurrent version remains intact after conflict');
  assert.equal(JSON.parse(storedCalendarHistory.results[2].event_json).revision, 'synthetic-r3');
  assert.equal(JSON.parse(storedCalendarHistory.results[2].event_json).title, 'Synthetic event edited in Worker UI',
    'the denied edit did not alter the canonical D1 record');

  await browserPage.reload();
  await browserPage.getByRole('button', { name: 'Повестка' }).click();
  await browserPage.getByRole('button', { name: /Synthetic event edited in Worker UI/ }).click();
  await browserPage.getByRole('button', { name: 'Изменить событие', exact: true }).click();
  await editForm.locator('input').nth(0).fill('Late response must not restore revoked projection');
  await editForm.locator('textarea').fill('This write completes before its response reaches the browser');
  const latePatchStarted = new Promise(resolve => { delayedPatchStartedResolve = resolve; });
  delayedPatchRelease = new Promise(resolve => { releaseDelayedPatchResolve = resolve; });
  delayNextCalendarPatch = true;
  const latePatchResponse = browserPage.waitForResponse(response => new URL(response.url()).pathname === `/api/community-life/calendar/events/${calendarEvent.id}`
    && response.request().method() === 'PATCH');
  await editForm.getByRole('button', { name: 'Сохранить изменения', exact: true }).click();
  assert.equal(await latePatchStarted, 200, 'the Worker commits the authorized write while its response is held in the browser route');
  calendarReadAllowed = false;
  await browserPage.getByText('Доступ ограничен.', { exact: true }).waitFor({ timeout: 7500 });
  assert.equal(await browserPage.getByRole('button', { name: 'Изменить событие', exact: true }).count(), 0,
    'the fresh restricted projection removes the edit action before the delayed write response returns');
  releaseDelayedPatchResolve?.();
  assert.equal((await latePatchResponse).status(), 200);
  await browserPage.waitForTimeout(100);
  assert.equal(await browserPage.getByText('Late response must not restore revoked projection', { exact: true }).count(), 0,
    'a late successful response cannot restore protected event data after the read grant is revoked');
  assert.equal(await browserPage.locator('form.community-life__create-form').count(), 0,
    'the protected edit draft remains cleared after the delayed response');
  calendarReadAllowed = true;

  browserCookie = `${SESSION_COOKIE}=${technicalSession.token}`;
  await browserPage.goto(`${uiServer.url}/#assembly`, { waitUntil: 'domcontentloaded' });
  await browserPage.getByRole('heading', { name: 'MAD Assembly', exact: true }).waitFor();
  await browserPage.getByRole('button', { name: 'Новое предложение', exact: true }).click();
  const proposalForm = browserPage.locator('form.community-life__create-form').first();
  await proposalForm.getByLabel('Заголовок предложения').fill('Worker Assembly access recovery');
  await proposalForm.getByLabel('Описание и аргументация').fill('A test topic created through the authorized interface.');
  const createThreadResponse = browserPage.waitForResponse(response => new URL(response.url()).pathname === '/api/community-life/assembly/threads'
    && response.request().method() === 'POST');
  await proposalForm.getByRole('button', { name: 'Опубликовать тему', exact: true }).click();
  assert.equal((await createThreadResponse).status(), 201, 'the authorized moderator creates a topic through the real Worker-backed UI');
  await browserPage.getByRole('heading', { name: 'Worker Assembly access recovery', exact: true }).waitFor();
  await browserPage.getByRole('button', { name: 'Открыть обсуждение', exact: true }).click();
  const replyForm = browserPage.locator('form.community-life__create-form').last();
  await replyForm.getByLabel('Добавить реплику в обсуждение').fill('Persisted through the Assembly UI.');
  const createReplyResponse = browserPage.waitForResponse(response => new URL(response.url()).pathname.endsWith('/replies')
    && response.request().method() === 'POST');
  await replyForm.getByRole('button', { name: 'Отправить реплику', exact: true }).click();
  assert.equal((await createReplyResponse).status(), 201, 'the authorized member posts a reply through the real Worker-backed UI');
  await browserPage.getByText('Persisted through the Assembly UI.', { exact: true }).waitFor();
  await browserPage.reload();
  await browserPage.getByRole('button', { name: 'Открыть обсуждение', exact: true }).click();
  await browserPage.getByText('Persisted through the Assembly UI.', { exact: true }).waitFor();

  await replyForm.getByLabel('Добавить реплику в обсуждение').fill('Draft must be cleared after moderation access changes.');
  await database.prepare(`UPDATE community_roster_members SET role_value = 'Member', revision = 'community-tech-r2' WHERE person_ref = ?`)
    .bind(TECHNICAL_PERSON_REF).run();
  const deniedStatusResponse = browserPage.waitForResponse(response => new URL(response.url()).pathname.endsWith('/status')
    && response.request().method() === 'POST');
  await browserPage.getByRole('button', { name: 'Перенести в архив', exact: true }).click();
  assert.equal((await deniedStatusResponse).status(), 403, 'the Worker rejects a moderator action after the current role changes');
  await browserPage.getByText('Права изменились. Показаны данные и действия, разрешённые сейчас.', { exact: true }).waitFor();
  await browserPage.getByRole('button', { name: 'Открыть обсуждение', exact: true }).waitFor();
  assert.equal(await browserPage.getByRole('button', { name: 'Перенести в архив', exact: true }).count(), 0,
    'the fresh readable projection no longer offers the revoked moderation action');
  assert.equal(await browserPage.getByRole('button', { name: 'Новое предложение', exact: true }).count(), 1,
    'the fresh list restores a still-authorized proposal action');
  assert.equal(await browserPage.locator('form.community-life__create-form').count(), 0,
    'the stale reply draft and form are cleared while the current projection is reloaded');
  const assemblyRows = await database.prepare(`
    SELECT (SELECT COUNT(*) FROM community_assembly_threads) AS threads,
      (SELECT COUNT(*) FROM community_assembly_replies) AS replies,
      (SELECT status FROM community_assembly_threads LIMIT 1) AS status
  `).first();
  assert.deepEqual(assemblyRows, { threads: 1, replies: 1, status: 'open' },
    'the denied status action writes nothing; created topic and reply remain persisted');
  await browserPage.getByRole('button', { name: 'Открыть обсуждение', exact: true }).click();
  await browserPage.getByText('Persisted through the Assembly UI.', { exact: true }).waitFor();
  assert.equal(await browserPage.getByLabel('Добавить реплику в обсуждение').count(), 1,
    'the current read/reply grant remains available after moderation-only access is removed');
  await database.prepare(`UPDATE community_roster_members SET role_value = 'Warden', revision = 'community-tech-r3' WHERE person_ref = ?`)
    .bind(TECHNICAL_PERSON_REF).run();
  browserCookie = cookie;

  await database.prepare(`UPDATE community_roster_members SET role_value = 'President', revision = 'community-tech-r4' WHERE person_ref = ?`)
    .bind(TECHNICAL_PERSON_REF).run();
  const adminUiCookie = `${SESSION_COOKIE}=${technicalSession.token}`;
  browserCookie = adminUiCookie;
  const adminRollbackRequests = [];
  browserPage.on('request', request => {
    if (new URL(request.url()).pathname === '/api/admin/automation/membership_external_revocation_sync/rollback'
      && request.method() === 'POST') adminRollbackRequests.push(request);
  });
  const adminOverviewResponse = browserPage.waitForResponse(response => new URL(response.url()).pathname === '/api/admin/overview');
  await browserPage.reload();
  assert.equal((await adminOverviewResponse).status(), 200, 'the existing Worker provides the current authorized administrator projection');
  await browserPage.getByRole('button', { name: 'Открыть панель управления администратора', exact: true }).click();
  await browserPage.getByRole('tab', { name: 'Техдоступ', exact: true }).click();
  const grantOverviewResponse = await worker.fetch(new Request('https://worker.invalid/api/admin/overview', { headers: { cookie: adminUiCookie } }), bindings);
  assert.equal(grantOverviewResponse.status, 200);
  const grantOverviewBody = await grantOverviewResponse.json();
  assert.equal(grantOverviewBody.permissions.canGrantSiteAdmin, true, `the trusted test principal has AUTH-05: ${JSON.stringify(grantOverviewBody.permissions)}`);
  const grantCandidates = grantOverviewBody.technicalGrants.filter(member => !member.hasSiteAdministrator);
  const memberA = grantCandidates.find(member => member.organizationalRole === 'Member');
  const memberB = grantCandidates.find(member => member.organizationalRole === 'Warden' && member.nickname === 'GrantTargetB');
  assert.ok(memberA && memberB, `the isolated D1 has two distinct eligible targets: ${JSON.stringify(grantCandidates.map(({nickname, organizationalRole}) => ({nickname, organizationalRole})))}`);
  const grantForm = browserPage.locator('form.cl-form-card');
  await grantForm.waitFor();
  const grantTargetSelect = grantForm.locator('select').first();
  const grantConfirmBox = grantForm.locator('input[type="checkbox"]').first();
  await browserPage.getByText('Подтверждаю назначение технического полномочия Site Administrator (AUTH-06)', { exact: true }).waitFor();
  const grantButton = browserPage.getByRole('button', { name: 'Назначить Site Administrator', exact: true });
  await grantTargetSelect.selectOption(memberA.memberRef);
  await grantConfirmBox.check();
  await browserPage.getByText('Подтверждение будет применено к: — · Member', { exact: true }).waitFor();
  await grantTargetSelect.selectOption(memberB.memberRef);
  assert.equal(await grantConfirmBox.isChecked(), false, 'changing target clears the confirmation for the previous member');
  assert.equal(await browserPage.getByText('Подтверждение будет применено к: GrantTargetB · Warden', { exact: true }).count(), 1,
    'the UI states the exact target to which a new confirmation will apply');
  assert.equal(await grantButton.isDisabled(), true, 'a new target cannot be submitted until explicitly confirmed');
  assert.equal(adminGrantRequests.length, 0, 'switching A to B after confirmation sends no grant POST');

  const verifyGrantLocale = async (language, closeLabel, triggerLabel, tabLabel, confirmation, appliesTo) => {
    await browserPage.getByRole('button', { name: closeLabel, exact: true }).click();
    await browserPage.getByRole('button', { name: language, exact: true }).click();
    await browserPage.getByRole('button', { name: triggerLabel, exact: true }).click();
    await browserPage.getByRole('tab', { name: tabLabel, exact: true }).click();
    await browserPage.getByText(confirmation, { exact: true }).waitFor();
    await browserPage.getByText(appliesTo, { exact: true }).waitFor();
  };
  await verifyGrantLocale('UK', 'Закрыть', 'Відкрити панель керування адміністратора', 'Техдоступ',
    'Підтверджую призначення технічного повноваження Site Administrator (AUTH-06)',
    'Підтвердження буде застосовано до: GrantTargetB · Warden');
  await verifyGrantLocale('EN', 'Закрити', 'Open administrator control panel', 'Technical Access',
    'I confirm granting the Site Administrator technical privilege (AUTH-06)',
    'This confirmation applies to: GrantTargetB · Warden');
  await verifyGrantLocale('RU', 'Close', 'Открыть панель управления администратора', 'Техдоступ',
    'Подтверждаю назначение технического полномочия Site Administrator (AUTH-06)',
    'Подтверждение будет применено к: GrantTargetB · Warden');
  await grantConfirmBox.check();
  const grantResponse = browserPage.waitForResponse(response => new URL(response.url()).pathname === '/api/admin/technical-grants/site-administrator'
    && response.request().method() === 'POST');
  await grantButton.click();
  const granted = await grantResponse;
  assert.equal(granted.status(), 200, 'a fresh target-bound confirmation grants only the selected member through the Worker');
  assert.equal(granted.request().postDataJSON().memberRef, memberB.memberRef);
  assert.equal(granted.request().postDataJSON().confirmCritical, true);
  assert.equal(adminGrantRequests.length, 1, 'the UI sends exactly one grant mutation');
  await browserPage.getByText('Полномочие Site Administrator назначено и записано в журнал аудита.', { exact: true }).waitFor();
  const grantAudit = await database.prepare(`
    SELECT action, target_key, actor_ref, next_state FROM community_admin_audit WHERE category = 'technical_grant'
  `).all();
  assert.deepEqual(grantAudit.results, [{ action: 'grant_site_administrator', target_key: 'GrantTargetB',
    actor_ref: TECHNICAL_PERSON_REF, next_state: 'site_administrator:active' }], 'the only grant audit entry identifies the confirmed target');

  await browserPage.reload();
  await browserPage.getByRole('button', { name: 'Открыть панель управления администратора', exact: true }).click();
  await browserPage.getByRole('tab', { name: 'Техдоступ', exact: true }).click();
  const grantedCard = browserPage.locator('.cl-item-card').filter({ hasText: 'GrantTargetB' });
  await grantedCard.getByText(/Действующий Site Administrator/).waitFor();
  assert.equal(await browserPage.locator('form.cl-form-card select').locator(`option[value="${memberB.memberRef}"]`).count(), 0,
    'the fresh overview after reload no longer offers the already granted target');
  await browserPage.getByRole('tab', { name: 'Журнал аудита', exact: true }).click();
  await browserPage.getByText(/GrantTargetB: none → site_administrator:active/).waitFor();
  await browserPage.getByRole('tab', { name: 'Техдоступ', exact: true }).click();

  // A stale grantor permission must clear the open dialog and confirmation on
  // the Worker-authorized 403, without producing another grant or audit row.
  const revokedGrantForm = browserPage.locator('form.cl-form-card');
  const revokedGrantSelect = revokedGrantForm.locator('select').first();
  assert.equal(await revokedGrantSelect.inputValue(), memberA.memberRef);
  await revokedGrantForm.locator('input[type="checkbox"]').first().check();
  await database.prepare(`UPDATE community_roster_members SET role_value = 'Member', revision = 'community-tech-grant-revoked' WHERE person_ref = ?`)
    .bind(TECHNICAL_PERSON_REF).run();
  const deniedGrantResponse = browserPage.waitForResponse(response => new URL(response.url()).pathname === '/api/admin/technical-grants/site-administrator'
    && response.request().method() === 'POST');
  await grantButton.click();
  assert.equal((await deniedGrantResponse).status(), 403, 'the Worker rechecks and denies the grant after the grantor role is revoked');
  await browserPage.getByRole('dialog').waitFor({ state: 'detached' });
  assert.equal(await browserPage.getByRole('heading', { name: 'Панель администратора MAD', exact: true }).count(), 0,
    '403 clears the protected admin projection and confirmation');
  assert.equal(adminGrantRequests.length, 2, 'there is one authorized POST and one explicitly attempted denied POST, with no retries');
  const grantsAfterDenied = await database.prepare(`
    SELECT COUNT(*) AS grants FROM community_technical_grants WHERE grant_key = 'site_administrator' AND status = 'active'
  `).first();
  assert.equal(grantsAfterDenied.grants, 1, 'the denied request creates no additional technical grant');
  assert.equal((await database.prepare(`SELECT COUNT(*) AS entries FROM community_admin_audit WHERE category = 'technical_grant'`).first()).entries, 1,
    'the denied request creates no audit entry');
  await database.prepare(`UPDATE community_roster_members SET role_value = 'President', revision = 'community-tech-r5' WHERE person_ref = ?`)
    .bind(TECHNICAL_PERSON_REF).run();
  const restoredAdminOverview = browserPage.waitForResponse(response => new URL(response.url()).pathname === '/api/admin/overview');
  await browserPage.reload();
  assert.equal((await restoredAdminOverview).status(), 200);
  await browserPage.getByRole('button', { name: 'Открыть панель управления администратора', exact: true }).click();
  const adminControl = browserPage.locator('.cl-item-card').filter({ hasText: 'Режим исполнения внешнего отзыва доступа' });
  await adminControl.waitFor();
  const adminMode = adminControl.locator('select').first();
  await adminMode.selectOption('manual_verified');
  await adminControl.getByPlaceholder('Причина изменения (для журнала аудита)').fill('Synthetic setup for rollback UI acceptance');
  await adminControl.getByLabel('Подтверждаю критическое изменение конфигурации (AUTH-06 / MAC-09)').check();
  const prepareRollbackResponse = browserPage.waitForResponse(response => new URL(response.url()).pathname === '/api/admin/automation/membership_external_revocation_sync'
    && response.request().method() === 'PATCH');
  await adminControl.getByRole('button', { name: 'Применить', exact: true }).click();
  assert.equal((await prepareRollbackResponse).status(), 200, 'the isolated critical setting is prepared through the authorized UI');
  await adminControl.getByText(/Ревизия #2/).waitFor();

  const concurrentAutomationChange = await worker.fetch(new Request('https://worker.invalid/api/admin/automation/membership_external_revocation_sync', {
    method: 'PATCH', headers: { cookie: adminUiCookie, 'content-type': 'application/json' },
    body: JSON.stringify({ expectedRevision: 2, enabled: true, mode: 'automatic', confirmCritical: true, reason: 'Synthetic concurrent revision' }),
  }), bindings);
  assert.equal(concurrentAutomationChange.status, 200, 'an authorized concurrent update advances the isolated control revision');
  await adminControl.getByLabel('Подтверждаю критическое изменение конфигурации (AUTH-06 / MAC-09)').check();
  const staleRollbackResponse = browserPage.waitForResponse(response => new URL(response.url()).pathname === '/api/admin/automation/membership_external_revocation_sync/rollback'
    && response.request().method() === 'POST');
  const refreshedAfterRollbackConflict = browserPage.waitForResponse(response => new URL(response.url()).pathname === '/api/admin/overview');
  await adminControl.getByRole('button', { name: 'Откатить', exact: true }).click();
  assert.equal((await staleRollbackResponse).status(), 409, 'a stale UI revision is rejected without a second rollback attempt');
  assert.equal((await refreshedAfterRollbackConflict).status(), 200, '409 triggers a fresh authorized control projection');
  await browserPage.getByText('Конфигурация изменилась параллельно (MAC-19). Обновите панель и повторите.', { exact: true }).waitFor();
  await adminControl.getByText(/Ревизия #3/).waitFor();
  assert.equal(await adminControl.getByLabel('Подтверждаю критическое изменение конфигурации (AUTH-06 / MAC-09)').isChecked(), false,
    'the new revision requires fresh explicit critical confirmation');
  assert.equal(adminRollbackRequests.length, 1, 'the UI never retries a 409 mutation automatically');

  await adminControl.getByPlaceholder('Причина изменения (для журнала аудита)').fill('Confirmed rollback after reviewing the current revision');
  await adminControl.getByLabel('Подтверждаю критическое изменение конфигурации (AUTH-06 / MAC-09)').check();
  const successfulRollbackResponse = browserPage.waitForResponse(response => new URL(response.url()).pathname === '/api/admin/automation/membership_external_revocation_sync/rollback'
    && response.request().method() === 'POST');
  await adminControl.getByRole('button', { name: 'Откатить', exact: true }).click();
  assert.equal((await successfulRollbackResponse).status(), 200, 'the fresh explicit confirmation completes the existing rollback command');
  await adminControl.getByText(/Ревизия #4/).waitFor();
  await browserPage.getByText('Восстановлена предыдущая допустимая конфигурация (MAC-11).', { exact: true }).waitFor();
  const rollbackAudit = await database.prepare(`
    SELECT action, previous_state, next_state, reason FROM community_admin_audit
    WHERE category = 'automation_control' AND target_key = 'membership_external_revocation_sync' AND action = 'rollback'
  `).all();
  assert.deepEqual(rollbackAudit.results, [{
    action: 'rollback', previous_state: 'enabled:automatic@r3', next_state: 'enabled:manual_verified@r4',
    reason: 'Confirmed rollback after reviewing the current revision',
  }], 'the successful UI rollback leaves its exact reason and revision transition in D1 audit');

  await database.prepare(`UPDATE community_roster_members SET role_value = 'Member', revision = 'community-tech-r5' WHERE person_ref = ?`)
    .bind(TECHNICAL_PERSON_REF).run();
  const deniedRollbackResponse = browserPage.waitForResponse(response => new URL(response.url()).pathname === '/api/admin/automation/membership_external_revocation_sync/rollback'
    && response.request().method() === 'POST');
  await adminControl.getByRole('button', { name: 'Откатить', exact: true }).click();
  assert.equal((await deniedRollbackResponse).status(), 403, 'the Worker denies a rollback after current management authority is removed');
  await browserPage.getByRole('dialog').waitFor({ state: 'detached' });
  assert.equal(await browserPage.getByRole('heading', { name: 'Панель администратора MAD', exact: true }).count(), 0,
    '403 immediately removes the protected administrator projection');
  assert.equal(adminRollbackRequests.length, 3, 'a denied rollback is not automatically retried');
  await browserPage.waitForTimeout(150);
  assert.equal(adminRollbackRequests.length, 3, 'the revoked panel sends no later mutation requests');
  await database.prepare(`UPDATE community_roster_members SET role_value = 'President', revision = 'community-tech-r6' WHERE person_ref = ?`)
    .bind(TECHNICAL_PERSON_REF).run();

  const chronicleCreate = await worker.fetch(new Request('https://worker.invalid/api/community-life/chronicle', {
    method: 'POST', headers: { cookie: browserCookie, 'content-type': 'application/json', 'idempotency-key': 'chronicle-f07-worker-ui' },
    body: JSON.stringify({
      eventDate: '2026-12-12', datePrecision: 'day',
      title: { ru: 'Исходная хроника', uk: 'Початкова хроніка', en: 'Original chronicle' },
      summary: { ru: 'Начальное описание', uk: 'Початковий опис', en: 'Initial description' },
      sourceNote: 'Initial approved source',
    }),
  }), bindings);
  assert.equal(chronicleCreate.status, 201, await chronicleCreate.clone().text());
  const chronicleEntry = (await chronicleCreate.json()).item;

  const kyivTodayParts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(testNow);
  const todayPart = (type) => kyivTodayParts.find(part => part.type === type).value;
  const anniversaryDate = `${Number(todayPart('year')) - 1}-${todayPart('month')}-${todayPart('day')}`;
  const olderAnniversaryDate = `${Number(todayPart('year')) - 2}-${todayPart('month')}-${todayPart('day')}`;
  const archivedDate = `${Number(todayPart('year')) - 3}-${todayPart('month')}-${todayPart('day')}`;
  const createChronicleForHome = async (key, eventDate, datePrecision, title) => worker.fetch(new Request('https://worker.invalid/api/community-life/chronicle', {
    method: 'POST', headers: { cookie: browserCookie, 'content-type': 'application/json', 'idempotency-key': key },
    body: JSON.stringify({ eventDate, datePrecision,
      title: { ru: title, uk: `${title} UA`, en: `${title} EN` },
      summary: { ru: 'Подтверждённое описание', uk: 'Підтверджений опис', en: 'Confirmed description' },
      sourceNote: 'private provenance is not shown in the Home card',
    }),
  }), bindings);
  const exactDayEntryResponse = await createChronicleForHome('chronicle-home-day-2026', anniversaryDate, 'day', 'Годовщина сегодня');
  assert.equal(exactDayEntryResponse.status, 201, await exactDayEntryResponse.clone().text());
  const exactDayEntry = (await exactDayEntryResponse.json()).item;
  const olderAnniversaryResponse = await createChronicleForHome('chronicle-home-day-older', olderAnniversaryDate, 'day', 'Другая годовщина');
  assert.equal(olderAnniversaryResponse.status, 201, await olderAnniversaryResponse.clone().text());
  const olderAnniversary = (await olderAnniversaryResponse.json()).item;
  const monthOnlyEntryResponse = await createChronicleForHome('chronicle-home-month-2026', `${Number(todayPart('year')) - 1}-${todayPart('month')}`, 'month', 'Запись только с месяцем');
  assert.equal(monthOnlyEntryResponse.status, 201, await monthOnlyEntryResponse.clone().text());
  const monthOnlyEntry = (await monthOnlyEntryResponse.json()).item;
  const archivedEntryResponse = await createChronicleForHome('chronicle-home-archived-2026', archivedDate, 'day', 'Архивная годовщина');
  assert.equal(archivedEntryResponse.status, 201, await archivedEntryResponse.clone().text());
  const archivedEntry = (await archivedEntryResponse.json()).item;
  const archivedEntryResult = await worker.fetch(new Request(`https://worker.invalid/api/community-life/chronicle/${archivedEntry.id}`, {
    method: 'PATCH', headers: { cookie: browserCookie, 'content-type': 'application/json' },
    body: JSON.stringify({ expectedRevision: 1, status: 'archived', reason: 'F01 fixture archive' }),
  }), bindings);
  assert.equal(archivedEntryResult.status, 200, 'the isolated Worker archives the excluded Chronicle fixture');
  browserCookie = cookie;
  const permittedChronicleRead = await worker.fetch(new Request('https://worker.invalid/api/community-life/chronicle', { headers: { cookie } }), bindings);
  assert.equal(permittedChronicleRead.status, 200);
  const permittedChronicleItems = (await permittedChronicleRead.json()).items;
  assert.ok(permittedChronicleItems.some(item => item.id === exactDayEntry.id));
  assert.ok(permittedChronicleItems.some(item => item.id === olderAnniversary.id));
  assert.ok(permittedChronicleItems.some(item => item.id === monthOnlyEntry.id && item.datePrecision === 'month'));
  assert.equal(permittedChronicleItems.some(item => item.id === archivedEntry.id), false,
    'the ordinary member projection excludes the archived exact-day entry');

  const kyivDateParts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(Date.now());
  const datePart = type => Number(kyivDateParts.find(part => part.type === type).value);
  const kyivCivilToday = Date.UTC(datePart('year'), datePart('month') - 1, datePart('day'));
  const kyivWeekday = new Date(kyivCivilToday).getUTCDay();
  const weekStart = new Date(kyivCivilToday - ((kyivWeekday + 6) % 7) * 86_400_000);
  const weekEnd = new Date(weekStart.getTime() + 7 * 86_400_000);
  const weekStartDay = weekStart.toISOString().slice(0, 10);
  const weekEndDay = weekEnd.toISOString().slice(0, 10);
  const outsideWeekDay = new Date(weekStart.getTime() - 86_400_000).toISOString().slice(0, 10);
  const weeklyMatch = (matchId, revision, day, kills) => ({
    ...matchRecord(), matchId, revision, statisticalScope: 'eligible', statistics: 'eligible',
    playedAt: { status: 'confirmed', value: { instant: `${day}T18:30:00Z`, precision: 'day' }, evidenceRef: `private-${revision}-time` },
    matchDate: { status: 'confirmed', precision: 'day', day, evidenceRef: `private-${revision}-date` },
    participants: [PERSON_REF, ...(matchId === 'canonical-weekly-match-private' ? ['canonical-weekly-tie-person'] : [])].map((personId, index) => ({
      personId, identityStatus: 'confirmed', teamId: 'team-weekly', teamAssignment: 'confirmed', membershipAtMatch: 'confirmed',
      currentMadNickname: { status: 'confirmed', value: index === 0 ? 'WeeklyHolder' : 'WeeklyTieHolder', evidenceRef: `private-${revision}-nickname-${index}` },
      statistics: { kills, deaths: 1, assists: 2, damage: 500, roundsPlayed: 20, headshotKills: 4, kast: { numerator: 18, denominator: 20, method: 'synthetic' }, rating: { value: 1.2, method: 'synthetic' } },
    })),
  });
  const inWeekRecord = weeklyMatch('canonical-weekly-match-private', 'weekly-match-r1', weekStartDay, 30);
  const outsideWeekRecord = weeklyMatch('canonical-outside-week-match-private', 'outside-week-match-r1', outsideWeekDay, 99);
  const personalMatch = (matchId, revision, day, outcome) => ({
    ...weeklyMatch(matchId, revision, day, 4), outcome,
    participants: [{ personId: PERSON_REF, identityStatus: 'confirmed', teamId: 'team-personal', teamAssignment: 'confirmed', membershipAtMatch: 'confirmed',
      membershipPeriods: [{ startsAt: { status: 'confirmed', precision: 'date-time', instant: '2020-01-01T00:00:00Z', evidenceRef: `private-${revision}-membership-start` }, endsAt: null }],
      statistics: { kills: 4, deaths: 2, assists: 1 } }],
  });
  const priorMonthRange = previousKyivMonthRange();
  const priorYearRange = previousKyivYearRange();
  const priorMonthDay = day => `${priorMonthRange.from.slice(0, 7)}-${day}`;
  const priorYear = priorYearRange.from.slice(0, 4);
  const outsidePriorMonthDay = new Date(Date.UTC(Number(priorMonthRange.to.slice(0, 4)), Number(priorMonthRange.to.slice(5, 7)), 15))
    .toISOString().slice(0, 10);
  const priorMonthWin = personalMatch('personal-prior-month-win', 'personal-r1', priorMonthDay('12'), 'win');
  const priorMonthUnknown = personalMatch('personal-prior-month-unknown', 'personal-r1', priorMonthDay('20'), 'unknown');
  const outsidePriorMonth = personalMatch('personal-outside-prior-month', 'personal-r1', outsidePriorMonthDay, 'loss');
  const priorYearUnknown = personalMatch('personal-prior-year-unknown', 'personal-r1', `${priorYear}-06-15`, 'unknown');
  for (const canonical of [priorMonthWin, priorMonthUnknown, outsidePriorMonth, priorYearUnknown]) additionalMatchIds.add(canonical.matchId);
  additionalMatchIds.add(inWeekRecord.matchId);
  additionalMatchIds.add(outsideWeekRecord.matchId);
  for (const canonical of [inWeekRecord, outsideWeekRecord, priorMonthWin, priorMonthUnknown, outsidePriorMonth, priorYearUnknown]) {
    await database.batch([
      database.prepare('INSERT INTO match_canonical_revisions(match_id, revision, expected_revision, record_json, evidence_ref) VALUES(?, ?, NULL, ?, ?)')
        .bind(canonical.matchId, canonical.revision, JSON.stringify(canonical), `private-${canonical.revision}-evidence`),
      database.prepare('INSERT INTO match_canonical_records(match_id, revision, date_sort_key, record_json) VALUES(?, ?, ?, ?)')
        .bind(canonical.matchId, canonical.revision, canonicalMatchRecencyKey(canonical), JSON.stringify(canonical)),
      ...canonical.participants.map(participant => database.prepare('INSERT INTO match_participations(match_id, person_id) VALUES(?, ?)')
        .bind(canonical.matchId, participant.personId)),
    ]);
  }
  matchStatisticsAllowed = true;
  const weeklySummaryResponse = await worker.fetch(new Request(`https://worker.invalid/api/matches/summary?period=custom&from=${weekStartDay}&to=${weekEndDay}`, { headers: { cookie } }), bindings);
  assert.equal(weeklySummaryResponse.status, 200, `the existing authorized summary accepts an explicit Kyiv-week custom period: ${await weeklySummaryResponse.clone().text()}`);
  const weeklySummary = await weeklySummaryResponse.json();
  assert.equal(weeklySummary.maximumKills.status, 'confirmed');
  assert.equal(weeklySummary.maximumKills.kills, 30);
  assert.deepEqual(weeklySummary.maximumKills.holders, ['WeeklyHolder', 'WeeklyTieHolder']);
  assert.equal(weeklySummary.maximumKills.coverage, 'unknown');
  assert.doesNotMatch(JSON.stringify(weeklySummary), /canonical-weekly-match-private|canonical-person-private|private-.*evidence/,
    'the summary does not expose canonical IDs or evidence');
  matchStatisticsAllowed = true;

  const weeklyCardResponse = browserPage.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === '/api/matches/summary' && url.searchParams.get('period') === 'custom'
      && url.searchParams.get('from') === weekStartDay && url.searchParams.get('to') === weekEndDay;
  });
  await browserPage.goto(`${uiServer.url}/#home`, { waitUntil: 'domcontentloaded' });
  assert.equal((await weeklyCardResponse).status(), 200, 'Home reads the maximum through the existing Worker summary endpoint');
  const weeklyCard = browserPage.locator('section[aria-label="Рекорд недели"]');
  await weeklyCard.getByText('WeeklyHolder, WeeklyTieHolder', { exact: false }).waitFor();
  await weeklyCard.getByText('Максимум подтверждённых убийств за матч: 30', { exact: true }).waitFor();
  assert.equal(await weeklyCard.getByText('99', { exact: true }).count(), 0, 'a result dated before the current Kyiv week is excluded');
  assert.equal(await weeklyCard.getByText(`${weekStartDay} — ${weekEndDay}`, { exact: false }).count(), 1,
    'the weekly card shows its Monday-to-Monday half-open interval');
  assert.equal(await weeklyCard.getByText(/полный охват неизвестен/i).count(), 1,
    'the widget does not claim complete archive coverage');

  const analyticsProfileRequests = [];
  browserPage.on('request', request => {
    const requestUrl = new URL(request.url());
    if (requestUrl.pathname.startsWith('/api/roster/profiles/')) analyticsProfileRequests.push(requestUrl.pathname);
  });
  await browserPage.locator('.mobile-nav-toggle').click();
  await browserPage.locator('#main-nav-list a[href="#matches"]').click();
  const analyticsRosterRead = browserPage.waitForResponse(response => new URL(response.url()).pathname === '/api/roster');
  await browserPage.locator('.section-tabs a[href="#analytics"]').click();
  const analyticsMembers = (await (await analyticsRosterRead).json()).items.filter(item => item.profileRef);
  const analyticsMember = analyticsMembers[0];
  const analyticsSecondMember = analyticsMembers[1];
  assert.ok(analyticsMember?.profileRef && analyticsSecondMember?.profileRef,
    `the Worker roster supplies two authorized profile references: ${JSON.stringify(analyticsMembers.map(item => ({ role: item.role, hasProfile: !!item.profileRef })))}`);
  await browserPage.waitForFunction(() => document.querySelector('#analytics-player-a')?.disabled === false);
  const optionValues = await browserPage.locator('#analytics-player-b option').evaluateAll(options => options.map(option => option.value));
  assert.ok(optionValues.includes(analyticsSecondMember.profileRef), 'the fresh Analytics roster includes the selected second player');
  await browserPage.locator('#analytics-period').selectOption('current-month');
  await browserPage.locator('#analytics-player-a').selectOption({ value: analyticsMember.profileRef });
  await browserPage.locator('#analytics-player-b').selectOption({ value: analyticsSecondMember.profileRef });
  await browserPage.getByRole('button', { name: 'Сравнить', exact: true }).click();
  await browserPage.locator('.analytics-results').first().waitFor();
  assert.equal(analyticsProfileRequests.length, 2, 'the initial comparison reads both profiles through the authorized Worker');
  assert.equal(await browserPage.locator('#analytics-period').inputValue(), 'current-month');
  assert.equal(await browserPage.evaluate(refs => {
    const stored = [localStorage, sessionStorage].flatMap(storage => Object.keys(storage).map(key => `${key}:${storage.getItem(key)}`)).join('\n');
    return refs.every(ref => !location.href.includes(ref) && !stored.includes(ref));
  }, [analyticsMember.profileRef, analyticsSecondMember.profileRef]), true, 'profile references stay out of URL and browser storage');

  const comparisonRequestsBeforeNavigation = analyticsProfileRequests.length;
  await browserPage.locator('.section-tabs a[href="#matches"]').click();
  await browserPage.goBack();
  await browserPage.waitForFunction(() => document.querySelector('#analytics-period')?.value === 'current-month'
    && document.querySelector('#analytics-player-a')?.disabled === false);
  await browserPage.waitForFunction((values) => document.querySelector('#analytics-player-a')?.value === values.first
    && document.querySelector('#analytics-player-b')?.value === values.second,
  { first: analyticsMember.profileRef, second: analyticsSecondMember.profileRef });
  assert.equal(await browserPage.locator('.analytics-results').count(), 0, 'the comparison result is not restored from memory');
  assert.equal(analyticsProfileRequests.length, comparisonRequestsBeforeNavigation, 'returning restores only inputs and sends no automatic profile reads');
  await browserPage.getByRole('button', { name: 'Сравнить', exact: true }).click();
  await browserPage.locator('.analytics-results').first().waitFor();
  assert.equal(analyticsProfileRequests.length, comparisonRequestsBeforeNavigation + 2,
    'the user can explicitly request a fresh comparison for the restored selections');

  await browserPage.locator('.section-tabs a[href="#matches"]').click();
  sessionAllowed = false;
  const revokedAnalyticsRoster = browserPage.waitForResponse(response => new URL(response.url()).pathname === '/api/roster');
  await browserPage.goBack();
  assert.equal((await revokedAnalyticsRoster).status(), 403, 'a revoked session is rejected during the fresh roster check on return');
  await browserPage.getByText('Ростер недоступен.', { exact: true }).waitFor();
  assert.equal(await browserPage.locator('#analytics-player-a').inputValue(), '');
  assert.equal(await browserPage.locator('#analytics-player-b').inputValue(), '');
  assert.equal(await browserPage.locator('.analytics-results').count(), 0, 'revoked access clears both selections and prior results');
  sessionAllowed = true;
  const restoredAnalyticsSession = await composition.binding.sessions.issueSession({
    personRef: PERSON_REF, provider: 'steam', subject: STEAM_SUBJECT,
    authenticationMethod: 'steam-openid-2.0', identityRevision: confirmedLink.identityRevision,
    expectedCommunityRevision: 'community-r1', notAfter: clock + 24 * 60 * 60_000,
  });
  assert.equal(restoredAnalyticsSession.status, 'issued', 'the isolated provider can establish a new session after the revoked one');
  if (restoredAnalyticsSession.status !== 'issued') return;
  cookie = `${SESSION_COOKIE}=${restoredAnalyticsSession.token}`;
  browserCookie = cookie;
  const retryAnalyticsRoster = browserPage.waitForResponse(response => new URL(response.url()).pathname === '/api/roster');
  await browserPage.getByRole('button', { name: 'Обновить ростер', exact: true }).click();
  assert.equal((await retryAnalyticsRoster).status(), 200, 'the explicit retry reads a new authorized roster');
  await browserPage.waitForFunction(() => document.querySelector('#analytics-player-a')?.disabled === false);
  assert.equal(await browserPage.locator('#analytics-player-a').inputValue(), '', 'a fresh authorized roster does not revive selections cleared by 403');
  assert.equal(await browserPage.locator('#analytics-player-b').inputValue(), '');

  await browserPage.addInitScript(() => {
    const NativeDate = Date;
    const fixedNow = NativeDate.parse('2026-12-15T10:00:00Z');
    globalThis.Date = class extends NativeDate {
      constructor(...args) { super(...(args.length ? args : [fixedNow])); }
      static now() { return fixedNow; }
    };
  });
  const profileRosterResponse = browserPage.waitForResponse(response => new URL(response.url()).pathname === '/api/roster');
  await browserPage.goto(`${uiServer.url}/#roster`, { waitUntil: 'domcontentloaded' });
  const profileRoster = await (await profileRosterResponse).json();
  const personalMemberIndex = profileRoster.items.findIndex(item => item.nickname === null && item.profileRef && item.role === 'Member');
  assert.ok(personalMemberIndex >= 0, 'the existing authorized roster includes the test member profile without exposing an internal identity');
  const openPersonalProfile = browserPage.locator(`[data-roster-profile-trigger="${personalMemberIndex}"]`);
  const allPeriodProfileResponse = browserPage.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname.startsWith('/api/roster/profiles/') && url.searchParams.get('period') === 'all';
  });
  await openPersonalProfile.click();
  const allPeriodResponse = await allPeriodProfileResponse;
  assert.equal(allPeriodResponse.status(), 200, 'the all-period profile uses the existing authorized Worker read');
  const allPeriodProfile = await allPeriodResponse.json();
  assert.ok(allPeriodProfile.statistics.wrapped, 'the authorized profile response includes the existing result-granted outcome projection');
  assert.equal(allPeriodProfile.statistics.wrapped.unknownOutcomeMatches, 2,
    'the Worker keeps the two unknown eligible outcomes separate from known W/D/L');
  await browserPage.locator('.profile-outcome-summary').getByText('Исходы за выбранный период', { exact: true }).waitFor();
  assert.match(await browserPage.locator('.profile-outcome-summary').innerText(), /Неизвестный исход\s+2/,
    'the all-period profile visibly reports unknown outcomes from the authorized projection');
  assert.match(await browserPage.locator('.profile-outcome-summary').innerText(), /Охват доступной истории\s+Неизвестен/,
    'the all-period summary does not imply complete history coverage');
  assert.equal(await browserPage.locator('.profile-outcome-summary').getByText(/WIN%/).count(), 1,
    'WIN% is shown from the server projection, not calculated from the visible history rows');
  assert.equal(await browserPage.locator('.profile-outcome-summary').getByText(/personal-prior-month|personal-prior-year/, { exact: false }).count(), 0,
    'the outcome summary does not expose canonical match identifiers');
  const priorMonthProfileResponsePromise = browserPage.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname.startsWith('/api/roster/profiles/') && url.searchParams.get('period') === 'custom'
      && url.searchParams.get('from') === priorMonthRange.from && url.searchParams.get('to') === priorMonthRange.to;
  });
  await browserPage.locator('#roster-period').selectOption('previous-month');
  const priorMonthProfileResponse = await priorMonthProfileResponsePromise;
  assert.equal(priorMonthProfileResponse.status(), 200, 'the previous-month profile uses the existing authorized custom-range read');
  const priorMonthProfile = await priorMonthProfileResponse.json();
  assert.deepEqual(priorMonthProfile.statistics.wrapped.confirmedOutcomes, { wins: 1, draws: 0, losses: 0 });
  assert.equal(priorMonthProfile.statistics.wrapped.unknownOutcomeMatches, 1);
  assert.equal(priorMonthProfile.statistics.wrapped.eligibleMatches, 2);
  await browserPage.locator('.profile-wrapped').getByText(`${priorMonthRange.from} — ${priorMonthRange.to}`, { exact: false }).waitFor();
  assert.equal(await browserPage.locator('.profile-wrapped').getByText(/1 \/ 0 \/ 0/).count(), 1,
    'the personal summary shows the canonical W/D/L for the previous month');
  assert.match(await browserPage.locator('.profile-wrapped').innerText(), /Неизвестный исход\s+1/,
    'unknown outcomes remain separate from the known W/D/L denominator');
  assert.equal(await browserPage.locator('.profile-wrapped').getByText('personal-outside-prior-month', { exact: false }).count(), 0,
    'the UI never exposes canonical match identifiers');
  const customProfileResponse = browserPage.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname.startsWith('/api/roster/profiles/') && url.searchParams.get('period') === 'custom'
      && url.searchParams.get('from') === priorMonthRange.from && url.searchParams.get('to') === priorMonthRange.to;
  });
  await browserPage.locator('#roster-period').selectOption('custom');
  assert.equal((await customProfileResponse).status(), 200, 'the custom profile period is read through the existing authorized Worker contract');
  await browserPage.locator('.profile-outcome-summary').getByText('Исходы за выбранный период', { exact: true }).waitFor();
  assert.match(await browserPage.locator('.profile-outcome-summary').innerText(), /Неизвестный исход\s+1/,
    'the custom-period profile exposes the separate unknown-outcome count');
  await browserPage.locator('#roster-period').selectOption('previous-year');
  const priorYearProfileResponse = await browserPage.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname.startsWith('/api/roster/profiles/') && url.searchParams.get('period') === 'custom'
      && url.searchParams.get('from') === priorYearRange.from && url.searchParams.get('to') === priorYearRange.to;
  });
  assert.equal(priorYearProfileResponse.status(), 200, 'the previous-year profile uses the existing authorized custom-range read');
  const priorYearProfile = await priorYearProfileResponse.json();
  const priorYearIncludesPreviousMonth = priorMonthRange.from.slice(0, 4) === priorYearRange.from.slice(0, 4);
  assert.deepEqual(priorYearProfile.statistics.wrapped.confirmedOutcomes,
    { wins: priorYearIncludesPreviousMonth ? 1 : 0, draws: 0, losses: 0 });
  assert.equal(priorYearProfile.statistics.wrapped.unknownOutcomeMatches, priorYearIncludesPreviousMonth ? 2 : 1);
  assert.equal(priorYearProfile.statistics.wrapped.winPercent, priorYearIncludesPreviousMonth ? 100 : null,
    'WIN% is absent only when the selected year has no known outcomes');
  await browserPage.locator('.profile-wrapped').getByText(`${priorYearRange.from} — ${priorYearRange.to}`, { exact: false }).waitFor();
  await browserPage.locator('#roster-period').selectOption('previous-month');
  await browserPage.locator('.profile-wrapped').getByText(`${priorMonthRange.from} — ${priorMonthRange.to}`, { exact: false }).waitFor();
  matchAllowed = false;
  const deniedPersonalProfileResponse = browserPage.waitForResponse(response => new URL(response.url()).pathname.startsWith('/api/roster/profiles/'));
  await browserPage.locator('#roster-period').selectOption('previous-year');
  assert.equal((await deniedPersonalProfileResponse).status(), 404, 'the Worker masks a profile denial as not found when the current match grant is revoked');
  await browserPage.getByRole('status').getByText('Профиль недоступен', { exact: true }).waitFor();
  assert.equal(await browserPage.locator('.profile-wrapped').count(), 0, 'a revoked profile read clears the protected Wrapped projection');
  assert.equal(await browserPage.locator('.profile-outcome-summary').count(), 0, 'a revoked profile read also clears the all/custom outcome summary');
  matchAllowed = true;

  await browserPage.locator('.mobile-nav-toggle').click();
  await browserPage.locator('#main-nav-list a[href="#home"]').click();
  await browserPage.locator('section[aria-label="В этот день"]').waitFor();

  const onThisDayCard = browserPage.locator('section[aria-label="В этот день"]');
  await onThisDayCard.getByText('Годовщина сегодня', { exact: true }).waitFor();
  assert.equal(await onThisDayCard.getByText('Другая годовщина', { exact: true }).count(), 0,
    'when two published records share a month and day, Home shows the most recent anniversary');
  assert.equal(await onThisDayCard.getByText('Запись только с месяцем', { exact: false }).count(), 0,
    'a month-precision record is not treated as a calendar day');
  assert.equal(await onThisDayCard.getByText('Архивная годовщина', { exact: false }).count(), 0,
    'an archived exact-day record is not shown to a member');
  assert.equal(await onThisDayCard.getByText('private provenance is not shown in the Home card', { exact: true }).count(), 0);
  assert.equal((await browserPage.evaluate(() => location.href)).includes(exactDayEntry.id), false,
    'no Chronicle identifier is added to the Home URL');
  await browserPage.getByRole('button', { name: 'UK', exact: true }).click();
  await browserPage.locator('section[aria-label="Рекорд тижня"]').getByText('WeeklyHolder', { exact: false }).waitFor();
  await browserPage.locator('section[aria-label="Цього дня"]').getByText('Годовщина сегодня UA', { exact: true }).waitFor();
  await browserPage.getByRole('button', { name: 'EN', exact: true }).click();
  await browserPage.locator('section[aria-label="Record of the week"]').getByText('WeeklyHolder', { exact: false }).waitFor();
  await browserPage.locator('section[aria-label="On this day"]').getByText('Годовщина сегодня EN', { exact: true }).waitFor();
  await browserPage.getByRole('button', { name: 'RU', exact: true }).click();
  const openChronicleFromAnniversary = onThisDayCard.getByRole('link', { name: 'Вся хроника', exact: true });
  await openChronicleFromAnniversary.click();
  await browserPage.getByRole('heading', { name: 'Хроника MAD', exact: true }).waitFor();
  assert.equal(new URL(browserPage.url()).hash, '#history', 'the anniversary card uses the existing Chronicle navigation');

  const olderYear = String(Number(todayPart('year')) - 2);
  await browserPage.locator('.cl-toolbar select').first().selectOption(olderYear);
  await browserPage.locator('.cl-toolbar input[type=search]').fill('Другая годовщина');
  await browserPage.locator('.mobile-nav-toggle').click();
  await browserPage.locator('#main-nav-list a[href="#home"]').click();
  const selectAnniversaryLink = browserPage.locator('section[aria-label="В этот день"]').getByRole('link', { name: 'Открыть событие в хронике', exact: true });
  await selectAnniversaryLink.waitFor();
  await selectAnniversaryLink.click();
  await browserPage.getByRole('heading', { name: 'Хроника MAD', exact: true }).waitFor();
  const openedAnniversary = browserPage.locator('.cl-item-card').filter({ hasText: 'Годовщина сегодня' });
  await openedAnniversary.waitFor();
  assert.equal(await openedAnniversary.count(), 1, 'the fresh Chronicle read displays the exact anniversary selected on Home once');
  await browserPage.locator('.cl-item-card').filter({ hasText: 'Другая годовщина' }).waitFor();
  assert.equal(await browserPage.locator('.cl-toolbar select').first().inputValue(), olderYear,
    'the Chronicle year filter survives leaving for Home and returning to the selected event');
  assert.equal(await browserPage.locator('.cl-toolbar input[type=search]').inputValue(), 'Другая годовщина',
    'the Chronicle search survives navigation to Home');
  await browserPage.getByText('Выбранное событие открыто с Главной и не входит в текущий фильтр; оно показано отдельно.', { exact: true }).waitFor();
  assert.equal(await browserPage.evaluate(() => document.activeElement?.textContent?.trim()), 'Годовщина сегодня',
    'keyboard focus moves to the heading of the freshly confirmed selected event');
  assert.equal((await browserPage.evaluate(() => location.href)).includes(exactDayEntry.id), false,
    'the selected Chronicle reference is never added to the URL');

  await browserPage.locator('.mobile-nav-toggle').click();
  await browserPage.locator('#main-nav-list a[href="#home"]').click();
  await browserPage.locator('section[aria-label="В этот день"]').getByText('Годовщина сегодня', { exact: true }).waitFor();
  archiveChronicleBeforeNextReadId = exactDayEntry.id;
  await browserPage.locator('section[aria-label="В этот день"]').getByRole('link', { name: 'Открыть событие в хронике', exact: true }).click();
  await browserPage.getByRole('heading', { name: 'Хроника MAD', exact: true }).waitFor();
  await browserPage.getByText('Выбранное событие больше недоступно. Открыта актуальная Хроника.', { exact: true }).waitFor();
  assert.equal(await browserPage.locator('.cl-item-card').filter({ hasText: 'Годовщина сегодня' }).count(), 0,
    'an entry archived between the Home click and the fresh Worker read is not shown');
  assert.equal(await browserPage.locator('.cl-toolbar select').first().inputValue(), olderYear,
    'an unavailable selection does not reset the Chronicle filter');

  await browserPage.locator('.mobile-nav-toggle').click();
  await browserPage.locator('#main-nav-list a[href="#home"]').click();
  const nowSelectedOlderAnniversary = browserPage.locator('section[aria-label="В этот день"]');
  await nowSelectedOlderAnniversary.getByText('Другая годовщина', { exact: true }).waitFor();
  const revokedNavigationSession = await composition.binding.sessions.issueSession({
    personRef: PERSON_REF, provider: 'steam', subject: STEAM_SUBJECT,
    authenticationMethod: 'steam-openid-2.0', identityRevision: confirmedLink.identityRevision,
    expectedCommunityRevision: 'community-r1', notAfter: clock + 24 * 60 * 60_000,
  });
  assert.equal(revokedNavigationSession.status, 'issued');
  if (revokedNavigationSession.status !== 'issued') return;
  assert.equal(await composition.binding.sessions.revokeCurrentSession(revokedNavigationSession.token, clock), true);
  browserCookie = `${SESSION_COOKIE}=${revokedNavigationSession.token}`;
  const revokedTargetRead = browserPage.waitForResponse(response => new URL(response.url()).pathname === '/api/community-life/chronicle'
    && response.request().method() === 'GET');
  await nowSelectedOlderAnniversary.getByRole('link', { name: 'Открыть событие в хронике', exact: true }).click();
  assert.equal((await revokedTargetRead).status(), 403, 'the fresh Chronicle read rejects the revoked session after the Home click');
  browserCookie = cookie;
  await browserPage.getByRole('heading', { name: 'Доступ ограничен', exact: true }).waitFor();
  assert.equal(await browserPage.locator('.cl-item-card').count(), 0,
    'a denied fresh read clears the previously shown Home selection and protected Chronicle entries');

  await browserPage.goto(`${uiServer.url}/#home`, { waitUntil: 'domcontentloaded' });
  const currentWeeklyResponse = browserPage.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === '/api/matches/summary' && url.searchParams.get('period') === 'custom';
  });
  await browserPage.reload();
  const currentWeeklyUrl = new URL((await currentWeeklyResponse).url());
  const currentWeekStart = currentWeeklyUrl.searchParams.get('from');
  assert.ok(currentWeekStart, 'the Home card supplies its actual requested week start');
  const priorWeekDay = new Date(`${currentWeekStart}T00:00:00Z`);
  priorWeekDay.setUTCDate(priorWeekDay.getUTCDate() - 1);
  const currentWeekRecord = { ...weeklyMatch(inWeekRecord.matchId, inWeekRecord.revision, currentWeekStart, 30), statistics: 'unknown' };
  const currentOutsideWeekRecord = weeklyMatch(outsideWeekRecord.matchId, outsideWeekRecord.revision, priorWeekDay.toISOString().slice(0, 10), 99);
  await database.batch([
    ...[currentWeekRecord, currentOutsideWeekRecord].flatMap(canonical => [
      database.prepare('UPDATE match_canonical_records SET date_sort_key = ?, record_json = ? WHERE match_id = ?')
        .bind(canonicalMatchRecencyKey(canonical), JSON.stringify(canonical), canonical.matchId),
      database.prepare('UPDATE match_canonical_revisions SET record_json = ? WHERE match_id = ? AND revision = ?')
        .bind(JSON.stringify(canonical), canonical.matchId, canonical.revision),
    ]),
  ]);
  await browserPage.reload();
  await browserPage.locator('section[aria-label="Рекорд недели"]').getByText('Подтверждённого максимума в доступных данных за эту неделю нет.', { exact: false }).waitFor();
  assert.equal(await browserPage.locator('section[aria-label="Рекорд недели"]').getByText('WeeklyHolder', { exact: false }).count(), 0,
    'a week without confirmed statistics is distinct from a confirmed record');
  await database.batch([
    ...[inWeekRecord, outsideWeekRecord].flatMap(canonical => [
      database.prepare('UPDATE match_canonical_records SET date_sort_key = ?, record_json = ? WHERE match_id = ?')
        .bind(canonicalMatchRecencyKey(canonical), JSON.stringify(canonical), canonical.matchId),
      database.prepare('UPDATE match_canonical_revisions SET record_json = ? WHERE match_id = ? AND revision = ?')
        .bind(JSON.stringify(canonical), canonical.matchId, canonical.revision),
    ]),
  ]);
  const revokedChronicleSession = await composition.binding.sessions.issueSession({
    personRef: PERSON_REF, provider: 'steam', subject: STEAM_SUBJECT,
    authenticationMethod: 'steam-openid-2.0', identityRevision: confirmedLink.identityRevision,
    expectedCommunityRevision: 'community-r1', notAfter: clock + 24 * 60 * 60_000,
  });
  assert.equal(revokedChronicleSession.status, 'issued');
  if (revokedChronicleSession.status !== 'issued') return;
  assert.equal(await composition.binding.sessions.revokeCurrentSession(revokedChronicleSession.token, clock), true,
    'the isolated second visitor session is durably revoked without affecting the primary test session');
  const revokedCookie = `${SESSION_COOKIE}=${revokedChronicleSession.token}`;
  const directRevokedChronicleRead = await worker.fetch(new Request('https://worker.invalid/api/community-life/chronicle', {
    method: 'GET', headers: { cookie: revokedCookie },
  }), bindings);
  assert.equal(directRevokedChronicleRead.status, 403, 'the isolated Worker directly rejects the durably revoked fixture cookie');
  browserCookie = revokedCookie;
  const revokedCookieGeneration = ++browserCookieGeneration;
  const revokedNavigationGeneration = ++browserNavigationGeneration;
  const belongsToRevokedNavigation = response => {
    const headers = response.headers();
    return headers['x-test-cookie-generation'] === String(revokedCookieGeneration)
      && headers['x-test-navigation-generation'] === String(revokedNavigationGeneration);
  };
  const revokedChronicleRead = browserPage.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === '/api/community-life/chronicle' && response.request().method() === 'GET'
      && belongsToRevokedNavigation(response);
  });
  const revokedSummaryRead = browserPage.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === '/api/matches/summary' && belongsToRevokedNavigation(response);
  });
  await browserPage.reload();
  assert.equal((await revokedSummaryRead).status(), 403, 'the Worker rejects the revoked session for the existing protected summary read');
  const revokedWeeklyCard = browserPage.locator('section[aria-label="Рекорд недели"]');
  await revokedWeeklyCard.getByText('Доступ ограничен.', { exact: true }).waitFor();
  assert.equal(await revokedWeeklyCard.getByText('WeeklyHolder', { exact: false }).count(), 0,
    'a denied refresh does not leave protected weekly holders visible');
  const deniedOnThisDayCard = browserPage.locator('section[aria-label="В этот день"]');
  assert.equal((await revokedChronicleRead).status(), 403, 'the current Worker rejects the durably revoked visitor session');
  await deniedOnThisDayCard.getByText('Доступ ограничен.', { exact: true }).waitFor();
  assert.equal(await deniedOnThisDayCard.getByText('Годовщина сегодня', { exact: true }).count(), 0,
    'a revoked Chronicle read cannot keep or restore the prior protected anniversary');
  matchStatisticsAllowed = false;
  browserCookie = cookie;
  await browserPage.reload();
  browserCookie = `${SESSION_COOKIE}=${technicalSession.token}`;

  await browserPage.goto(`${uiServer.url}/#history`, { waitUntil: 'domcontentloaded' });
  await browserPage.getByRole('heading', { name: 'Хроника MAD', exact: true }).waitFor();
  const chronicleCard = browserPage.locator('.cl-item-card').filter({ hasText: 'Исходная хроника' });
  await chronicleCard.getByRole('button', { name: 'Редактировать', exact: true }).click();
  const chronicleForm = browserPage.locator('form.cl-form-card');
  await chronicleForm.getByLabel('Заголовок (RU)').fill('Черновик RU');
  await chronicleForm.getByLabel('Заголовок (UA)').fill('Чернетка UA');
  await chronicleForm.getByLabel('Заголовок (EN)').fill('Draft EN');
  await chronicleForm.getByLabel('Описание (RU)').fill('Черновик описания RU');
  await chronicleForm.getByLabel('Описание (UA)').fill('Чернетка опису UA');
  await chronicleForm.getByLabel('Описание (EN)').fill('Draft summary EN');
  await chronicleForm.getByLabel('Основание / ссылка на протокол (необязательно)').fill('Draft source reference');
  await chronicleForm.getByLabel('Причина правки для журнала аудита (необязательно)').fill('Исправление по подтверждённому протоколу');
  const chronicleConcurrentEdit = await worker.fetch(new Request(`https://worker.invalid/api/community-life/chronicle/${chronicleEntry.id}`, {
    method: 'PATCH', headers: { cookie: browserCookie, 'content-type': 'application/json' },
    body: JSON.stringify({
      expectedRevision: 1,
      eventDate: '2026-12-13', datePrecision: 'day',
      title: { ru: 'Параллельная RU', uk: 'Паралельна UA', en: 'Concurrent EN' },
      summary: { ru: 'Параллельное описание', uk: 'Паралельний опис', en: 'Concurrent summary' },
      sourceNote: 'Concurrent source reference', reason: 'Concurrent edit for conflict scenario',
    }),
  }), bindings);
  assert.equal(chronicleConcurrentEdit.status, 200, 'a concurrent authorized update creates the current server revision');
  const firstUiPatch = browserPage.waitForResponse(response => new URL(response.url()).pathname === `/api/community-life/chronicle/${chronicleEntry.id}`
    && response.request().method() === 'PATCH');
  await chronicleForm.getByRole('button', { name: 'Сохранить изменения', exact: true }).click();
  assert.equal((await firstUiPatch).status(), 409, 'the stale UI revision is rejected by the Worker');
  await browserPage.getByRole('heading', { name: 'Текущая версия на сервере', exact: true }).waitFor();
  try { await browserPage.getByText(/RU: Параллельная RU — Параллельное описание/).waitFor({ timeout: 3000 }); }
  catch { throw new Error(`Chronicle conflict current version missing; page=${await browserPage.locator('body').innerText()}`); }
  await browserPage.getByText(/UA: Паралельна UA — Паралельний опис/).waitFor();
  await browserPage.getByText(/EN: Concurrent EN — Concurrent summary/).waitFor();
  await browserPage.getByText('Основание / источник: Concurrent source reference', { exact: true }).waitFor();
  assert.equal(await chronicleForm.getByLabel('Заголовок (RU)').inputValue(), 'Черновик RU');
  assert.equal(await chronicleForm.getByLabel('Заголовок (UA)').inputValue(), 'Чернетка UA');
  assert.equal(await chronicleForm.getByLabel('Заголовок (EN)').inputValue(), 'Draft EN');
  assert.equal(await chronicleForm.getByLabel('Причина правки для журнала аудита (необязательно)').inputValue(), 'Исправление по подтверждённому протоколу');
  assert.equal(chroniclePatches.length, 1, 'a 409 does not automatically resend the historical edit');
  await browserPage.getByRole('button', { name: 'Продолжить с текущей ревизией', exact: true }).click();
  assert.equal(await chronicleForm.getByLabel('Основание / ссылка на протокол (необязательно)').inputValue(), 'Draft source reference');
  const resolvedEdit = browserPage.waitForResponse(response => new URL(response.url()).pathname === `/api/community-life/chronicle/${chronicleEntry.id}`
    && response.request().method() === 'PATCH');
  await chronicleForm.getByRole('button', { name: 'Сохранить изменения', exact: true }).click();
  const resolvedEditResponse = await resolvedEdit;
  assert.equal(resolvedEditResponse.status(), 200);
  assert.equal(resolvedEditResponse.status(), 200, 'explicit continuation writes against the fresh revision');
  await browserPage.getByText('Изменения хроники сохранены с новой ревизией.', { exact: true }).waitFor();
  const firstAudit = await database.prepare(`
    SELECT action, previous_revision, next_revision, reason FROM community_chronicle_audit
    WHERE entry_id = ? ORDER BY rowid
  `).bind(chronicleEntry.id).all();
  assert.deepEqual(firstAudit.results, [
    { action: 'create', previous_revision: null, next_revision: 1, reason: null },
    { action: 'update', previous_revision: 1, next_revision: 2, reason: 'Concurrent edit for conflict scenario' },
    { action: 'update', previous_revision: 2, next_revision: 3, reason: 'Исправление по подтверждённому протоколу' },
  ], 'the competing edit and the continued draft both preserve their audit reasons and revision lineage');
  await browserPage.reload();
  const currentChronicleCard = browserPage.locator('.cl-item-card').filter({ hasText: 'Черновик RU' });
  await currentChronicleCard.getByText(/Ревизия #3/).waitFor();
  assert.equal(await currentChronicleCard.getByText('Черновик RU', { exact: true }).count(), 1,
    'the committed corrected entry remains visible after reload');

  await currentChronicleCard.getByRole('button', { name: 'Редактировать', exact: true }).click();
  await browserPage.locator('form.cl-form-card').getByLabel('Заголовок (RU)').fill('Draft must clear after Chronicle grant revocation');
  await database.prepare(`UPDATE community_roster_members SET role_value = 'Member', revision = 'community-tech-r5' WHERE person_ref = ?`)
    .bind(TECHNICAL_PERSON_REF).run();
  const revokedEditResponse = browserPage.waitForResponse(response => new URL(response.url()).pathname === `/api/community-life/chronicle/${chronicleEntry.id}`
    && response.request().method() === 'PATCH');
  await browserPage.locator('form.cl-form-card').getByRole('button', { name: 'Сохранить изменения', exact: true }).click();
  assert.equal((await revokedEditResponse).status(), 403, 'the Worker denies a write after the editor role is removed');
  await browserPage.locator('.cl-item-card').filter({ hasText: 'Черновик RU' }).waitFor();
  assert.equal(await browserPage.locator('form.cl-form-card').count(), 0, 'revocation clears the protected draft form');
  assert.equal(await browserPage.getByRole('button', { name: 'Редактировать', exact: true }).count(), 0,
    'the refreshed read-only projection removes editor actions');
  assert.equal(await browserPage.getByText('Draft must clear after Chronicle grant revocation', { exact: true }).count(), 0,
    'the revoked draft is not rendered back into the refreshed read projection');

  await database.prepare(`UPDATE community_roster_members SET role_value = 'President', revision = 'community-tech-r6' WHERE person_ref = ?`)
    .bind(TECHNICAL_PERSON_REF).run();
  await browserPage.getByRole('button', { name: 'Обновить', exact: true }).click();
  const refreshedEditorCard = browserPage.locator('.cl-item-card').filter({ hasText: 'Черновик RU' });
  await refreshedEditorCard.getByRole('button', { name: 'В архив', exact: true }).waitFor();
  const concurrentBeforeArchive = await worker.fetch(new Request(`https://worker.invalid/api/community-life/chronicle/${chronicleEntry.id}`, {
    method: 'PATCH', headers: { cookie: browserCookie, 'content-type': 'application/json' },
    body: JSON.stringify({
      expectedRevision: 3,
      title: { ru: 'Concurrent before archive', uk: 'Паралельно перед архівом', en: 'Concurrent before archive' },
      reason: 'Concurrent edit before archive',
    }),
  }), bindings);
  assert.equal(concurrentBeforeArchive.status, 200);
  const archiveConflict = browserPage.waitForResponse(response => new URL(response.url()).pathname === `/api/community-life/chronicle/${chronicleEntry.id}`
    && response.request().method() === 'PATCH');
  await refreshedEditorCard.getByRole('button', { name: 'В архив', exact: true }).click();
  assert.equal((await archiveConflict).status(), 409, 'archiving uses its captured revision and reports the conflict');
  await browserPage.getByText(/Concurrent before archive — Draft summary EN/).waitFor();
  await browserPage.getByText('Текущий статус: Опубликована', { exact: true }).waitFor();
  assert.equal(chroniclePatches.length, 4, 'the archive conflict does not trigger an automatic second PATCH');
  const explicitArchive = browserPage.waitForResponse(response => new URL(response.url()).pathname === `/api/community-life/chronicle/${chronicleEntry.id}`
    && response.request().method() === 'PATCH');
  await browserPage.getByRole('button', { name: 'Применить действие к текущей версии', exact: true }).click();
  const explicitArchiveResponse = await explicitArchive;
  assert.equal(explicitArchiveResponse.status(), 200, 'the separately confirmed archive action uses the current revision');
  await browserPage.reload();
  const archivedChronicleCard = browserPage.locator('.cl-item-card').filter({ hasText: 'Concurrent before archive' });
  await archivedChronicleCard.getByText(/Ревизия #5/).waitFor();
  await archivedChronicleCard.locator('.cl-meta-line').filter({ hasText: 'В архиве' }).waitFor();
  await database.prepare(`UPDATE community_roster_members SET role_value = 'Warden', revision = 'community-tech-r7' WHERE person_ref = ?`)
    .bind(TECHNICAL_PERSON_REF).run();

  // F16: submit through the real Media UI, moderate through the protected queue,
  // then revoke moderation while that queue is open and verify the UI drops it.
  browserCookie = cookie;
  await browserPage.getByRole('button', { name: 'RU', exact: true }).click();
  await browserPage.goto(`${uiServer.url}/#history/media`, { waitUntil: 'domcontentloaded' });
  await browserPage.locator('.media-section').waitFor();
  await browserPage.getByRole('button', { name: 'Предложить материал', exact: true }).click();
  const mediaForm = browserPage.locator('form.community-life__create-form');
  await mediaForm.getByLabel('Заголовок').fill('Изолированный клип для медиагалереи');
  await mediaForm.getByLabel('Описание').fill('Тестовая публикация через интерфейс Worker.');
  const mediaSubmitResponse = browserPage.waitForResponse(response => new URL(response.url()).pathname === '/api/community-life/media'
    && response.request().method() === 'POST');
  await mediaForm.getByRole('button', { name: 'Отправить на модерацию', exact: true }).click();
  const mediaSubmitResult = await mediaSubmitResponse;
  assert.equal(mediaSubmitResult.status(), 201, 'an eligible member submits through the real Worker-backed Media form');
  await browserPage.getByText('Материал принят в очередь модерации.', { exact: true }).waitFor();
  const firstMediaSubmission = await database.prepare(`SELECT media_id AS mediaId FROM community_media_items WHERE title = ?`)
    .bind('Изолированный клип для медиагалереи').first();
  assert.ok(firstMediaSubmission?.mediaId, 'the submitted UI record is durable in the test D1');
  assert.equal(await browserPage.locator('.media-card').filter({ hasText: 'Изолированный клип для медиагалереи' }).count(), 0,
    'pending material is not exposed in the approved gallery');
  await browserPage.reload();
  await browserPage.locator('.media-section').waitFor();
  await browserPage.getByRole('button', { name: 'Предложить материал', exact: true }).waitFor();
  assert.equal(await browserPage.getByRole('button', { name: 'Предложить материал', exact: true }).count(), 1,
    'the submission capability is restored only from the fresh Worker projection after reload');

  browserCookie = `${SESSION_COOKIE}=${technicalSession.token}`;
  const mediaModeratorRead = await worker.fetch(new Request('https://worker.invalid/api/community-life/media', { headers: { cookie: browserCookie } }), bindings);
  const mediaModeratorBody = await mediaModeratorRead.clone().text();
  assert.equal(mediaModeratorRead.status, 200, `the current Warden has Media read access: ${mediaModeratorBody}`);
  const mediaModeratorProjection = await mediaModeratorRead.json();
  assert.equal(mediaModeratorProjection.permissions.canModerate, true);
  assert.equal(mediaModeratorProjection.moderationQueue.length, 1);
  const mediaUiListResponse = browserPage.waitForResponse(response => new URL(response.url()).pathname === '/api/community-life/media'
    && response.request().method() === 'GET');
  await browserPage.reload();
  const mediaUiProjection = await (await mediaUiListResponse).json();
  assert.deepEqual({ status: mediaUiProjection.status, canModerate: mediaUiProjection.permissions?.canModerate, pending: mediaUiProjection.moderationQueue?.length },
    { status: 'empty', canModerate: true, pending: 1 }, 'the browser Worker request receives the fresh Warden projection');
  try { await browserPage.getByRole('heading', { name: 'Очередь модерации', exact: true }).waitFor({ timeout: 7000 }); }
  catch { throw new Error(`Media moderation queue was not rendered after fresh Warden access; page=${await browserPage.locator('body').innerText()}`); }
  const firstQueueItem = browserPage.locator('.community-life__record').filter({ hasText: 'Изолированный клип для медиагалереи' });
  await firstQueueItem.getByRole('button', { name: 'Одобрить', exact: true }).waitFor();
  const approveMediaResponse = browserPage.waitForResponse(response => new URL(response.url()).pathname === `/api/community-life/media/${firstMediaSubmission.mediaId}/moderation`
    && response.request().method() === 'POST');
  await firstQueueItem.getByRole('button', { name: 'Одобрить', exact: true }).click();
  assert.equal((await approveMediaResponse).status(), 200, 'the authorized moderator approves through the protected Media queue');
  await browserPage.getByText('Решение модерации сохранено.', { exact: true }).waitFor();
  browserCookie = cookie;
  await browserPage.reload();
  await browserPage.locator('.media-card').filter({ hasText: 'Изолированный клип для медиагалереи' }).waitFor();

  await browserPage.getByRole('button', { name: 'Предложить материал', exact: true }).click();
  await mediaForm.getByLabel('Заголовок').fill('Конкурирующее решение модерации');
  await mediaForm.getByLabel('Описание').fill('Устаревшая карточка должна получить 409 без повтора.');
  const secondSubmitResponse = browserPage.waitForResponse(response => new URL(response.url()).pathname === '/api/community-life/media'
    && response.request().method() === 'POST');
  await mediaForm.getByRole('button', { name: 'Отправить на модерацию', exact: true }).click();
  const secondSubmit = await secondSubmitResponse;
  assert.equal(secondSubmit.status(), 201);
  await browserPage.getByText('Материал принят в очередь модерации.', { exact: true }).waitFor();
  const secondMediaSubmission = await database.prepare(`SELECT media_id AS mediaId FROM community_media_items WHERE title = ?`)
    .bind('Конкурирующее решение модерации').first();
  assert.ok(secondMediaSubmission?.mediaId);

  browserCookie = `${SESSION_COOKIE}=${technicalSession.token}`;
  await browserPage.reload();
  await browserPage.getByRole('heading', { name: 'Очередь модерации', exact: true }).waitFor();
  const staleQueueItem = browserPage.locator('.community-life__record').filter({ hasText: 'Конкурирующее решение модерации' });
  await staleQueueItem.getByRole('button', { name: 'Одобрить', exact: true }).waitFor();
  const concurrentApproval = await worker.fetch(new Request(`https://worker.invalid/api/community-life/media/${secondMediaSubmission.mediaId}/moderation`, {
    method: 'POST', headers: { cookie: browserCookie, 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'approve', expectedRevision: 1 }),
  }), bindings);
  assert.equal(concurrentApproval.status, 200, 'the concurrent moderator action advances the server revision first');
  const staleApproval = browserPage.waitForResponse(response => new URL(response.url()).pathname === `/api/community-life/media/${secondMediaSubmission.mediaId}/moderation`
    && response.request().method() === 'POST');
  await staleQueueItem.getByRole('button', { name: 'Одобрить', exact: true }).click();
  assert.equal((await staleApproval).status(), 409, 'the stale UI action is rejected against the current revision');
  await browserPage.getByText('Состояние материала уже изменилось. Список обновлён.', { exact: true }).waitFor();
  await browserPage.getByText('Конкурирующее решение модерации', { exact: true }).waitFor();
  assert.equal(mediaModerationRequests.filter(path => path.endsWith(`/${secondMediaSubmission.mediaId}/moderation`)).length, 1,
    'the 409 does not automatically repeat moderation with the stale revision');

  browserCookie = cookie;
  await browserPage.reload();
  await browserPage.locator('.media-card').filter({ hasText: 'Конкурирующее решение модерации' }).waitFor();
  await browserPage.getByRole('button', { name: 'Предложить материал', exact: true }).click();
  await mediaForm.getByLabel('Заголовок').fill('Ожидает модерации после отзыва');
  await mediaForm.getByLabel('Описание').fill('Запись останется закрытой после потери права модерации.');
  const thirdSubmitResponse = browserPage.waitForResponse(response => new URL(response.url()).pathname === '/api/community-life/media'
    && response.request().method() === 'POST');
  await mediaForm.getByRole('button', { name: 'Отправить на модерацию', exact: true }).click();
  const thirdSubmit = await thirdSubmitResponse;
  assert.equal(thirdSubmit.status(), 201);
  await browserPage.getByText('Материал принят в очередь модерации.', { exact: true }).waitFor();
  const thirdMediaSubmission = await database.prepare(`SELECT media_id AS mediaId FROM community_media_items WHERE title = ?`)
    .bind('Ожидает модерации после отзыва').first();
  assert.ok(thirdMediaSubmission?.mediaId);

  browserCookie = `${SESSION_COOKIE}=${technicalSession.token}`;
  await browserPage.reload();
  await browserPage.getByRole('heading', { name: 'Очередь модерации', exact: true }).waitFor();
  const revokedQueueItem = browserPage.locator('.community-life__record').filter({ hasText: 'Ожидает модерации после отзыва' });
  await revokedQueueItem.getByRole('button', { name: 'Одобрить', exact: true }).waitFor();
  await browserPage.getByRole('button', { name: 'Предложить материал', exact: true }).click();
  const staleModeratorDraft = browserPage.locator('form.community-life__create-form');
  await staleModeratorDraft.getByLabel('Заголовок').fill('Черновик удаляется при отзыве права');
  await database.prepare(`UPDATE community_roster_members SET role_value = 'Member', revision = 'community-tech-media-revoked' WHERE person_ref = ?`)
    .bind(TECHNICAL_PERSON_REF).run();
  const moderationStarted = new Promise(resolve => { mediaModerationResponseStartedResolve = resolve; });
  delayedMediaModerationRelease = new Promise(resolve => { releaseMediaModerationResponseResolve = resolve; });
  delayNextMediaModerationResponse = true;
  const revokedModerationResponse = browserPage.waitForResponse(response => new URL(response.url()).pathname === `/api/community-life/media/${thirdMediaSubmission.mediaId}/moderation`
    && response.request().method() === 'POST');
  await revokedQueueItem.getByRole('button', { name: 'Одобрить', exact: true }).click();
  assert.equal(await moderationStarted, 403, 'the Worker denies moderation after the current role is revoked');
  const freshRevokedMediaRead = browserPage.waitForResponse(response => new URL(response.url()).pathname === '/api/community-life/media'
    && response.request().method() === 'GET');
  await browserPage.getByRole('button', { name: 'Фото', exact: true }).click();
  const freshMediaResponse = await freshRevokedMediaRead;
  const freshMediaProjection = await freshMediaResponse.json();
  assert.deepEqual(freshMediaProjection.permissions, { canSubmit: true, canModerate: false },
    'the fresh list reflects current Member permissions before the delayed moderation response returns');
  await browserPage.getByRole('button', { name: 'Предложить материал', exact: true }).waitFor();
  assert.equal(await browserPage.getByRole('heading', { name: 'Очередь модерации', exact: true }).count(), 0,
    'the fresh read removes the protected queue for a member while the denied write response is still pending');
  assert.equal(await browserPage.locator('form.community-life__create-form').count(), 0,
    'the submission draft and form are cleared when the fresh projection reports moderator-right loss');
  assert.equal(await browserPage.getByText('Черновик удаляется при отзыве права', { exact: true }).count(), 0);
  assert.equal(await browserPage.locator('.media-card').filter({ hasText: 'Ожидает модерации после отзыва' }).count(), 0,
    'pending content remains excluded from the accessible gallery');
  releaseMediaModerationResponseResolve?.();
  assert.equal((await revokedModerationResponse).status(), 403);
  await browserPage.waitForTimeout(50);
  assert.equal(await browserPage.getByRole('heading', { name: 'Очередь модерации', exact: true }).count(), 0,
    'the late 403 response cannot restore the revoked moderation queue');
  assert.equal(await browserPage.getByText('Черновик удаляется при отзыве права', { exact: true }).count(), 0,
    'the late response cannot restore the cleared moderator draft');
  const mediaRows = await database.prepare(`SELECT media_id, moderation_status, revision FROM community_media_items`).all();
  assert.equal(mediaRows.results.length, 3, 'only the three intentional UI submissions exist in the test D1');
  const mediaById = new Map(mediaRows.results.map(row => [row.media_id, row]));
  assert.equal(mediaById.get(firstMediaSubmission.mediaId).moderation_status, 'approved');
  assert.equal(mediaById.get(secondMediaSubmission.mediaId).moderation_status, 'approved');
  assert.equal(mediaById.get(thirdMediaSubmission.mediaId).moderation_status, 'pending', 'the denied moderator action did not alter the D1 row');
  const mediaAudit = await database.prepare(`SELECT media_id, action FROM community_media_audit ORDER BY rowid`).all();
  assert.deepEqual(mediaAudit.results.map(row => row.action), ['submitted', 'approved', 'submitted', 'approved', 'submitted'],
    'D1 retains successful submission and moderation audit actions only');
  await database.prepare(`UPDATE community_roster_members SET role_value = 'Warden', revision = 'community-tech-r8' WHERE person_ref = ?`)
    .bind(TECHNICAL_PERSON_REF).run();
  browserCookie = cookie;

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
  await database.prepare(`UPDATE community_roster_members SET role_value = 'Member', revision = 'community-tech-r2' WHERE person_ref = ?`)
    .bind(TECHNICAL_PERSON_REF).run();
  const currentTechnicalLink = await community.accountLinks.resolveConfirmed({ provider: 'steam', subject: TECHNICAL_STEAM_SUBJECT, at: clock });
  assert.equal(currentTechnicalLink.status, 'confirmed');
  if (currentTechnicalLink.status !== 'confirmed') return;
  const lobbyRecipientSession = await composition.binding.sessions.issueSession({
    personRef: TECHNICAL_PERSON_REF, provider: 'steam', subject: TECHNICAL_STEAM_SUBJECT,
    authenticationMethod: 'steam-openid-2.0', identityRevision: currentTechnicalLink.identityRevision,
    expectedCommunityRevision: 'community-tech-r2', notAfter: NOW + 24 * 60 * 60_000,
  });
  assert.equal(lobbyRecipientSession.status, 'issued');
  if (lobbyRecipientSession.status !== 'issued') return;
  const recipientCookie = `${SESSION_COOKIE}=${lobbyRecipientSession.token}`;
  lobbyRecipientPage = await browser.newPage({ viewport: { width: 390, height: 844 } });
  let recipientCookieForRequests = recipientCookie;
  let recipientActiveReads = 0;
  const recipientActiveStatuses = [];
  await lobbyRecipientPage.route('**/api/**', async route => {
    const activeRead = new URL(route.request().url()).pathname === '/api/community-life/lobby/active';
    if (activeRead) recipientActiveReads++;
    const response = await route.fetch({ headers: { ...route.request().headers(), cookie: recipientCookieForRequests } });
    if (activeRead) recipientActiveStatuses.push(response.status());
    await route.fulfill({ response });
  });
  await lobbyRecipientPage.goto(`${uiServer.url}/#home`, { waitUntil: 'domcontentloaded' });
  await lobbyRecipientPage.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
  });
  const recipientLobby = lobbyRecipientPage.locator('section[aria-label="MAD Lobby"]');
  await recipientLobby.getByText('Вы пока не отметили намерение играть.', { exact: true }).waitFor();
  await recipientLobby.getByRole('button', { name: 'Хочу играть' }).click();
  await recipientLobby.getByText(/Ваше намерение активно до/).waitFor();
  try {
    await recipientLobby.getByText('Ищут игру сейчас', { exact: false }).waitFor({ timeout: 4000 });
  } catch {
    throw new Error(`Lobby group projection missing after recipient intent; status=${await recipientLobby.innerText()} reads=${JSON.stringify(recipientActiveStatuses)}`);
  }

  const readsBeforeHidden = recipientActiveReads;
  await lobbyRecipientPage.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await lobbyRecipientPage.waitForTimeout(15_500);
  assert.equal(recipientActiveReads, readsBeforeHidden, 'a hidden Lobby screen does not poll protected invitations');
  await lobbyRecipientPage.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const resumeReadDeadline = Date.now() + 3000;
  while (recipientActiveReads === readsBeforeHidden && Date.now() < resumeReadDeadline) await lobbyRecipientPage.waitForTimeout(100);
  assert.equal(recipientActiveReads, readsBeforeHidden + 1, 'returning to the active Lobby screen performs one reconciliation read');

  await browserPage.bringToFront();
  await browserPage.evaluate(() => Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' }));
  await lobby.getByRole('button', { name: 'Пригласить' }).click();
  await lobby.getByText('Приглашение отправлено.').waitFor();
  const receiverReadsBeforeInvite = recipientActiveReads;
  await recipientLobby.getByText('Входящее', { exact: false }).waitFor({ timeout: 20_000 });
  assert.ok(recipientActiveReads > receiverReadsBeforeInvite, 'the already-open recipient screen refreshes the new invitation without reload');
  const incoming = recipientLobby.locator('.cl-lobby-row').filter({ hasText: 'Входящее' });
  await incoming.getByRole('button', { name: 'Принять' }).click();
  await incoming.getByText(/Принято/).waitFor();
  assert.deepEqual(lobbyMutations, ['POST'], 'the primary member sent one play intent; the recipient uses its own separate browser session');
  await browserPage.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await lobby.getByText(/Принято/).waitFor({ timeout: 8000 });
  assert.equal(await lobbyRecipientPage.locator('section[aria-label="MAD Lobby"]').count(), 1, 'recipient remains in the same mounted screen throughout invitation and acceptance');
  const lobbyRows = await database.prepare(`SELECT status, revision FROM community_lobby_invitations`).all();
  assert.equal(lobbyRows.results.length, 1);
  assert.equal(lobbyRows.results[0].status, 'accepted', 'the accepted invitation is confirmed in the isolated D1 store');

  const readsBeforePostAcceptRefresh = recipientActiveReads;
  const responsesBeforePostAcceptRefresh = recipientActiveStatuses.length;
  await lobbyRecipientPage.bringToFront();
  await lobbyRecipientPage.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
  });
  const postAcceptReadDeadline = Date.now() + 3000;
  while (recipientActiveStatuses.length === responsesBeforePostAcceptRefresh && Date.now() < postAcceptReadDeadline) await lobbyRecipientPage.waitForTimeout(100);
  assert.equal(recipientActiveReads, readsBeforePostAcceptRefresh + 1, 'returning to the recipient screen refreshes its protected projection once');
  const readsBeforeRevocation = recipientActiveReads;
  recipientCookieForRequests = recipientCookie;
  await database.prepare(`UPDATE community_roster_members SET membership_status = 'former', revision = 'community-tech-r3' WHERE person_ref = ?`)
    .bind(TECHNICAL_PERSON_REF).run();
  await lobbyRecipientPage.evaluate(() => window.dispatchEvent(new Event('focus')));
  const revokeReadDeadline = Date.now() + 5000;
  while (recipientActiveStatuses.length === responsesBeforePostAcceptRefresh + 1 && Date.now() < revokeReadDeadline) await lobbyRecipientPage.waitForTimeout(100);
  assert.equal(recipientActiveReads, readsBeforeRevocation + 1, 'the open Lobby performs one fresh read after access context changes');
  assert.equal(recipientActiveStatuses.at(-1), 403, 'the current Worker denies the former member');
  await recipientLobby.getByText(/Доступ (к приглашениям )?ограничен\./).waitFor({ timeout: 8000 });
  assert.equal(await recipientLobby.getByText('Принято', { exact: true }).count(), 0, '403 clears the previously protected invitation projection');
  assert.equal(await recipientLobby.getByRole('button', { name: 'Принять' }).count(), 0, 'revoked access removes invitation actions');
  await lobbyRecipientPage.close();
  lobbyRecipientPage = null;

  await lobby.getByRole('button', { name: 'Отозвать намерение' }).click();
  await lobby.getByText('Намерение отозвано', { exact: true }).waitFor();
  assert.deepEqual(lobbyMutations, ['POST', 'DELETE'], 'the primary UI sends one join and one own-intent withdrawal');
  await browserPage.reload();
  await browserPage.locator('section[aria-label="MAD Lobby"]').getByText('Намерение отозвано', { exact: true }).waitFor();
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM community_lobby_play_intents').first()).count, 2,
    'the two independently authorized play-intent rows are durable in the isolated D1');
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
  await browserPage.evaluate(() => window.dispatchEvent(new Event('focus')));
  await revokedLobby.getByText('Доступ ограничен.', { exact: true }).waitFor({ timeout: 8000 });
  assert.equal(await revokedLobby.getByRole('button', { name: 'Отозвать намерение' }).count(), 0,
    'a current-session denial clears the protected intent and removes its action');
  } catch (error) {
    console.error('D1 Worker test failed:', error);
    throw error;
  }
});
