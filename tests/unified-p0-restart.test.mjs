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
    await server.request(paths.operations, 200, { cookie: president, body: { operation: 'memberRemove' } });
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
    const [name, value] = cookie.split('=', 2);
    await context.addCookies([{ name, value, url, httpOnly: true, sameSite: 'Strict' }]);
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
  return {
    beforeImport(url, cookie) {
      return withPage(url, cookie, desktop, async page => {
        await page.goto(url + '/#matches');
        await page.getByRole('heading', { name: 'Матчей пока нет' }).waitFor();
        await page.screenshot({ path: join(directory, 'desktop-before-import.png') });
      });
    },
    async connected(url, cookie, phase) {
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
