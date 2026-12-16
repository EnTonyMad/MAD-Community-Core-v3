import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { startConnectedMatchesDemo } from './demo-connected-matches.mjs';

const demo = await startConnectedMatchesDemo({ port: 0, fixtureOptions: { scenario: 'archive' } });
const browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
const trace = [];
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'ru-RU' });
  page.setDefaultTimeout(8000);
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname === '/api/matches' || /^\/api\/matches\/[^/]+$/.test(url.pathname)) trace.push(`${request.method()} ${url.pathname}${url.search}`);
  });
  const homeListResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/matches' && new URL(response.url()).searchParams.get('limit') === '4');
  await page.goto(`${demo.url}/#home`);
  const homeList = await (await homeListResponse).json();
  const baselinePages = await page.evaluate(async () => {
    let cursor = null;
    const ids = [];
    let pageCount = 0;
    do {
      const query = new URLSearchParams({ limit: '2' });
      if (cursor) query.set('cursor', cursor);
      const response = await fetch(`/api/matches?${query}`, { credentials: 'same-origin', cache: 'no-store' });
      const body = await response.json();
      if (!response.ok || !Array.isArray(body.items)) throw new Error('baseline archive page failed');
      pageCount++;
      ids.push(...body.items.map(item => item.cardRef));
      cursor = body.nextCursor;
    } while (cursor);
    return { pageCount, ids, uniqueCount: new Set(ids).size };
  });
  assert.equal(baselinePages.ids.length, 6, 'synthetic archive baseline contains six matches');
  assert.equal(baselinePages.pageCount, 3, 'two-row baseline requires three cursor pages');
  assert.equal(baselinePages.uniqueCount, 6, 'baseline cursor pages have no duplicates');
  const firstLink = page.locator('.home-match-link').first();
  await firstLink.waitFor();
  const expectedMaps = homeList.items.map(item => item.map?.status === 'confirmed' ? item.map.name : null);
  const renderedMapText = await page.locator('.home-match-link').evaluateAll(links => links.map(link => link.querySelector('.match-meta > span')?.textContent ?? ''));
  assert.equal(renderedMapText.length, expectedMaps.length, 'Home displays the server page size');
  assert.ok(expectedMaps.every((map, index) => map ? renderedMapText[index]?.includes(map) : renderedMapText[index]?.includes('—')), 'Home preserves the server comparator order rather than sorting the page again');
  for (const [index, locale, expected] of [[2, 'EN', 'Open match card'], [1, 'UK', 'Відкрити картку матчу'], [0, 'RU', 'Открыть карточку матча']]) {
    await page.locator('.locale-button').nth(index).click();
    assert.equal(await page.locator('.home-match-link > .sr-only').first().innerText(), expected, `match navigation label is localized in ${locale}`);
  }
  await firstLink.focus();
  await page.keyboard.press('Enter');
  await page.locator('main#matches').waitFor();
  const listRow = page.locator('.match-card').filter({ has: page.locator('.match-summary') }).first();
  await listRow.waitFor();
  await page.locator('.match-card.expanded .lineup').waitFor();
  const target = decodeURIComponent(new URL(trace.find(line => /^GET \/api\/matches\/[^?]+$/.test(line))?.replace(/^GET /, ''), demo.url).pathname.split('/').at(-1));
  assert.equal(await page.locator('.match-card.expanded').count(), 1, 'a fresh list entry opens through the existing archive card');
  assert.equal(await page.locator('.match-card.expanded .lineup').innerText().then(text => /CurrentNickA/.test(text)), true, 'authorized detail projection is rendered by the archive');
  const navState = await page.evaluate(() => ({ href: location.href, state: history.state, storage: Object.keys(localStorage) }));
  assert.equal(navState.href, `${demo.url}/#matches`, 'the URL contains only the section route');
  assert.equal(JSON.stringify(navState.state).includes(target), false, 'card reference is absent from history state');
  assert.equal(navState.storage.some(key => localStorage.getItem(key)?.includes(target)), false, 'card reference is absent from local storage');
  assert.ok(trace.findIndex(line => line === 'GET /api/matches?limit=10') < trace.findIndex(line => line === `GET /api/matches/${target}`), `fresh list is fetched before the protected detail: ${JSON.stringify(trace)}`);
  assert.equal(await page.locator('.match-card').count(), 6, 'the small boundary page fits in one ten-row archive read');
  assert.equal(await page.getByRole('button', { name: 'Следующая страница' }).count(), 0, 'no cursor transition is needed when the server confirms a short final page');
  const currentArchiveReads = trace.filter(line => line === 'GET /api/matches?limit=10').length;
  assert.equal(currentArchiveReads, 1, 'the user archive path performs one fresh page request');
  const pageTransitions = { baselineLimit2: baselinePages.pageCount, currentArchiveLimit10: currentArchiveReads, reduction: baselinePages.pageCount - currentArchiveReads, currentFirstPageHasNextCursor: false };
  await page.goBack();
  await page.locator('main#home').waitFor();

  // If a now-authorized fresh list no longer contains the selected match, the app shows the ordinary archive only.
  await page.route('**/api/matches?limit=10', async route => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({ response, body: JSON.stringify({ ...body, items: body.items.filter(item => item.cardRef !== target), nextCursor: null }) });
  });
  await page.locator('.home-match-link').first().click();
  await page.locator('main#matches').waitFor();
  await page.locator('.match-card').first().waitFor();
  await page.waitForTimeout(100);
  assert.equal(await page.locator('.match-card.expanded').count(), 0, 'missing target falls back to the ordinary archive');
  await page.unroute('**/api/matches?limit=10');
  await page.goBack();
  await page.locator('main#home').waitFor();

  // The existing detail flow rejects a projection context that differs from the freshly loaded archive.
  let changedContext = false;
  await page.route('**/api/matches/match-ref-*', async route => {
    const response = await route.fetch();
    const body = await response.json();
    changedContext = true;
    await route.fulfill({ status: response.status(), headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, projectionContext: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }) });
  });
  await page.locator('.home-match-link').first().click();
  await page.locator('main#matches').waitFor();
  await page.locator('.match-card').first().waitFor();
  await page.waitForTimeout(100);
  assert.equal(changedContext, true, 'the detail response was given an incompatible projection context');
  assert.equal(await page.locator('.match-card.expanded').count(), 0, `incompatible detail projection falls back to the ordinary archive: ${JSON.stringify(trace)}`);
  await page.unroute('**/api/matches/match-ref-*');
  await page.goBack();
  await page.locator('main#home').waitFor();

  // Revocation between the home summary and archive transition clears protected state.
  demo.fixture.setGrant({ active: false, revision: 'access-revoked' });
  await page.locator('.home-match-link').first().click();
  await page.locator('main#matches').waitFor();
  await page.getByRole('heading', { name: 'Список недоступен' }).waitFor();
  assert.equal(await page.locator('.match-card').count(), 0, 'revoked access clears list and detail content');
  assert.equal(await page.locator('.lineup').count(), 0, 'revoked access shows no protected detail');

  // F01 Home feed states: distinguish empty, denied, explicit Worker unavailability and temporary throttling.
  for (const [localeIndex, locale, emptyText, restrictedText, unavailableText] of [
    [0, 'ru', 'Пока нет данных', 'Доступ ограничен', 'Worker недоступен'],
    [1, 'uk', 'Поки немає даних', 'Доступ обмежено', 'Worker недоступний'],
    [2, 'en', 'No data yet', 'Access restricted', 'Worker is unavailable'],
  ]) {
    const statePage = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: locale === 'uk' ? 'uk-UA' : locale === 'ru' ? 'ru-RU' : 'en-US' });
    const matchPanel = statePage.locator('.home-panel:has([href="#matches"])');
    let mode = 'ready';
    let reads = 0;
    let releasePending;
    await statePage.route('**/api/matches?*', async route => {
      reads++;
      if (mode === 'pending') await new Promise(resolve => { releasePending = resolve; });
      if (mode === 'ready') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(homeList) });
      if (mode === 'pending') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(homeList) }).catch(() => {});
      if (mode === 'empty') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...homeList, items: [], nextCursor: null }) });
      if (mode === 'restricted') return route.fulfill({ status: 403, contentType: 'application/json', body: '{"error":"restricted"}' });
      if (mode === 'unavailable') return route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"service_unavailable"}' });
      if (mode === 'rate-limited') return route.fulfill({ status: 429, headers: { 'Retry-After': '1' }, contentType: 'application/json', body: '{"error":"rate_limited"}' });
      return route.fulfill({ status: 503, headers: { 'Retry-After': '1' }, contentType: 'application/json', body: '{"error":"internal_error"}' });
    });
    const setVisibility = async visibility => statePage.evaluate(value => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value });
      document.dispatchEvent(new Event('visibilitychange'));
    }, visibility);
    const refresh = async () => {
      await setVisibility('hidden');
      await setVisibility('visible');
    };
    mode = 'pending';
    const navigation = statePage.goto(`${demo.url}/index.html#home`);
    const pendingRetry = matchPanel.locator('button');
    await pendingRetry.waitFor();
    assert.equal(await pendingRetry.isDisabled(), true, `${locale} retry control is disabled during the read`);
    assert.equal(reads, 1, `${locale} has one request in flight`);
    releasePending();
    await navigation;
    await statePage.locator('.home-match').first().waitFor();
    mode = 'ready';
    await statePage.getByRole('button', { name: ['RU', 'UK', 'EN'][localeIndex], exact: true }).click();
    const beforeHidden = reads;
    mode = 'empty';
    await setVisibility('hidden');
    await statePage.waitForTimeout(100);
    assert.equal(reads, beforeHidden, `${locale} hidden tab performs no match read`);
    await setVisibility('visible');
    await matchPanel.getByText(emptyText, { exact: true }).waitFor();
    assert.equal(await statePage.locator('.home-match').count(), 0, `${locale} empty feed has no match cards`);
    mode = 'restricted';
    await refresh();
    await matchPanel.getByText(restrictedText, { exact: true }).waitFor();
    assert.equal(await statePage.locator('.home-match').count(), 0, `${locale} denial clears protected match cards`);
    const retry = matchPanel.locator('button');
    mode = 'ready';
    await retry.click();
    await statePage.locator('.home-match').first().waitFor();
    mode = 'unavailable';
    await refresh();
    await matchPanel.getByText(new RegExp(unavailableText)).waitFor();
    assert.equal(await statePage.locator('.home-match').count(), 0, `${locale} exact service_unavailable clears cards`);
    mode = 'ready';
    await matchPanel.locator('button').click();
    await statePage.locator('.home-match').first().waitFor();
    for (const temporaryMode of ['rate-limited', 'temporary-503']) {
      const before = reads;
      mode = temporaryMode;
      await refresh();
      const temporaryRetry = matchPanel.locator('button');
      await temporaryRetry.waitFor();
      assert.equal(await temporaryRetry.isDisabled(), true, `${locale} ${temporaryMode} honors Retry-After`);
      assert.equal(reads, before + 1, `${locale} ${temporaryMode} issues one request`);
      await statePage.waitForTimeout(1100);
      mode = 'ready';
      await temporaryRetry.click();
      await statePage.locator('.home-match').first().waitFor();
    }
    assert.ok(reads >= 9, `${locale} exercised ready, empty, denial, unavailable and two temporary errors`);
    await statePage.close();
  }
  const latePage = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: 'en-US' });
  const latePanel = latePage.locator('.home-panel:has([href="#matches"])');
  let lateReads = 0;
  let releaseLate;
  let lateStarted;
  const startedLate = new Promise(resolve => { lateStarted = resolve; });
  await latePage.route('**/api/matches?*', async route => {
    lateReads++;
    if (lateReads === 1) {
      lateStarted();
      await new Promise(resolve => { releaseLate = resolve; });
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(homeList) }).catch(() => {});
    }
    return route.fulfill({ status: 403, contentType: 'application/json', body: '{"error":"restricted"}' });
  });
  const lateNavigation = latePage.goto(`${demo.url}/index.html#home`);
  await startedLate;
  await latePage.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await latePage.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await latePanel.locator('.home-state').filter({ hasText: /Доступ ограничен|Доступ обмежено|Access restricted/ }).waitFor();
  releaseLate();
  await lateNavigation;
  await latePage.waitForTimeout(50);
  assert.equal(await latePanel.locator('.home-match').count(), 0, 'a late 200 from the prior request cannot restore cards after 403');
  assert.equal(lateReads, 2, 'hidden cancellation followed by recovery issues one new read');
  await latePage.close();
  console.log(JSON.stringify({ browser: 'Chromium', synthetic: true, localizedLabels: ['ru', 'uk', 'en'], homePreservesServerOrder: true, pageTransitions, cursorPagesVerified: baselinePages, smallFinalPage: 6, keyboardLink: true, freshListBeforeDetail: true, archiveCardOpened: true, backToHome: true, cardRefInUrlHistoryOrStorage: false, missingTargetFallsBackToArchive: true, incompatibleProjectionFallsBackToArchive: true, revokedAccessClearsProtectedContent: true, homeFeedStates: ['ready', 'empty', 'restricted', 'service_unavailable', '429 Retry-After', 'temporary 503 Retry-After'], localizedHomeStateChecks: ['ru', 'uk', 'en'], hiddenTabReads: false, lateSuccessAfter403Ignored: true, trace }));
} finally {
  await browser.close();
  await demo.close();
}
