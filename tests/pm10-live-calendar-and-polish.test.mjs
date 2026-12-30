import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { chromium } from 'playwright';
import { createCloudflareApiWorker, createD1SteamAccessComposition } from '../apps/api/src/index.ts';
import { createD1SteamCommunityReaders } from '../modules/community/src/persistence/d1-steam-readers.ts';
import { resolveChromiumExecutablePath } from './support/chromium-executable.mjs';

const NOW = Date.parse('2026-12-20T12:00:00Z');
const PERSON = 'person:pm10-calendar';
const SUBJECT = '76561198000000000';
const options = {
  publicOrigin: 'https://mad.example', startPath: '/auth/steam', callbackPath: '/auth/steam/callback',
  successPath: '/', sessionCookieName: '__Host-mad_session', now: () => NOW,
};

function d1Adapter(db) {
  return {
    async batch(statements) { return Promise.all(statements.map(statement => statement.query.trimStart().startsWith('SELECT') ? statement.all() : statement.run())); },
    prepare(query) {
      let values = [];
      const statement = {
        query,
        bind(...next) { values = next; return statement; },
        async first() { return db.prepare(query).get(...values) ?? null; },
        async all() { return { success: true, results: db.prepare(query).all(...values) }; },
        async run() { const result = db.prepare(query).run(...values); return { success: true, meta: { changes: Number(result.changes) } }; },
      };
      return statement;
    },
  };
}

async function makeDatabase(role = 'President') {
  const db = new DatabaseSync(':memory:');
  for (const name of [
    '0001_foundation_event_receipts.sql', '0002_matches_d1_core.sql', '0003_matches_read_view_revision.sql',
    '0004_identity_sessions.sql', '0005_community_identity_reads.sql', '0007_community_calendar_creations.sql',
    '0010_community_lobby_play_intents.sql', '0011_community_nickname_periods.sql', '0012_community_charter_revisions.sql',
    '0013_community_media_items.sql', '0014_community_assembly_threads.sql', '0015_community_chronicle_entries.sql',
    '0016_community_admin_controls.sql', '0017_community_lobby_invitations.sql', '0018_community_achievements.sql',
    '0019_community_remediation_guards.sql', '0020_community_ag05_security_remediation.sql', '0021_match_read_cursor_filter_scope.sql',
  ]) db.exec(await readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8'));
  db.prepare(`INSERT INTO community_external_account_links (
    account_link_id, provider, subject, person_ref, status, evidence_ref, confirmed_by, valid_from, valid_until
  ) VALUES ('link:pm10', 'steam', ?, ?, 'confirmed', 'proof:pm10', 'person:approver', '2026-12-01T00:00:00.000Z', NULL)`).run(SUBJECT, PERSON);
  db.prepare(`INSERT INTO community_roster_members (
    person_ref, revision, identity_status, membership_status, role_status, role_value
  ) VALUES (?, ?, 'confirmed', 'active', 'confirmed', ?)`).run(PERSON, `community-pm10-${role}`, role);
  return db;
}

test('Steam Access composition serves live D1 Calendar and applies session, role, audience, and recovery gates', async () => {
  const raw = await makeDatabase();
  const database = d1Adapter(raw);
  const composition = createD1SteamAccessComposition(database, options);
  const worker = createCloudflareApiWorker(() => composition.dependencies);
  const issue = async role => {
    const identity = await createD1SteamCommunityReaders(database).accountLinks.resolveConfirmed({ provider: 'steam', subject: SUBJECT, at: NOW });
    assert.equal(identity.status, 'confirmed');
    const result = await composition.access.binding.sessions.issueSession({
      personRef: PERSON, provider: 'steam', subject: SUBJECT, authenticationMethod: 'steam-openid-2.0',
      identityRevision: identity.identityRevision, expectedCommunityRevision: `community-pm10-${role}`, notAfter: NOW + 60_000,
    });
    assert.equal(result.status, 'issued');
    return result.token;
  };
  const request = (path, token, init = {}) => worker.fetch(new Request(`https://mad.example${path}`, {
    ...init,
    headers: { ...(init.body ? { 'content-type': 'application/json' } : {}), ...(token ? { cookie: `__Host-mad_session=${token}` } : {}), ...(init.headers ?? {}) },
  }), { DB: database });
  const body = (title = 'PM10 community session', audience = 'training') => ({
    title, description: 'A persisted event for the Calendar integration.', time: '2026-12-22T18:00:00Z', audience,
  });
  try {
    const president = await issue('President');
    const capability = await request('/api/community-life/calendar/events', president);
    assert.equal(capability.status, 200);
    assert.deepEqual(await capability.json(), { allowed: true, audiences: ['community', 'training'] });
    const createdResponse = await request('/api/community-life/calendar/events', president, {
      method: 'POST', headers: { 'idempotency-key': 'pm10-calendar-create' }, body: JSON.stringify(body()),
    });
    assert.equal(createdResponse.status, 201, JSON.stringify(await createdResponse.clone().json()));
    assert.match(createdResponse.headers.get('vary') ?? '', /cookie/i);
    assert.equal(createdResponse.headers.get('x-content-type-options'), 'nosniff');
    const created = (await createdResponse.json()).event;
    assert.match(created.id, /^calendar-/);
    assert.equal(created.revision, 'r1');
    const updatedResponse = await request(`/api/community-life/calendar/events/${created.id}`, president, {
      method: 'PATCH', headers: { 'idempotency-key': 'pm10-calendar-update' },
      body: JSON.stringify({ title: 'PM10 updated session', description: created.description, time: created.time, expected: { revision: 'r1', title: created.title, time: created.time, description: created.description } }),
    });
    assert.equal(updatedResponse.status, 200);
    const updated = (await updatedResponse.json()).event;
    assert.equal(updated.revision, 'r2');
    const home = await request('/api/community-life/home', president);
    assert.equal(home.status, 200);
    assert.ok((await home.json()).calendar.items.some(item => item.key === created.id && item.title.en === 'PM10 updated session'));
    assert.equal((await request('/api/community-life/calendar/events', president, {
      method: 'POST', headers: { 'idempotency-key': 'pm10-disallowed-audience' }, body: JSON.stringify(body('Disallowed audience', 'private')),
    })).status, 403);

    raw.prepare('UPDATE community_roster_members SET revision = ?, role_value = ? WHERE person_ref = ?').run('community-pm10-Game Warden', 'Game Warden', PERSON);
    const gameWarden = await issue('Game Warden');
    const gwCap = await request('/api/community-life/calendar/events', gameWarden);
    assert.equal(gwCap.status, 200);
    assert.deepEqual(await gwCap.json(), { allowed: true, audiences: ['community', 'training'] });
    assert.equal((await request('/api/community-life/calendar/events', gameWarden, {
      method: 'POST', headers: { 'idempotency-key': 'pm10-gw-training' }, body: JSON.stringify(body('Game Warden training', 'training')),
    })).status, 201);

    raw.prepare('UPDATE community_roster_members SET revision = ?, role_value = ? WHERE person_ref = ?').run('community-pm10-Member', 'Member', PERSON);
    const member = await issue('Member');
    assert.equal((await request('/api/community-life/home', member)).status, 200);
    const memberCapability = await request('/api/community-life/calendar/events', member);
    assert.equal(memberCapability.status, 200);
    assert.deepEqual(await memberCapability.json(), { allowed: false, audiences: [] });
    assert.equal((await request('/api/community-life/calendar/events', member, { method: 'POST', headers: { 'idempotency-key': 'pm10-member' }, body: JSON.stringify(body()) })).status, 403);

    assert.equal((await request('/api/community-life/home', null)).status, 403);
    assert.equal((await request('/api/community-life/calendar/events', null)).status, 401);
    raw.prepare('UPDATE community_roster_members SET revision = ?, role_value = ? WHERE person_ref = ?').run('community-pm10-Candidate', 'Candidate', PERSON);
    const candidate = await issue('Candidate');
    const candidateHome = await request('/api/community-life/home', candidate);
    assert.equal(candidateHome.status, 200);
    assert.equal((await candidateHome.json()).calendar.status, 'restricted');
    assert.equal((await request('/api/community-life/calendar/events', candidate, { method: 'POST', headers: { 'idempotency-key': 'pm10-candidate' }, body: JSON.stringify(body()) })).status, 403);

    raw.prepare('UPDATE community_roster_members SET revision = ?, role_value = ? WHERE person_ref = ?').run('community-pm10-President', 'President', PERSON);
    const locked = await issue('President');
    raw.prepare("UPDATE community_recovery_gate SET state = 'locked_pending_reconciliation' WHERE gate_id = 'primary'").run();
    const lockedHome = await request('/api/community-life/home', locked);
    assert.equal(lockedHome.status, 403);
    assert.equal((await request('/api/community-life/calendar/events', locked, { method: 'POST', headers: { 'idempotency-key': 'pm10-locked' }, body: JSON.stringify(body()) })).status, 403);
  } finally {
    raw.close();
  }
});

test('frontend useCommunityLifeFeed renders persisted live calendar-* / r1 events from D1 Steam Access composition', { timeout: 25_000 }, async () => {
  const raw = await makeDatabase('President');
  const database = d1Adapter(raw);
  const composition = createD1SteamAccessComposition(database, options);
  const worker = createCloudflareApiWorker(() => composition.dependencies);
  const identity = await createD1SteamCommunityReaders(database).accountLinks.resolveConfirmed({ provider: 'steam', subject: SUBJECT, at: NOW });
  assert.equal(identity.status, 'confirmed');
  const issued = await composition.access.binding.sessions.issueSession({
    personRef: PERSON, provider: 'steam', subject: SUBJECT, authenticationMethod: 'steam-openid-2.0',
    identityRevision: identity.identityRevision, expectedCommunityRevision: 'community-pm10-President', notAfter: NOW + 60_000,
  });
  assert.equal(issued.status, 'issued');
  const createRes = await worker.fetch(new Request('https://mad.example/api/community-life/calendar/events', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': 'pm10-ui-live-event', cookie: `__Host-mad_session=${issued.token}` },
    body: JSON.stringify({ title: 'Live D1 Training Match', description: 'Persisted canonical calendar event.', time: '2026-12-22T18:00:00Z', audience: 'training' }),
  }), { DB: database });
  assert.equal(createRes.status, 201);

  const distDir = resolve(fileURLToPath(new URL('../apps/web/dist', import.meta.url)));
  const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.png': 'image/png', '.json': 'application/json' };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname.startsWith('/api/')) {
      const response = await worker.fetch(new Request(`https://mad.example${url.pathname}${url.search}`, {
        method: req.method,
        headers: { cookie: `__Host-mad_session=${issued.token}`, accept: 'application/json' },
      }), { DB: database });
      res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
      res.end(Buffer.from(await response.arrayBuffer()));
      return;
    }
    const target = join(distDir, url.pathname === '/' ? 'index.html' : url.pathname.slice(1));
    try {
      const data = await readFile(target);
      res.writeHead(200, { 'content-type': mime[extname(target)] ?? 'application/octet-stream' });
      res.end(data);
    } catch {
      res.writeHead(404); res.end('Not found');
    }
  });
  await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
  const { port } = server.address();
  const browser = await chromium.launch({ executablePath: resolveChromiumExecutablePath(), headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    // The persisted event below is the readiness signal, independent of other background requests.
    await page.goto(`http://127.0.0.1:${port}/#calendar`, { waitUntil: 'domcontentloaded' });
    await page.getByText('Live D1 Training Match').first().waitFor({ timeout: 10_000 });
  } finally {
    await browser.close();
    await new Promise(closeDone => server.close(() => closeDone()));
    raw.close();
  }
});
