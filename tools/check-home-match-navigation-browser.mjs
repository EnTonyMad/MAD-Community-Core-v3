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

  // Revocation between the home summary and archive transition clears protected state.
  await page.locator('.nav-button[href="#home"]').click();
  await page.locator('.home-match-link').first().waitFor();
  demo.fixture.setGrant({ active: false, revision: 'access-revoked' });
  await page.locator('.home-match-link').first().click();
  await page.locator('main#matches').waitFor();
  await page.getByRole('heading', { name: 'Список недоступен' }).waitFor();
  assert.equal(await page.locator('.match-card').count(), 0, 'revoked access clears list and detail content');
  assert.equal(await page.locator('.lineup').count(), 0, 'revoked access shows no protected detail');
  console.log(JSON.stringify({ browser: 'Chromium', synthetic: true, localizedLabels: ['ru', 'uk', 'en'], homePreservesServerOrder: true, pageTransitions, cursorPagesVerified: baselinePages, smallFinalPage: 6, keyboardLink: true, freshListBeforeDetail: true, archiveCardOpened: true, backToHome: true, cardRefInUrlHistoryOrStorage: false, loadedPageMapAndOutcomeFilters: true, unknownSeparatedFromLoss: true, filteredPagination: true, periodUsesKyivHalfOpenRange: true, periodRemainsLocalToUi: true, noArchiveDateQueryParameterAdded: true, coarseDatesRequireFullContainment: true, unknownDateExplicitlyCounted: true, detailAndProfileFromFilteredResult: true, filtersSurviveSectionNavigation: true, missingTargetFallsBackToArchive: true, incompatibleProjectionFallsBackToArchive: true, revokedAccessClearsProtectedContent: true, trace }));
} finally {
  await browser.close();
  await demo.close();
}
