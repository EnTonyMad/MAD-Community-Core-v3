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

async function waitForArchive(page, filenamePrefix) {
  await page.goto(new URL('/#matches', demo.url).href, { waitUntil: 'networkidle' });
  await page.locator('.match-card').first().waitFor();
  await capture(page, `${filenamePrefix}-01-archive-list.png`);
  await page.getByRole('button', { name: /Открыть сведения|Open information/ }).first().click();
  await page.locator('.lineup').waitFor();
  await capture(page, `${filenamePrefix}-02-match-card.png`);
}

async function visitRoster(page, mobile) {
  if (mobile) {
    await page.locator('.mobile-nav-toggle').click();
    await page.locator('.topbar.mobile-nav-open').waitFor();
  }
  await page.getByRole('link', { name: 'Ростер' }).click();
  await page.locator('.roster-connected .match-card').first().waitFor();
  assert.deepEqual(await page.locator('.roster-connected .match-title').allTextContents(),
    ['CurrentNickA', 'CurrentNickB', 'NoMatchMember'], 'both archive members and the active no-match member appear');
  assert.doesNotMatch(await page.locator('.roster-connected').innerText(), /FormerMember/);
  await capture(page, `${mobile ? 'mobile' : 'desktop'}-03-roster.png`);
}

async function visitProfiles(page, mobile) {
  await page.locator('[data-roster-profile-trigger="0"]').click();
  await page.locator('#roster-profile-heading').filter({ hasText: 'CurrentNickA' }).waitFor();
  await page.locator('.profile-stats-grid').waitFor();
  await page.getByLabel('Период статистики').selectOption('current-month');
  await page.locator('.profile-wrapped').waitFor();
  await page.getByRole('heading', { name: 'Личный MAD Wrapped' }).waitFor();
  assert.ok(await page.locator('.profile-wrapped').getByText('Данные из разрешённого профиля; охват доступной истории неизвестен.').count() === 1,
    'profile Wrapped uses the authorized profile projection and discloses unknown history coverage');
  await capture(page, `${mobile ? 'mobile' : 'desktop'}-04-profile-with-match.png`);
  await page.getByRole('button', { name: 'Вернуться к ростеру' }).click();
  await page.locator('[data-roster-profile-trigger="0"]').waitFor();
  await page.waitForFunction(() => document.activeElement?.getAttribute('data-roster-profile-trigger') === '0');
  await page.locator('.match-card').filter({ hasText: 'NoMatchMember' }).getByRole('button').click();
  await page.locator('#roster-profile-heading').filter({ hasText: 'NoMatchMember' }).waitFor();
  await page.locator('.roster-member-profile .profile-statistics').waitFor();
  assert.equal(await page.locator('.profile-stats-grid').count(), 0, 'no-match member metrics remain unknown/absent, never fabricated as zero');
  assert.equal(await page.locator('.roster-member-profile .profile-statistics').count(), 1);
  await capture(page, `${mobile ? 'mobile' : 'desktop'}-05-profile-without-matches.png`);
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
    await visitRoster(page, mobile);
    await visitProfiles(page, mobile);
    await page.close();
  }
  const localePage = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const directRosterMatchReads = [];
  localePage.on('response', response => { if (new URL(response.url()).pathname.startsWith('/api/matches')) directRosterMatchReads.push(response.url()); });
  await localePage.goto(`${demo.url}#roster`, { waitUntil: 'networkidle' });
  await localePage.locator('.roster-connected .match-card').first().waitFor();
  assert.deepEqual(directRosterMatchReads, [], 'direct roster entry must not fetch the match archive');
  await localePage.getByRole('button', { name: 'UK' }).click();
  await localePage.getByRole('heading', { name: 'Активні учасники' }).waitFor();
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
  await localePage.getByText('Roster unavailable', { exact: true }).waitFor();
  assert.equal(await localePage.locator('.profile-wrapped').count(), 0, 'revoking profile access removes personal Wrapped and protected values');
  await localePage.close();
  assert.deepEqual(failures, [], `browser errors: ${failures.join('; ')}`);
  assert.ok(traces.length > 0 && traces.every(trace => trace.cache?.includes('no-store')), 'all browser API responses must be no-store');
  console.log(JSON.stringify({ url: demo.url, output, frames: 10, traces, failures }, null, 2));
} finally {
  await browser.close();
  await demo.close();
}
