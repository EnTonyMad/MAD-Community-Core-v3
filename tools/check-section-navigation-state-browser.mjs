import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { startConnectedMatchesDemo } from './demo-connected-matches.mjs';

const demo = await startConnectedMatchesDemo({ port: 0 });
const browser = await chromium.launch({
  headless: true,
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
});
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(8000);
  const detailReads = [];
  page.on('request', request => {
    const pathname = new URL(request.url()).pathname;
    if (pathname !== '/api/matches/summary' && /^\/api\/matches\/[^/]+$/.test(pathname)) detailReads.push(pathname);
  });
  await page.goto(`${demo.url}/#matches`);
  await page.locator('.details-button').first().click();
  await page.getByRole('columnheader', { name: 'Игрок' }).waitFor();
  assert.equal(detailReads.length, 1, 'initial expansion reads the protected detail over HTTP');

  await page.locator('.section-tabs a[href="#analytics"]').click();
  await page.locator('#analytics-period').selectOption('current-year');
  await page.getByLabel('Период архива').selectOption('current-month');
  await page.locator('.main-nav a[href="#home"]').click();
  await page.locator('main#home').waitFor();
  assert.equal(await page.getByLabel('Период архива').inputValue(), 'current-month');

  await page.goBack();
  await page.locator('main#analytics').waitFor();
  assert.equal(await page.locator('#analytics-period').inputValue(), 'current-month', 'archive summary and comparison share one analytics period');
  assert.equal(await page.getByLabel('Период архива').inputValue(), 'current-month');
  await page.goBack();
  await page.locator('main#matches').waitFor();
  await page.getByRole('columnheader', { name: 'Игрок' }).waitFor();
  assert.equal(await page.getByRole('columnheader', { name: 'Игрок' }).count(), 1);
  assert.equal(detailReads.length, 2, 'returning to the match reacquires details through a fresh authorized HTTP read');
  assert.equal(detailReads[0], detailReads[1]);
  await page.goForward();
  await page.locator('main#analytics').waitFor();
  assert.equal(await page.locator('#analytics-period').inputValue(), 'current-month', 'Back/Forward restores the same shared period');
  assert.equal(await page.getByLabel('Период архива').inputValue(), 'current-month');
  const persisted = await page.evaluate(() => ({
    localStorage: Object.entries(localStorage),
    sessionStorageKeys: Object.keys(sessionStorage).length,
    hash: location.hash,
    historyState: JSON.stringify(history.state ?? null),
  }));
  assert.deepEqual(persisted.localStorage.map(([key]) => key), ['mad.archive.period']);
  assert.ok(['all', 'current-month', 'current-year'].includes(persisted.localStorage[0][1]), 'only the allowlisted non-protected archive period may persist');
  assert.equal(persisted.sessionStorageKeys, 0);
  assert.equal(persisted.hash, '#analytics?period=current-month', 'Back/Forward retains the safe analytics period in the hash');
  assert.equal(persisted.historyState.includes(detailReads[0].split('/').at(-1)), false);

  demo.fixture.setGrant({ active: false, revision: 'access-r2' });
  await page.locator('.section-tabs a[href="#matches"]').click();
  await page.locator('main#matches').getByText('Список недоступен', { exact: true }).waitFor();
  assert.equal(await page.locator('.match-card, .lineup, [role="columnheader"]').count(), 0, 'revoked match access clears list and opened details after revalidation');
  await page.goBack();
  await page.locator('main#analytics').getByText('Сводка недоступна для текущего доступа.').waitFor();
  assert.equal(await page.locator('.archive-summary__grid .info-cell').count(), 0, 'revoked summary access clears previously confirmed archive values');
  console.log(JSON.stringify({
    browser: 'Chromium', viewport: '1440x900', hashBackForward: true,
    selectedAnalyticsPeriod: 'current-month', selectedArchivePeriod: 'current-month', expandedMatchRestored: true,
    protectedDetailsReacquiredAfterReturn: true, protectedValuesPersisted: false,
    revokedListAndSummaryCleared: true,
  }));
} finally {
  await browser.close();
  await demo.close();
}
