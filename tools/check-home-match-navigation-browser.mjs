import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { completedWrappedRange } from '../apps/web/src/navigation.ts';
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
  const navState = await page.evaluate(() => ({ href: location.href, state: history.state, storage: Object.entries(localStorage) }));
  assert.equal(navState.href, `${demo.url}/#matches`, 'the URL contains only the section route');
  assert.equal(JSON.stringify(navState.state).includes(target), false, 'card reference is absent from history state');
  assert.equal(navState.storage.some(([key, value]) => key.includes(target) || String(value).includes(target)), false, 'card reference is absent from local storage');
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

  // Archive filters operate only on loaded, access-filtered pages and keep the existing cursor path.
  await page.route('**/api/matches?limit=10', async route => {
    const requestUrl = new URL(route.request().url());
    if (requestUrl.searchParams.has('cursor')) { await route.continue(); return; }
    await route.fetch({ url: `${requestUrl.origin}${requestUrl.pathname}?limit=2` }).then(response => route.fulfill({ response }));
  });
  await page.locator('.nav-button[href="#matches"]').click();
  await page.locator('.match-card').first().waitFor();
  assert.equal(await page.locator('.match-card').count(), 2, 'archive filter scenario starts from a two-row server page');
  const mapSearch = page.getByRole('searchbox', { name: 'Поиск по карте' });
  await mapSearch.fill('Synthetic Map B');
  const outcomeSelect = page.locator('.archive-filters select').last();
  await outcomeSelect.selectOption('loss');
  assert.equal(await page.locator('.match-card').count(), 1, 'map and exact loss filters find the loaded match');
  await outcomeSelect.selectOption('win');
  assert.equal(await page.locator('.match-card').count(), 0, 'a loss does not match the win filter');
  await mapSearch.fill('');
  await outcomeSelect.selectOption('unknown');
  await page.getByText('Фильтр охватывает только загруженные страницы', { exact: false }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Следующая страница' }).count(), 1, 'filter keeps ordinary pagination available when no loaded row matches');
  await outcomeSelect.selectOption('all');
  const periodSelect = page.locator('.archive-filters select').first();
  await periodSelect.selectOption('custom');
  await page.getByRole('alert').filter({ hasText: 'Укажите обе корректные даты периода' }).waitFor();
  assert.equal(await page.locator('.match-card').count(), 0, 'an incomplete range does not fall back to unfiltered records');
  await page.locator('#archive-period-from').fill('2026-01-01');
  await page.locator('#archive-period-to').fill('2027-01-01');
  assert.equal(await page.locator('.match-card').count(), 2, 'the first loaded page matches the validated custom date range');
  const periodStorage = await page.evaluate(() => ({ hash: location.hash, values: Object.entries(localStorage) }));
  assert.equal(periodStorage.hash, '#matches', 'the selected filter is not written to the URL');
  assert.equal(periodStorage.values.some(([key, value]) => key.includes('period') || value.includes('2026-01-01')), false, 'the date filter is not persisted in browser storage');
  await page.getByRole('button', { name: 'Следующая страница' }).click();
  await page.locator('.match-card').first().waitFor();
  await page.waitForFunction(() => document.querySelectorAll('.match-card').length === 5, { timeout: 5000 });
  assert.equal(await page.locator('.match-card').count(), 5, 'ordinary cursor pagination adds only rows inside the already-selected period');
  assert.ok(trace.some(line => /^GET \/api\/matches\?limit=10&cursor=/.test(line)), 'the next-page request uses the existing cursor contract');
  assert.equal(trace.filter(line => line.startsWith('GET /api/matches?')).some(line => new URL(line.slice(4), demo.url).searchParams.has('period')), false, 'archive period is applied locally without adding an API query parameter');
  await periodSelect.selectOption('all');
  await mapSearch.fill('');
  await outcomeSelect.selectOption('unknown');
  await mapSearch.fill('Synthetic Map C');
  assert.equal(await page.locator('.match-card').count(), 1, 'an explicitly unknown result is searchable as unknown once its row is loaded');
  await mapSearch.fill('');
  await outcomeSelect.selectOption('all');
  await periodSelect.selectOption('custom');
  await page.locator('#archive-period-from').fill('2026-01-01');
  await page.locator('#archive-period-to').fill('2027-01-01');
  assert.equal(await page.locator('.match-card').count(), 5, 'a full 2026 custom range includes only confirmed date intervals contained in it');
  assert.equal(await page.getByText('Среди загруженных матчей не включено из-за неизвестной или недостаточно точной даты: 1.').count(), 1, 'unknown date remains visible as an uncertainty count, not an invented date');
  await outcomeSelect.selectOption('draw');
  assert.equal(await page.locator('.match-card').count(), 1, 'a coarse December month date is included when its full interval fits the selected year');
  await page.locator('.match-card .details-button').click();
  await page.locator('.match-card.expanded .lineup').waitFor();
  await page.getByRole('button', { name: 'Открыть профиль' }).first().click();
  await page.getByRole('heading', { name: 'CurrentNickA' }).waitFor();
  await page.locator('.nav-button[href="#home"]').click();
  await page.locator('main#home').waitFor();
  await page.locator('.nav-button[href="#matches"]').click();
  await page.locator('.match-card').first().waitFor();
  assert.equal(await mapSearch.inputValue(), '', 'map filter state survives ordinary section navigation');
  assert.equal(await outcomeSelect.inputValue(), 'draw', 'outcome filter survives ordinary section navigation');
  assert.equal(await periodSelect.inputValue(), 'custom', 'custom date period survives ordinary section navigation');
  assert.equal(await page.locator('#archive-period-from').inputValue(), '2026-01-01', 'inclusive start date survives ordinary section navigation');
  assert.equal(await page.locator('#archive-period-to').inputValue(), '2027-01-01', 'exclusive end date survives ordinary section navigation');
  await page.locator('.match-card').first().waitFor();
  assert.equal(await page.locator('.match-card').count(), 1, 'returned filter finds the confirmed detail again after bounded authorization refresh');
  await page.unroute('**/api/matches?limit=10');

  // Only the three non-personal built-in periods survive a document reload.
  await periodSelect.selectOption('current-month');
  await page.waitForFunction(() => localStorage.getItem('mad.archive.period') === 'current-month');
  await page.reload();
  await page.locator('main#matches').waitFor();
  await page.locator('.match-card').first().waitFor();
  assert.equal(await page.locator('.archive-filters select').first().inputValue(), 'current-month', 'built-in month period restores after reload');
  await page.locator('.archive-filters select').first().selectOption('current-year');
  await page.waitForFunction(() => localStorage.getItem('mad.archive.period') === 'current-year');
  await page.reload();
  await page.locator('main#matches').waitFor();
  await page.locator('.match-card').first().waitFor();
  assert.equal(await page.locator('.archive-filters select').first().inputValue(), 'current-year', 'built-in year period restores after reload');
  await page.locator('.archive-filters select').first().selectOption('custom');
  await page.waitForFunction(() => localStorage.getItem('mad.archive.period') === null);
  await page.locator('#archive-period-from').fill('2026-01-01');
  await page.locator('#archive-period-to').fill('2027-01-01');
  await page.reload();
  await page.locator('main#matches').waitFor();
  await page.locator('.match-card').first().waitFor();
  assert.equal(await page.locator('.archive-filters select').first().inputValue(), 'all', 'custom dates return to all after reload');
  assert.equal(await page.locator('#archive-period-from').count(), 0, 'custom dates are not restored');
  await page.evaluate(() => localStorage.setItem('mad.archive.period', 'current-month&profileRef=secret'));
  await page.reload();
  await page.locator('main#matches').waitFor();
  await page.locator('.match-card').first().waitFor();
  assert.equal(await page.locator('.archive-filters select').first().inputValue(), 'all', 'malformed period value falls back to all');
  assert.equal(await page.evaluate(() => localStorage.getItem('mad.archive.period')), 'all', 'malformed stored value is replaced by the safe default');

  // Revocation between the home summary and archive transition clears protected state.
  await page.locator('.nav-button[href="#home"]').click();
  await page.locator('.home-match-link').first().waitFor();
  await page.evaluate(() => localStorage.setItem('mad.archive.period', 'current-month'));
  demo.fixture.setGrant({ active: false, revision: 'access-revoked' });
  await page.locator('.home-match-link').first().click();
  await page.locator('main#matches').waitFor();
  await page.getByRole('heading', { name: 'Список недоступен' }).waitFor();
  assert.equal(await page.locator('.match-card').count(), 0, 'revoked access clears list and detail content');
  assert.equal(await page.locator('.lineup').count(), 0, 'revoked access shows no protected detail');
  await page.reload();
  await page.locator('main#matches').waitFor();
  await page.getByRole('heading', { name: 'Список недоступен' }).waitFor();
  assert.equal(await page.locator('.match-card').count(), 0, 'stored safe filter does not restore protected rows after access revocation');
  demo.fixture.setGrant({ active: true, revision: 'access-restored' });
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
      if (new URL(route.request().url()).searchParams.get('limit') !== '4') return route.continue();
      reads++;
      if (mode === 'pending') await new Promise(resolve => { releasePending = resolve; });
      if (mode === 'ready') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(homeList) });
      if (mode === 'pending') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(homeList) }).catch(() => {});
      if (mode === 'empty') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...homeList, items: [], nextCursor: null }) });
      if (mode === 'restricted') return route.fulfill({ status: 403, contentType: 'application/json', body: '{"error":"restricted"}' });
      if (mode === 'unavailable') return route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"service_unavailable"}' });
      if (mode === 'rate-limited') return route.fulfill({ status: 429, headers: { 'Retry-After': '5' }, contentType: 'application/json', body: '{"error":"rate_limited"}' });
      return route.fulfill({ status: 503, headers: { 'Retry-After': '5' }, contentType: 'application/json', body: '{"error":"internal_error"}' });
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
    await statePage.locator('.home-match-link').first().click();
    await statePage.locator('main#matches').waitFor();
    await statePage.locator('.match-card.expanded .lineup').waitFor();
    assert.equal(new URL(statePage.url()).hash, '#matches', `${locale} recovered Home navigation keeps the card reference out of the URL`);
    assert.equal(statePage.url().includes('match-ref-'), false, `${locale} recovered navigation does not expose the opaque card reference`);
    await statePage.evaluate(() => { location.hash = '#home'; });
    await statePage.locator('main#home').waitFor();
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
      await refresh();
      await statePage.waitForTimeout(100);
      assert.equal(reads, before + 1, `${locale} ${temporaryMode} cooldown is not bypassed by tab resume`);
      if (temporaryMode === 'rate-limited') {
        await statePage.evaluate(() => { location.hash = '#matches'; });
        await statePage.locator('main#matches').waitFor();
        await statePage.evaluate(() => { location.hash = '#home'; });
        await statePage.locator('main#home').waitFor();
        await statePage.waitForTimeout(100);
        assert.equal(reads, before + 1, `${locale} Home remount preserves the Retry-After window without another read`);
      }
      await statePage.waitForFunction(() => {
        const button = document.querySelector('.home-panel:has([href="#matches"]) button');
        return button instanceof HTMLButtonElement && !button.disabled;
      }, { timeout: 9000 });
      mode = 'ready';
      await temporaryRetry.click();
      await statePage.locator('.home-match').first().waitFor();
      assert.equal(reads, before + 2, `${locale} ${temporaryMode} allows one explicit retry after the server window`);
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
  const createSingleRowArchivePage = async locale => {
    const searchPage = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: locale === 'uk' ? 'uk-UA' : locale === 'ru' ? 'ru-RU' : 'en-US' });
    const archiveCursors = [];
    let activeArchiveReads = 0;
    let maximumArchiveReads = 0;
    await searchPage.route('**/api/matches?*', async route => {
      const requestUrl = new URL(route.request().url());
      if (requestUrl.pathname !== '/api/matches' || requestUrl.searchParams.get('limit') !== '10') return route.continue();
      const cursor = requestUrl.searchParams.get('cursor');
      archiveCursors.push(cursor);
      const query = new URLSearchParams({ limit: '1' });
      if (cursor) query.set('cursor', cursor);
      activeArchiveReads++;
      maximumArchiveReads = Math.max(maximumArchiveReads, activeArchiveReads);
      try {
        const response = await route.fetch({ url: `${requestUrl.origin}${requestUrl.pathname}?${query}` });
        await route.fulfill({ response });
      } finally { activeArchiveReads--; }
    });
    await searchPage.goto(`${demo.url}/#matches`);
    await searchPage.locator('.match-card').first().waitFor();
    await searchPage.locator('.locale-button').nth(locale === 'ru' ? 0 : locale === 'uk' ? 1 : 2).click();
    return { searchPage, archiveCursors, get maximumArchiveReads() { return maximumArchiveReads; } };
  };
  const findFurtherLabels = {
    ru: { button: 'Найти дальше в архиве', more: 'Проверено следующих страниц: 3.', found: 'Подходящий матч найден. Карточка раскрыта.' },
    uk: { button: 'Шукати далі в архіві', more: 'Перевірено наступних сторінок: 3.', found: 'Відповідний матч знайдено. Картку розгорнуто.' },
    en: { button: 'Find further in archive', more: 'Checked 3 next pages.', found: 'A matching match was found. Its card is open.' },
  };
  for (const locale of ['ru', 'uk', 'en']) {
    const { searchPage, archiveCursors, maximumArchiveReads } = await createSingleRowArchivePage(locale);
    await searchPage.locator('.archive-filters input[type="search"]').fill('Synthetic Map C');
    assert.equal(await searchPage.locator('.match-card').count(), 0, `${locale} first loaded page does not contain the requested map`);
    const findButton = searchPage.getByRole('button', { name: findFurtherLabels[locale].button, exact: true });
    await findButton.click();
    await searchPage.getByText(findFurtherLabels[locale].more, { exact: false }).waitFor();
    assert.equal(archiveCursors.length, 4, `${locale} one explicit action checks at most three further pages`);
    assert.equal(await searchPage.getByText(/unknown outcome|неизвестных исходов|невідомих результатів/i).count(), 0, `${locale} all-outcome filter does not mislabel unknown results as excluded`);
    await findButton.click();
    await searchPage.locator('.match-card.expanded .lineup').waitFor();
    await searchPage.getByText(findFurtherLabels[locale].found, { exact: true }).waitFor();
    assert.equal(archiveCursors.length, 6, `${locale} the next explicit block reaches the older matching card`);
    assert.equal(await searchPage.locator('.match-card.expanded .details-button').evaluate(button => button === document.activeElement), true, `${locale} focus moves to the opened match detail control`);
    assert.equal(searchPage.url().includes('match-ref-'), false, `${locale} the opaque match reference stays out of the URL`);
    assert.equal(maximumArchiveReads, 1, `${locale} archive search sends only one list read at a time`);
    await searchPage.close();
  }
  const { searchPage: exhaustedPage, archiveCursors: exhaustedCursors } = await createSingleRowArchivePage('ru');
  await exhaustedPage.locator('.archive-filters select').first().selectOption('custom');
  await exhaustedPage.locator('#archive-period-from').fill('2026-01-01');
  await exhaustedPage.locator('#archive-period-to').fill('2027-01-01');
  await exhaustedPage.locator('.archive-filters input[type="search"]').fill('No Such Map');
  await exhaustedPage.locator('.archive-filters select').last().selectOption('win');
  const exhaustedFind = exhaustedPage.getByRole('button', { name: findFurtherLabels.ru.button, exact: true });
  await exhaustedFind.click();
  await exhaustedPage.getByText('Проверено следующих страниц: 3.', { exact: false }).waitFor();
  assert.equal(await exhaustedPage.getByText(/Неизвестных исходов, не засчитанных как совпадение: 1/).count(), 1, 'unknown outcomes remain explicit after a no-match block');
  await exhaustedFind.click();
  await exhaustedPage.getByText('Проверено следующих страниц: 2. Совпадений нет; разрешённых страниц больше нет.', { exact: true }).waitFor();
  assert.equal(await exhaustedPage.getByText('Неопределённых дат среди проверенных матчей: 1.', { exact: true }).count(), 1, 'unknown dates are not silently counted as no match');
  assert.equal(await exhaustedPage.getByText('Неизвестных исходов, не засчитанных как совпадение: 2.', { exact: true }).count(), 1, 'both unknown outcomes stay visible after exhausting the archive');
  assert.equal(exhaustedCursors.length, 6, 'explicit blocks stop at the final permitted cursor page');
  assert.equal(await exhaustedPage.getByRole('button', { name: 'Следующая страница' }).count(), 0, 'there is no ordinary next page after the final cursor');
  await exhaustedPage.close();

  const { searchPage: deniedSearchPage, archiveCursors: deniedCursors } = await createSingleRowArchivePage('ru');
  await deniedSearchPage.locator('.archive-filters input[type="search"]').fill('Synthetic Map C');
  demo.fixture.setGrant({ active: false, revision: 'archive-find-revoked' });
  await deniedSearchPage.getByRole('button', { name: findFurtherLabels.ru.button, exact: true }).click();
  await deniedSearchPage.getByRole('heading', { name: 'Список недоступен' }).waitFor();
  assert.equal(await deniedSearchPage.locator('.match-card').count(), 0, 'a real loopback 403 clears every protected row during archive search');
  assert.equal(deniedCursors.length, 2, 'the search makes one denied cursor request after its initial page');
  assert.equal(await deniedSearchPage.getByText(/разрешённых страниц больше нет/i).count(), 0, 'denial is never reported as archive exhaustion');
  await deniedSearchPage.close();
  demo.fixture.setGrant({ active: true, revision: 'archive-find-restored' });

  const { searchPage: staleSearchPage, archiveCursors: staleCursors } = await createSingleRowArchivePage('ru');
  await staleSearchPage.locator('.archive-filters input[type="search"]').fill('Synthetic Map C');
  demo.fixture.advanceView();
  await staleSearchPage.getByRole('button', { name: findFurtherLabels.ru.button, exact: true }).click();
  await staleSearchPage.getByText('Страница списка устарела. Обновите список.', { exact: true }).waitFor();
  assert.equal(staleCursors.length, 2, 'stale cursor ends the bounded search without trying another page');
  assert.equal(await staleSearchPage.getByText(/разрешённых страниц больше нет/i).count(), 0, 'stale cursor is not reported as no older matches');
  await staleSearchPage.close();

  const { searchPage: limitedSearchPage, archiveCursors: limitedCursors } = await createSingleRowArchivePage('ru');
  await limitedSearchPage.locator('.archive-filters input[type="search"]').fill('Synthetic Map C');
  let limitedCursorRequests = 0;
  let throttleOnce = true;
  await limitedSearchPage.route('**/api/matches?limit=10&cursor=*', async route => {
    limitedCursorRequests++;
    if (throttleOnce) {
      throttleOnce = false;
      await route.fulfill({ status: 429, headers: { 'Retry-After': '5' }, contentType: 'application/json', body: '{"error":"rate_limited"}' });
    } else await route.fallback();
  });
  await limitedSearchPage.getByRole('button', { name: findFurtherLabels.ru.button, exact: true }).click();
  const refreshList = limitedSearchPage.getByRole('button', { name: 'Обновить список', exact: true });
  await refreshList.waitFor();
  assert.equal(await refreshList.isDisabled(), true, 'the ordinary refresh remains blocked by the exact list Retry-After');
  await limitedSearchPage.waitForTimeout(100);
  assert.equal(limitedCursorRequests, 1, 'no cursor read follows the 429 during the active Retry-After window');
  assert.equal(limitedCursors.length, 1, 'the limited page is not forwarded to the Worker after the synthetic 429');
  await limitedSearchPage.waitForFunction(() => {
    const button = Array.from(document.querySelectorAll('button')).find(candidate => candidate.textContent?.trim() === 'Обновить список');
    return button instanceof HTMLButtonElement && !button.disabled;
  }, { timeout: 9000 });
  await refreshList.click();
  await limitedSearchPage.waitForFunction(() => document.querySelectorAll('.match-card').length > 0 || document.querySelector('.archive-filter-status')?.textContent?.includes('Совпадений среди загруженных страниц пока нет.'));
  await limitedSearchPage.getByText('Совпадений среди загруженных страниц пока нет.', { exact: true }).waitFor();
  assert.equal(limitedCursors.length, 2, 'after the server window a manual refresh performs exactly one fresh first-page read');
  await limitedSearchPage.close();

  const { searchPage: cancelledSearchPage, archiveCursors: cancelledCursors } = await createSingleRowArchivePage('en');
  await cancelledSearchPage.locator('.archive-filters input[type="search"]').fill('Synthetic Map C');
  let releaseDelayedCursor;
  let cursorStarted;
  const delayedCursorStarted = new Promise(resolve => { cursorStarted = resolve; });
  await cancelledSearchPage.route('**/api/matches?limit=10&cursor=*', async route => {
    cursorStarted();
    await new Promise(resolve => { releaseDelayedCursor = resolve; });
    await route.fallback().catch(() => {});
  });
  await cancelledSearchPage.getByRole('button', { name: findFurtherLabels.en.button, exact: true }).click();
  await delayedCursorStarted;
  await cancelledSearchPage.locator('.archive-filters input[type="search"]').fill('Synthetic Map D');
  releaseDelayedCursor();
  await cancelledSearchPage.waitForTimeout(100);
  assert.equal(cancelledCursors.length, 2, 'changing the filter aborts the in-flight scan before another cursor page is requested');
  await cancelledSearchPage.close();

  const { searchPage: leftSearchPage, archiveCursors: leftCursors } = await createSingleRowArchivePage('en');
  await leftSearchPage.locator('.archive-filters input[type="search"]').fill('Synthetic Map C');
  let releaseOnLeave;
  let leaveStarted;
  const leaveRequestStarted = new Promise(resolve => { leaveStarted = resolve; });
  await leftSearchPage.route('**/api/matches?limit=10&cursor=*', async route => {
    leaveStarted();
    await new Promise(resolve => { releaseOnLeave = resolve; });
    await route.fallback().catch(() => {});
  });
  await leftSearchPage.getByRole('button', { name: findFurtherLabels.en.button, exact: true }).click();
  await leaveRequestStarted;
  await leftSearchPage.evaluate(() => { location.hash = '#home'; });
  await leftSearchPage.locator('main#home').waitFor();
  releaseOnLeave();
  await leftSearchPage.evaluate(() => { location.hash = '#matches'; });
  await leftSearchPage.locator('main#matches').waitFor();
  await leftSearchPage.getByText('No matches among the pages loaded so far.', { exact: true }).waitFor();
  assert.equal(leftCursors.length, 3, 'leaving the archive aborts the cursor scan; re-entry starts one fresh first-page read');
  assert.equal(await leftSearchPage.getByText(findFurtherLabels.en.found, { exact: true }).count(), 0, 'a late result cannot restore the cancelled archive search state');
  await leftSearchPage.close();
  const wrappedReads = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname === '/api/matches/summary') wrappedReads.push(url);
  });
  await page.locator('.nav-button[href="#history"]').click();
  await page.locator('.section-tabs a[href="#history/wrapped"]').click();
  const wrappedPeriodSelect = page.locator('#archive-summary-period');
  await wrappedPeriodSelect.waitFor();
  await page.getByText(/полный охват архива неизвестен/).waitFor();
  const previousMonth = completedWrappedRange('previous-month');
  const previousMonthRead = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === '/api/matches/summary' && url.searchParams.get('period') === 'custom'
      && url.searchParams.get('from') === previousMonth.from && url.searchParams.get('to') === previousMonth.to;
  });
  await wrappedPeriodSelect.selectOption('previous-month');
  await previousMonthRead;
  assert.equal(page.url().endsWith('#history/wrapped?period=previous-month'), true, 'completed month selection stays on the existing nested hash route');
  assert.equal(wrappedReads.at(-1).searchParams.get('from'), previousMonth.from, 'the month request uses the inclusive Kyiv start');
  assert.equal(wrappedReads.at(-1).searchParams.get('to'), previousMonth.to, 'the month request uses the exclusive Kyiv end');
  const reloadPreviousMonth = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === '/api/matches/summary' && url.searchParams.get('period') === 'custom'
      && url.searchParams.get('from') === previousMonth.from && url.searchParams.get('to') === previousMonth.to;
  });
  await page.reload();
  await reloadPreviousMonth;
  assert.equal(await wrappedPeriodSelect.inputValue(), 'previous-month', 'reload restores the completed period from the hash');
  const previousYear = completedWrappedRange('previous-year');
  const previousYearRead = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === '/api/matches/summary' && url.searchParams.get('period') === 'custom'
      && url.searchParams.get('from') === previousYear.from && url.searchParams.get('to') === previousYear.to;
  });
  await wrappedPeriodSelect.selectOption('previous-year');
  await previousYearRead;
  assert.equal(wrappedReads.at(-1).searchParams.get('from'), previousYear.from, 'the completed year starts at Kyiv January 1');
  assert.equal(wrappedReads.at(-1).searchParams.get('to'), previousYear.to, 'the completed year excludes the next Kyiv January 1');
  await page.goBack();
  await page.waitForFunction(() => location.hash === '#history/wrapped?period=previous-month');
  assert.equal(await wrappedPeriodSelect.inputValue(), 'previous-month', 'Back restores the previous month selection');
  await page.goBack();
  await page.waitForFunction(() => location.hash === '#history/wrapped');
  assert.equal(await wrappedPeriodSelect.inputValue(), 'current-month', 'Back to the nested route defaults safely to current month');
  assert.equal(page.url().includes('profileRef'), false, 'Wrapped navigation contains no protected reference');
  assert.equal(Object.values(await page.evaluate(() => Object.fromEntries(Object.entries(localStorage)))).some(value => /previous-(month|year)|profileRef/.test(String(value))), false, 'Wrapped filters do not persist in browser storage');
  demo.fixture.setGrant({ active: false, revision: 'wrapped-access-revoked' });
  await page.reload();
  await page.getByText('Сводка недоступна для текущего доступа.', { exact: true }).waitFor();
  assert.equal(await page.locator('.archive-summary__grid').count(), 0, 'a 403 clears the last confirmed Wrapped projection');
  demo.fixture.setGrant({ active: true, revision: 'wrapped-access-restored' });
  console.log(JSON.stringify({ browser: 'Chromium', synthetic: true, localizedLabels: ['ru', 'uk', 'en'], homePreservesServerOrder: true, pageTransitions, cursorPagesVerified: baselinePages, smallFinalPage: 6, keyboardLink: true, freshListBeforeDetail: true, archiveCardOpened: true, backToHome: true, cardRefInUrlHistoryOrStorage: false, loadedPageMapAndOutcomeFilters: true, unknownSeparatedFromLoss: true, filteredPagination: true, periodUsesKyivHalfOpenRange: true, periodRemainsLocalToUi: true, noArchiveDateQueryParameterAdded: true, coarseDatesRequireFullContainment: true, unknownDateExplicitlyCounted: true, detailAndProfileFromFilteredResult: true, filtersSurviveSectionNavigation: true, missingTargetFallsBackToArchive: true, incompatibleProjectionFallsBackToArchive: true, revokedAccessClearsProtectedContent: true, archiveFindBlockAndOlderMatch: true, archiveFindExhaustionAndUnknownData: true, archiveFindDenialAndStaleCursorFailClosed: true, archiveFindRetryAfterAndCancellation: true, archiveFindLocales: ['ru', 'uk', 'en'], wrappedPreviousMonthAndYear: { previousMonth, previousYear }, wrappedHashBackReloadAndRevocation: true, homeFeedStates: ['ready', 'empty', 'restricted', 'service_unavailable', '429 Retry-After', 'temporary 503 Retry-After'], localizedHomeStateChecks: ['ru', 'uk', 'en'], hiddenTabReads: false, lateSuccessAfter403Ignored: true, trace }));
} finally {
  await browser.close();
  await demo.close();
}
