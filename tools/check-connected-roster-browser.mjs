import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { startConnectedMatchesDemo } from './demo-connected-matches.mjs';

// Run after `npm run build:web`; PLAYWRIGHT_MODULE/CHROMIUM_PATH can point at an isolated runner.
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const output = process.env.MAD_ROSTER_FRAMES_DIR ?? '/tmp/mad-roster-frames';
await mkdir(output, { recursive: true });
const demo = await startConnectedMatchesDemo({ port: 0 });
const browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
const traces = [];
const failures = [];

async function capture(page, filename) {
  const dimensions = await page.evaluate(() => ({ width: innerWidth, height: innerHeight, documentWidth: document.documentElement.scrollWidth }));
  assert.ok(dimensions.documentWidth <= dimensions.width, `horizontal overflow at ${filename}: ${JSON.stringify(dimensions)}`);
  await page.screenshot({ path: path.join(output, filename), animations: 'disabled' });
  return dimensions;
}

async function enableTrustedSteamBootstrap(page, origin) {
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || url.pathname !== '/') return route.continue();
    const response = await route.fetch();
    const html = (await response.text()).replace('<div id="root"></div>',
      '<script id="mad-runtime-bootstrap" type="application/json">{"steamStartPath":"/auth/steam/start"}</script><div id="root"></div>');
    await route.fulfill({ response, body: html });
  });
}

async function waitForArchive(page, filenamePrefix) {
  await page.goto(new URL('/#matches', demo.url).href, { waitUntil: 'networkidle' });
  await page.locator('.match-card').first().waitFor();
  assert.equal(await page.locator('.steam-journey-entry').count(), 0, 'the static Preview shell has no sign-in entry without trusted server bootstrap');
  await capture(page, `${filenamePrefix}-01-archive-list.png`);
  await page.getByRole('button', { name: /Открыть сведения|Open information/ }).first().click();
  await page.locator('.lineup').waitFor();
  await capture(page, `${filenamePrefix}-02-match-card.png`);
}

async function verifySteamShellBootstrap() {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  let configuredPath;
  let logoutStatus = 503;
  let signedOut = false;
  let commitLogoutResponse = false;
  let logoutCalls = 0;
  let listReadCalls = 0;
  let holdNextListRead = false;
  let signalListRead = () => {};
  let releaseListRead = () => {};
  let holdLogoutResponse = false;
  let signalLogoutResponse = () => {};
  let releaseLogoutResponse = () => {};
  const origin = new URL(demo.url).origin;
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || url.pathname !== '/') return route.continue();
    const response = await route.fetch();
    let html = await response.text();
    if (configuredPath !== undefined) {
      const safeJson = JSON.stringify({ steamStartPath: configuredPath, steamLogoutPath: '/auth/steam/logout' }).replaceAll('<', '\\u003c');
      html = html.replace('<div id="root"></div>', `<script id="mad-runtime-bootstrap" type="application/json">${safeJson}</script><div id="root"></div>`);
    }
    await route.fulfill({ response, body: html });
  });
  await page.route('**/auth/steam/logout', async route => {
    logoutCalls += 1;
    if (commitLogoutResponse) signedOut = true;
    if (holdLogoutResponse) {
      holdLogoutResponse = false;
      signalLogoutResponse();
      await new Promise(resolve => { releaseLogoutResponse = resolve; });
      try { await route.fulfill({ status: logoutStatus, headers: { 'cache-control': 'private, no-store' } }); } catch { /* The browser may have timed out the request. */ }
      return;
    }
    return route.fulfill({ status: logoutStatus, headers: { 'cache-control': 'private, no-store' } });
  });
  await page.route('**/api/matches**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/matches' && url.searchParams.get('limit') === '10') {
      listReadCalls += 1;
      if (holdNextListRead) {
        holdNextListRead = false;
        signalListRead();
        await new Promise(resolve => { releaseListRead = resolve; });
      }
    }
    return signedOut
      ? route.fulfill({ status: 403, contentType: 'application/json', headers: { 'cache-control': 'private, no-store' }, body: '{"error":"restricted"}' })
      : route.continue();
  });

  configuredPath = '/steam/openid/start';
  await page.goto(`${demo.url}/`, { waitUntil: 'domcontentloaded' });
  const homeEntry = page.locator('.steam-journey-entry');
  const homeSignIn = homeEntry.getByRole('link', { name: 'Войти через Steam' });
  await homeSignIn.waitFor();
  assert.equal(await homeSignIn.getAttribute('href'), '/steam/openid/start');
  assert.equal(await homeEntry.getByRole('link', { name: 'Открыть архив' }).getAttribute('href'), '#matches');
  assert.equal(await homeEntry.getByRole('status').count(), 0, 'the home entry does not claim an authenticated state');
  assert.doesNotMatch(await homeEntry.innerText(), /доступ подтверждён|сервер вернул разрешённые данные/i);

  await page.goto(`${demo.url}/#matches`, { waitUntil: 'domcontentloaded' });
  const entry = page.locator('.steam-journey-entry');
  const signOut = entry.getByRole('button', { name: 'Выйти из MAD' });
  await signOut.waitFor();
  assert.equal(new URL('/auth/steam/logout', page.url()).origin, origin, 'the trusted logout path resolves only to the current origin');
  assert.doesNotMatch(await entry.innerText(), /steamStartPath|\/steam\/openid\/start/);
  assert.match(page.url(), /#matches$/, 'the verification remains on the archive without starting a login flow');

  let listReadStartedResolve;
  const listReadStarted = new Promise(resolve => { listReadStartedResolve = resolve; });
  signalListRead = () => listReadStartedResolve();
  holdNextListRead = true;
  const firstReadBeforeLogout = listReadCalls;
  await signOut.click();
  await listReadStarted;
  assert.equal(await page.locator('.match-card').count(), 0, 'an uncertain logout immediately hides the old protected projection');
  assert.equal(listReadCalls, firstReadBeforeLogout + 1, 'uncertain logout starts one fresh archive authorization read');
  assert.equal(logoutCalls, 1);
  releaseListRead();
  await page.locator('.match-card').first().waitFor();
  await entry.getByRole('alert').filter({ hasText: 'Сервер не подтвердил выход' }).waitFor();
  await page.waitForTimeout(100);
  assert.equal(logoutCalls, 1, 'the uncertain outcome never retries the logout POST automatically');
  await page.getByRole('button', { name: 'UK', exact: true }).click();
  await entry.getByRole('alert').filter({ hasText: 'Сервер не підтвердив вихід' }).waitFor();
  await page.getByRole('button', { name: 'EN', exact: true }).click();
  await entry.getByRole('alert').filter({ hasText: 'The server did not confirm sign out' }).waitFor();
  logoutStatus = 204;
  commitLogoutResponse = true;
  await entry.getByRole('button', { name: 'Sign out of MAD' }).click();
  await page.waitForLoadState('networkidle');
  await page.getByRole('link', { name: 'Sign in with Steam' }).waitFor();
  assert.equal(logoutCalls, 2);
  assert.equal(await page.locator('.match-card').count(), 0, 'after confirmed logout, reload and a denied read clear protected matches');
  assert.equal(await page.locator('.steam-journey-entry button').count(), 0, 'the authorized logout control is cleared with the session state');

  signedOut = false;
  logoutStatus = 503;
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('.match-card').first().waitFor();
  const committedReadBeforeLogout = listReadCalls;
  commitLogoutResponse = true;
  await page.locator('.steam-journey-entry').getByRole('button', { name: 'Sign out of MAD' }).click();
  await page.getByRole('link', { name: 'Sign in with Steam' }).waitFor();
  assert.equal(await page.locator('.match-card').count(), 0, 'a lost non-204 response after server-side revoke cannot retain or restore protected rows');
  assert.equal(listReadCalls, committedReadBeforeLogout + 1, 'committed uncertain logout performs one fresh authorization read');
  await page.waitForTimeout(100);
  assert.equal(logoutCalls, 3, 'committed uncertain logout also has no automatic POST replay');

  signedOut = false;
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('.match-card').first().waitFor();
  let logoutResponseStartedResolve;
  const logoutResponseStarted = new Promise(resolve => { logoutResponseStartedResolve = resolve; });
  signalLogoutResponse = () => logoutResponseStartedResolve();
  holdLogoutResponse = true;
  const timedOutReadBeforeLogout = listReadCalls;
  await page.clock.install();
  await page.locator('.steam-journey-entry').getByRole('button', { name: 'Sign out of MAD' }).click();
  await logoutResponseStarted;
  await page.clock.fastForward(8_000);
  await page.getByRole('link', { name: 'Sign in with Steam' }).waitFor();
  assert.equal(await page.locator('.match-card').count(), 0, 'timed-out logout leaves no protected rows after the fresh denied read');
  assert.equal(listReadCalls, timedOutReadBeforeLogout + 1, 'timed-out logout performs one fresh authorization read');
  assert.equal(logoutCalls, 4, 'timed-out logout is not automatically replayed');
  await page.clock.resume();
  releaseLogoutResponse();

  const invalidPaths = [
    'https://evil.example/steam/start', '//evil.example/steam/start',
    '/steam/start?next=/private', '/steam/start#fragment', '/steam\\start',
    '/steam/start\nsecond-line', `/steam/${'x'.repeat(250)}`,
  ];
  for (const [index, pathValue] of invalidPaths.entries()) {
    configuredPath = pathValue;
    await page.goto(`${demo.url}/?bootstrapCase=${index}#matches`, { waitUntil: 'domcontentloaded' });
    assert.equal(await page.locator('.steam-journey-entry').count(), 0, `invalid Worker bootstrap path must hide sign-in entry: ${JSON.stringify(pathValue)}`);
    assert.equal(await page.locator('.steam-journey-entry a').count(), 0, 'invalid bootstrap data must not produce a navigable link');
  }

  configuredPath = undefined;
  await page.goto(`${demo.url}/?steamStartPath=/untrusted/query#matches`, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => { localStorage.setItem('steamStartPath', '/untrusted/local'); sessionStorage.setItem('steamStartPath', '/untrusted/session'); });
  await page.reload({ waitUntil: 'domcontentloaded' });
  assert.equal(await page.locator('.steam-journey-entry').count(), 0,
    'query and browser storage cannot enable Steam entry without the trusted shell JSON');
  await page.close();
}

async function verifyRosterSignInEntry() {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  let rosterStatus = 401;
  let trustedBootstrap = true;
  const origin = new URL(demo.url).origin;
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || url.pathname !== '/') return route.continue();
    const response = await route.fetch();
    let html = await response.text();
    if (trustedBootstrap) {
      const bootstrap = '<script id="mad-runtime-bootstrap" type="application/json">{"steamStartPath":"/auth/steam/start"}</script>';
      html = html.replace('<div id="root"></div>', `${bootstrap}<div id="root"></div>`);
    }
    await route.fulfill({ response, body: html });
  });
  await page.route('**/api/roster', route => route.fulfill({
    status: rosterStatus,
    contentType: 'application/json',
    headers: { 'cache-control': 'private, no-store' },
    body: rosterStatus === 401 ? '{"error":"unauthenticated"}' : rosterStatus === 403 ? '{"error":"restricted"}' : '{"error":"service_unavailable"}',
  }));

  await page.goto(`${demo.url}/#roster`, { waitUntil: 'domcontentloaded' });
  const entry = page.locator('.steam-journey-entry');
  const signIn = entry.getByRole('link', { name: 'Войти через Steam' });
  await signIn.waitFor();
  assert.equal(await signIn.getAttribute('href'), '/auth/steam/start', 'only a confirmed 401 exposes the configured same-origin Steam start link');
  assert.equal(new URL(await signIn.getAttribute('href'), page.url()).origin, origin);
  assert.match(await entry.getByRole('status').innerText(), /Сессия отсутствует или истекла/);
  assert.equal(await page.locator('.roster-connected .match-card').count(), 0, 'unauthenticated roster has no protected members');
  await page.getByRole('button', { name: 'UK', exact: true }).click();
  await entry.getByRole('status').filter({ hasText: 'Сесії немає або її термін минув' }).waitFor();
  await page.getByRole('button', { name: 'EN', exact: true }).click();
  await entry.getByRole('status').filter({ hasText: 'No active session was found' }).waitFor();

  rosterStatus = 403;
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByText('Roster access denied (403).', { exact: true }).waitFor();
  assert.equal(await page.locator('.steam-journey-entry').count(), 0, '403 is a stable denial and does not offer Steam login');
  assert.equal(await page.getByRole('link', { name: 'Sign in with Steam' }).count(), 0);

  rosterStatus = 503;
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByText(/Worker unavailable/).first().waitFor();
  assert.equal(await page.locator('.steam-journey-entry').count(), 0, 'Worker failure does not look like an unauthenticated session');

  rosterStatus = 401;
  trustedBootstrap = false;
  await page.reload({ waitUntil: 'domcontentloaded' });
  assert.equal(await page.locator('.steam-journey-entry').count(), 0, 'read-only HTML without trusted Worker bootstrap does not expose Steam login');
  assert.equal(await page.locator('.roster-connected .match-card').count(), 0);
  await page.close();
}

async function verifyArchiveProfileContext(page, mobile) {
  const trigger = page.locator('.lineup [data-profile-trigger]').first();
  await trigger.waitFor();
  await trigger.click();
  const period = page.locator('#profile-period');
  await period.waitFor();
  await period.selectOption('current-month');
  await page.locator('.profile-statistics .profile-wrapped').waitFor();
  const profileReturn = page.locator('.profile-statistics .panel-head button');
  await profileReturn.click();
  await page.waitForFunction(() => document.activeElement?.hasAttribute('data-profile-trigger'));
  assert.equal(await page.locator('.lineup .profile-statistics').count(), 0, 'profile back returns to the still-expanded match card');
  await page.locator('.lineup [data-profile-trigger]').first().click();
  await page.locator('#profile-period').waitFor();
  assert.equal(await page.locator('#profile-period').inputValue(), 'all', 'explicitly returning from the profile discards its remembered selection');
  await page.locator('#profile-period').selectOption('current-month');
  await page.locator('.profile-statistics .profile-wrapped').waitFor();

  await page.getByRole('button', { name: 'EN', exact: true }).click();
  assert.equal(await page.locator('html').getAttribute('lang'), 'en', 'language change is retained while the archive profile is open');
  assert.equal(await page.locator('#profile-period').inputValue(), 'current-month');

  if (mobile) await page.locator('.mobile-nav-toggle').click();
  await page.locator('.main-nav a[href="#home"]').click();
  await page.locator('main#home').waitFor();
  await page.goBack();
  await page.locator('main#matches .match-card.expanded .lineup').waitFor();
  assert.equal(await page.locator('html').getAttribute('lang'), 'en', 'language is retained after Browser Back to the archive');
  assert.ok(!new URL(page.url()).search && !new URL(page.url()).searchParams.has('profile'), 'profile context is not written to the URL');
  await page.locator('.lineup section.profile-statistics.matches-panel').waitFor();
  await page.locator('#profile-period').waitFor();
  assert.equal(await page.locator('#profile-period').inputValue(), 'current-month', 'Back reopens the profile only after fresh list and card authorization confirm the same context');
  await page.getByRole('button', { name: 'RU', exact: true }).click();
}

async function visitRoster(page, mobile) {
  if (mobile) {
    await page.locator('.mobile-nav-toggle').click();
    await page.locator('.topbar.mobile-nav-open').waitFor();
  }
  await page.getByRole('link', { name: 'Ростер' }).click();
  await page.locator('.roster-connected .match-card').first().waitFor();
  assert.match(await page.locator('.steam-journey-entry__state').innerText(), /Сервер вернул разрешённые данные/, 'a valid protected response is described as server-authorized without claiming its storage source');
  assert.deepEqual(await page.locator('.roster-connected .match-title').allTextContents(),
    ['CurrentNickA', 'CurrentNickB', 'NoMatchMember'], 'both archive members and the active no-match member appear');
  assert.doesNotMatch(await page.locator('.roster-connected').innerText(), /FormerMember/);
  const search = page.getByRole('searchbox', { name: 'Поиск по текущему нику' });
  await search.fill('currentnickb');
  assert.deepEqual(await page.locator('.roster-connected .match-title').allTextContents(), ['CurrentNickB'], 'nickname search ignores case');
  assert.equal(await page.locator('.roster-connected .panel-counter').innerText(), '03', 'canonical roster count is unchanged by search');
  await search.fill('no-such-current-nickname');
  await page.getByText('Участников с таким ником не найдено.', { exact: true }).waitFor();
  assert.equal(await page.locator('.roster-connected .panel-counter').innerText(), '03');
  await page.getByRole('button', { name: 'Очистить', exact: true }).click();
  assert.equal(await search.inputValue(), '');
  assert.equal(await page.locator('.roster-connected .match-title').count(), 3, 'clearing search restores the authorized roster');
  await capture(page, `${mobile ? 'mobile' : 'desktop'}-03-roster.png`);
}

async function visitProfiles(page, mobile) {
  await page.locator('[data-roster-profile-trigger="0"]').click();
  await page.locator('#roster-profile-heading').filter({ hasText: 'CurrentNickA' }).waitFor();
  await page.locator('.profile-stats-grid').waitFor();
  await page.route('**/api/roster/profiles/**', async route => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('period') !== 'current-month') return route.continue();
    const response = await route.fetch();
    const body = await response.json();
    body.statistics = { ...body.statistics, matches: 5, wins: 2, draws: 1, losses: 1,
      winPercent: { status: 'confirmed', numerator: 2, denominator: 4, coverage: 'incomplete' }, completeness: 'incomplete',
      wrapped: { eligibleMatches: 5, knownOutcomeMatches: 4, unknownOutcomeMatches: 1,
        confirmedOutcomes: { wins: 2, draws: 1, losses: 1 }, winPercent: 50, coverage: 'unknown' } };
    await route.fulfill({ response, body: JSON.stringify(body) });
  });
  await page.getByLabel('Период статистики').selectOption('current-month');
  await page.locator('.profile-wrapped').waitFor();
  await page.getByRole('heading', { name: 'Личный MAD Wrapped' }).waitFor();
  assert.ok(await page.locator('.profile-wrapped').getByText('Счётчики относятся только к разрешённым матчам профиля; полнота истории неизвестна.').count() === 1,
    'profile Wrapped uses the authorized profile projection and discloses unknown history coverage');
  const wrappedCells = await page.locator('.profile-wrapped .info-cell').evaluateAll(cells => cells.map(cell => ({
    label: cell.querySelector('dt')?.textContent?.trim(), value: cell.querySelector('dd > [aria-hidden="true"]')?.textContent?.trim() ?? cell.querySelector('dd')?.innerText?.trim(),
    explanation: cell.querySelector('.sr-only')?.textContent?.trim(),
  })));
  assert.deepEqual(wrappedCells.map(cell => cell.value), ['5', '4', '1', '2 / 1 / 1', '50.0%', 'Неизвестен'],
    'personal Wrapped displays authorized scope, explicit unknowns, W/D/L, and server-projected WIN%');
  await page.unroute('**/api/roster/profiles/**');
  await page.getByLabel('Период статистики').selectOption('current-year');
  await page.locator('.profile-wrapped .panel-note').getByText('Текущий год · Europe/Kyiv', { exact: true }).waitFor();
  await capture(page, `${mobile ? 'mobile' : 'desktop'}-04-profile-with-match.png`);
  await page.route('**/api/roster', async route => {
    const response = await route.fetch();
    const body = await response.json();
    body.items.reverse();
    await route.fulfill({ response, body: JSON.stringify(body) });
  }, { times: 1 });
  await page.getByRole('button', { name: 'Вернуться к ростеру' }).click();
  await page.locator('[data-roster-profile-trigger="2"]').waitFor();
  await page.waitForFunction(() => document.activeElement?.getAttribute('data-roster-profile-trigger') === '2');
  assert.match(await page.locator('[data-roster-profile-trigger="2"]').locator('xpath=ancestor::article[1]').innerText(), /CurrentNickA/, 'focus follows the same profileRef after the fresh roster changes its order');
  const search = page.getByRole('searchbox', { name: 'Поиск по текущему нику' });
  await search.fill('currentnickb');
  assert.deepEqual(await page.locator('.roster-connected .match-title').allTextContents(), ['CurrentNickB']);
  await page.locator('[data-roster-profile-trigger="0"]').click();
  await page.locator('#roster-profile-heading').filter({ hasText: 'CurrentNickB' }).waitFor();
  await page.getByRole('button', { name: 'Вернуться к ростеру' }).click();
  await page.waitForFunction(() => document.activeElement?.getAttribute('data-roster-profile-trigger') === '0');
  assert.equal(await search.inputValue(), 'currentnickb', 'search remains in memory while opening and returning from profile');
  assert.deepEqual(await page.locator('.roster-connected .match-title').allTextContents(), ['CurrentNickB']);

  await page.locator('[data-roster-profile-trigger="0"]').click();
  await page.locator('#roster-profile-heading').filter({ hasText: 'CurrentNickB' }).waitFor();
  await page.route('**/api/roster', async route => {
    const response = await route.fetch();
    const body = await response.json();
    body.items = body.items.filter(member => member.nickname !== 'CurrentNickB');
    await route.fulfill({ response, body: JSON.stringify(body) });
  }, { times: 1 });
  await page.getByRole('button', { name: 'Вернуться к ростеру' }).click();
  await page.getByText('Участников с таким ником не найдено.', { exact: true }).waitFor();
  assert.equal(await search.inputValue(), 'currentnickb', 'authorized refresh preserves only the in-memory nickname filter');
  assert.equal(await page.locator('.roster-connected .match-title').count(), 0, 'a member removed from the fresh roster is not shown after Back');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'roster-list-heading', 'focus falls back to the list heading when the previous participant is no longer in the filtered authorized roster');

  await page.getByRole('button', { name: 'Очистить', exact: true }).click();
  assert.deepEqual(await page.locator('.roster-connected .match-title').allTextContents(), ['CurrentNickA', 'NoMatchMember']);
  await page.locator('.match-card').filter({ hasText: 'NoMatchMember' }).getByRole('button').click();
  await page.locator('#roster-profile-heading').filter({ hasText: 'NoMatchMember' }).waitFor();
  await page.locator('.roster-member-profile .profile-statistics').waitFor();
  assert.equal(await page.locator('.profile-stats-grid').count(), 0, 'no-match member metrics remain unknown/absent, never fabricated as zero');
  assert.equal(await page.locator('.roster-member-profile .profile-statistics').count(), 1);
  await capture(page, `${mobile ? 'mobile' : 'desktop'}-05-profile-without-matches.png`);
  await page.route('**/api/roster', route => route.fulfill({ status: 403, contentType: 'application/json', headers: { 'cache-control': 'private, no-store' }, body: '{"error":"restricted"}' }), { times: 1 });
  await page.getByRole('button', { name: 'Вернуться к ростеру' }).click();
  await page.getByText('Доступ к ростеру запрещён (403).', { exact: true }).waitFor();
  assert.equal(await page.locator('.steam-journey-entry').count(), 0, 'stable 403 does not expose the sign-in entry');
  assert.equal(await page.locator('.roster-connected .match-title').count(), 0, 'a denied fresh roster response does not restore stale protected members');
  assert.equal(await page.getByRole('searchbox').count(), 0, 'a denied fresh roster response clears the previous search');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'roster-list-heading', 'denied return places focus on the safe roster heading');
}

try {
  for (const [mobile, viewport] of [[false, { width: 1440, height: 900 }], [true, { width: 390, height: 844 }]]) {
    const page = await browser.newPage({ viewport });
    page.on('pageerror', error => failures.push(error.message));
    page.on('response', response => {
      const url = new URL(response.url());
      if (url.pathname.startsWith('/api/')) traces.push({ method: response.request().method(), path: `${url.pathname}${url.search}`, status: response.status(), cache: response.headers()['cache-control'] });
    });
    const prefix = mobile ? 'mobile' : 'desktop';
    await waitForArchive(page, prefix);
    await verifyArchiveProfileContext(page, mobile);
    await page.evaluate(() => {
      const bootstrap = document.createElement('script');
      bootstrap.id = 'mad-runtime-bootstrap';
      bootstrap.type = 'application/json';
      bootstrap.textContent = JSON.stringify({ steamStartPath: '/auth/steam/start' });
      document.head.append(bootstrap);
    });
    await visitRoster(page, mobile);
    await visitProfiles(page, mobile);
    await page.close();
  }
  await verifySteamShellBootstrap();
  await verifyRosterSignInEntry();
  const wrappedPage = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const wrappedSummaryReads = [];
  wrappedPage.on('response', response => {
    const url = new URL(response.url());
    if (url.pathname === '/api/matches/summary') wrappedSummaryReads.push({ period: url.searchParams.get('period'), status: response.status() });
  });
  await wrappedPage.goto(`${demo.url}#history`, { waitUntil: 'networkidle' });
  await wrappedPage.locator('.section-tabs a[href="#history/wrapped"]').click();
  await wrappedPage.locator('main#history .archive-summary__grid').waitFor();
  const wrappedPeriod = wrappedPage.locator('#archive-summary-period');
  assert.deepEqual(await wrappedPeriod.locator('option').evaluateAll(options => options.map(option => option.value)), ['current-month', 'current-year', 'previous-month', 'previous-year']);
  assert.equal(await wrappedPeriod.inputValue(), 'current-month');
  assert.ok(wrappedSummaryReads.some(read => read.period === 'current-month' && read.status === 200), 'the Chronicle entry reads the protected summary for the selected month');
  await wrappedPeriod.selectOption('current-year');
  await wrappedPage.locator('.archive-summary__grid').waitFor();
  assert.ok(wrappedSummaryReads.some(read => read.period === 'current-year' && read.status === 200), 'year selection issues a fresh protected summary request');
  await wrappedPage.goBack();
  await wrappedPeriod.waitFor();
  assert.equal(await wrappedPeriod.inputValue(), 'current-month', 'Back restores the previous period through the route state');
  await wrappedPage.goForward();
  assert.equal(await wrappedPeriod.inputValue(), 'current-year', 'Forward restores the year selection');
  await wrappedPage.reload({ waitUntil: 'networkidle' });
  assert.equal(await wrappedPage.locator('#archive-summary-period').inputValue(), 'current-year', 'reload restores the safe selected period');
  for (const [locale, label] of [['UK', 'Період архіву'], ['EN', 'Archive period'], ['RU', 'Период архива']]) {
    await wrappedPage.getByRole('button', { name: locale, exact: true }).click();
    assert.equal(await wrappedPage.getByLabel(label).inputValue(), 'current-year');
  }
  await wrappedPage.route('**/api/matches/summary**', route => route.fulfill({ status: 403, contentType: 'application/json', body: '{"error":"restricted"}' }), { times: 1 });
  await wrappedPage.getByRole('button', { name: 'Обновить', exact: true }).click();
  await wrappedPage.getByText('Сводка недоступна для текущего доступа.', { exact: true }).waitFor();
  assert.equal(await wrappedPage.locator('.archive-summary__grid').count(), 0, '403 clears the protected collective summary');
  await wrappedPage.getByRole('button', { name: 'Повторить', exact: true }).click();
  await wrappedPage.locator('.archive-summary__grid').waitFor();
  assert.ok(wrappedSummaryReads.some(read => read.period === 'current-year' && read.status === 200), 'retry after restored access fetches a fresh year projection');
  await wrappedPage.close();

  const localePage = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await enableTrustedSteamBootstrap(localePage, new URL(demo.url).origin);
  const directRosterMatchReads = [];
  localePage.on('response', response => { if (new URL(response.url()).pathname.startsWith('/api/matches')) directRosterMatchReads.push(response.url()); });
  await localePage.goto(`${demo.url}#roster`, { waitUntil: 'networkidle' });
  await localePage.locator('.roster-connected .match-card').first().waitFor();
  assert.deepEqual(directRosterMatchReads, [], 'direct roster entry must not fetch the match archive');
  await localePage.getByRole('button', { name: 'UK' }).click();
  await localePage.getByRole('heading', { name: 'Активні учасники' }).waitFor();
  const ukrainianSearch = localePage.getByRole('searchbox', { name: 'Пошук за поточним ніком' });
  await ukrainianSearch.fill('currentnicka');
  assert.deepEqual(await localePage.locator('.roster-connected .match-title').allTextContents(), ['CurrentNickA']);
  await localePage.locator('[data-roster-profile-trigger="0"]').click();
  await localePage.locator('#roster-profile-heading').filter({ hasText: 'CurrentNickA' }).waitFor();
  await localePage.getByRole('button', { name: 'EN' }).click();
  await localePage.getByLabel('Statistics period').waitFor();
  await localePage.getByRole('button', { name: 'Return to roster' }).waitFor();
  await localePage.getByLabel('Statistics period').selectOption('current-month');
  await localePage.locator('.profile-wrapped').waitFor();
  await localePage.getByRole('heading', { name: 'Personal MAD Wrapped' }).waitFor();
  await localePage.route('**/api/roster/profiles/**', route => route.fulfill({ status: 403, contentType: 'application/json', body: '{"error":"forbidden"}' }), { times: 1 });
  await localePage.getByLabel('Statistics period').selectOption('current-year');
  await localePage.getByText('Roster access denied (403).', { exact: true }).waitFor();
  assert.equal(await localePage.locator('.steam-journey-entry').count(), 0, 'profile 403 is not presented as a sign-in opportunity');
  assert.equal(await localePage.locator('.profile-wrapped').count(), 0, 'revoking profile access removes personal Wrapped and protected values');
  assert.equal(await localePage.getByRole('searchbox').count(), 0, 'profile access denial clears the in-memory roster search');
  assert.equal(await localePage.locator('.roster-connected .match-card').count(), 0, 'profile access denial clears roster rows');
  await localePage.close();
  const englishSearchPage = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await englishSearchPage.goto(`${demo.url}#roster`, { waitUntil: 'networkidle' });
  await englishSearchPage.getByRole('button', { name: 'EN' }).click();
  const englishSearch = englishSearchPage.getByRole('searchbox', { name: 'Search current nickname' });
  await englishSearch.fill('currentnicka');
  assert.deepEqual(await englishSearchPage.locator('.roster-connected .match-title').allTextContents(), ['CurrentNickA']);
  await englishSearch.fill('unknown-nickname');
  await englishSearchPage.getByText('No members match this nickname.', { exact: true }).waitFor();
  await englishSearchPage.getByRole('button', { name: 'Clear', exact: true }).click();
  assert.equal(await englishSearchPage.locator('.roster-connected .match-title').count(), 3);
  await englishSearchPage.close();

  // Existing browser scenario: exact Worker sentinel 503 is distinct from a
  // permission denial and clears protected archive/profile projections.
  const unavailableArchivePage = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await enableTrustedSteamBootstrap(unavailableArchivePage, new URL(demo.url).origin);
  await unavailableArchivePage.route('**/api/matches**', async route => {
    if (new URL(route.request().url()).pathname !== '/api/matches') return route.continue();
    return route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"service_unavailable"}' });
  });
  await unavailableArchivePage.goto(`${demo.url}/#matches`, { waitUntil: 'networkidle' });
  await unavailableArchivePage.getByText(/Worker недоступен или не сконфигурирован для чтения \(503 service_unavailable\)/).waitFor();
  assert.equal(await unavailableArchivePage.locator('.match-card').count(), 0, 'Worker service_unavailable clears the archive list');
  assert.ok((await unavailableArchivePage.locator('.steam-journey-entry__state').innerText()).includes('Worker недоступен или не сконфигурирован для чтения (503 service_unavailable)'),
    'the trusted connected shell reports Worker unavailability instead of implying authorization');
  await unavailableArchivePage.getByRole('button', { name: 'UK', exact: true }).click();
  await unavailableArchivePage.getByText(/Worker недоступний або не сконфігурований для читання/).waitFor();
  await unavailableArchivePage.getByRole('button', { name: 'EN', exact: true }).click();
  await unavailableArchivePage.getByText(/Worker is unavailable or not configured for reads/).waitFor();
  await capture(unavailableArchivePage, 'mobile-06-worker-unavailable.png');
  await unavailableArchivePage.close();

  const unavailableSummaryPage = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await unavailableSummaryPage.route('**/api/matches/summary**', route => route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"service_unavailable"}' }));
  await unavailableSummaryPage.goto(`${demo.url}/#achievements`, { waitUntil: 'networkidle' });
  await unavailableSummaryPage.getByText(/503 service_unavailable/).first().waitFor();
  assert.equal(await unavailableSummaryPage.locator('.archive-summary__grid').count(), 0, 'Worker service_unavailable does not leave a protected summary visible');
  await capture(unavailableSummaryPage, 'mobile-07-summary-unavailable.png');
  await unavailableSummaryPage.close();

  const unavailableProfilePage = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await enableTrustedSteamBootstrap(unavailableProfilePage, new URL(demo.url).origin);
  await unavailableProfilePage.goto(`${demo.url}/#roster`, { waitUntil: 'networkidle' });
  await unavailableProfilePage.locator('[data-roster-profile-trigger="0"]').waitFor();
  await unavailableProfilePage.route('**/api/roster/profiles/**', route => route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"service_unavailable"}' }));
  await unavailableProfilePage.locator('[data-roster-profile-trigger="0"]').click();
  await unavailableProfilePage.getByText(/503 service_unavailable/).first().waitFor();
  assert.equal(await unavailableProfilePage.locator('.roster-connected .match-card').count(), 0, 'Worker service_unavailable clears the roster after a profile read fails');
  assert.equal(await unavailableProfilePage.getByRole('searchbox').count(), 0, 'profile Worker failure clears the in-memory protected search');
  await unavailableProfilePage.getByText('Worker недоступен (503 service_unavailable).', { exact: true }).waitFor();
  assert.equal(await unavailableProfilePage.locator('.steam-journey-entry').count(), 0, 'Worker unavailable does not offer Steam sign-in');
  await capture(unavailableProfilePage, 'mobile-08-profile-unavailable.png');
  await unavailableProfilePage.close();

  assert.deepEqual(failures, [], `browser errors: ${failures.join('; ')}`);
  assert.ok(traces.length > 0 && traces.every(trace => trace.cache?.includes('no-store')), 'all browser API responses must be no-store');
  console.log(JSON.stringify({ url: demo.url, output, frames: 13, traces, failures }, null, 2));
} finally {
  await browser.close();
  await demo.close();
}
