import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, createReadStream, statSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from 'playwright';
import { resolveChromiumExecutablePath } from './support/chromium-executable.mjs';
import {
  createCloudflareApiWorker,
  createD1SteamAccessComposition,
} from '../apps/api/src/index.ts';

/**
 * Reproducible ISOLATED verification of the full end-to-end chain:
 *   Steam OpenID start -> mocked OpenID callback verification -> D1 access_sessions cookie
 *   -> server-side Access policy -> live F01 Home & AG-01/AG-02 APIs -> Vite SPA in Chromium
 *   -> server logout & immediate 403 revocation.
 *
 * NOTE: Uses a deterministic mocked Steam OpenID provider (zero live Steam credentials);
 * does NOT constitute confirmation of live cloud Steam OpenID production sign-in.
 */

const MIGRATION_FILES = [
  '0001_foundation_event_receipts.sql',
  '0002_matches_d1_core.sql',
  '0003_matches_read_view_revision.sql',
  '0004_identity_sessions.sql',
  '0005_community_identity_reads.sql',
  '0007_community_calendar_creations.sql',
  '0008_matches_statistics_contributions.sql',
  '0009_match_read_cursor_boundary.sql',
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
];

function sqliteD1(sqlite) {
  const statement = (sql, params = []) => ({
    bind: (...next) => statement(sql, next),
    all: async () => ({ success: true, results: sqlite.prepare(sql).all(...params) }),
    first: async () => sqlite.prepare(sql).get(...params) ?? null,
    run: async () => ({ success: true, meta: { changes: Number(sqlite.prepare(sql).run(...params).changes) } }),
    _sql: sql,
    _params: params,
  });
  return {
    prepare: sql => statement(sql),
    batch: async statements => statements.map(st => {
      if (/^\s*SELECT\b/i.test(st._sql)) {
        return { success: true, results: sqlite.prepare(st._sql).all(...st._params) };
      }
      const res = sqlite.prepare(st._sql).run(...st._params);
      return { success: true, meta: { changes: Number(res.changes) } };
    }),
  };
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};

test('AG-03 isolated E2E: Steam OpenID -> D1 Session -> Access -> F01 Home & AG-01/AG-02 UI -> Logout', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'mad-ag03-e2e-'));
  const sqlite = new DatabaseSync(join(dir, 'isolated.sqlite'));
  let server;
  let browser;
  t.after(async () => {
    await browser?.close();
    server?.close();
    sqlite.close();
    await rm(dir, { recursive: true, force: true });
  });

  for (const file of MIGRATION_FILES) {
    sqlite.exec(await readFile(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }

  const STEAM_ID = '76561198099999999';
  const PERSON_REF = 'person:isolated-president';
  const COOKIE_NAME = '__Host-mad_session';
  const PUBLIC_ORIGIN = 'https://isolated.mad.invalid';
  const START_PATH = '/_internal/auth/steam/start';
  const CALLBACK_PATH = '/_internal/auth/steam/callback';

  sqlite.prepare(`
    INSERT INTO community_external_account_links (
      account_link_id, provider, subject, person_ref, status, evidence_ref, confirmed_by, valid_from, valid_until
    ) VALUES ('link:iso-1', 'steam', ?, ?, 'confirmed', 'ev:iso-link', 'person:mad-dad', '2026-12-01T00:00:00.000Z', NULL)
  `).run(STEAM_ID, PERSON_REF);
  sqlite.prepare(`
    INSERT INTO community_roster_members (person_ref, revision, identity_status, membership_status, role_status, role_value)
    VALUES (?, 'iso-rev-1', 'confirmed', 'active', 'confirmed', 'President')
  `).run(PERSON_REF);
  sqlite.prepare(`
    INSERT INTO community_nickname_periods (
      nickname_period_id, person_ref, nickname, status, source_kind, start_status, effective_from,
      effective_from_evidence_ref, end_status, effective_until, end_evidence_ref, evidence_ref,
      identity_link_evidence_ref, confirmed_by, confirmed_at
    ) VALUES ('np:iso-1', ?, 'IsolatedPresident', 'confirmed', 'roster-entry', 'unknown', NULL, NULL, 'open', NULL, NULL, 'ev:iso-np', 'ev:iso-link', 'person:mad-dad', '2026-12-01T00:00:00.000Z')
  `).run(PERSON_REF);

  const db = sqliteD1(sqlite);
  const composition = createD1SteamAccessComposition(db, {
    publicOrigin: PUBLIC_ORIGIN,
    startPath: START_PATH,
    callbackPath: CALLBACK_PATH,
    successPath: '/',
    sessionCookieName: COOKIE_NAME,
    fetchProvider: async () => new Response('ns:http://specs.openid.net/auth/2.0\nis_valid:true\n', { status: 200 }),
  });
  const worker = createCloudflareApiWorker(() => composition.dependencies);

  // Step 1: Isolated Steam OpenID start -> callback -> D1 session cookie
  const startRes = await worker.fetch(new Request(`${PUBLIC_ORIGIN}${START_PATH}`), { DB: db });
  assert.equal(startRes.status, 303);
  const startCookie = (startRes.headers.get('set-cookie') ?? '').split(';')[0];
  const redirectLocation = new URL(startRes.headers.get('location'));
  const returnTo = new URL(redirectLocation.searchParams.get('openid.return_to'));
  const stateParam = returnTo.searchParams.get('state');
  assert.ok(stateParam && stateParam.length >= 16);

  const freshNonce = `${new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')}isolatednonce001`;
  const callbackUrl = new URL(`${PUBLIC_ORIGIN}${CALLBACK_PATH}`);
  callbackUrl.searchParams.set('state', stateParam);
  callbackUrl.searchParams.set('openid.ns', 'http://specs.openid.net/auth/2.0');
  callbackUrl.searchParams.set('openid.mode', 'id_res');
  callbackUrl.searchParams.set('openid.op_endpoint', 'https://steamcommunity.com/openid/login');
  callbackUrl.searchParams.set('openid.claimed_id', `https://steamcommunity.com/openid/id/${STEAM_ID}`);
  callbackUrl.searchParams.set('openid.identity', `https://steamcommunity.com/openid/id/${STEAM_ID}`);
  callbackUrl.searchParams.set('openid.return_to', returnTo.toString());
  callbackUrl.searchParams.set('openid.response_nonce', freshNonce);
  callbackUrl.searchParams.set('openid.assoc_handle', '1234567890');
  callbackUrl.searchParams.set('openid.signed', 'signed,op_endpoint,claimed_id,identity,return_to,response_nonce,assoc_handle');
  callbackUrl.searchParams.set('openid.sig', 'isolated-signature');

  const callbackRes = await worker.fetch(new Request(callbackUrl.toString(), {
    headers: startCookie ? { cookie: startCookie } : {},
  }), { DB: db });
  assert.equal(callbackRes.status, 303);
  const setCookieHeader = callbackRes.headers.getSetCookie?.().find(c => c.startsWith(`${COOKIE_NAME}=`))
    ?? (callbackRes.headers.get('set-cookie') ?? '').split(',').map(s => s.trim()).find(c => c.startsWith(`${COOKIE_NAME}=`))
    ?? '';
  assert.match(setCookieHeader, new RegExp(`^${COOKIE_NAME}=`));
  assert.match(setCookieHeader, /HttpOnly/i);
  const sessionCookieHeader = setCookieHeader.split(';')[0];

  // Confirm D1 persisted the server session row
  const sessionCount = sqlite.prepare('SELECT COUNT(*) AS count FROM access_sessions').get().count;
  assert.equal(sessionCount, 1, 'D1 access_sessions must contain the issued session');

  // A second isolated browser session for the same authorized manager is used
  // only to create a real revision conflict in the shared test D1 record.
  const issuedSession = sqlite.prepare('SELECT * FROM access_sessions LIMIT 1').get();
  const secondToken = 'B'.repeat(43);
  sqlite.prepare(`INSERT INTO access_sessions (
    session_id, token_digest, person_ref, provider, provider_subject, authentication_method,
    identity_revision, community_revision, access_revision, created_at, expires_at, revoked_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`).run(
    'isolated-second-session', createHash('sha256').update(secondToken).digest('hex'),
    issuedSession.person_ref, issuedSession.provider, issuedSession.provider_subject,
    issuedSession.authentication_method, issuedSession.identity_revision, issuedSession.community_revision,
    issuedSession.access_revision, issuedSession.created_at, issuedSession.expires_at,
  );
  const secondSessionCookie = `${COOKIE_NAME}=${secondToken}`;

  // Seed one Chronicle entry through the authenticated Worker API so F01 Home shows live D1 data
  const seedChronicle = await worker.fetch(new Request(`${PUBLIC_ORIGIN}/api/community-life/chronicle`, {
    method: 'POST',
    headers: {
      cookie: sessionCookieHeader,
      'content-type': 'application/json',
      'idempotency-key': 'iso-chronicle-001',
    },
    body: JSON.stringify({
      eventDate: '2018-09-01',
      datePrecision: 'day',
      title: { ru: 'Основание MAD (D1)', uk: 'Заснування MAD (D1)', en: 'Founding of MAD (D1)' },
      summary: { ru: 'Подтверждённая запись из D1.', uk: 'Підтверджений запис з D1.', en: 'Confirmed D1 entry.' },
    }),
  }), { DB: db });
  assert.equal(seedChronicle.status, 201);

  const charterText = (ru, uk, en) => ({ ru, uk, en });
  const charterSectionsV1 = [
    { sectionId: 'stable-principle', number: '1', heading: charterText('Старое название', 'Стара назва', 'Old title'), paragraphs: [charterText('Неизменный пункт', 'Незмінний пункт', 'Unchanged clause')] },
    { sectionId: 'removed-principle', number: '2', heading: charterText('Удалённый раздел', 'Вилучений розділ', 'Removed section'), paragraphs: [charterText('Старый пункт', 'Старий пункт', 'Old clause')] },
  ];
  const charterSectionsV2 = [
    { sectionId: 'stable-principle', number: '1.1', heading: charterText('Новое название', 'Нова назва', 'New title'), paragraphs: [charterText('Неизменный пункт', 'Незмінний пункт', 'Unchanged clause')] },
    { sectionId: 'added-principle', number: '2', heading: charterText('Новый раздел', 'Новий розділ', 'Added section'), paragraphs: [charterText('Новый пункт', 'Новий пункт', 'New clause')] },
  ];
  const insertCharterRevision = (revisionId, versionLabel, order, effectiveAt, sections, isCurrent) => {
    const sectionsJson = JSON.stringify(sections);
    const title = JSON.stringify(charterText('Тестовая редакция Хартии', 'Тестова редакція Хартії', 'Test Charter revision'));
    const summary = JSON.stringify(charterText('Изолированная проверочная редакция.', 'Ізольована перевірна редакція.', 'Isolated verification revision.'));
    sqlite.prepare(`INSERT INTO community_charter_revisions (
      revision_id, version_label, revision_order, effective_at, published_at, source_ref,
      title_json, summary_json, sections_json, content_digest, is_current
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      revisionId, versionLabel, order, effectiveAt, effectiveAt, `test://isolated-charter/${revisionId}`,
      title, summary, sectionsJson, 'a'.repeat(64), isCurrent ? 1 : 0,
    );
  };
  insertCharterRevision('isolated-charter-v1', 'Test v1', 1, '2025-01-01T00:00:00Z', charterSectionsV1, false);
  insertCharterRevision('isolated-charter-v2', 'Test v2', 2, '2026-01-01T00:00:00Z', charterSectionsV2, true);

  // Step 2: Serve built Vite SPA + route /api/** through the real D1 Worker using the real D1 session cookie
  const distDir = new URL('../apps/web/dist/', import.meta.url).pathname;
  server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (url.pathname === '/favicon.ico') { res.writeHead(204); res.end(); return; }
    if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/_internal/')) {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = chunks.length ? Buffer.concat(chunks) : undefined;
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
      if (url.pathname === '/api/community-life/home') {
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        res.end(JSON.stringify({
          chronicle: { status: 'empty', items: [] },
          calendar: { status: 'empty', items: [] },
          assembly: { status: 'empty', items: [] },
          lobby: { status: 'unavailable' },
        }));
        return;
      }
      const workerResp = await worker.fetch(
        new Request(`${PUBLIC_ORIGIN}${url.pathname}${url.search}`, { method: req.method, headers, body }),
        { DB: db },
      );
      res.writeHead(workerResp.status, Object.fromEntries(workerResp.headers.entries()));
      res.end(Buffer.from(await workerResp.arrayBuffer()));
      return;
    }
    const rel = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '');
    const filePath = join(distDir, rel);
    if (existsSync(filePath) && statSync(filePath).isFile()) {
      res.writeHead(200, { 'Content-Type': MIME_TYPES[extname(filePath)] || 'application/octet-stream' });
      createReadStream(filePath).pipe(res);
    } else {
      res.writeHead(404);
      res.end('Not found');
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const uiUrl = `http://127.0.0.1:${port}`;

  const chromiumPath = resolveChromiumExecutablePath(chromium);
  browser = await chromium.launch({ headless: true, ...(chromiumPath ? { executablePath: chromiumPath } : {}) });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const browserErrors = [];
  let expectedAchievementConflict = false;
  let expectedIndeterminateReply = false;
  let expectedIndeterminateProposal = false;
  let expectedRevokedAssemblyRead = false;
  let expectedAssemblyRefreshDenied = false;
  let denyNextAssemblyRefresh = false;
  page.on('pageerror', err => browserErrors.push(`pageerror: ${err.message}`));
  page.on('console', msg => {
    if (msg.type() === 'error'
      && !(expectedAchievementConflict && msg.text().includes('409 (Conflict)'))
      && !(expectedIndeterminateReply && /failed|ERR_FAILED/i.test(msg.text()))
      && !(expectedIndeterminateProposal && /failed|ERR_FAILED/i.test(msg.text()))
      && !(expectedRevokedAssemblyRead && msg.text().includes('401 (Unauthorized)'))
      && !(expectedAssemblyRefreshDenied && msg.text().includes('403 (Forbidden)'))) {
      browserErrors.push(`console.error: ${msg.text()}`);
    }
  });

  let uiSessionCookieHeader = sessionCookieHeader;
  let downgradeOnNextAchievementRead = false;
  await page.route('**/api/**', route => route.fetch({
    headers: { ...route.request().headers(), cookie: uiSessionCookieHeader },
  }).then(response => route.fulfill({ response })));
  await page.route('**/api/community-life/achievements', async route => {
    if (!downgradeOnNextAchievementRead || route.request().method() !== 'GET') return route.fallback();
    downgradeOnNextAchievementRead = false;
    const response = await route.fetch({ headers: { ...route.request().headers(), cookie: uiSessionCookieHeader } });
    const latest = await response.json();
    await route.fulfill({ response, json: { ...latest, permissions: { canManage: false }, holders: undefined } });
  });
  await page.route('**/api/community-life/assembly', async route => {
    if (denyNextAssemblyRefresh && route.request().method() === 'GET') {
      denyNextAssemblyRefresh = false;
      await route.fulfill({ status: 403, contentType: 'application/json', body: '{"error":"restricted"}' });
      return;
    }
    await route.fallback();
  });

  // Step 3: Verify F01 Home renders live D1 Chronicle entry + real AG-01/AG-02 cards + Admin Panel F13 tab
  const allSummaryRequest = page.waitForRequest(request => {
    const url = new URL(request.url());
    return url.pathname === '/api/matches/summary' && url.searchParams.get('scope') === 'all';
  });
  await page.goto(`${uiUrl}/#home`, { waitUntil: 'domcontentloaded' });
  await allSummaryRequest;
  await page.getByText('Основание MAD (D1)').waitFor({ state: 'visible', timeout: 8000 });
  assert.equal(await page.locator('#main-nav-list .nav-button').count(), 7, 'primary navigation remains strictly 7 items');
  await page.locator('.cl-admin-trigger').waitFor({ state: 'visible', timeout: 8000 });
  await page.locator('.cl-admin-trigger').click();
  await page.getByRole('tab', { name: 'Эксплуатация · F13' }).click();
  await page.getByText('27 / 27').waitFor({ state: 'visible', timeout: 5000 });
  await page.getByRole('button', { name: 'Закрыть' }).click();

  // Verify AG-01 & AG-02 routes load cleanly with the same real D1 session
  for (const [hash, selector] of [
    ['#history', '#chronicle-heading'],
    ['#history/media', '.media-section'],
    ['#assembly', '.assembly-section'],
    ['#assembly/charter', '.charter-section'],
    ['#roster/junior', '#roster-heading'],
    ['#achievements', '#achievements-registry-heading'],
  ]) {
    await page.goto(`${uiUrl}/${hash}`, { waitUntil: 'domcontentloaded' });
    await page.locator(selector).first().waitFor({ state: 'visible', timeout: 8000 });
  }

  // F06 achievement correction through the actual Worker-backed UI and D1.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${uiUrl}/#achievements`, { waitUntil: 'domcontentloaded' });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true,
    'achievement correction controls fit the mobile viewport');
  await page.getByRole('button', { name: 'Зафиксировать достижение' }).click();
  await page.getByLabel('Название (RU)').fill('Изолированный рекорд');
  await page.getByLabel('Название (UA)').fill('Ізольований рекорд');
  await page.getByLabel('Название (EN)').fill('Isolated record');
  await page.getByLabel('Описание (RU)').fill('Проверочная запись');
  await page.getByLabel('Описание (UA)').fill('Перевірний запис');
  await page.getByLabel('Описание (EN)').fill('Verification record');
  await page.getByLabel('Подтверждённый показатель (необязательно)').fill('40 kills');
  await page.getByLabel('Подтверждённое основание (обязательно)').fill('Основание из тестовой фикстуры');
  await page.getByRole('button', { name: 'Сохранить запись' }).click();
  await page.getByText('Изолированный рекорд', { exact: true }).waitFor({ state: 'visible', timeout: 5000 });
  await page.getByRole('button', { name: 'UK', exact: true }).click();
  await page.getByRole('button', { name: 'Виправити показник або підставу' }).waitFor({ state: 'visible' });
  await page.getByRole('button', { name: 'EN', exact: true }).click();
  await page.getByRole('button', { name: 'Correct metric or basis' }).waitFor({ state: 'visible' });
  await page.getByRole('button', { name: 'RU', exact: true }).click();
  await page.getByRole('button', { name: 'Исправить показатель или основание' }).click();
  await page.getByLabel('Подтверждённый показатель (необязательно)').fill('44 kills');
  await page.getByLabel('Подтверждённое основание (обязательно)').fill('Черновик основания после конфликта');
  await page.getByLabel('Причина изменения (необязательно)').fill('Уточнение результата');

  const listBeforeConflict = await worker.fetch(new Request(`${PUBLIC_ORIGIN}/api/community-life/achievements`, {
    headers: { cookie: secondSessionCookie },
  }), { DB: db });
  assert.equal(listBeforeConflict.status, 200);
  const conflictItem = (await listBeforeConflict.json()).items.find(item => item.title.ru === 'Изолированный рекорд');
  assert.ok(conflictItem);
  const concurrentUpdate = await worker.fetch(new Request(`${PUBLIC_ORIGIN}/api/community-life/achievements/${encodeURIComponent(conflictItem.id)}`, {
    method: 'PATCH',
    headers: { cookie: secondSessionCookie, 'content-type': 'application/json' },
    body: JSON.stringify({ expectedRevision: conflictItem.revision, metricValue: '43 kills', evidenceNote: 'Конкурирующая версия', reason: 'Вторая сессия' }),
  }), { DB: db });
  assert.equal(concurrentUpdate.status, 200, 'second active D1 session commits a competing revision');
  expectedAchievementConflict = true;
  await page.getByRole('button', { name: 'Сохранить исправление' }).click();
  await page.getByText('Запись изменилась после открытия формы', { exact: true }).waitFor({ state: 'visible', timeout: 5000 });
  expectedAchievementConflict = false;
  assert.equal(await page.getByLabel('Подтверждённый показатель (необязательно)').inputValue(), '44 kills', 'the user draft is preserved after 409');
  assert.equal(await page.getByLabel('Подтверждённое основание (обязательно)').inputValue(), 'Черновик основания после конфликта');
  await page.getByText('Конкурирующая версия', { exact: true }).waitFor({ state: 'visible' });
  await page.getByRole('button', { name: 'Подтвердить исправление по актуальной версии' }).click();
  await page.getByText('Запись достижения обновлена.', { exact: true }).waitFor({ state: 'visible', timeout: 5000 });
  assert.equal(sqlite.prepare(`SELECT COUNT(*) AS count FROM community_achievements WHERE achievement_id = ?`).get(conflictItem.id).count, 1,
    'correction updates the existing achievement without creating a duplicate');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByText('Черновик основания после конфликта', { exact: true }).waitFor({ state: 'visible', timeout: 5000 });
  assert.equal(await page.getByText('44 kills', { exact: true }).count(), 1, 'the confirmed correction persists after reload');

  // A valid read-only projection after a later 409 clears privileged local state
  // while keeping the latest authorized registry projection visible.
  await page.getByRole('button', { name: 'Исправить показатель или основание' }).click();
  await page.getByLabel('Подтверждённое основание (обязательно)').fill('Черновик удалить после конфликта прав');
  const currentAchievement = sqlite.prepare(`SELECT revision FROM community_achievements WHERE achievement_id = ?`).get(conflictItem.id);
  const readOnlyConflict = await worker.fetch(new Request(`${PUBLIC_ORIGIN}/api/community-life/achievements/${encodeURIComponent(conflictItem.id)}`, {
    method: 'PATCH',
    headers: { cookie: secondSessionCookie, 'content-type': 'application/json' },
    body: JSON.stringify({ expectedRevision: currentAchievement.revision, metricValue: '45 kills', evidenceNote: 'Read-only conflict fixture', reason: 'Concurrent isolated revision' }),
  }), { DB: db });
  assert.equal(readOnlyConflict.status, 200);
  downgradeOnNextAchievementRead = true;
  expectedAchievementConflict = true;
  const readOnlyList = page.waitForResponse(response => new URL(response.url()).pathname === '/api/community-life/achievements'
    && response.request().method() === 'GET');
  const readOnlyPatch = page.waitForResponse(response => new URL(response.url()).pathname.endsWith(`/${conflictItem.id}`)
    && response.request().method() === 'PATCH');
  await page.getByRole('button', { name: 'Сохранить исправление' }).click();
  assert.equal((await readOnlyPatch).status(), 409);
  const readOnlyProjection = await readOnlyList;
  assert.equal(readOnlyProjection.status(), 200);
  assert.equal((await readOnlyProjection.json()).permissions.canManage, false);
  expectedAchievementConflict = false;
  await page.waitForFunction(() => document.querySelectorAll('.cl-item-head .cl-head-actions button').length === 0, null, { timeout: 5000 });
  assert.equal(await page.locator('.cl-form-card').count(), 0, 'read-only response closes the privileged editor');
  assert.equal(await page.locator('input').evaluateAll(inputs => inputs.some(input => input.value === 'Черновик удалить после конфликта прав')),
    false, 'read-only response clears the privileged draft');
  assert.equal(await page.getByRole('button', { name: 'Исправить показатель или основание' }).count(), 0,
    'read-only response removes privileged actions');
  assert.equal(await page.getByText('Read-only conflict fixture', { exact: true }).count(), 1,
    'read-only response renders the allowed current projection');

  // F19: drop the response after the Worker has durably inserted a reply, then
  // explicitly retry the same key/payload and verify D1 replay returns one row.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${uiUrl}/#assembly`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Новое предложение' }).click();
  await page.getByLabel('Заголовок предложения').fill('Изолированная тема для повтора');
  await page.getByLabel('Описание и аргументация').fill('Проверка безопасного повтора реплики.');
  let proposalResponseDropped = true;
  let proposalPostCount = 0;
  await page.route('**/api/community-life/assembly/threads', async route => {
    if (route.request().method() !== 'POST') { await route.fallback(); return; }
    proposalPostCount++;
    if (!proposalResponseDropped) { await route.fallback(); return; }
    proposalResponseDropped = false;
    const committedResponse = await route.fetch({
      headers: { ...route.request().headers(), cookie: sessionCookieHeader },
    });
    assert.equal(committedResponse.status(), 201, 'the proposal committed before its response was dropped');
    await route.abort();
  });
  expectedIndeterminateProposal = true;
  await page.getByRole('button', { name: 'Опубликовать тему' }).click();
  await page.getByText('Результат не подтверждён:', { exact: false }).waitFor({ state: 'visible', timeout: 5000 });
  expectedIndeterminateProposal = false;
  assert.equal(proposalPostCount, 1, 'the uncertain proposal is posted only once');
  assert.equal(sqlite.prepare(`SELECT COUNT(*) AS count FROM community_assembly_threads WHERE title = ?`).get('Изолированная тема для повтора').count, 1,
    'the lost response corresponds to one durable proposal');
  await page.getByRole('button', { name: 'Проверить список тем' }).click();
  await page.getByText('Изолированная тема для повтора', { exact: true }).waitFor({ state: 'visible', timeout: 5000 });
  await page.getByText('Список обновлён, но он не подтверждает результат именно этой попытки.', { exact: false }).waitFor({ state: 'visible' });
  assert.equal(proposalPostCount, 1, 'checking the current list does not repeat the proposal POST');
  await page.getByRole('button', { name: 'Подготовить новое предложение' }).click();
  await page.getByLabel('Заголовок предложения').fill('Черновик перед отказом проверки');
  await page.getByLabel('Описание и аргументация').fill('Это намерение не должно оставаться после отказа.');
  proposalResponseDropped = true;
  expectedIndeterminateProposal = true;
  await page.getByRole('button', { name: 'Опубликовать тему' }).click();
  await page.getByText('Результат не подтверждён:', { exact: false }).waitFor({ state: 'visible', timeout: 5000 });
  expectedIndeterminateProposal = false;
  denyNextAssemblyRefresh = true;
  expectedAssemblyRefreshDenied = true;
  await page.getByRole('button', { name: 'Проверить список тем' }).click();
  await page.getByText('Доступ к обсуждениям MAD Assembly ограничен для текущей сессии.', { exact: true }).waitFor({ state: 'visible' });
  expectedAssemblyRefreshDenied = false;
  assert.equal(await page.getByText('Черновик перед отказом проверки', { exact: true }).count(), 0,
    'a denied list refresh clears the uncertain proposal and its private draft');
  assert.equal(proposalPostCount, 2, 'the denied refresh also does not repeat the uncertain proposal POST');
  assert.equal(await page.getByLabel('Заголовок предложения').count(), 0,
    'a denied list refresh removes the proposal form');
  await page.getByRole('button', { name: 'Проверить снова', exact: true }).click();
  await page.getByText('Изолированная тема для повтора', { exact: true }).waitFor({ state: 'visible', timeout: 5000 });
  await page.locator('.community-life__record').filter({ hasText: 'Изолированная тема для повтора' })
    .getByRole('button', { name: 'Открыть обсуждение' }).click();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true,
    'Assembly reply controls fit the mobile viewport');
  await page.getByRole('button', { name: 'UK', exact: true }).click();
  await page.getByLabel('Додати репліку в обговорення').waitFor({ state: 'visible' });
  await page.getByRole('button', { name: 'EN', exact: true }).click();
  await page.getByLabel('Add a reply to the discussion').waitFor({ state: 'visible' });
  await page.getByRole('button', { name: 'RU', exact: true }).click();
  const lostReplyBody = 'Реплика после потери ответа Worker';
  await page.getByLabel('Добавить реплику в обсуждение').fill(lostReplyBody);
  let dropReplyResponse = true;
  let firstReplyCommandKey = '';
  let replayedReplyCommandKey = '';
  await page.route('**/api/community-life/assembly/threads/*/replies', async route => {
    const commandKey = route.request().headers()['idempotency-key'] ?? '';
    if (dropReplyResponse) {
      dropReplyResponse = false;
      firstReplyCommandKey = commandKey;
      const committedResponse = await route.fetch({
        headers: { ...route.request().headers(), cookie: sessionCookieHeader },
      });
      assert.equal(committedResponse.status(), 201, 'the first reply committed before its response was dropped');
      await route.abort();
      return;
    }
    replayedReplyCommandKey = commandKey;
    await route.fallback();
  });
  expectedIndeterminateReply = true;
  await page.getByRole('button', { name: 'Отправить реплику' }).click();
  await page.getByText(/Ответ не подтверждён:/).waitFor({ state: 'visible', timeout: 5000 });
  expectedIndeterminateReply = false;
  assert.equal(await page.getByLabel('Добавить реплику в обсуждение').isDisabled(), true,
    'the exact submitted payload remains locked while outcome is uncertain');
  const assemblyThreadId = sqlite.prepare(`SELECT thread_id FROM community_assembly_threads WHERE title = ?`).get('Изолированная тема для повтора').thread_id;
  assert.equal(sqlite.prepare(`SELECT COUNT(*) AS count FROM community_assembly_replies WHERE thread_id = ?`).get(assemblyThreadId).count, 1,
    'the lost-response scenario has exactly one durable reply before retry');
  const persistedAssemblyRead = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === '/api/community-life/assembly'
      && response.request().method() === 'GET' && response.status() === 200;
  });
  await page.getByRole('button', { name: 'Повторить ту же реплику' }).click();
  const persistedAssemblyResponse = await persistedAssemblyRead;
  const persistedAssemblyBody = await persistedAssemblyResponse.json();
  const persistedThread = persistedAssemblyBody.threads.find(thread => thread.title === 'Изолированная тема для повтора');
  assert.equal(persistedThread?.replies.filter(reply => reply.body === lostReplyBody).length, 1,
    'the protected readback contains the committed reply exactly once');
  const persistedLostReply = page.locator('.community-life__body .community-life__list .community-life__record p')
    .filter({ hasText: lostReplyBody });
  await persistedLostReply.waitFor({ state: 'visible', timeout: 5000 });
  assert.equal(await persistedLostReply.count(), 1, 'the confirmed reply is visible in the persisted reply list');
  assert.equal(replayedReplyCommandKey, firstReplyCommandKey, 'the conscious retry reuses the exact idempotency key');
  assert.equal(sqlite.prepare(`SELECT COUNT(*) AS count FROM community_assembly_replies WHERE thread_id = ?`).get(assemblyThreadId).count, 1,
    'the retry replays the stored D1 command instead of inserting a duplicate');
  assert.equal(sqlite.prepare(`SELECT body FROM community_assembly_replies WHERE thread_id = ?`).get(assemblyThreadId).body, lostReplyBody);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByText('Изолированная тема для повтора', { exact: true }).waitFor({ state: 'visible', timeout: 5000 });
  await page.locator('.community-life__record').filter({ hasText: 'Изолированная тема для повтора' })
    .getByRole('button', { name: 'Открыть обсуждение' }).click();
  await page.locator('.community-life__body .community-life__list .community-life__record p')
    .filter({ hasText: lostReplyBody }).waitFor({ state: 'visible', timeout: 5000 });

  // Revoke the second session before a new reply; UI and Worker fail closed and
  // the existing reply count stays unchanged.
  uiSessionCookieHeader = secondSessionCookie;
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByText('Изолированная тема для повтора', { exact: true }).waitFor({ state: 'visible', timeout: 5000 });
  await page.locator('.community-life__record').filter({ hasText: 'Изолированная тема для повтора' })
    .getByRole('button', { name: 'Открыть обсуждение' }).click();
  await page.getByText(lostReplyBody, { exact: true }).waitFor({ state: 'visible', timeout: 5000 });
  await page.getByLabel('Добавить реплику в обсуждение').fill('Не должна сохраниться после отзыва');
  sqlite.prepare(`UPDATE access_sessions SET revoked_at = ? WHERE token_digest = ?`).run(
    Date.now(), createHash('sha256').update(secondToken).digest('hex'),
  );
  expectedRevokedAssemblyRead = true;
  await page.getByRole('button', { name: 'Отправить реплику' }).click();
  await page.getByText('Доступ к обсуждениям MAD Assembly ограничен для текущей сессии.', { exact: true }).waitFor({ state: 'visible', timeout: 5000 });
  expectedRevokedAssemblyRead = false;
  assert.equal(await page.locator('.community-life__body .community-life__list .community-life__record p')
    .filter({ hasText: lostReplyBody }).count(), 0, 'revoked UI session clears the protected thread projection');
  assert.equal(sqlite.prepare(`SELECT COUNT(*) AS count FROM community_assembly_replies WHERE thread_id = ?`).get(assemblyThreadId).count, 1,
    'revoked-session POST does not append another reply');
  uiSessionCookieHeader = sessionCookieHeader;
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.goto(`${uiUrl}/#assembly/charter`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('heading', { name: 'Хартия MAD', exact: true }).waitFor();
  const compareMode = page.getByRole('button', { name: 'Сравнить редакции', exact: true });
  await compareMode.focus();
  await page.keyboard.press('Enter');
  await page.locator('.charter-diff-section').first().waitFor();
  const renamedSection = page.locator('.charter-diff-section--changed');
  const headingTransition = renamedSection.locator('.charter-diff-heading-change');
  assert.equal(await headingTransition.count(), 1, 'same-identity section heading and number changes are reported as an explicit transition');
  assert.match(await headingTransition.innerText(), /Было\s+1 Старое название\s+Стало\s+1\.1 Новое название/);
  assert.match(await renamedSection.locator('.charter-diff-paragraphs').innerText(), /Неизменный пункт/);
  assert.equal(await page.locator('.charter-diff-section--added').count(), 1, 'a new stable section is still shown as added, not renamed');
  assert.equal(await page.locator('.charter-diff-section--removed').count(), 1, 'a missing stable section is still shown as removed, not renamed');
  assert.equal(await page.locator('.charter-diff-heading-change').count(), 1, 'unchanged section headings do not receive duplicate before/after labels');
  await page.getByRole('button', { name: 'UK', exact: true }).click();
  await page.locator('.charter-diff-heading-change').getByText('Було', { exact: true }).waitFor();
  assert.match(await headingTransition.innerText(), /1 Стара назва\s+Стало\s+1\.1 Нова назва/);
  await page.getByRole('button', { name: 'EN', exact: true }).click();
  await page.locator('.charter-diff-heading-change').getByText('Before', { exact: true }).waitFor();
  assert.match(await headingTransition.innerText(), /1 Old title\s+After\s+1\.1 New title/);
  await page.getByRole('button', { name: 'RU', exact: true }).click();
  await page.locator('.charter-diff-heading-change').getByText('Было', { exact: true }).waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await headingTransition.evaluate(node => getComputedStyle(node).gridTemplateColumns.split(' ').length), 1,
    'the before/after information stacks on a narrow mobile viewport');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true,
    'the mobile Charter comparison has no horizontal page overflow');
  assert.deepEqual(browserErrors, [], `Unexpected browser errors: ${browserErrors.join('; ')}`);

  // Losing current authorization clears the open draft and protected projection;
  // no second write is issued after the denial.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${uiUrl}/#achievements`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Исправить показатель или основание' }).click();
  await page.getByLabel('Подтверждённый показатель (необязательно)').fill('99 kills');
  sqlite.prepare(`UPDATE community_roster_members SET revision = 'iso-rev-2', role_value = 'Member' WHERE person_ref = ?`).run(PERSON_REF);
  await page.getByRole('button', { name: 'Сохранить исправление' }).click();
  await page.getByText('Доступ ограничен', { exact: true }).waitFor({ state: 'visible', timeout: 5000 });
  await page.getByRole('button', { name: 'Исправить показатель или основание' }).waitFor({ state: 'detached', timeout: 5000 });
  assert.equal(await page.locator('input').evaluateAll(inputs => inputs.some(input => input.value === '99 kills')), false, 'access loss clears the protected edit draft');
  assert.equal(sqlite.prepare(`SELECT metric_value FROM community_achievements WHERE achievement_id = ?`).get(conflictItem.id).metric_value, '45 kills', 'no write occurs after authorization is withdrawn');
  // Restore the isolated fixture's original membership snapshot so the later
  // independent logout assertion continues to exercise the session endpoint.
  sqlite.prepare(`UPDATE community_roster_members SET revision = 'iso-rev-1', role_value = 'President' WHERE person_ref = ?`).run(PERSON_REF);
  const logoutToken = 'C'.repeat(43);
  sqlite.prepare(`INSERT INTO access_sessions (
    session_id, token_digest, person_ref, provider, provider_subject, authentication_method,
    identity_revision, community_revision, access_revision, created_at, expires_at, revoked_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`).run(
    'isolated-logout-session', createHash('sha256').update(logoutToken).digest('hex'),
    issuedSession.person_ref, issuedSession.provider, issuedSession.provider_subject,
    issuedSession.authentication_method, issuedSession.identity_revision, issuedSession.community_revision,
    issuedSession.access_revision, issuedSession.created_at, issuedSession.expires_at,
  );
  const logoutCookieHeader = `${COOKIE_NAME}=${logoutToken}`;
  uiSessionCookieHeader = logoutCookieHeader;
  await page.goto(`${uiUrl}/#assembly/charter`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('heading', { name: 'Хартия MAD', exact: true }).waitFor();
  await page.goto(`${uiUrl}/#home`, { waitUntil: 'domcontentloaded' });
  await page.getByText('Основание MAD (D1)', { exact: true }).waitFor({ state: 'visible', timeout: 8000 });
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));

  // Step 4: Logout revokes D1 session immediately and drops API access to 403
  const logoutRes = await worker.fetch(new Request(`${PUBLIC_ORIGIN}/auth/steam/logout`, {
    method: 'POST',
    headers: { cookie: logoutCookieHeader, origin: PUBLIC_ORIGIN },
  }), { DB: db });
  assert.equal(logoutRes.status, 204);
  const afterLogout = await worker.fetch(new Request(`${PUBLIC_ORIGIN}/api/community-life/chronicle`, {
    headers: { cookie: logoutCookieHeader },
  }), { DB: db });
  assert.equal(afterLogout.status, 403, 'revoked session must immediately fail closed');
  const revokedCharterRead = await worker.fetch(new Request(`${PUBLIC_ORIGIN}/api/community-life/charter`, {
    headers: { cookie: logoutCookieHeader },
  }), { DB: db });
  assert.ok([401, 403].includes(revokedCharterRead.status), 'the same revoked D1 session is denied by the Charter Worker route');
  const homeDenied = page.waitForResponse(response => new URL(response.url()).pathname === '/api/community-life/chronicle' && response.status() === 403);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await homeDenied;
  await page.getByRole('region', { name: 'Хроника MAD', exact: true }).getByText('Доступ ограничен.', { exact: true }).waitFor();
  assert.equal(await page.getByText('Основание MAD (D1)', { exact: true }).count(), 0, 'revoked session clears stale protected Home Chronicle content on focus');
  await page.goto(`${uiUrl}/#assembly/charter`, { waitUntil: 'domcontentloaded' });
  try { await page.getByText('Доступ к Хартии ограничен для текущей сессии.', { exact: true }).waitFor({ timeout: 5000 }); }
  catch { throw new Error(`Revoked Charter UI state missing: ${await page.locator('body').innerText()}`); }
  assert.equal(await page.locator('.charter-diff-section').count(), 0, 'the revoked Worker session renders no protected revision comparison');
});
