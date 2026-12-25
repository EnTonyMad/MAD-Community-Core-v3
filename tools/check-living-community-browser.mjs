// Run after npm run build:web with an isolated Playwright install. No screenshot baselines.
import assert from 'node:assert/strict';
import { fetchPublicPreview } from '../apps/api/src/preview-worker.ts';
import { startConnectedMatchesDemo } from './demo-connected-matches.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const browser = await chromium.launch({
  headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
});
// Serve the real built guest document. Forward only this loopback demo's synthetic API.
const demo = await startConnectedMatchesDemo({
  port: 0, fixture: { fetch: request => fetchPublicPreview(request, {}), close() {} },
});
const entry = `${demo.url}/public-preview.html`;
const sizes = [[390, 844], [768, 1024], [1440, 900], [1920, 1080]];
const routes = ['home', 'roster', 'matches', 'achievements', 'history', 'calendar', 'assembly'];
const focusOnly = process.argv.includes('--focus-only');
const errors = [];
async function open(width, height, lang = 'ru') {
  const page = await browser.newPage({
    viewport: { width, height }, deviceScaleFactor: 1, reducedMotion: 'reduce',
    timezoneId: 'Europe/Kyiv', locale: { ru: 'ru-RU', uk: 'uk-UA', en: 'en-GB' }[lang],
  });
  page.setDefaultTimeout(6500);
  page.on('pageerror', error => errors.push(error.message));
  // Freeze only the fixture clock. Revalidation is advanced explicitly in the state checks.
  await page.clock.install({ time: new Date('2026-12-12T12:00:00Z') });
  await page.clock.pauseAt(new Date('2026-12-12T12:00:01Z'));
  return page;
}
async function layout(page) {
  const result = await page.evaluate(async () => {
    await document.fonts.ready;
    const clipped = [...document.querySelectorAll('h1,h2,h3,button,.nav-button,.match-meta,.home-panel,.match-summary,.community-life__widget')]
      .filter(el => el.clientWidth && el.scrollWidth > el.clientWidth + 1).map(el => el.className);
    return {
      viewport: innerWidth, width: document.documentElement.scrollWidth, clipped,
      font: document.fonts.check('600 14px "Noto Sans"', 'І Ї Є Ґ Ж MAP'),
    };
  });
  assert.equal(result.width, result.viewport, `${page.url()} horizontal overflow`);
  assert.deepEqual(result.clipped, [], `${page.url()} clipped control or content`);
  assert.ok(result.font);
}

async function navigate(page, section) {
  const priorSection = await page.locator('main').getAttribute('id');
  const toggle = page.locator('.mobile-nav-toggle');
  if (await toggle.isVisible()) await toggle.press('Enter');
  await page.locator(`.main-nav a[href="#${section}"]`).press('Enter');
  await page.locator(`main#${section}`).waitFor();
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(await page.locator('.main-nav [aria-current="page"]').getAttribute('href'), `#${section}`);
  if (priorSection !== section) {
    assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('main')), true, 'explicit primary navigation moves focus to the new main content');
  }
}

async function setVisibility(page, state) {
  await page.evaluate(nextState => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => nextState });
    document.dispatchEvent(new Event('visibilitychange'));
    if (nextState === 'visible') window.dispatchEvent(new Event('focus'));
  }, state);
}

async function resumeFromHidden(page) {
  await setVisibility(page, 'hidden');
  await setVisibility(page, 'visible');
}

async function exerciseShell(width, height, lang) {
  const page = await open(width, height, lang);
  const rosterReads = [];
  page.on('request', r => { if (new URL(r.url()).pathname === '/api/roster') rosterReads.push(r.url()); });
  await page.goto(entry);
  await page.locator('main#matches .match-card').first().waitFor();
  const initialHash = await page.evaluate(() => location.hash);
  assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('main')), false, 'initial load does not move focus into main');
  const skipLink = page.locator('.skip-link');
  await page.keyboard.press('Tab');
  assert.equal(await skipLink.evaluate(el => el === document.activeElement), true, 'skip link is the first keyboard stop');
  const skipRect = await skipLink.boundingBox();
  assert.ok(skipRect && skipRect.y >= 0 && skipRect.y + skipRect.height <= height, 'focused skip link is visible within the viewport');
  assert.equal(await skipLink.innerText(), 'Перейти к основному содержимому', 'initial locale remains the current default');
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('main')), true, 'skip link focuses main content');
  assert.equal(await page.evaluate(() => location.hash), initialHash, 'skip link does not alter route or history');
  await page.getByRole('button', { name: lang.toUpperCase(), exact: true }).click();
  assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), lang.toUpperCase(), 'language change keeps focus on its control');
  await page.locator(`html[lang="${lang}"]`).waitFor({ state: 'attached' });
  assert.equal(await skipLink.innerText(), { ru: 'Перейти к основному содержимому', uk: 'Перейти до основного вмісту', en: 'Skip to main content' }[lang]);
  const toggle = page.locator('.mobile-nav-toggle');
  assert.equal(await toggle.isVisible(), width <= 700);
  if (width <= 700) {
    await toggle.press('Enter');
    await page.keyboard.press('Tab');
    assert.equal(await page.locator('.main-nav :focus-visible').count(), 1);
    await layout(page);
    await page.keyboard.press('Escape');
    assert.ok(await toggle.evaluate(el => el === document.activeElement));
  }
  assert.deepEqual(await page.locator('.main-nav a').evaluateAll(nodes => nodes.map(a => a.hash.slice(1))), routes);
  const radio = page.locator('.radio-toggle');
  assert.equal(await radio.innerText(), 'MAD Radio');
  await radio.press('Enter');
  await page.locator('#radio-status').waitFor();
  await layout(page);
  await page.keyboard.press('Escape');
  assert.ok(await radio.evaluate(el => el === document.activeElement && el.matches(':focus-visible')));
  assert.equal(await radio.evaluate(el => getComputedStyle(el).transitionDuration), '0s');
  await navigate(page, 'home');
  await page.locator('.community-life__record').first().waitFor();
  await page.locator('.home-match').first().waitFor();
  await page.clock.runFor(5100);
  assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('main')), true, 'automatic feed refresh does not steal focus');
  assert.equal(await page.locator('.home-heading .demo-badge').count(), 0, 'Home does not assign a data mode without a trusted provenance signal');
  assert.match(await page.locator('.public-preview-banner').innerText(), /только синтетические данные/, 'the Preview shell retains its explicit synthetic-only marker');
  await page.locator('.archive-summary .analytics-state').waitFor();
  await layout(page);
  assert.deepEqual(await page.locator('.home-match time').evaluateAll(times => times.map(t => t.dateTime.slice(0, 10))),
    ['2026-10-15', '2026-10-08']);
  assert.equal(await page.locator('.home-match .info-grid, .archive-summary .info-cell').count(), 0);
  const lobby = page.locator('[aria-label="MAD Lobby"]');
  const lane = await page.locator('.home-column--community').boundingBox();
  assert.equal((await lobby.boundingBox()).width, lane.width);
  assert.equal(await lobby.locator('p').count(), 1);
  assert.equal(await page.locator('.calendar-compact li').count(), 2);
  assert.equal(await page.locator('.home-page .community-life__calendar').count(), 0);
  const type = await page.evaluate(() => ['main h1', '.home-panel h2', '.home-match h3', '.match-score'].map(selector => {
    const style = getComputedStyle(document.querySelector(selector));
    return [style.fontSize, style.fontWeight, style.lineHeight];
  }));
  assert.deepEqual(type, [['23px', '600', '27.6px'], ['19px', '600', '22.8px'], ['15px', '600', '21px'], ['20px', '600', '22px']]);
  await navigate(page, 'roster');
  await page.locator('.roster-connected [role="status"].analytics-state').waitFor();
  assert.equal(await page.locator('.roster-connected button,.roster-connected .panel-counter').count(), 0);
  await layout(page);
  await navigate(page, 'matches');
  await page.locator('.details-button').first().press('Enter');
  await page.locator('.lineup .composition-info-grid').waitFor();
  assert.equal(await page.locator('.lineup').count(), 1);
  assert.ok(await page.locator('.match-card').evaluateAll(cards => cards.every(card => {
    const control = card.querySelector('.details-button');
    return document.getElementById(control.getAttribute('aria-describedby')) === card.querySelector('.match-summary');
  })));
  assert.equal(await page.locator('.match-index,.match-topline,.match-overview .info-grid').count(), 0);
  const cells = await page.locator('.composition-info-grid .info-cell').evaluateAll(nodes => nodes.map(el => {
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    return { y: rect.y, height: rect.height, shadow: style.boxShadow, background: style.backgroundImage, passive: el.tabIndex < 0 && !el.closest('button,a,[role="button"]') };
  }));
  assert.equal(cells.length, 2);
  assert.equal(cells[0].y === cells[1].y, width > 600);
  assert.ok(cells.every(c => c.passive && c.shadow === 'none' && c.background === 'none' && c.height === (width > 700 ? 52 : 48)));
  await layout(page);
  await page.locator('.details-button').first().press('Enter');
  assert.equal(await page.locator('.lineup').count(), 0);
  await page.locator('.section-tab[href="#analytics"]').click();
  await page.locator('#analytics .analytics-state').first().waitFor();
  assert.equal(await page.locator('#analytics-player-a').isDisabled(), true);
  await layout(page);
  await navigate(page, 'achievements');
  await layout(page);
  await navigate(page, 'history');
  const chronicleYear = page.locator('.community-life__filter select');
  await chronicleYear.focus();
  await chronicleYear.selectOption('2025');
  assert.equal(await chronicleYear.evaluate(el => el === document.activeElement), true, 'internal period change does not steal focus');
  assert.equal(await page.locator('.community-life__record').count(), 1);
  const chronicleTrigger = page.locator('.community-life__record button').first();
  const chronicleTriggerName = await chronicleTrigger.getAttribute('aria-label');
  await chronicleTrigger.press('Enter');
  await page.locator('#chronicle-detail-heading').waitFor();
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'chronicle-detail-heading');
  assert.equal(await page.locator('.community-life__facts .info-cell').count(), 1, 'chronicle detail exposes date only; local kind is not server classification');
  await page.locator('.community-life__detail button').press('Enter');
  assert.equal(await page.locator('.community-life__record button').first().getAttribute('aria-label'), chronicleTriggerName);
  assert.equal(await page.locator('.community-life__record button').first().evaluate(el => el === document.activeElement), true);
  assert.equal(await page.evaluate(() => sessionStorage.getItem('mad.chronicle.year')), '2025');
  await navigate(page, 'home');
  await navigate(page, 'history');
  if (width === 390) {
    assert.equal(await page.locator('.community-life__filter select').inputValue(), '2025');
    assert.equal(await page.locator('.community-life__record').count(), 1);
  }
  await layout(page);
  await navigate(page, 'calendar');
  const calendar = page.locator('.community-life__calendar');
  await calendar.waitFor();
  assert.equal(await page.locator('.community-life__create-form').count(), 0, 'read-only Preview has no calendar write form');
  assert.equal(await calendar.locator('th').count(), 7);
  const gridBox = await calendar.boundingBox();
  const infoBox = await page.locator('.community-life__event-details').boundingBox();
  assert.equal(infoBox.x > gridBox.x, width > 640);
  const selected = calendar.locator('[aria-pressed="true"]');
  assert.equal(await selected.innerText(), '12');
  const shadow = await selected.evaluate(el => getComputedStyle(el).boxShadow);
  await selected.hover();
  assert.match(shadow, /inset/);
  assert.equal(await selected.evaluate(el => getComputedStyle(el).boxShadow), shadow);
  await selected.press('ArrowRight');
  assert.equal(await selected.innerText(), '13');
  assert.equal(await page.locator('.community-life__event').count(), 0);
  await page.keyboard.press('ArrowLeft');
  await page.locator('.community-life__event time[datetime="2026-12-12"]').waitFor();
  await page.locator('.community-life__period button').last().press('Enter');
  await page.locator('.community-life__event time[datetime="2027-01-08"]').waitFor();
  await layout(page);
  await page.locator('.calendar-mode button').last().press('Enter');
  await page.locator('.calendar-agenda button').press('Enter');
  await layout(page);
  await navigate(page, 'assembly');
  const discussionTrigger = page.locator('.community-life__record button').first();
  await discussionTrigger.press('Enter');
  await page.locator('#assembly-discussion-heading').waitFor();
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'assembly-discussion-heading');
  await page.locator('.community-life__detail button').press('Enter');
  assert.equal(await page.locator('.community-life__record button').first().evaluate(el => el === document.activeElement), true);
  await layout(page);
  await navigate(page, 'history');
  await navigate(page, 'assembly');
  await page.locator('main').evaluate(el => el.blur());
  await page.goBack();
  await page.locator('main#history').waitFor();
  assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('main')), false, 'browser Back does not trigger route-selection focus');
  await page.goForward();
  await page.locator('main#assembly').waitFor();
  assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('main')), false, 'browser Forward does not trigger route-selection focus');
  assert.deepEqual(rosterReads, [], 'guest build should not retry an unmounted source');
  await page.close();
  console.log('PASS shell', lang, width, 'Lobby', lane.width, 'calendar', gridBox.width, infoBox.width);
}

// Stress the same controls with local, access-shaped projections. No live data or credentials.
async function guestFixture(route) {
  // Materialise the same guest projection without a second browser connection for the override.
  const response = await demo.fixture.fetch(new Request(route.request().url()));
  assert.equal(response.status, 200);
  return response.json();
}

async function exerciseContent(width, height, lang) {
  const page = await open(width, height, lang);
  const long = { ru: 'СверхдлинноеНазвание', uk: 'ЗадовгеПозначення', en: 'VeryLongName' }[lang].repeat(4);
  let empty = false;
  await page.route('**/api/matches?*', async route => {
    const data = await guestFixture(route);
    if (empty) data.items = [];
    else {
      const [a, b] = data.items;
      a.teams.sides[1].name = long;
      a.map.name = long.slice(0, 70);
      a.score.madSide = 1;
      a.score.sides[1].score = 0;
      a.result = 'unknown';
      a.matchDate = { status: 'confirmed', precision: 'month', month: '2026-11' };
      b.matchDate = { status: 'unknown' };
      b.score = { status: 'unknown' };
      delete b.teams;
    }
    await route.fulfill({ json: data });
  });
  await page.route('**/api/community-life/home', async route => {
    const data = await guestFixture(route);
    for (const key of ['calendar', 'chronicle', 'assembly']) {
      if (empty) data[key] = { status: 'empty', items: [] };
      else {
        const title = key === 'chronicle' ? 'event' : 'title';
        data[key].items[0][title][lang] = long;
      }
    }
    await route.fulfill({ json: data });
  });
  await page.goto(`${entry}#home`);
  await page.getByRole('button', { name: lang.toUpperCase(), exact: true }).click();
  for (const state of ['long', 'empty']) {
    empty = state === 'empty';
    if (empty) await navigate(page, 'home');
    await page.locator(empty ? '.home-panel:has([href="#matches"]) .home-state' : '.home-match').first().waitFor();
    await page.locator(empty ? '.community-life__empty' : '.community-life__record').first().waitFor();
    if (!empty) {
      // The Lobby API supplies a status only. Probe expansion of that translated line in place.
      const wraps = await page.locator('[aria-label="MAD Lobby"] p').evaluate((el, text) => {
        const label = el.textContent;
        el.textContent = text;
        const fits = el.scrollWidth <= el.clientWidth && el.offsetHeight > parseFloat(getComputedStyle(el).lineHeight);
        el.textContent = label;
        return fits;
      }, long.repeat(2));
      assert.ok(wraps);
      const first = page.locator('.home-match').first();
      assert.equal(await first.locator('bdi').first().textContent(), long);
      assert.match(await first.locator('.match-score').textContent(), /0 : 13/);
      assert.equal(await first.locator('.match-result [aria-hidden]').textContent(), '—');
      assert.equal(await first.locator('time').getAttribute('datetime'), '2026-11');
      assert.doesNotMatch(await first.locator('time').textContent(), /:/);
      assert.equal(await page.locator('.home-match').last().locator('bdi').count(), 0);
      assert.equal(await page.locator('.home-match').last().locator('.match-score [aria-hidden]').textContent(), '—');
    } else assert.equal(await page.locator('.home-match,.community-life__record').count(), 0);
    await layout(page);
    await navigate(page, 'matches');
    await page.locator(empty ? '.state-card' : '.match-card').first().waitFor();
    assert.equal(await page.locator('.match-card').count(), empty ? 0 : 2);
    await layout(page);
    await navigate(page, 'calendar');
    await page.locator('.community-life__calendar').waitFor();
    assert.equal(await page.locator('.community-life__day--event').count(), empty ? 0 : 1);
    await layout(page);
    await page.locator('.calendar-mode button').last().click();
    assert.equal(await page.locator('.calendar-agenda button').count(), empty ? 0 : 1);
    if (empty) await page.locator('.calendar-layout [role="status"]').waitFor();
    await layout(page);
  }
  await page.close();
  console.log('PASS long/empty', lang, width);
}

async function exerciseAccess() {
  const page = await open(390, 844);
  const respond = (route, status) => status === 200 ? route.continue() : route.fulfill({ status, body: '' });
  let latestReads = 0;
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname === '/api/matches' && url.searchParams.get('limit') === '4') latestReads++;
  });
  // The ordinary entry does have a roster capability. An unclassified 404 must be a load error.
  await page.goto(`${demo.url}/index.html#home`);
  await page.locator('.home-panel:has([href="#roster"]) [role="alert"]').waitFor();
  let status = 200;
  await page.route('**/api/matches?*', route => respond(route, status));
  const matches = page.locator('.home-panel:has([href="#matches"])');
  await matches.locator('.home-match').first().waitFor();
  const confirmedHomeRows = await matches.locator('.home-match').count();
  const readsBeforeHide = latestReads;
  await setVisibility(page, 'hidden');
  await page.clock.runFor(6000);
  assert.equal(latestReads, readsBeforeHide, 'hidden tabs issue no background match reads');
  const resumedRead = page.waitForRequest(request => {
    const url = new URL(request.url());
    return url.pathname === '/api/matches' && url.searchParams.get('limit') === '4';
  });
  await setVisibility(page, 'visible');
  await resumedRead;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.clock.runFor(50);
  assert.equal(latestReads, readsBeforeHide + 1, 'visibility and focus resume cause one read, not duplicate reads');
  if (!focusOnly) {
    for (const code of [401, 403, 404, 503]) {
      await matches.locator('.home-match').first().waitFor();
      status = code;
      const latestResponse = page.waitForResponse(response => {
        const url = new URL(response.url());
        return url.pathname === '/api/matches' && url.searchParams.get('limit') === '4';
      });
      await resumeFromHidden(page);
      await latestResponse;
      const denied = code === 401 || code === 403;
      if (denied || code === 404) {
        await matches.locator(denied ? '[role="status"]' : '[role="alert"]').waitFor();
        assert.equal(await matches.locator('.home-match').count(), 0);
        assert.equal(await matches.getByRole('button').count(), denied ? 0 : 1);
      } else {
        assert.equal(await matches.locator('.home-match').count(), confirmedHomeRows, 'temporary 503 retains the last confirmed Home rows');
        assert.equal(await matches.locator('[role="alert"]').count(), 0);
      }
      status = 200;
      await resumeFromHidden(page);
      await matches.locator('.home-match').first().waitFor();
    }
  }
  // While the synthetic API is waiting, neighbouring widgets must stay in place.
  const latest = matches.locator('.home-match').first();
  const firstY = (await latest.boundingBox()).y;
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  await page.route('**/api/community-life/home', async route => {
    started.resolve();
    await gate.promise;
    await route.continue();
  }, { times: 1 });
  const feedResponse = () => page.waitForResponse(r => new URL(r.url()).pathname === '/api/community-life/home');
  const pending = feedResponse();
  await page.clock.runFor(5100);
  await Promise.race([started.promise, new Promise((_, reject) => setTimeout(() => reject(new Error('No revalidation observed')), 6500).unref())]);
  try {
    assert.equal(await page.locator('.community-life__record').count(), 3);
    const y = (await latest.boundingBox()).y;
    assert.ok(Math.abs(y - firstY) < 1, `neighbouring widget moved by ${y - firstY}px`);
  } finally {
    gate.resolve();
  }
  await (await pending).finished();
  await page.clock.runFor(50);

  // Open records may only refer to the current authorised projection.
  await page.route('**/api/community-life/home', route => respond(route, status));
  for (const code of [403, 401]) {
    await page.locator('.community-life__record button').first().click();
    await page.locator('#chronicle-detail-heading').waitFor();
    await page.locator('.community-life__widget').filter({ hasText: 'MAD Assembly' }).getByRole('button').click();
    await page.locator('#assembly-discussion-heading').waitFor();
    status = code;
    await page.clock.runFor(5100);
    await page.locator('.community-life__widget').filter({ hasText: 'Доступ ограничен' }).first().waitFor();
    assert.equal(await page.locator('.community-life__detail,.community-life__record,.calendar-compact li').count(), 0);
    assert.equal(await page.evaluate(() => sessionStorage.getItem('mad.chronicle.year')), null, 'restricted feed clears the non-personal year preference');
    assert.equal(await page.evaluate(() => Boolean(document.activeElement?.matches('.community-life__widget .community-life__head h2, .community-life__widget .community-life__filter select'))), true, 'restricted view restores focus to a safe section control');
    status = 200;
    await page.clock.runFor(5100);
    await page.locator('.community-life__record').first().waitFor();
    assert.equal(await page.locator('.community-life__detail').count(), 0);
  }
  // Existing access recovery assertions below remain part of the full scenario.
  await page.locator('.community-life__record button').first().press('Enter');
  await page.locator('#chronicle-detail-heading').waitFor();
  await page.locator('.community-life__widget').filter({ hasText: 'MAD Assembly' }).getByRole('button').first().press('Enter');
  await page.locator('#assembly-discussion-heading').waitFor();
  await page.route('**/api/community-life/home', async route => {
    const data = await guestFixture(route);
    data.chronicle.items[0].event.ru = 'Новая синтетическая проекция хроники';
    await route.fulfill({ json: data });
  }, { times: 1 });
  await page.clock.runFor(5100);
  await page.getByText('Новая синтетическая проекция хроники', { exact: true }).waitFor();
  assert.equal(await page.locator('.community-life__detail').count(), 0, 'changed allowed projection does not restore old open details');
  await page.route('**/api/matches/preview-match-*', route => respond(route, status));
  await navigate(page, 'matches');
  for (const code of [401, 403]) {
    status = code;
    await page.locator('.details-button').first().click();
    await page.locator('.state-card').waitFor();
    assert.equal(await page.locator('.match-card,.lineup').count(), 0);
    status = 200;
    await page.locator('.state-card button').click();
    await page.locator('.match-card').first().waitFor();
  }
  await page.close();
  console.log('PASS restricted, unmounted, API failure, removal and recovery (controlled clock)');
}

try {
  for (const [width, height] of sizes) {
    for (const lang of ['ru', 'uk', 'en']) {
      await exerciseShell(width, height, lang);
      if (!focusOnly) await exerciseContent(width, height, lang);
    }
  }
  if (!focusOnly) await exerciseAccess();
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await demo.close();
}
