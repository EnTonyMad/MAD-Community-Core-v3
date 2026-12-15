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
  await page.goto(`${demo.url}/#matches`);
  await page.locator('.details-button').first().click();
  await page.getByRole('columnheader', { name: 'Игрок' }).waitFor();

  await page.locator('.section-tabs a[href="#analytics"]').click();
  await page.locator('#analytics-period').selectOption('current-year');
  await page.getByLabel('Период архива').selectOption('current-month');
  await page.locator('.main-nav a[href="#home"]').click();
  await page.locator('main#home').waitFor();
  assert.equal(await page.getByLabel('Период архива').inputValue(), 'current-month');

  await page.goBack();
  await page.locator('main#analytics').waitFor();
  assert.equal(await page.locator('#analytics-period').inputValue(), 'current-year');
  assert.equal(await page.getByLabel('Период архива').inputValue(), 'current-month');
  await page.goBack();
  await page.locator('main#matches').waitFor();
  await page.getByRole('columnheader', { name: 'Игрок' }).waitFor();
  assert.equal(await page.getByRole('columnheader', { name: 'Игрок' }).count(), 1);
  await page.goForward();
  await page.locator('main#analytics').waitFor();
  assert.equal(await page.locator('#analytics-period').inputValue(), 'current-year');
  assert.equal(await page.evaluate(() => Object.keys(localStorage).length), 0);
  console.log(JSON.stringify({
    browser: 'Chromium', viewport: '1440x900', hashBackForward: true,
    selectedAnalyticsPeriod: 'current-year', selectedArchivePeriod: 'current-month', expandedMatchRestored: true,
    protectedDetailsReacquiredAfterReturn: true, localStorageKeys: 0,
  }));
} finally {
  await browser.close();
  await demo.close();
}
