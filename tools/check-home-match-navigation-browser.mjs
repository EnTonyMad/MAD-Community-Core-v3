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

  // Force small server pages so the browser scenario proves filtering happens before pagination.
  await page.route('**/api/matches?*', async route => {
    const requestUrl = new URL(route.request().url());
    const serverFiltered = requestUrl.searchParams.has('map') || requestUrl.searchParams.has('outcome') || requestUrl.searchParams.has('from') || requestUrl.searchParams.has('to');
    requestUrl.searchParams.set('limit', serverFiltered ? '1' : requestUrl.searchParams.has('cursor') ? '10' : '2');
    const response = await route.fetch({ url: requestUrl.href });
    await route.fulfill({ response });
  });
  await page.locator('.nav-button[href="#matches"]').click();
  await page.locator('.match-card').first().waitFor();
  assert.equal(await page.locator('.match-card').count(), 2, 'archive filter scenario starts from a two-row server page');
  const mapSearch = page.getByRole('searchbox', { name: 'Поиск по карте' });
  const outcomeSelect = page.locator('.archive-filters select').last();
  let filteredResponse = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === '/api/matches' && url.searchParams.get('map') === 'synthetic map d';
  });
  await mapSearch.fill('Synthetic Map D');
  await filteredResponse;
  await page.waitForFunction(() => document.querySelectorAll('.match-card').length === 1);
  assert.equal(await page.locator('.match-card').count(), 1, 'a map present beyond the unfiltered first page is found by the server-side filter');
  assert.ok(trace.some(line => new URL(line.slice(4), demo.url).searchParams.get('map') === 'synthetic map d'));

  filteredResponse = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === '/api/matches' && url.searchParams.get('map') === 'synthetic map b' && url.searchParams.get('outcome') === 'loss';
  });
  await mapSearch.fill('Synthetic Map B');
  await outcomeSelect.selectOption('loss');
  await filteredResponse;
  await page.waitForFunction(() => document.querySelectorAll('.match-card').length === 1);
  assert.equal(await page.locator('.match-card').count(), 1, 'map and outcome filters are combined by the Worker before paging');

  filteredResponse = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === '/api/matches' && url.searchParams.get('map') === 'synthetic map b' && url.searchParams.get('outcome') === 'win';
  });
  await outcomeSelect.selectOption('win');
  await filteredResponse;
  await page.waitForFunction(() => document.querySelectorAll('.match-card').length === 0);
  assert.equal(await page.locator('.match-card').count(), 0, 'a loss does not match the win filter');

  filteredResponse = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === '/api/matches' && !url.searchParams.has('map') && url.searchParams.get('outcome') === 'unknown';
  });
  await mapSearch.fill('');
  await outcomeSelect.selectOption('unknown');
  await filteredResponse;
  await page.getByText('Фильтры применяются Worker-ом до пагинации', { exact: false }).waitFor();
  await page.waitForFunction(() => document.querySelectorAll('.match-card').length === 1);
  assert.equal(await page.locator('.match-card').count(), 1, 'first page includes a matching unknown outcome from the canonical server filter');
  assert.equal(await page.getByRole('button', { name: 'Следующая страница' }).count(), 1, 'matching results continue through the filtered cursor');
  const unknownFirstPage = await page.locator('.match-card').first().innerText();
  const unknownNextPage = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === '/api/matches' && url.searchParams.get('outcome') === 'unknown' && url.searchParams.has('cursor');
  });
  await page.getByRole('button', { name: 'Следующая страница' }).click();
  await unknownNextPage;
  await page.waitForFunction(() => document.querySelectorAll('.match-card').length === 2);
  const unknownRows = await page.locator('.match-card').allInnerTexts();
  assert.notEqual(unknownRows[0], unknownRows[1], 'filtered continuation has no duplicate card');
  assert.notEqual(unknownRows[1], unknownFirstPage, 'the next unknown match is returned without a gap');
  filteredResponse = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === '/api/matches' && !url.searchParams.has('map') && !url.searchParams.has('outcome') && !url.searchParams.has('from');
  });
  await outcomeSelect.selectOption('all');
  await filteredResponse;
  const periodSelect = page.locator('.archive-filters select').first();
  await periodSelect.selectOption('custom');
  await page.getByRole('alert').filter({ hasText: 'Укажите обе корректные даты периода' }).waitFor();
  assert.equal(await page.locator('.match-card').count(), 0, 'an incomplete range does not fall back to unfiltered records');
  let periodResponse = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === '/api/matches' && url.searchParams.get('from') === '2026-01-01' && url.searchParams.get('to') === '2027-01-01';
  });
  await page.locator('#archive-period-from').fill('2026-01-01');
  await page.locator('#archive-period-to').fill('2027-01-01');
  await periodResponse;
  await page.waitForFunction(() => document.querySelectorAll('.match-card').length === 1);
  assert.equal(await page.locator('.match-card').count(), 1, 'the Worker applies the validated custom date range before pagination');
  const periodStorage = await page.evaluate(() => ({ hash: location.hash, values: Object.entries(localStorage) }));
  assert.equal(periodStorage.hash, '#matches', 'the selected filter is not written to the URL');
  assert.equal(periodStorage.values.some(([key, value]) => key.includes('period') || value.includes('2026-01-01')), false, 'the date filter is not persisted in browser storage');
  while (await page.getByRole('button', { name: 'Следующая страница' }).count()) {
    const nextRangePage = page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname === '/api/matches' && url.searchParams.has('cursor') && url.searchParams.get('from') === '2026-01-01' && url.searchParams.get('to') === '2027-01-01';
    });
    await page.getByRole('button', { name: 'Следующая страница' }).click();
    await nextRangePage;
  }
  assert.equal(await page.locator('.match-card').count(), 5, `filtered cursor pages keep the full in-range result without duplicates; texts=${JSON.stringify(await page.locator('.match-card').allInnerTexts())} requests=${JSON.stringify(trace.filter(line => line.includes('from=2026-01-01')))}`);
  const periodRows = await page.locator('.match-card').allInnerTexts();
  assert.equal(new Set(periodRows).size, 5, 'range pagination returns distinct cards');
  assert.ok(trace.some(line => { const url = new URL(line.slice(4), demo.url); return url.pathname === '/api/matches' && url.searchParams.has('cursor') && url.searchParams.get('from') === '2026-01-01' && url.searchParams.get('to') === '2027-01-01'; }), 'the next-page request preserves cursor and the selected date range');
  await periodSelect.selectOption('all');
  await mapSearch.fill('');
  filteredResponse = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === '/api/matches' && !url.searchParams.has('map') && url.searchParams.get('outcome') === 'unknown';
  });
  await outcomeSelect.selectOption('unknown');
  await filteredResponse;
  filteredResponse = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === '/api/matches' && url.searchParams.get('map') === 'synthetic map c' && url.searchParams.get('outcome') === 'unknown';
  });
  await mapSearch.fill('Synthetic Map C');
  await filteredResponse;
  assert.equal(await page.locator('.match-card').count(), 1, 'an explicitly unknown result is searchable as unknown once its row is loaded');
  filteredResponse = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === '/api/matches' && !url.searchParams.has('map') && url.searchParams.get('outcome') === 'unknown';
  });
  await mapSearch.fill('');
  await filteredResponse;
  filteredResponse = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === '/api/matches' && !url.searchParams.has('map') && !url.searchParams.has('outcome') && !url.searchParams.has('from');
  });
  await outcomeSelect.selectOption('all');
  await filteredResponse;
  await page.getByRole('button', { name: 'Следующая страница' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.match-card').length === 6, { timeout: 5000 });
  await periodSelect.selectOption('custom');
  periodResponse = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === '/api/matches' && url.searchParams.get('from') === '2026-01-01' && url.searchParams.get('to') === '2027-01-01';
  });
  await page.locator('#archive-period-from').fill('2026-01-01');
  await page.locator('#archive-period-to').fill('2027-01-01');
  await periodResponse;
  assert.equal(await page.locator('.match-card').count(), 1, 'a full 2026 custom range is applied by the server before pagination');
  while (await page.getByRole('button', { name: 'Следующая страница' }).count()) {
    const nextRangePage = page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname === '/api/matches' && url.searchParams.has('cursor') && url.searchParams.get('from') === '2026-01-01' && url.searchParams.get('to') === '2027-01-01';
    });
    await page.getByRole('button', { name: 'Следующая страница' }).click();
    await nextRangePage;
  }
  assert.equal(await page.locator('.match-card').count(), 5, 'only confirmed date intervals contained in the range are returned across cursor pages');
  filteredResponse = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === '/api/matches' && url.searchParams.get('map') === 'synthetic map b' && url.searchParams.get('outcome') === 'loss' && url.searchParams.get('from') === '2026-01-01' && url.searchParams.get('to') === '2027-01-01';
  });
  await mapSearch.fill('Synthetic Map B');
  await outcomeSelect.selectOption('loss');
  await filteredResponse;
  assert.equal(await page.locator('.match-card').count(), 1, 'date, map, and outcome filters are combined before pagination');
  filteredResponse = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === '/api/matches' && !url.searchParams.has('map') && url.searchParams.get('outcome') === 'draw' && url.searchParams.get('from') === '2026-01-01' && url.searchParams.get('to') === '2027-01-01';
  });
  await mapSearch.fill('');
  await outcomeSelect.selectOption('draw');
  await filteredResponse;
  await page.waitForFunction(() => document.querySelectorAll('.match-card').length === 1);
  assert.equal(await page.locator('.match-card').count(), 1, 'the confirmed month-precision match remains inside the selected year on the first server-filtered page');
  assert.ok(trace.filter(line => line.startsWith('GET /api/matches?')).some(line => { const url = new URL(line.slice(4), demo.url); return url.searchParams.get('from') === '2026-01-01' && url.searchParams.get('to') === '2027-01-01' && url.searchParams.get('outcome') === 'draw'; }), 'date range and outcome are combined in the Worker query');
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
  await page.unroute('**/api/matches?*');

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
  // Server-side map/outcome filtering is exercised above through the real UI and Worker;
  // the former bounded-search cases assumed filters were local to loaded pages.
  // Keep the date-period semantics explicit: it still applies only to loaded pages.
  assert.ok(trace.some(line => line.startsWith('GET /api/matches?') && new URL(line.slice(4), demo.url).searchParams.has('map')),
    'map filter was sent through the existing archive list endpoint');
  assert.ok(trace.some(line => line.startsWith('GET /api/matches?') && new URL(line.slice(4), demo.url).searchParams.has('outcome')),
    'outcome filter was sent through the existing archive list endpoint');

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
  console.log(JSON.stringify({ browser: 'Chromium', synthetic: true, localizedLabels: ['ru', 'uk', 'en'], homePreservesServerOrder: true, pageTransitions, cursorPagesVerified: baselinePages, smallFinalPage: 6, keyboardLink: true, freshListBeforeDetail: true, archiveCardOpened: true, backToHome: true, cardRefInUrlHistoryOrStorage: false, loadedPageMapAndOutcomeFilters: true, unknownSeparatedFromLoss: true, filteredPagination: true, periodUsesKyivHalfOpenRange: true, periodRemainsLocalToUi: false, serverDateRangeBeforePagination: true, dateRangeCombinedWithMapAndOutcome: true, coarseDatesRequireFullContainment: true, unknownDateExplicitlyCounted: true, detailAndProfileFromFilteredResult: true, filtersSurviveSectionNavigation: true, missingTargetFallsBackToArchive: true, incompatibleProjectionFallsBackToArchive: true, revokedAccessClearsProtectedContent: true, wrappedPreviousMonthAndYear: { previousMonth, previousYear }, wrappedHashBackReloadAndRevocation: true, homeFeedStates: ['ready', 'empty', 'restricted', 'service_unavailable', '429 Retry-After', 'temporary 503 Retry-After'], localizedHomeStateChecks: ['ru', 'uk', 'en'], hiddenTabReads: false, lateSuccessAfter403Ignored: true, trace }));
} finally {
  await browser.close();
  await demo.close();
}
