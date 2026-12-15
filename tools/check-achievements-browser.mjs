import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { startConnectedMatchesDemo } from './demo-connected-matches.mjs';

const demo = await startConnectedMatchesDemo({ port: 0 });
let browser;
try {
  browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  let failFirstSummaryRead = true;
  const summaryRequests = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/matches/summary') summaryRequests.push(new URL(request.url()).search);
  });
  await page.route('**/api/matches/summary?period=all', async route => {
    if (failFirstSummaryRead) {
      failFirstSummaryRead = false;
      await route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"temporary"}' });
    } else await route.continue();
  });

  await page.goto(new URL('/#achievements', demo.url).href, { waitUntil: 'domcontentloaded' });
  const records = page.getByRole('region', { name: 'Достижения и рекорды · доступные данные' });
  await records.getByText('Не удалось подтвердить доступную сводку.').waitFor();
  await page.unroute('**/api/matches/summary?period=all');
  await records.getByRole('button', { name: 'Повторить' }).click();

  const maximum = page.getByRole('region', { name: 'Максимум подтверждённых K за матч' });
  const cell = (label, value) => maximum.locator('dt.info-cell__label')
    .filter({ hasText: new RegExp(`^${label}$`) })
    .locator('xpath=..')
    .locator('.info-cell__value')
    .filter({ hasText: new RegExp(`^${value}$`) });
  await cell('Максимум подтверждённых K за матч', '10').waitFor();
  await cell('Рекордсмены', 'CurrentNickA').waitFor();
  await records.getByText(/Охват доступной истории неизвестен/).waitFor();
  assert.ok(summaryRequests.length >= 2, 'the existing summary read supports an error and a successful retry');
  assert.ok(summaryRequests.every(query => query === '?period=all'));

  demo.fixture.setGrant({ active: false, revision: 'access-r2' });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await records.getByText('Сводка недоступна для текущего доступа.').waitFor();
  assert.equal(await maximum.count(), 0, 'revoked access clears the protected record projection');
  assert.equal(await records.getByText('CurrentNickA', { exact: true }).count(), 0);

  console.log(JSON.stringify({
    result: 'PASS', browser: 'Chromium', route: '/#achievements', readModel: 'GET /api/matches/summary?period=all',
    checks: [
      'existing API transient failure renders an error and retry control',
      'retry reads the existing authorized canonical summary model',
      'confirmed maximum K and current holder are shown without claiming complete history coverage',
      'access revocation removes the protected record values and renders restricted state',
    ],
    confirmedRecord: { maximumKills: 10, holder: 'CurrentNickA', coverage: 'unknown' },
    summaryReadCount: summaryRequests.length,
    stateAfterRevocation: 'restricted',
  }, null, 2));
} finally {
  await browser?.close();
  await demo.close();
}
