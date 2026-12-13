import assert from 'node:assert/strict';
import { startConnectedMatchesDemo } from './demo-connected-matches.mjs';

// Run after `npm run build:web` with PLAYWRIGHT_MODULE and CHROMIUM_PATH set when
// Playwright/Chromium are supplied by an isolated local test runner.
const playwrightModule = process.env.PLAYWRIGHT_MODULE ?? 'playwright';
const { chromium } = await import(playwrightModule);
const demo = await startConnectedMatchesDemo({ port: 0 });
const browser = await chromium.launch({
  headless: true,
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
});

const assertClearedAndRecoverable = async (page, message) => {
  await page.getByRole('status').filter({ hasText: message }).waitFor();
  assert.equal(await page.locator('.match-card').count(), 0, 'protected list rows must be cleared');
  assert.equal(await page.locator('[aria-labelledby="match-member-profile"]').count(), 0, 'protected profile must be cleared');
  assert.equal(await page.locator('[data-profile-trigger]').count(), 0, 'protected card contents must be cleared');
  const rendered = await page.locator('body').innerText();
  assert.doesNotMatch(rendered, /Synthetic Map A|CurrentNickA/, 'previously verified protected values must not remain visible');
  assert.equal(await page.getByRole('button', { name: 'Следующая страница' }).count(), 0, 'failed cursor must not silently fall back or remain usable');
  const refresh = page.getByRole('button', { name: 'Обновить список' });
  await refresh.waitFor();
  await refresh.click();
  await page.locator('.match-card').first().waitFor();
  assert.equal(await page.locator('.match-card').count(), 2, 'explicit refresh should recover the first page');
  assert.match(await page.locator('.match-card').first().innerText(), /Synthetic Map A/);
};

const openList = async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(new URL('/#matches', demo.url).href, { waitUntil: 'networkidle' });
  await page.locator('.match-card').first().waitFor();
  assert.equal(await page.locator('.match-card').count(), 2);
  return page;
};

try {
  const page = await openList();
  await page.getByRole('button', { name: 'Открыть сведения' }).first().click();
  await page.locator('[data-profile-trigger]').first().waitFor();
  await page.locator('[data-profile-trigger]').first().click();
  await page.getByRole('heading', { name: 'CurrentNickA' }).waitFor();
  await page.getByRole('button', { name: 'Следующая страница' }).waitFor();
  await page.route('**/api/matches?*', async route => {
    if (new URL(route.request().url()).searchParams.has('cursor')) {
      await route.fulfill({ status: 409, contentType: 'application/json', body: '{"error":"stale_cursor"}' });
    } else await route.continue();
  });
  await page.getByRole('button', { name: 'Следующая страница' }).click();
  await assertClearedAndRecoverable(page, 'Страница списка устарела');
  await page.close();
  console.log('PASS stale cursor: rows, card, profile cleared; explicit refresh recovered list');

  const racePage = await openList();
  let releaseProfile;
  let markProfileStarted;
  const profileStarted = new Promise(resolve => { markProfileStarted = resolve; });
  const profileGate = new Promise(resolve => { releaseProfile = resolve; });
  await racePage.route('**/api/matches/profiles/**', async route => {
    const upstream = await route.fetch();
    markProfileStarted();
    await profileGate;
    try { await route.fulfill({ response: upstream }); } catch { /* expected if the client aborted on list failure */ }
  });
  await racePage.route('**/api/matches?*', async route => {
    if (!new URL(route.request().url()).searchParams.has('cursor')) return route.continue();
    await route.fulfill({ status: 400, contentType: 'application/json', body: '{"error":"invalid_cursor"}' });
  });
  await racePage.getByRole('button', { name: 'Открыть сведения' }).first().click();
  await racePage.locator('[data-profile-trigger]').first().waitFor();
  await racePage.locator('[data-profile-trigger]').first().click();
  await profileStarted;
  await racePage.getByRole('button', { name: 'Следующая страница' }).click();
  await assertClearedAndRecoverable(racePage, 'Страница списка устарела');
  releaseProfile();
  await racePage.waitForTimeout(250);
  assert.equal(await racePage.locator('.match-card').count(), 2, 'successful explicit retry remains the only visible list');
  assert.equal(await racePage.locator('[aria-labelledby="match-member-profile"]').count(), 0, 'late profile response must not restore old profile');
  await racePage.close();
  console.log('PASS invalid cursor and race: pending profile discarded; stale response cannot restore fields');

  const malformedPage = await openList();
  await malformedPage.route('**/api/matches?*', async route => {
    if (new URL(route.request().url()).searchParams.has('cursor')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{invalid json' });
    } else await route.continue();
  });
  await malformedPage.getByRole('button', { name: 'Следующая страница' }).click();
  await assertClearedAndRecoverable(malformedPage, 'Не удалось подтвердить список');
  await malformedPage.close();
  console.log('PASS malformed response: rows cleared; localized message and explicit refresh recover list');

  const networkPage = await openList();
  await networkPage.route('**/api/matches?*', async route => {
    if (new URL(route.request().url()).searchParams.has('cursor')) await route.abort('failed');
    else await route.continue();
  });
  await networkPage.getByRole('button', { name: 'Следующая страница' }).click();
  await assertClearedAndRecoverable(networkPage, 'Не удалось подтвердить список');
  await networkPage.close();
  console.log('PASS network failure: protected rows cleared; localized message and retry recover list');
} finally {
  await browser.close();
  await demo.close();
}
