import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fetchPublicPreview } from '../apps/api/src/preview-worker.ts';
import { SYNTHETIC_IDENTITY_HTTP_PATHS as paths } from '../tools/identity-admin/local-http-contract.mjs';

function nextMessage(child) {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      child.off('message', onMessage);
      child.off('exit', onExit);
      child.off('error', onError);
    };
    const onMessage = message => { cleanup(); resolve(message); };
    const onExit = (code, signal) => onError(new Error(`Unexpected child exit: ${code ?? signal}`));
    const onError = error => { cleanup(); reject(error); };
    child.once('message', onMessage);
    child.once('exit', onExit);
    child.once('error', onError);
  });
}

async function start(database) {
  const child = fork(new URL('../tools/unified-p0-process.mjs', import.meta.url), [database]);
  const { url } = await nextMessage(child);
  async function request(path, status, { cookie, body, headers } = {}) {
    const response = await fetch(new URL(path, url), {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        'x-mad-role': 'President',
        ...headers,
        ...(cookie ? { cookie } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    assert.equal(response.status, status, path);
    assert.match(response.headers.get('cache-control'), /no-store/);
    return response;
  }
  return {
    pid: child.pid,
    url,
    request,
    async signIn(assertion) {
      const response = await request(paths.session, 200, { body: { provider: 'steam', assertion } });
      const cookie = response.headers.get('set-cookie').split(';', 1)[0];
      assert.match(cookie, /^mad_synthetic_identity_session=synthetic-session-[0-9a-f-]{36}$/);
      return cookie;
    },
    async command(kind, cookie) {
      const pending = nextMessage(child);
      child.send({ id: kind, kind, cookie });
      const message = await pending;
      assert.equal(message.id, kind);
      assert.equal(message.error, undefined);
      return message.result;
    },
    async close() {
      const exit = once(child, 'exit');
      child.disconnect();
      assert.deepEqual(await exit, [0, null]);
    },
  };
}

const listPath = '/api/matches?limit=2';
const calendarPath = '/api/community-life/calendar/events';
const practice = { title: 'Unified synthetic practice', description: 'Local test fixture', time: '2026-12-20T18:00:00+02:00', audience: 'synthetic-event-audience' };
const calendarHeaders = { 'idempotency-key': 'unified-practice-1' };

async function roster(server, cookie) {
  return (await (await server.request('/api/roster', 200, { cookie })).json()).items;
}
async function presidentProfile(server, cookie) {
  const row = (await roster(server, cookie)).find(item => item.nickname === 'Synthetic President');
  return (await (await server.request('/api/roster/profiles/' + encodeURIComponent(row.profileRef), 200, { cookie })).json());
}
async function assertPractice(server, cookie, eventId) {
  const feed = await (await server.request('/api/community-life/home', 200, { cookie })).json();
  assert.deepEqual(feed.calendar.items.filter(item => item.key === eventId).map(item => item.title.en), [practice.title]);
}
async function assertCalendarEvent(server, cookie, event) {
  const feed = await (await server.request('/api/community-life/home', 200, { cookie })).json();
  assert.deepEqual(feed.calendar.items.filter(item => item.key === event.id).map(item => item.title.en), [event.title]);
}

async function readMatch(server, cookie) {
  const { items } = await (await server.request(listPath, 200, { cookie })).json();
  assert.equal(items.length, 1);
  const cardPath = '/api/matches/' + encodeURIComponent(items[0].cardRef);
  const card = await (await server.request(cardPath, 200, { cookie })).json();
  const profilePath = '/api/matches/profiles/' + encodeURIComponent(card.participants.find(row => row.profileRef).profileRef);
  const profile = await (await server.request(profilePath, 200, { cookie })).json();
  assert.equal(profile.statistics.matches, 1);
  assert.equal(profile.statistics.kills, 18);
  return { revision: card.revision, statistics: profile.statistics, cardPath, profilePath };
}

test('authorized loopback import and administration, then recovery in another process', { timeout: process.env.MAD_UNIFIED_ARTIFACTS ? 120000 : 15000 }, async () => {
  const rejected = await fetchPublicPreview(new Request('https://preview.invalid' + paths.session, {
    method: 'POST', body: '{}',
  }), {});
  assert.equal(rejected.status, 405);
  const publicCalendar = await fetchPublicPreview(new Request('https://preview.invalid' + calendarPath, { method: 'POST', body: '{}' }), {});
  assert.equal(publicCalendar.status, 405);
  const directory = await mkdtemp(join(tmpdir(), 'mad-p0-'));
  const database = join(directory, 'fixture.sqlite');
  let server, browserProof;
  try {
    server = await start(database);
    const firstPid = server.pid;
    await server.request(listPath, 403);
    const member = await server.signIn('stub-removal-target');
    const president = await server.signIn('stub-president');
    assert.deepEqual((await (await server.request(listPath, 200, { cookie: president })).json()).items, []);
    assert.equal((await presidentProfile(server, president)).statistics, undefined);
    const presidentIntegrations = await server.command('integrations', president);
    assert.deepEqual(presidentIntegrations.online, { status: 'current', channels: [{ channel: 'synthetic-open', active: 2 }] });
    assert.equal(presidentIntegrations.delivery, 'confirmed');
    assert.equal(presidentIntegrations.deliveryAttempts, 1);
    assert.deepEqual(await server.command('integrations', president), presidentIntegrations);
    const memberIntegrations = await server.command('integrations', member);
    assert.deepEqual(memberIntegrations.online, presidentIntegrations.online);
    assert.equal(memberIntegrations.delivery, 'blocked');
    assert.equal(memberIntegrations.deliveryAttempts, 1);
    if (process.env.MAD_UNIFIED_ARTIFACTS) {
      browserProof = await startBrowserProof(process.env.MAD_UNIFIED_ARTIFACTS);
      await browserProof.beforeImport(server.url, president);
    }
    await server.request(calendarPath, 401, { body: practice, headers: calendarHeaders });
    await server.request(calendarPath, 403, { cookie: member, body: practice, headers: calendarHeaders });
    await server.request(paths.operations, 403, { cookie: member, body: { operation: 'memberRemove' } });
    const before = await server.command('inspect');
    assert.equal(before.manifest.canonical, 0);
    assert.deepEqual(before.audit, []);
    assert.deepEqual(await server.command('import', member), { status: 'forbidden' });
    assert.deepEqual(await server.command('inspect'), before);
    assert.deepEqual(await server.command('import', president), { status: 'accepted' });
    assert.deepEqual(await server.command('import', president), { status: 'replay' });
    const first = await readMatch(server, member);
    assert.ok((await roster(server, member)).some(item => item.nickname === 'Synthetic Removal Target'));
    assert.equal((await presidentProfile(server, member)).statistics.kills, 18);
    const { event } = await (await server.request(calendarPath, 201, { cookie: president, body: practice, headers: calendarHeaders })).json();
    await assertPractice(server, member, event.id);
    await browserProof?.connected(server.url, president, 'before-restart');
    const browserCalendarEvent = await browserProof?.createdCalendarEvent();
    if (browserCalendarEvent) await assertCalendarEvent(server, president, browserCalendarEvent);
    const community = await (await server.request('/api/community-life/home', 200, { cookie: member })).json();
    for (const area of ['chronicle', 'calendar', 'assembly']) assert.equal(community[area].status, 'ready');
    assert.equal(community.lobby.status, 'unavailable');
    await server.request('/api/community-life/home', 405, { cookie: member, body: {} });
    if (browserProof) {
      await browserProof.analyticsVisibilityScenario(server.url, member,
        () => server.request(paths.operations, 200, { cookie: president, body: { operation: 'memberRemove' } }));
    } else await server.request(paths.operations, 200, { cookie: president, body: { operation: 'memberRemove' } });
    await server.request(paths.session, 401, { cookie: member });
    await server.request(listPath, 403, { cookie: member });
    await server.request('/api/roster', 403, { cookie: member });
    await server.request('/api/community-life/home', 403, { cookie: member });
    const revokedIntegrations = await server.command('integrations', member);
    assert.deepEqual(revokedIntegrations.online, { status: 'unavailable' });
    assert.equal(revokedIntegrations.delivery, 'blocked');
    assert.equal(revokedIntegrations.deliveryAttempts, 1);
    const hidden = await server.request(first.cardPath, 404, { cookie: member });
    const absent = await server.request('/api/matches/absent', 404, { cookie: member });
    assert.deepEqual(await hidden.json(), await absent.json());
    await server.request(first.profilePath, 404, { cookie: member });

    const committed = await server.command('inspect');
    assert.equal(committed.manifest.canonical, 1);
    assert.equal(committed.manifest.receipts, 1);
    assert.equal(committed.outbox.length, 1);
    assert.equal(committed.outbox[0].state, 'delivered');
    assert.equal(committed.contributions.length, 10);
    assert.equal(committed.audit.length, 1);
    assert.equal(committed.calendarAudit.length, browserCalendarEvent ? 2 : 1);
    assert.equal(committed.calendarAudit[0].eventId, event.id);
    if (browserCalendarEvent) assert.ok(committed.calendarAudit.some(row => row.eventId === browserCalendarEvent.id));
    assert.ok(!(await roster(server, president)).some(item => item.nickname === 'Synthetic Removal Target'));
    assert.equal(committed.audit[0].action, 'memberRemove');
    assert.equal(committed.audit[0].decision, 'committed');
    assert.ok(committed.auditFrozen);
    assert.notEqual(committed.audit[0].beforeAccessRevision, committed.audit[0].afterAccessRevision);

    await server.close();
    server = undefined;
    server = await start(database);
    assert.notEqual(server.pid, firstPid);
    await server.request(paths.session, 401, { cookie: president });
    const fresh = await server.signIn('stub-president');
    await server.request(paths.session, 403, { body: { provider: 'steam', assertion: 'stub-removal-target' } });
    assert.ok(!(await roster(server, fresh)).some(item => item.nickname === 'Synthetic Removal Target'));
    assert.equal((await presidentProfile(server, fresh)).statistics.kills, 18, 'the roster profile re-resolves authorized match statistics after restart');
    await assertPractice(server, fresh, event.id);
    if (browserCalendarEvent) await assertCalendarEvent(server, fresh, browserCalendarEvent);
    const calendarReplay = await (await server.request(calendarPath, 200, { cookie: fresh, body: practice, headers: calendarHeaders })).json();
    assert.deepEqual(calendarReplay, { status: 'replayed', event });
    await browserProof?.connected(server.url, fresh, 'after-restart');
    await server.request(paths.session, 401, { cookie: president });
    await server.request(listPath, 403, { cookie: president });
    await server.request(paths.session, 401, { cookie: member });
    await server.request(paths.operations, 401, { cookie: president, body: { operation: 'memberRemove' } });
    assert.deepEqual(await server.command('import', president), { status: 'forbidden' });
    assert.deepEqual(await server.command('import', fresh), { status: 'replay' });
    const recovered = await readMatch(server, fresh);
    assert.equal(recovered.revision, first.revision);
    assert.deepEqual(recovered.statistics, first.statistics);
    const restarted = await server.command('inspect');
    for (const field of ['manifest', 'outbox', 'contributions', 'audit', 'calendarAudit']) assert.deepEqual(restarted[field], committed[field]);
    console.log(`PID ${firstPid} → ${server.pid}: 1 receipt, 1 delivered outbox entry, 10 contributions, 18 kills. Revocation, practice and both audits restored. Old session rejected.`);
  } finally {
    await browserProof?.close();
    await server?.close();
    await rm(directory, { recursive: true, force: true });
  }
});

async function startBrowserProof(directory) {
  const { chromium } = await import('playwright');
  await mkdir(directory, { recursive: true });
  const browser = await chromium.launch({
    ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
  });
  async function withPage(url, cookie, viewport, run) {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    if (cookie) {
      const [name, value] = cookie.split('=', 2);
      await context.addCookies([{ name, value, url, httpOnly: true, sameSite: 'Strict' }]);
    }
    await context.route('**/*', route => new URL(route.request().url()).origin === url ? route.continue() : route.abort());
    try { await run(page); }
    finally { await context.close(); }
  }
  const desktop = { width: 1440, height: 900 };
  const mobile = { width: 390, height: 844 };
  let browserCalendarEvent = null;
  const browserCalendarTitle = 'Browser connected synthetic event';
  const statsValue = (root, label, value) => root.locator('.info-cell')
    .filter({ hasText: label }).getByText(String(value), { exact: true });
  const proofProjectionContext = '00000000-0000-4000-8000-000000000001';
  const homeTargetRef = 'synthetic-home-target';
  const listItem = (cardRef, day = '2026-12-14') => ({
    cardRef, revision: 'synthetic-r1', result: 'win', completeness: 'complete',
    map: { status: 'confirmed', name: 'de_dust2' },
    matchDate: { status: 'confirmed', precision: 'day', day },
  });
  async function homeMatchScenario(url, cookie, mode) {
    const context = await browser.newContext({ viewport: desktop });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const [name, value] = cookie.split('=', 2);
    await context.addCookies([{ name, value, url, httpOnly: true, sameSite: 'Strict' }]);
    await context.route('**/*', route => new URL(route.request().url()).origin === url ? route.continue() : route.abort());
    let archiveRequests = 0;
    await context.route('**/api/matches**', async route => {
      const requestUrl = new URL(route.request().url());
      const reply = body => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'cache-control': 'no-store' }, body: JSON.stringify(body) });
      if (requestUrl.pathname.startsWith('/api/matches/')) {
        return reply({ projectionContext: proofProjectionContext, revision: 'synthetic-r1', result: 'win', completeness: 'complete', map: { status: 'confirmed', name: 'de_dust2' } });
      }
      if (requestUrl.searchParams.get('limit') === '4') {
        return reply({ projectionContext: proofProjectionContext, items: [listItem(homeTargetRef)], nextCursor: null });
      }
      archiveRequests += 1;
      const cursor = requestUrl.searchParams.get('cursor');
      const pageNumber = cursor ? Number(cursor.slice('page-'.length)) : 1;
      const targetFoundPage = mode === 'available-on-page-two' ? 2 : Number.POSITIVE_INFINITY;
      const items = pageNumber === targetFoundPage
        ? [listItem(homeTargetRef, '2026-12-13')]
        : Array.from({ length: 10 }, (_, index) => listItem(`synthetic-archive-${pageNumber}-${index}`, '2026-12-12'));
      return reply({ projectionContext: proofProjectionContext, items, nextCursor: `page-${pageNumber + 1}` });
    });
    try {
      await page.goto(url + '/#home');
      await page.locator('.home-match-link').waitFor();
      await page.locator('.home-match-link').click();
      await page.getByRole('heading', { name: 'Архив матчей' }).waitFor();
      if (mode === 'available-on-page-two') {
        const target = page.locator('article.match-card').filter({ hasText: 'de_dust2' }).filter({ has: page.getByRole('button', { name: 'Свернуть сведения' }) });
        await target.waitFor();
        assert.equal(await target.getByRole('button', { name: 'Свернуть сведения' }).getAttribute('aria-expanded'), 'true');
        assert.equal(archiveRequests, 2, 'the accessible selected match is found on page two');
      } else {
        await page.getByRole('status').filter({ hasText: 'Не удалось найти выбранный матч в просмотренных страницах' }).waitFor();
        assert.equal(archiveRequests, 3, 'automatic search stops after three archive page requests');
        assert.ok(await page.getByRole('button', { name: 'Следующая страница' }).isVisible(), 'the user can continue ordinary pagination');
        await page.getByRole('button', { name: 'Следующая страница' }).click();
        await page.getByText('На странице: 40', { exact: true }).waitFor();
        assert.equal(archiveRequests, 4, 'manual pagination fetches one more page without automatic chaining');
      }
    } finally { await context.close(); }
  }
  const emptyArea = { status: 'empty', items: [] };
  const rateLimitFeed = title => ({
    chronicle: emptyArea,
    calendar: { status: 'ready', items: [{
      key: 'synthetic-rate-limit-event', date: '2026-12-20',
      title: { ru: title, uk: title, en: title }, description: { ru: 'Confirmed feed', uk: 'Confirmed feed', en: 'Confirmed feed' },
      time: { status: 'confirmed', value: '18:00' },
    }] },
    assembly: emptyArea,
    lobby: { status: 'unavailable' },
  });
  async function communityLifeRateLimitScenario(page, url, mode) {
    const context = page.context();
    let requestCount = 0;
    let rateLimitRequest = null;
    let inFlight = 0;
    let maximumInFlight = 0;
    let recoveryStartedResolve;
    const recoveryStarted = new Promise(resolve => { recoveryStartedResolve = resolve; });
    let releaseRecovery;
    const waitForRequests = async expected => {
      const deadline = Date.now() + 8000;
      while (requestCount < expected && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
      assert.equal(requestCount, expected);
    };
    const setVisibility = state => page.evaluate(value => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value });
      document.dispatchEvent(new Event('visibilitychange'));
    }, state);
    try {
      await page.goto(url + '/#matches');
      await page.locator('.match-result[data-result="win"]').waitFor();
      await context.route('**/api/community-life/home', async route => {
        requestCount += 1;
        inFlight += 1;
        if (rateLimitRequest !== null && requestCount >= rateLimitRequest) maximumInFlight = Math.max(maximumInFlight, inFlight);
        try {
          if (requestCount === rateLimitRequest) return await route.fulfill({ status: 429, headers: { 'Retry-After': mode === 'valid' ? '15' : 'malformed' }, body: '{}' });
          if (mode === 'valid' && rateLimitRequest !== null && requestCount === rateLimitRequest + 2) return await route.fulfill({ status: 401, headers: { 'cache-control': 'no-store' }, body: '{}' });
          if (mode === 'valid' && rateLimitRequest !== null && requestCount === rateLimitRequest + 1) { recoveryStartedResolve(); await new Promise(resolve => { releaseRecovery = resolve; }); }
          const title = rateLimitRequest !== null && requestCount > rateLimitRequest ? 'Recovered community item' : 'Rate limit confirmed item';
          await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'cache-control': 'no-store' }, body: JSON.stringify(rateLimitFeed(title)) });
        } finally { inFlight -= 1; }
      });
      await page.goto(url + '/#calendar');
      await page.getByRole('heading', { name: 'Календарь', exact: true }).waitFor();
      try { await page.getByText('Rate limit confirmed item', { exact: true }).waitFor(); }
      catch { throw new Error(`Community Life fixture did not render; requests=${requestCount}; body=${await page.locator('body').innerText()}`); }
      await new Promise(resolve => setTimeout(resolve, 100));
      rateLimitRequest = requestCount + 1;
      const response429 = page.waitForResponse(response => new URL(response.url()).pathname === '/api/community-life/home' && response.status() === 429, { timeout: 15_000 });
      await page.waitForTimeout(5000);
      await waitForRequests(rateLimitRequest);
      await response429;
      await new Promise(resolve => setTimeout(resolve, 50));
      assert.equal(await page.getByText('Rate limit confirmed item', { exact: true }).count(), 1,
        '429 retains the previously confirmed projection');
      if (mode === 'valid') {
        await page.waitForTimeout(6500);
        assert.equal(requestCount, rateLimitRequest, 'Retry-After prevents an early background request');
        await setVisibility('hidden');
        await page.waitForTimeout(10_500);
        assert.equal(requestCount, rateLimitRequest, 'hidden tabs do not poll after the server deadline');
        await setVisibility('visible');
        await waitForRequests(rateLimitRequest + 1);
        await recoveryStarted;
        await page.waitForTimeout(6000);
        assert.equal(requestCount, rateLimitRequest + 1, 'the next response is not overlapped by another poll');
        assert.equal(maximumInFlight, 1);
        assert.equal(inFlight, 1);
        releaseRecovery();
        await page.getByText('Recovered community item', { exact: true }).waitFor();
        await page.waitForTimeout(5000);
        await waitForRequests(rateLimitRequest + 2);
        await page.getByText('Доступ ограничен', { exact: false }).waitFor();
        assert.equal(await page.getByText('Recovered community item', { exact: true }).count(), 0,
          'the next 403 immediately clears the previously confirmed projection');
      } else {
        await page.waitForTimeout(6000);
        assert.equal(requestCount, rateLimitRequest, 'an invalid Retry-After uses a conservative one-minute fallback');
        assert.equal(await page.getByText('Rate limit confirmed item', { exact: true }).count(), 1,
          'malformed Retry-After does not clear the confirmed projection');
      }
    } finally { releaseRecovery?.(); await context.unroute('**/api/community-life/home'); }
  }
  async function matchProfileBackNavigationScenario(url, cookie) {
    await withPage(url, cookie, desktop, async page => {
      const profileRequests = [];
      page.on('request', request => {
        const requestUrl = new URL(request.url());
        if (requestUrl.pathname.startsWith('/api/matches/profiles/')) profileRequests.push(requestUrl);
      });
      const waitForProfileCount = async expected => {
        const deadline = Date.now() + 8000;
        while (profileRequests.length < expected && Date.now() < deadline) await page.waitForTimeout(20);
        assert.equal(profileRequests.length, expected);
      };
      await page.goto(url + '/#matches');
      await page.locator('.match-result[data-result="win"]').first().waitFor();
      let card = page.locator('article.match-card').filter({ has: page.locator('.match-result[data-result="win"]') }).first();
      await card.getByRole('button', { name: 'Открыть сведения' }).click();
      await card.locator('[data-profile-trigger]').first().click();
      await waitForProfileCount(1);
      assert.equal(profileRequests[0].searchParams.get('period'), 'all');
      await page.locator('#profile-period').selectOption('current-year');
      await waitForProfileCount(2);
      assert.equal(profileRequests[1].searchParams.get('period'), 'current-year');
      await page.locator('.profile-statistics[aria-busy="false"]').waitFor();

      await page.locator('a[href="#calendar"]').click();
      await page.getByRole('heading', { name: 'Календарь', exact: true }).waitFor();
      await page.goBack();
      await page.locator('#profile-period').waitFor();
      await waitForProfileCount(3);
      assert.equal(profileRequests[2].searchParams.get('period'), 'current-year', 'Back restores the selected period through a new request');
      await page.locator('.profile-statistics[aria-busy="false"]').waitFor();
      assert.equal(await page.locator('#profile-period').inputValue(), 'current-year');
      assert.equal(new URL(page.url()).hash, '#matches');
      assert.doesNotMatch(page.url(), /profileRef|current-year/, 'profile reference and period are not serialized into the URL');

      await page.getByRole('button', { name: 'Вернуться к матчу' }).click();
      assert.equal(await page.locator('#profile-period').count(), 0);
      await page.locator('a[href="#calendar"]').click();
      await page.getByRole('heading', { name: 'Календарь', exact: true }).waitFor();
      await page.goBack();
      card = page.locator('article.match-card').filter({ has: page.locator('.match-result[data-result="win"]') }).first();
      await card.locator('[data-profile-trigger]').first().waitFor();
      await page.waitForTimeout(250);
      assert.equal(profileRequests.length, 3, 'a manually closed profile does not reopen on Back');
      assert.equal(await page.locator('#profile-period').count(), 0);

      await page.context().route('**/api/matches/profiles/**', route => route.fulfill({
        status: 403, contentType: 'application/json', headers: { 'cache-control': 'no-store' }, body: JSON.stringify({ error: 'restricted' }),
      }));
      const deniedProfile = page.waitForResponse(response => new URL(response.url()).pathname.startsWith('/api/matches/profiles/') && response.status() === 403);
      await card.locator('[data-profile-trigger]').first().click();
      await deniedProfile;
      await page.getByRole('heading', { name: 'Список недоступен' }).waitFor();
      assert.equal(await page.locator('article.match-card').count(), 0, '403 drops the protected match and profile projection');
      assert.equal(profileRequests.length, 4);
      assert.equal(profileRequests[3].searchParams.get('period'), 'all', 'after explicit close a deliberate reopen starts from the default period');
      await page.context().unroute('**/api/matches/profiles/**');
    });
    await withPage(url, cookie, desktop, async page => {
      const profileRequests = [];
      const archiveQueries = [];
      const sourceResponse = await fetch(new URL('/api/matches?limit=10', url), { headers: { cookie } });
      assert.equal(sourceResponse.status, 200, 'the controlled page fixture starts from an authorized list projection');
      const source = await sourceResponse.json();
      const targetItem = source.items[0];
      page.on('request', request => {
        const requestUrl = new URL(request.url());
        if (requestUrl.pathname.startsWith('/api/matches/profiles/')) profileRequests.push(requestUrl);
        if (requestUrl.pathname === '/api/matches') archiveQueries.push(requestUrl.searchParams.get('cursor'));
      });
      await page.route('**/api/matches?*', async route => {
        const requestUrl = new URL(route.request().url());
        if (requestUrl.searchParams.has('cursor')) {
          assert.equal(requestUrl.searchParams.get('cursor'), 'restore-page-2');
          return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'cache-control': 'no-store' },
            body: JSON.stringify({ projectionContext: source.projectionContext, items: [targetItem], nextCursor: null }) });
        }
        const decoys = Array.from({ length: 10 }, (_, index) => ({ ...targetItem, cardRef: `synthetic-restore-decoy-${index}` }));
        return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'cache-control': 'no-store' },
          body: JSON.stringify({ projectionContext: source.projectionContext, items: decoys, nextCursor: 'restore-page-2' }) });
      });
      const waitForProfiles = async count => {
        const deadline = Date.now() + 8000;
        while (profileRequests.length < count && Date.now() < deadline) await page.waitForTimeout(20);
        assert.equal(profileRequests.length, count);
      };
      await page.goto(url + '/#matches');
      await page.locator('.match-result[data-result="win"]').first().waitFor();
      assert.equal(await page.locator('article.match-card').count(), 10);
      await page.getByRole('button', { name: 'Следующая страница' }).click();
      await page.locator('article.match-card').nth(10).waitFor();
      const target = page.locator('article.match-card').filter({ has: page.locator('.match-result[data-result="win"]') }).last();
      await target.getByRole('button', { name: 'Открыть сведения' }).click();
      await target.locator('[data-profile-trigger]').first().waitFor();
      await target.locator('[data-profile-trigger]').first().click();
      await waitForProfiles(1);
      await page.locator('#profile-period').selectOption('current-year');
      await waitForProfiles(2);
      await page.locator('.profile-statistics[aria-busy="false"]').waitFor();
      await page.locator('a[href="#calendar"]').click();
      await page.getByRole('heading', { name: 'Календарь', exact: true }).waitFor();
      await page.goBack();
      await page.locator('#profile-period').waitFor();
      await waitForProfiles(3);
      assert.equal(profileRequests[2].searchParams.get('period'), 'current-year');
      assert.deepEqual(archiveQueries, [null, 'restore-page-2', null, 'restore-page-2'],
        'Back performs the bounded first-page plus later-page archive search before restoring the profile');
      assert.equal(await page.locator('#profile-period').inputValue(), 'current-year');
      assert.doesNotMatch(page.url(), /profileRef|current-year/);
    });
    await withPage(url, cookie, desktop, async page => {
      const profileRequests = [];
      const archiveQueries = [];
      const sourceResponse = await fetch(new URL('/api/matches?limit=10', url), { headers: { cookie } });
      assert.equal(sourceResponse.status, 200);
      const source = await sourceResponse.json();
      const targetItem = source.items[0];
      let cursorRequests = 0;
      let pageProjectionContext = source.projectionContext;
      page.on('request', request => {
        const requestUrl = new URL(request.url());
        if (requestUrl.pathname.startsWith('/api/matches/profiles/')) profileRequests.push(requestUrl);
        if (requestUrl.pathname === '/api/matches') archiveQueries.push(requestUrl.searchParams.get('cursor'));
      });
      await page.route('**/api/matches?*', async route => {
        const requestUrl = new URL(route.request().url());
        if (requestUrl.searchParams.has('cursor')) {
          cursorRequests += 1;
          if (cursorRequests === 2) return route.abort('failed');
          return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'cache-control': 'no-store' },
            body: JSON.stringify({ projectionContext: pageProjectionContext, items: [targetItem], nextCursor: null }) });
        }
        const decoys = Array.from({ length: 10 }, (_, index) => ({ ...targetItem, cardRef: `synthetic-retry-decoy-${index}` }));
        return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'cache-control': 'no-store' },
          body: JSON.stringify({ projectionContext: pageProjectionContext, items: decoys, nextCursor: 'restore-page-2' }) });
      });
      const waitForProfiles = async count => {
        const deadline = Date.now() + 8000;
        while (profileRequests.length < count && Date.now() < deadline) await page.waitForTimeout(20);
        assert.equal(profileRequests.length, count);
      };
      await page.goto(url + '/#matches');
      await page.locator('.match-result[data-result="win"]').first().waitFor();
      await page.getByRole('button', { name: 'Следующая страница' }).click();
      await page.locator('article.match-card').nth(10).waitFor();
      const target = page.locator('article.match-card').last();
      await target.getByRole('button', { name: 'Открыть сведения' }).click();
      await target.locator('[data-profile-trigger]').first().waitFor();
      await target.locator('[data-profile-trigger]').first().click();
      await waitForProfiles(1);
      await page.locator('#profile-period').selectOption('current-year');
      await waitForProfiles(2);
      await page.locator('.profile-statistics[aria-busy="false"]').waitFor();
      await page.locator('a[href="#calendar"]').click();
      await page.getByRole('heading', { name: 'Календарь', exact: true }).waitFor();
      await page.goBack();
      await page.getByRole('heading', { name: 'Архив матчей' }).waitFor();
      await page.getByRole('status').filter({ hasText: 'Не удалось подтвердить список' }).waitFor();
      assert.equal(await page.locator('article.match-card').count(), 0, 'transport failure hides all protected rows and profile data');
      assert.equal(await page.locator('#profile-period').count(), 0);
      await page.waitForTimeout(250);
      assert.deepEqual(archiveQueries, [null, 'restore-page-2', null, 'restore-page-2'], 'failed continuation does not retry automatically');
      await page.getByRole('button', { name: 'Обновить список' }).click();
      await page.locator('#profile-period').waitFor();
      await waitForProfiles(3);
      await page.locator('.profile-statistics[aria-busy="false"]').waitFor();
      assert.equal(profileRequests[2].searchParams.get('period'), 'current-year', 'explicit Retry reauthorizes and restores the selected period');
      assert.deepEqual(archiveQueries, [null, 'restore-page-2', null, 'restore-page-2', null, 'restore-page-2'],
        'Retry restarts at page one then uses the existing bounded search');
      assert.doesNotMatch(page.url(), /profileRef|current-year/);

      await page.locator('a[href="#calendar"]').click();
      await page.getByRole('heading', { name: 'Календарь', exact: true }).waitFor();
      pageProjectionContext = '00000000-0000-4000-8000-000000000099';
      await page.goBack();
      await page.locator('article.match-card').first().waitFor();
      await page.waitForTimeout(250);
      assert.equal(await page.locator('#profile-period').count(), 0, 'a changed fresh projection does not restore the old profile');
      assert.equal(profileRequests.length, 3);
      assert.equal(archiveQueries.at(-1), null, 'a changed projection prevents automatic continuation to the old target');
    });
    await withPage(url, cookie, desktop, async page => {
      const archiveQueries = [];
      let initial = true;
      const sourceResponse = await fetch(new URL('/api/matches?limit=10', url), { headers: { cookie } });
      assert.equal(sourceResponse.status, 200);
      const source = await sourceResponse.json();
      page.on('request', request => {
        const requestUrl = new URL(request.url());
        if (requestUrl.pathname === '/api/matches') archiveQueries.push(requestUrl.searchParams.get('cursor'));
      });
      await page.route('**/api/matches?*', async route => {
        const requestUrl = new URL(route.request().url());
        if (requestUrl.searchParams.has('cursor')) {
          return route.fulfill({ status: 409, contentType: 'application/json', headers: { 'cache-control': 'no-store' },
            body: JSON.stringify({ error: 'stale_cursor' }) });
        }
        const body = { projectionContext: source.projectionContext, items: source.items, nextCursor: initial ? 'old-view-cursor' : null };
        initial = false;
        return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'cache-control': 'no-store' }, body: JSON.stringify(body) });
      });
      await page.goto(url + '/#matches');
      await page.locator('.match-result[data-result="win"]').first().waitFor();
      await page.getByRole('button', { name: 'Следующая страница' }).click();
      await page.getByRole('status').filter({ hasText: 'Страница списка устарела' }).waitFor();
      assert.equal(await page.locator('article.match-card').count(), 0, 'stale cursor clears the previous page projection');
      await page.getByRole('button', { name: 'Обновить список' }).click();
      await page.locator('.match-result[data-result="win"]').waitFor();
      assert.deepEqual(archiveQueries, [null, 'old-view-cursor', null], 'explicit refresh starts a new list without reusing the stale cursor');
      assert.equal(await page.locator('.lineup').count(), 0, 'fresh rows are not expanded from the stale page context');
      assert.equal(await page.locator('#profile-period').count(), 0, 'no stale profile is reopened automatically');
    });
  }
  async function analyticsVisibilityScenario(url, cookie, revokeSession) {
    await withPage(url, cookie, desktop, async page => {
      await page.goto(url + '/#analytics?period=current-month');
      await page.locator('#analytics-player-a').waitFor();
      await page.getByRole('button', { name: 'Показать статистику' }).waitFor();
      await page.locator('#analytics-player-a').selectOption({ index: 1 });
      await page.getByRole('button', { name: 'Показать статистику' }).click();
      await page.locator('.analytics-results').first().waitFor();
      assert.equal(await page.locator('.analytics-results').count(), 2, 'the selected month has a comparison and wrapped projection');
      await page.evaluate(() => { window.location.hash = '#analytics?period=current-year'; });
      await page.waitForFunction(() => document.querySelector('#analytics-period')?.value === 'current-year');
      assert.equal(await page.locator('.analytics-results').count(), 0,
        'a hash period change clears results from the previous range before they can appear under the new period');
      await page.goBack();
      await page.waitForFunction(() => document.querySelector('#analytics-period')?.value === 'current-month');
      assert.equal(await page.locator('.analytics-results').count(), 0,
        'Back restores the prior filter without reviving its old protected result');
    });

    await withPage(url, cookie, desktop, async page => {
      const counts = { roster: 0, summary: 0 };
      page.on('request', request => {
        const path = new URL(request.url()).pathname;
        if (path === '/api/roster') counts.roster += 1;
        if (path === '/api/matches/summary') counts.summary += 1;
      });
      await page.addInitScript(() => Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }));
      await page.goto(url + '/#analytics?period=current-month');
      await page.getByLabel('Период', { exact: true }).waitFor();
      await page.waitForTimeout(200);
      assert.deepEqual(counts, { roster: 0, summary: 0 }, 'a directly opened hidden Analytics tab sends no initial reads');
      await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      const waitForCounts = async expected => {
        const deadline = Date.now() + 5000;
        while ((counts.roster !== expected || counts.summary !== expected) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
        assert.deepEqual(counts, { roster: expected, summary: expected });
      };
      await waitForCounts(1);
      await page.getByRole('button', { name: 'Показать статистику' }).waitFor();
      await page.waitForFunction(() => {
        const summary = document.querySelector('.archive-summary__body')?.textContent ?? '';
        return !summary.includes('Загружаем сводку…');
      });
      await page.waitForTimeout(150);
      assert.deepEqual(counts, { roster: 1, summary: 1 }, 'returning to the hidden tab starts one current read per block');
    });

    await withPage(url, cookie, desktop, async page => {
      await page.addInitScript(() => {
        const paths = { '/api/roster': 'roster', '/api/matches/summary': 'summary' };
        const probe = window.__initialAnalyticsReads = { counts: { roster: 0, summary: 0 }, aborts: { roster: 0, summary: 0 }, statuses: {}, releases: {} };
        const originalFetch = window.fetch.bind(window);
        window.fetch = async (input, init) => {
          const path = new URL(typeof input === 'string' ? input : input.url, location.href).pathname;
          const key = paths[path];
          if (!key) return originalFetch(input, init);
          probe.counts[key] += 1;
          init?.signal?.addEventListener('abort', () => { probe.aborts[key] += 1; }, { once: true });
          const response = await originalFetch(input, init);
          probe.statuses[`${key}:${probe.counts[key]}`] = response.status;
          if (probe.counts[key] === 1) await new Promise(resolve => { probe.releases[key] = resolve; });
          return response;
        };
      });
      await page.goto(url + '/#analytics?period=current-year');
      await page.waitForFunction(() => window.__initialAnalyticsReads?.counts.roster === 1 && window.__initialAnalyticsReads?.counts.summary === 1
        && window.__initialAnalyticsReads?.statuses['roster:1'] !== undefined && window.__initialAnalyticsReads?.statuses['summary:1'] !== undefined);
      assert.equal(await page.evaluate(() => window.__initialAnalyticsReads.statuses['roster:1']), 200);
      await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await page.waitForFunction(() => window.__initialAnalyticsReads?.aborts.roster === 1 && window.__initialAnalyticsReads?.aborts.summary === 1);
      await revokeSession();
      await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await page.waitForFunction(() => window.__initialAnalyticsReads?.counts.roster === 2 && window.__initialAnalyticsReads?.counts.summary === 2
        && window.__initialAnalyticsReads?.statuses['roster:2'] === 403 && window.__initialAnalyticsReads?.statuses['summary:2'] === 403);
      await page.getByRole('status').filter({ hasText: 'Ростер недоступен.' }).waitFor();
      await page.getByText('Сводка недоступна для текущего доступа.', { exact: true }).waitFor();
      await page.evaluate(() => Object.values(window.__initialAnalyticsReads.releases).forEach(release => release()));
      await page.waitForTimeout(200);
      assert.equal(await page.getByText('Synthetic Removal Target', { exact: true }).count(), 0,
        'a delayed authorized roster response cannot restore members after the renewed read is denied');
      await page.getByRole('status').filter({ hasText: 'Ростер недоступен.' }).waitFor();
      await page.getByText('Сводка недоступна для текущего доступа.', { exact: true }).waitFor();
      assert.deepEqual(await page.evaluate(() => window.__initialAnalyticsReads.counts), { roster: 2, summary: 2 },
        'the foreground retry is singular for both reads');
    });
  }
  async function archiveSummaryRateLimitScenario(page, url) {
    const context = page.context();
    let requestCount = 0;
    const requestedPeriods = [];
    const summary = (period, eligibleMatches) => ({
      period, dateUncertainMatches: 0, eligibleMatches, knownOutcomeMatches: eligibleMatches, unknownOutcomeMatches: 0,
      confirmedOutcomes: { wins: eligibleMatches, draws: 0, losses: 0 }, winPercent: 100,
      metrics: { kd: 'unknown', adr: 'unknown', headshotPercent: 'unknown', rating: 'unknown' },
      coverage: 'unknown', maximumKills: { status: 'unknown' }, chemistry: [],
    });
    const setVisibility = async value => {
      await page.evaluate(state => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
        document.dispatchEvent(new Event('visibilitychange'));
      }, value);
    };
    const waitForCount = async expected => {
      const deadline = Date.now() + 12_000;
      while (requestCount < expected && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
      assert.equal(requestCount, expected, `summary requests should reach ${expected} after the Retry-After deadline`);
    };
    try {
      await context.route('**/api/matches/summary*', async route => {
        requestCount++;
        const period = new URL(route.request().url()).searchParams.get('period');
        requestedPeriods.push(period);
        if (requestCount === 2) return route.fulfill({ status: 429, headers: { 'Retry-After': '10' }, body: '{}' });
        return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'cache-control': 'no-store' },
          body: JSON.stringify(summary(period, period === 'current-year' ? 22 : 11)) });
      });
      await page.goto(url + '/#analytics?period=current-month');
      await page.locator('.archive-summary__grid').waitFor();
      assert.match(await page.locator('.archive-summary__grid').innerText(), /11/);
      const rateLimited = page.waitForResponse(response => new URL(response.url()).pathname === '/api/matches/summary' && response.status() === 429, { timeout: 15_000 });
      await page.waitForTimeout(5500);
      await rateLimited;
      assert.equal(requestCount, 2);
      assert.match(await page.locator('.archive-summary__grid').innerText(), /11/, '429 preserves the confirmed same-period summary');

      await page.locator('#analytics-period').selectOption('current-year');
      await page.waitForTimeout(150);
      assert.equal(requestCount, 2, 'changing the shared period cannot bypass Retry-After');
      assert.equal(await page.locator('.archive-summary__grid').count(), 0, 'the prior month projection is not presented as the current year');
      await page.locator('.archive-summary .panel-head button').click();
      await page.waitForTimeout(150);
      assert.equal(requestCount, 2, 'manual refresh cannot bypass Retry-After');

      await setVisibility('hidden');
      await page.waitForTimeout(100);
      await setVisibility('visible');
      await page.waitForTimeout(150);
      assert.equal(requestCount, 2, 'returning to a visible tab cannot bypass Retry-After');
      await waitForCount(3);
      assert.deepEqual(requestedPeriods, ['current-month', 'current-month', 'current-year']);
      await page.locator('.archive-summary__grid').waitFor();
      assert.match(await page.locator('.archive-summary__grid').innerText(), /22/, 'the period-specific summary appears after the server deadline');
      assert.doesNotMatch(await page.locator('.archive-summary__grid').innerText(), /11/);
    } finally {
      await context.unroute('**/api/matches/summary*');
    }
  }
  async function archiveSummaryTemporary503Scenario(page, url) {
    const context = page.context();
    let requestCount = 0;
    const requests = [];
    const stableEtag = `\"mad-summary-${'a'.repeat(64)}\"`;
    const summary = (period, eligibleMatches, from, to) => ({
      period, ...(period === 'custom' ? { from, to } : {}),
      dateUncertainMatches: 0, eligibleMatches, knownOutcomeMatches: eligibleMatches, unknownOutcomeMatches: 0,
      confirmedOutcomes: { wins: eligibleMatches, draws: 0, losses: 0 }, winPercent: 100,
      metrics: { kd: 'unknown', adr: 'unknown', headshotPercent: 'unknown', rating: 'unknown' },
      coverage: 'unknown', maximumKills: { status: 'unknown' }, chemistry: [],
    });
    const waitForCount = async expected => {
      const deadline = Date.now() + 12_000;
      while (requestCount < expected && Date.now() < deadline) await page.waitForTimeout(20);
      assert.equal(requestCount, expected, `temporary 503 recovery should produce exactly ${expected} summary requests`);
    };
    try {
      await context.route('**/api/matches/summary*', async route => {
        requestCount++;
        const query = new URL(route.request().url()).searchParams;
        requests.push({ period: query.get('period'), from: query.get('from'), to: query.get('to'), ifNoneMatch: route.request().headers()['if-none-match'] ?? null });
        if (requestCount === 2) return route.fulfill({ status: 503, headers: { 'Retry-After': '6' }, body: '{"error":"temporarily_unavailable"}' });
        return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'cache-control': 'no-store', etag: stableEtag },
          body: JSON.stringify(summary(query.get('period'), query.get('period') === 'custom' ? 22 : 11, query.get('from'), query.get('to'))) });
      });
      await page.goto(url + '/#analytics?period=current-month');
      await page.locator('.archive-summary__grid').waitFor();
      assert.match(await page.locator('.archive-summary__grid').innerText(), /11/);
      const temporary503 = page.waitForResponse(response => new URL(response.url()).pathname === '/api/matches/summary' && response.status() === 503, { timeout: 15_000 });
      await page.waitForTimeout(5500);
      await temporary503;
      assert.equal(requestCount, 2);
      assert.match(await page.locator('.archive-summary__grid').innerText(), /11/, 'a temporary 503 keeps the confirmed summary for the same period');
      await waitForCount(3);
      assert.deepEqual(requests[2], { period: 'current-month', from: null, to: null, ifNoneMatch: null },
        'the same-period retry after 503 must do a full read without the stale validator');
      assert.match(await page.locator('.archive-summary__grid').innerText(), /11/);

      await page.locator('#analytics-period').selectOption('custom');
      await page.getByText('Укажите обе даты: начало включительно, конец не включительно.', { exact: true }).waitFor();
      assert.equal(await page.locator('.archive-summary__grid').count(), 0, 'an old period is hidden while the selected custom range is invalid');
      assert.equal(requestCount, 3, 'an invalid range cannot issue a query');
      await page.locator('#analytics-from').fill('2026-12-01');
      await page.locator('#analytics-to').fill('2026-12-20');
      await page.locator('.archive-summary__grid').waitFor();
      await page.waitForTimeout(250);
      assert.equal(requestCount, 4, 'a valid changed range performs one full read');

      await waitForCount(4);
      assert.deepEqual(requests, [
        { period: 'current-month', from: null, to: null, ifNoneMatch: null },
        { period: 'current-month', from: null, to: null, ifNoneMatch: stableEtag },
        { period: 'current-month', from: null, to: null, ifNoneMatch: null },
        { period: 'custom', from: '2026-12-01', to: '2026-12-20', ifNoneMatch: null },
      ], 'a transient failure invalidates the old validator and the selected range is sent after the server window');
      await page.locator('.archive-summary__grid').waitFor();
      assert.match(await page.locator('.archive-summary__grid').innerText(), /22/);
      assert.doesNotMatch(await page.locator('.archive-summary__grid').innerText(), /11/);
      await page.waitForTimeout(250);
      assert.equal(requestCount, 4, 'the first recovery read is singular');
    } finally {
      await context.unroute('**/api/matches/summary*');
    }
  }
  async function lobbyRecoveryScenario(url, cookie) {
    await withPage(url, cookie, desktop, async page => {
      await page.clock.install({ time: new Date('2026-12-12T12:00:00Z') });
      await page.clock.pauseAt(new Date('2026-12-12T12:00:01Z'));
      let intent = 'none';
      let deny = false;
      let denyMutation = false;
      let delayDeniedMutation = false;
      let delayDeleteAbort = false;
      let deleteStartedResolve;
      const deleteStarted = new Promise(resolve => { deleteStartedResolve = resolve; });
      let rateNext = false;
      let rateStatus = 429;
      let reads = 0;
      let posts = 0;
      let deniedPosts = 0;
      let deletes = 0;
      await page.route('**/api/community-life/lobby/intent', async route => {
        const method = route.request().method();
        if (method === 'GET') {
          reads += 1;
          if (deny) return route.fulfill({ status: 403, contentType: 'application/json', body: '{"status":"restricted"}' });
          if (rateNext) { rateNext = false; return route.fulfill({ status: rateStatus, headers: { 'Retry-After': '2' }, contentType: 'application/json', body: JSON.stringify({ status: rateStatus === 503 ? 'limited' : 'unavailable' }) }); }
          return route.fulfill({ status: 200, headers: { 'cache-control': 'private, no-store' }, contentType: 'application/json', body: JSON.stringify({ status: 'ready', intent: intent === 'active' ? { status: 'active', expiresAt: '2026-12-12T14:00:00.000Z' } : { status: 'none' } }) });
        }
        if (method === 'POST') {
          if (denyMutation) {
            deniedPosts += 1;
            if (delayDeniedMutation) await new Promise(resolve => setTimeout(resolve, 150));
            return route.fulfill({ status: 403, contentType: 'application/json', body: '{"status":"restricted"}' });
          }
          posts += 1; intent = 'active';
          await new Promise(resolve => setTimeout(resolve, 9000));
          try { return await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ready', intent: { status: 'active', expiresAt: '2026-12-12T14:00:00.000Z' } }) }); }
          catch { return; }
        }
        if (method === 'DELETE') {
          deletes += 1; intent = 'none';
          if (delayDeleteAbort) { deleteStartedResolve(); await new Promise(resolve => setTimeout(resolve, 150)); }
          return route.abort();
        }
        return route.fulfill({ status: 405, body: '' });
      });
      await page.goto(url + '/#home');
      const lobby = page.locator('[aria-label="MAD Lobby"]');
      const want = lobby.getByRole('button', { name: 'Хочу играть' });
      const setVisibility = state => page.evaluate(value => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value });
        document.dispatchEvent(new Event('visibilitychange'));
      }, state);
      await want.waitFor();
      const readsBeforePost = reads;
      await want.click();
      await setVisibility('hidden');
      await page.clock.runFor(8100);
      assert.equal(reads, readsBeforePost, 'an 8s POST timeout does not reconcile while the tab is hidden');
      await setVisibility('visible');
      await lobby.getByRole('button', { name: 'Отозвать намерение' }).waitFor();
      assert.equal(posts, 1, 'a lost POST response is reconciled with one canonical GET, not retried');
      assert.equal(reads, readsBeforePost + 1, 'the timed-out POST schedules exactly one reconciliation GET');
      const readsBeforeDelete = reads;
      delayDeleteAbort = true;
      await lobby.getByRole('button', { name: 'Отозвать намерение' }).click();
      await deleteStarted;
      await setVisibility('hidden');
      await new Promise(resolve => setTimeout(resolve, 200));
      assert.equal(reads, readsBeforeDelete, 'a lost DELETE response does not reconcile while the tab is hidden');
      await setVisibility('visible');
      await lobby.getByRole('button', { name: 'Хочу играть' }).waitFor();
      assert.equal(deletes, 1, 'a lost DELETE response is reconciled with one canonical GET, not retried');
      assert.equal(reads, readsBeforeDelete + 1, 'the lost DELETE schedules exactly one reconciliation GET');

      deny = true;
      const deniedReadCount = reads;
      await page.clock.runFor(5000);
      await lobby.getByText('Доступ ограничен.', { exact: true }).waitFor();
      assert.equal(reads, deniedReadCount + 1);
      await page.clock.runFor(20000);
      assert.equal(reads, deniedReadCount + 1, '401/403 stops automatic Lobby reads');
      deny = false;
      await lobby.getByRole('button', { name: 'Повторить проверку' }).click();
      await lobby.getByRole('button', { name: 'Хочу играть' }).waitFor();
      denyMutation = true;
      delayDeniedMutation = true;
      const readsBeforeDeniedMutation = reads;
      const deniedMutation = page.waitForResponse(response => new URL(response.url()).pathname === '/api/community-life/lobby/intent'
        && response.request().method() === 'POST' && response.status() === 403);
      await lobby.getByRole('button', { name: 'Хочу играть' }).click();
      await setVisibility('hidden');
      await deniedMutation;
      await lobby.getByText('Доступ ограничен.', { exact: true }).waitFor();
      await setVisibility('visible');
      await page.clock.runFor(15000);
      assert.equal(reads, readsBeforeDeniedMutation, 'a hidden 403 mutation response is retained and stops automatic GETs after resume');
      denyMutation = false;
      delayDeniedMutation = false;
      await lobby.getByRole('button', { name: 'Повторить проверку' }).click();
      await lobby.getByRole('button', { name: 'Хочу играть' }).waitFor();

      const hiddenReads = reads;
      await setVisibility('hidden');
      await page.clock.runFor(15000);
      assert.equal(reads, hiddenReads, 'hidden tabs do not poll Lobby');
      await setVisibility('visible');
      await lobby.getByRole('button', { name: 'Хочу играть' }).waitFor();
      assert.equal(reads, hiddenReads + 1, 'returning to a visible tab makes one read');

      for (const status of [429, 503]) {
        rateStatus = status; rateNext = true;
        const beforeLimitedRead = reads;
        await page.clock.runFor(5000);
        await lobby.getByText('Сервис временно ограничил запросы. Повторная проверка отложена.', { exact: true }).waitFor();
        const limitedReads = reads;
        await page.clock.runFor(4999);
        assert.equal(reads, limitedReads, `${status} Retry-After waits at least the shared five second minimum`);
        await page.clock.runFor(10);
        await lobby.getByRole('button', { name: 'Хочу играть' }).waitFor();
        assert.equal(reads, beforeLimitedRead + 2, `${status} is followed by one post-deadline retry GET`);
      }
      await page.screenshot({ path: join(directory, 'lobby-recovery-desktop.png'), fullPage: true });
      console.log(JSON.stringify({ browser: 'Chromium', scenario: 'F20 Lobby', synthetic: true, lostPostReconciled: posts === 1, lostDeleteReconciled: deletes === 1, mutation403DidNotReconcile: deniedPosts === 1, accessDenialStopsPolling: true, hiddenTabReads: 0, retryAfterHonored: true }));
    });
  }
  return {
    analyticsVisibilityScenario,
    archiveSummaryRateLimitScenario,
    matchProfileBackNavigationScenario,
    beforeImport(url, cookie) {
      return withPage(url, cookie, desktop, async page => {
        await page.goto(url + '/#matches');
        await page.getByRole('heading', { name: 'Матчей пока нет' }).waitFor();
        await page.screenshot({ path: join(directory, 'desktop-before-import.png') });
      });
    },
    async connected(url, cookie, phase) {
      if (process.env.MAD_F20_ONLY === '1') {
        if (phase === 'before-restart') await lobbyRecoveryScenario(url, cookie);
        return;
      }
      if (phase === 'before-restart') await matchProfileBackNavigationScenario(url, cookie);
      for (const viewport of [desktop, mobile]) {
        const prefix = (viewport === desktop ? 'desktop-' : 'mobile-') + phase;
        await withPage(url, cookie, viewport, async page => {
          const capture = async suffix => {
            await page.evaluate(() => document.fonts.ready);
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
            await page.screenshot({ path: join(directory, prefix + '-' + suffix + '.png'), fullPage: true });
          };
          await page.goto(url + '/#matches');
          await page.locator('.match-result[data-result="win"]').waitFor();
          if (phase === 'before-restart' && viewport === desktop) {
            await homeMatchScenario(url, cookie, 'available-on-page-two');
            await homeMatchScenario(url, cookie, 'stale-target');
            await communityLifeRateLimitScenario(page, url, 'valid');
            await communityLifeRateLimitScenario(page, url, 'malformed');
            await archiveSummaryRateLimitScenario(page, url);
            await archiveSummaryTemporary503Scenario(page, url);
            const localeKey = 'mad.ui.locale';
            await page.getByRole('button', { name: 'EN', exact: true }).click();
            assert.equal(await page.evaluate(key => localStorage.getItem(key), localeKey), 'en');
            await page.getByRole('link', { name: 'Calendar', exact: true }).click();
            await page.getByRole('heading', { name: 'Calendar', exact: true }).waitFor();
            await page.reload();
            await page.getByRole('heading', { name: 'Calendar', exact: true }).waitFor();
            await page.getByRole('link', { name: 'Roster', exact: true }).click();
            await page.getByRole('heading', { name: 'Roster', exact: true }).waitFor();

            const reopened = await page.context().newPage();
            await reopened.goto(url + '/#roster');
            await reopened.getByRole('heading', { name: 'Roster', exact: true }).waitFor();
            assert.equal(await reopened.evaluate(key => localStorage.getItem(key), localeKey), 'en');
            await reopened.close();

            await page.evaluate(key => localStorage.setItem(key, 'not-a-locale'), localeKey);
            await page.reload();
            await page.getByRole('heading', { name: 'Ростер', exact: true }).waitFor();
            assert.equal(await page.getByRole('button', { name: 'RU', exact: true }).getAttribute('aria-pressed'), 'true');
            await page.getByRole('button', { name: 'RU', exact: true }).click();

            const blockedStorage = await page.context().newPage();
            await blockedStorage.addInitScript(() => Object.defineProperty(window, 'localStorage', {
              configurable: true, get() { throw new DOMException('Storage unavailable', 'SecurityError'); },
            }));
            await blockedStorage.goto(url + '/#calendar');
            await blockedStorage.getByRole('heading', { name: 'Календарь', exact: true }).waitFor();
            await blockedStorage.getByRole('button', { name: 'EN', exact: true }).click();
            await blockedStorage.getByRole('heading', { name: 'Calendar', exact: true }).waitFor();
            await blockedStorage.close();
          }
          await capture('archive');

          await page.goto(url + '/#roster');
          const member = page.getByRole('article').filter({ hasText: 'Synthetic President' });
          await member.getByRole('button').click();
          await statsValue(page.locator('.roster-member-profile'), 'Убийства', 18).waitFor();
          await capture('roster-profile');

          await page.goto(url + '/#analytics');
          await page.getByLabel('Игрок A', { exact: true }).selectOption({ label: 'Synthetic President' });
          await page.getByRole('button', { name: 'Показать статистику' }).click();
          await statsValue(page.locator('.analytics-results'), 'Убийства', 18).waitFor();
          await capture('analytics');

          if (phase === 'before-restart' && viewport === desktop) {
            const summaryRequests = [];
            page.on('request', request => {
              const requestUrl = new URL(request.url());
              if (requestUrl.pathname === '/api/matches/summary') summaryRequests.push(requestUrl);
            });
            const waitSummaryRequest = async (periodValue, fromValue, toValue, after = 0) => {
              const matches = () => summaryRequests.slice(after).find(requestUrl => requestUrl.searchParams.get('period') === periodValue
                && requestUrl.searchParams.get('from') === fromValue && requestUrl.searchParams.get('to') === toValue);
              const deadline = Date.now() + 5000;
              while (!matches() && Date.now() < deadline) await page.waitForTimeout(50);
              assert.ok(matches(), `missing ${periodValue} summary request: ${summaryRequests.map(requestUrl => requestUrl.search).join(', ')}`);
              return matches();
            };
            const period = page.getByLabel('Период', { exact: true });
            const yearSummaryRequests = summaryRequests.length;
            await period.selectOption('current-year');
            assert.equal(new URL(page.url()).hash, '#analytics?period=current-year');
            await waitSummaryRequest('current-year', null, null, yearSummaryRequests);
            const yearReloadRequests = summaryRequests.length;
            await page.reload();
            await page.waitForFunction(() => document.querySelector('#analytics-period')?.value === 'current-year');
            await waitSummaryRequest('current-year', null, null, yearReloadRequests);
            await period.selectOption('custom');
            await page.locator('#analytics-from').fill('2026-01-01');
            const customSummaryRequests = summaryRequests.length;
            await page.locator('#analytics-to').fill('2027-01-01');
            assert.equal(new URL(page.url()).hash, '#analytics?period=custom&from=2026-01-01&to=2027-01-01');
            const customSummaryUrl = await waitSummaryRequest('custom', '2026-01-01', '2027-01-01', customSummaryRequests);
            assert.equal(customSummaryUrl.searchParams.get('from'), '2026-01-01');
            assert.equal(customSummaryUrl.searchParams.get('to'), '2027-01-01');
            const customReloadRequests = summaryRequests.length;
            await page.reload();
            await page.waitForFunction(() => document.querySelector('#analytics-period')?.value === 'custom'
              && document.querySelector('#analytics-from')?.value === '2026-01-01'
              && document.querySelector('#analytics-to')?.value === '2027-01-01');
            await waitSummaryRequest('custom', '2026-01-01', '2027-01-01', customReloadRequests);
            await page.getByLabel('Игрок A', { exact: true }).selectOption({ label: 'Synthetic President' });
            const customProfileRequest = page.waitForRequest(request => new URL(request.url()).pathname.startsWith('/api/roster/profiles/'));
            await page.getByRole('button', { name: 'Показать статистику' }).click();
            const customProfileUrl = new URL((await customProfileRequest).url());
            assert.equal(customProfileUrl.searchParams.get('period'), 'custom');
            assert.equal(customProfileUrl.searchParams.get('from'), '2026-01-01');
            assert.equal(customProfileUrl.searchParams.get('to'), '2027-01-01',
            'the exclusive upper-date filter is sent through the existing protected profile API');

            const directMonthSummaryRequests = summaryRequests.length;
            await page.goto(url + '/#analytics?period=current-month');
            await page.getByLabel('Период', { exact: true }).waitFor();
            assert.equal(await page.getByLabel('Период', { exact: true }).inputValue(), 'current-month');
            await waitSummaryRequest('current-month', null, null, directMonthSummaryRequests);
            await page.getByLabel('Игрок A', { exact: true }).selectOption({ label: 'Synthetic President' });
            const monthProfileRequest = page.waitForRequest(request => {
              const requestUrl = new URL(request.url());
              return requestUrl.pathname.startsWith('/api/roster/profiles/') && requestUrl.searchParams.get('period') === 'current-month';
            });
            await page.getByRole('button', { name: 'Показать статистику' }).click();
            const monthProfileUrl = new URL((await monthProfileRequest).url());
            assert.equal(monthProfileUrl.searchParams.get('period'), 'current-month');
            await page.getByRole('link', { name: 'CS2', exact: true }).click();
            await page.getByRole('heading', { name: 'Архив матчей' }).waitFor();
            const monthReturnSummaryRequests = summaryRequests.length;
            await page.goBack();
            await page.waitForFunction(() => location.hash === '#analytics?period=current-month'
              && document.querySelector('#analytics-period')?.value === 'current-month');
            await waitSummaryRequest('current-month', null, null, monthReturnSummaryRequests);
            await page.getByLabel('Игрок A', { exact: true }).selectOption({ label: 'Synthetic President' });
            const monthReturnProfileRequest = page.waitForRequest(request => {
              const requestUrl = new URL(request.url());
              return requestUrl.pathname.startsWith('/api/roster/profiles/') && requestUrl.searchParams.get('period') === 'current-month';
            });
            await page.getByRole('button', { name: 'Показать статистику' }).click();
            assert.equal(new URL((await monthReturnProfileRequest).url()).searchParams.get('period'), 'current-month');
            await page.goForward();
            await page.getByRole('heading', { name: 'Архив матчей' }).waitFor();
            await page.goBack();

            const profileRequests = [];
            page.on('request', request => {
              const requestUrl = new URL(request.url());
              if (requestUrl.pathname.startsWith('/api/roster/profiles/')) profileRequests.push(requestUrl);
            });
            await page.goto(url + '/#analytics?period=custom&from=2026-02-30&to=2026-01-01');
            await page.getByLabel('Период', { exact: true }).waitFor();
            assert.equal(await page.getByLabel('Период', { exact: true }).inputValue(), 'all');
            await page.getByLabel('Игрок A', { exact: true }).selectOption({ label: 'Synthetic President' });
            await page.getByRole('button', { name: 'Показать статистику' }).click();
            await statsValue(page.locator('.analytics-results'), 'Убийства', 18).waitFor();
            assert.ok(profileRequests.length > 0);
            assert.ok(profileRequests.every(requestUrl => requestUrl.searchParams.get('period') === 'all'
              && !requestUrl.searchParams.has('from') && !requestUrl.searchParams.has('to')),
            'invalid date filters cannot be sent to the protected profile API');
            assert.ok(summaryRequests.some(requestUrl => requestUrl.searchParams.get('period') === 'all'
              && !requestUrl.searchParams.has('from') && !requestUrl.searchParams.has('to')),
            'invalid custom links cannot send a malformed archive summary request');

            await withPage(url, null, desktop, async anonymous => {
              await anonymous.goto(url + '/#analytics?period=current-year');
              await anonymous.getByRole('status').filter({ hasText: 'Ростер недоступен.' }).waitFor();
              assert.equal(await anonymous.getByLabel('Период', { exact: true }).inputValue(), 'current-year');
              assert.equal(await anonymous.getByText('Synthetic President', { exact: true }).count(), 0,
                'period links do not grant or reveal protected roster data');
            });
          }

          // Calendar writes are exercised only through the separately labelled
          // isolated synthetic preview; the ordinary connected app stays read-only.
          await page.goto(url + (phase === 'before-restart' && viewport === desktop
            ? '/community-life-preview.html'
            : '/#calendar'));
          if (!(phase === 'before-restart' && viewport === desktop)) {
            assert.equal(await page.locator('.community-life__create-form').count(), 0,
              'the connected calendar does not infer write permission from a read projection');
          }
          if (phase === 'before-restart' && viewport === desktop) {
            await page.getByLabel('Название', { exact: true }).fill(browserCalendarTitle);
            await page.getByLabel('Описание', { exact: true }).fill('Created through the connected Calendar form');
            await page.getByLabel('Дата и время', { exact: true }).fill('2026-12-22T18:15');
            const created = page.waitForResponse(response => new URL(response.url()).pathname === calendarPath && response.request().method() === 'POST');
            await page.getByRole('button', { name: 'Сохранить событие', exact: true }).click();
            const response = await created;
            assert.equal(response.status(), 201);
            assert.match(response.headers()['cache-control'] ?? '', /no-store/i);
            const payload = await response.json();
            assert.equal(payload.status, 'created');
            assert.equal(payload.event.title, browserCalendarTitle);
            browserCalendarEvent = payload.event;
            await page.goto(url + '/#calendar');
            assert.equal(await page.locator('.community-life__create-form').count(), 0,
              'the ordinary connected calendar remains read-only after the isolated command');
          }
          await page.getByRole('button', { name: 'Повестка' }).click();
          await page.getByRole('button', { name: new RegExp(browserCalendarTitle) }).waitFor();
          if (phase === 'after-restart') await page.getByRole('button', { name: new RegExp(browserCalendarTitle) }).waitFor();
          await page.getByRole('button', { name: new RegExp(practice.title) }).click();
          await page.getByText(practice.description, { exact: true }).waitFor();
          await capture('calendar');
        });
      }
    },
    async createdCalendarEvent() { return browserCalendarEvent; },
    close: () => browser.close(),
  };
}
