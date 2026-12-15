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
  await homeListResponse;
  const firstLink = page.locator('.home-match-link').first();
  await firstLink.waitFor();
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
  assert.ok(trace.findIndex(line => line === 'GET /api/matches?limit=2') < trace.findIndex(line => line === `GET /api/matches/${target}`), `fresh list is fetched before the protected detail: ${JSON.stringify(trace)}`);
  await page.goBack();
  await page.locator('main#home').waitFor();

  // If a now-authorized fresh list no longer contains the selected match, the app shows the ordinary archive only.
  await page.route('**/api/matches?limit=2', async route => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({ response, body: JSON.stringify({ ...body, items: body.items.filter(item => item.cardRef !== target), nextCursor: null }) });
  });
  await page.locator('.home-match-link').first().click();
  await page.locator('main#matches').waitFor();
  await page.locator('.match-card').first().waitFor();
  await page.waitForTimeout(100);
  assert.equal(await page.locator('.match-card.expanded').count(), 0, 'missing target falls back to the ordinary archive');
  await page.unroute('**/api/matches?limit=2');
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
  console.log(JSON.stringify({ browser: 'Chromium', synthetic: true, localizedLabels: ['ru', 'uk', 'en'], keyboardLink: true, freshListBeforeDetail: true, archiveCardOpened: true, backToHome: true, cardRefInUrlHistoryOrStorage: false, missingTargetFallsBackToArchive: true, incompatibleProjectionFallsBackToArchive: true, revokedAccessClearsProtectedContent: true, trace }));
} finally {
  await browser.close();
  await demo.close();
}
