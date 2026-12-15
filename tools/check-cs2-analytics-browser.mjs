import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { startConnectedMatchesDemo } from './demo-connected-matches.mjs';

const demo = await startConnectedMatchesDemo({ port: 0 });
try {
  const browser = await chromium.launch({
    headless: true,
    ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
  });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    let profileReads = 0;
    let summaryFailureStatus = null;
    page.on('request', request => {
      if (new URL(request.url()).pathname.startsWith('/api/roster/profiles/')) profileReads++;
    });
    await page.route('**/api/matches/summary?*', route => summaryFailureStatus
      ? route.fulfill({ status: summaryFailureStatus, body: '' })
      : route.continue());
    const setVisibility = state => page.evaluate(nextState => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => nextState });
      document.dispatchEvent(new Event('visibilitychange'));
      if (nextState === 'visible') window.dispatchEvent(new Event('focus'));
    }, state);
    await page.goto(new URL('/cs2-analytics.html', demo.url).href);
    const archive = page.getByRole('region', { name: 'MAD Wrapped · сводка доступного архива' });
  const archiveMetrics = archive.locator('.archive-summary__grid');
  const results = page.getByRole('region', { name: 'Статистика игрока' });
  const cell = (panel, label, value) => panel.locator('dt.info-cell__label')
      .filter({ hasText: new RegExp(`^${label}$`) })
      .locator('xpath=..')
      .locator('.info-cell__value')
      .filter({ hasText: new RegExp(`^${String(value)}$`) });
    await cell(archiveMetrics, 'Пригодные MAD-матчи', 5).waitFor();
    await cell(archiveMetrics, 'Неизвестный исход', 1).waitFor();
    const chemistry = archive.getByRole('region', { name: 'MAD Chemistry' });
    const participant = chemistry.getByLabel('Участник пары');
    const pair = chemistry.locator('details').filter({ has: page.locator('summary').filter({ hasText: /^CurrentNickA · CurrentNickB$/ }) });
    assert.equal(await chemistry.locator('details').count(), 10);
    assert.deepEqual(await participant.locator('option').allTextContents(), [
      'Все доступные пары', 'CurrentNickA', 'CurrentNickB', 'MAD-3', 'MAD-4', 'MAD-5',
    ]);
    await participant.selectOption('CurrentNickA');
    assert.equal(await chemistry.locator('details').count(), 4);
    await pair.locator('summary').click();
    await cell(pair, 'Совместные матчи', 5).waitFor();
    await cell(pair, 'Победы', 2).waitFor();
    await cell(pair, 'Ничьи', 1).waitFor();
    await cell(pair, 'Поражения', 1).waitFor();
    await cell(pair, 'Неизвестный исход', 1).waitFor();
    await cell(pair, 'WIN%', '50%').waitFor();
    await page.getByRole('button', { name: 'UK', exact: true }).click();
    assert.equal(await page.getByLabel('Учасник пари').inputValue(), 'CurrentNickA');
    await page.getByRole('button', { name: 'EN', exact: true }).click();
    assert.equal(await page.getByLabel('Pair participant').inputValue(), 'CurrentNickA');
    await page.getByRole('button', { name: 'RU', exact: true }).click();
    const confirmedSummaryCells = await archiveMetrics.locator('.info-cell').count();
    summaryFailureStatus = 503;
    const summaryFailure = page.waitForResponse(response => new URL(response.url()).pathname === '/api/matches/summary' && response.status() === 503);
    await setVisibility('hidden');
    await setVisibility('visible');
    await summaryFailure;
    assert.equal(await archiveMetrics.locator('.info-cell').count(), confirmedSummaryCells, 'transient 503 retains the last confirmed archive summary for the same period');
    summaryFailureStatus = null;
    await archive.getByLabel('Период архива').selectOption('custom');
    await archive.getByLabel('С даты (включительно)').fill('2026-12-01');
    await archive.getByLabel('По дату (не включая)').fill('2026-12-03');
    await cell(archiveMetrics, 'Пригодные MAD-матчи', 3).waitFor();
    await chemistry.getByText('Недостаточно доступных данных о совместных матчах за этот период.').waitFor();
    assert.equal(await participant.count(), 0);
    assert.equal(await chemistry.locator('details').count(), 0);
    await archive.getByLabel('Период архива').selectOption('all');
    await participant.waitFor();
    assert.equal(await participant.inputValue(), '', 'period changes clear the previous Chemistry selection');
    await participant.selectOption('CurrentNickB');
    await pair.locator('summary').click();
    await cell(pair, 'WIN%', '50%').waitFor();

    await page.getByLabel('Игрок A', { exact: true }).selectOption({ label: 'CurrentNickA' });
    await page.getByRole('button', { name: 'Показать статистику' }).click();
    await page.getByRole('heading', { name: 'Статистика игрока' }).waitFor();
    await cell(results, 'Убийства', 40).waitFor();
    await cell(results, 'Матчи', 4).waitFor();

    assert.equal(demo.fixture.acceptSyntheticCorrection({
      matchId: 'canonical-match-private-a', expectedRevision: 'match-r1', revision: 'match-correction-r2',
      personId: 'person-private-a', statistics: { kills: 12, deaths: 4, assists: 4 },
    }), true);
    await cell(results, 'Убийства', 42).waitFor();
    assert.equal(demo.fixture.redeliverSyntheticCanonicalRevision({
      matchId: 'canonical-match-private-a', expectedRevision: 'match-correction-r2', revision: 'match-correction-replay-r3',
    }), true);
    await page.getByLabel('Игрок B', { exact: true }).selectOption({ label: 'CurrentNickB' });
    await page.getByRole('button', { name: 'Сравнить', exact: true }).click();
    const comparison = page.getByRole('region', { name: 'Сравнение игроков' });
    await cell(comparison, 'Убийства · CurrentNickA', 42).waitFor();
    await cell(comparison, 'Матчи · CurrentNickA', 4).waitFor();

    const selectedA = await page.locator('#analytics-player-a').inputValue();
    const selectedB = await page.locator('#analytics-player-b').inputValue();
    const readsBeforeResume = profileReads;
    const resumedProfileRead = page.waitForResponse(response => new URL(response.url()).pathname.startsWith('/api/roster/profiles/'));
    await setVisibility('hidden');
    await setVisibility('visible');
    await resumedProfileRead;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await cell(comparison, 'Убийства · CurrentNickA', 42).waitFor();
    assert.equal(await page.locator('#analytics-player-a').inputValue(), selectedA);
    assert.equal(await page.locator('#analytics-player-b').inputValue(), selectedB);
    await page.waitForTimeout(50);
    assert.equal(profileReads, readsBeforeResume + 2, 'resume revalidates each selected profile once despite a paired focus event');

    demo.fixture.setGrant({ active: false, revision: 'access-r2' });
    await page.getByText('Ростер недоступен.', { exact: true }).waitFor();
    await archive.getByText('Сводка недоступна для текущего доступа.').waitFor();
    assert.equal(await results.count(), 0);
    assert.equal(await chemistry.count(), 0, 'denial removes the filter and every pair row');
    assert.equal(await page.locator('option').filter({ hasText: 'CurrentNick' }).count(), 0);
    console.log('CS2 analytics: archive period, individual stats, correction, replay, comparison, Chemistry filtering and revocation passed in Chromium');
  } finally {
    await browser.close();
  }
} finally {
  await demo.close();
}
