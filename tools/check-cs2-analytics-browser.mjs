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
    let delayed503Period = null;
    let chemistryOverride = null;
    page.on('request', request => {
      if (new URL(request.url()).pathname.startsWith('/api/roster/profiles/')) profileReads++;
    });
    await page.addInitScript(() => {
      const originalFetch = window.fetch.bind(window);
      window.fetch = async (...args) => {
        const response = await originalFetch(...args);
        const url = new URL(typeof args[0] === 'string' ? args[0] : args[0].url, location.href);
        if (url.pathname !== '/api/matches/summary' || response.status !== 503 || !window.__delayExactSummary503) return response;
        await response.arrayBuffer();
        window.__delayExactSummary503 = false;
        return new Response(new ReadableStream({ start(controller) {
          window.__delayedSummary503Started?.();
          window.__releaseDelayedSummary503 = () => { controller.enqueue(new TextEncoder().encode('{"error":"service_unavailable"}')); controller.close(); };
        } }), { status: 503, headers: { 'content-type': 'application/json' } });
      };
    });
    await page.route('**/api/matches/summary?*', async route => {
      const url = new URL(route.request().url());
      if (delayed503Period && url.searchParams.get('period') === delayed503Period) {
        delayed503Period = null;
        return route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"service_unavailable"}' });
      }
      if (chemistryOverride) {
        const response = await route.fetch();
        const body = await response.json();
        if (chemistryOverride === 'absent') delete body.chemistry;
        else body.chemistry = [];
        return route.fulfill({ response, json: body });
      }
      return summaryFailureStatus
        ? route.fulfill({ status: summaryFailureStatus, body: '' })
        : route.continue();
    });
    const setVisibility = state => page.evaluate(nextState => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => nextState });
      document.dispatchEvent(new Event('visibilitychange'));
      if (nextState === 'visible') window.dispatchEvent(new Event('focus'));
    }, state);
    await page.goto(new URL('/cs2-analytics.html', demo.url).href);
    const archive = page.locator('.archive-summary');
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
    const chemistryCopy = {
      RU: { absent: 'Сервер не вернул данные MAD Chemistry для выбранного периода; причина по этому ответу неизвестна.', empty: 'В доступных данных за выбранный период нет пары, достигшей порога в 5 совместных матчей.' },
      UK: { absent: 'Сервер не повернув дані MAD Chemistry для вибраного періоду; з цієї відповіді причина невідома.', empty: 'У доступних даних за вибраний період немає пари, що досягла порога у 5 спільних матчів.' },
      EN: { absent: 'The server did not return MAD Chemistry data for this period; this response does not establish why.', empty: 'No pair in the available data for this period met the threshold of 5 shared matches.' },
    };
    for (const [locale, labels] of Object.entries(chemistryCopy)) {
      await page.getByRole('button', { name: locale, exact: true }).click();
      for (const [mode, label] of Object.entries(labels)) {
        chemistryOverride = mode;
        const response = page.waitForResponse(value => new URL(value.url()).pathname === '/api/matches/summary' && value.status() === 200);
        await archive.getByRole('button').first().click();
        await response;
        await chemistry.getByText(label, { exact: true }).waitFor();
        const dimensions = await page.evaluate(() => ({ width: innerWidth, scrollWidth: document.documentElement.scrollWidth }));
        assert.ok(dimensions.scrollWidth <= dimensions.width, `localized Chemistry text overflows: ${JSON.stringify(dimensions)}`);
      }
    }
    chemistryOverride = null;
    await page.getByRole('button', { name: 'RU', exact: true }).click();

    const confirmedSummaryCells = await archiveMetrics.locator('.info-cell').count();
    summaryFailureStatus = 503;
    const summaryFailure = page.waitForResponse(response => new URL(response.url()).pathname === '/api/matches/summary' && response.status() === 503);
    await setVisibility('hidden');
    await setVisibility('visible');
    await summaryFailure;
    assert.equal(await archiveMetrics.locator('.info-cell').count(), confirmedSummaryCells, 'transient 503 retains the last confirmed archive summary for the same period');
    summaryFailureStatus = null;
    const delayedBodyStarted = page.evaluate(() => new Promise(resolve => { window.__delayedSummary503Started = resolve; }));
    await page.evaluate(() => { window.__delayExactSummary503 = true; });
    delayed503Period = 'current-month';
    await archive.getByLabel('Период архива').selectOption('current-month');
    await delayedBodyStarted;
    const freshPeriodSummary = page.waitForResponse(response => new URL(response.url()).searchParams.get('period') === 'current-year' && response.status() === 200);
    await archive.getByLabel('Период архива').selectOption('current-year');
    await freshPeriodSummary;
    await page.evaluate(() => window.__releaseDelayedSummary503());
    await page.waitForTimeout(50);
    assert.equal(await archive.getByText(/503 service_unavailable/).count(), 0, 'late service_unavailable body from the previous period cannot replace a fresh summary');
    assert.equal(await page.getByLabel('Период архива').inputValue(), 'current-year');
    await archive.getByLabel('Период архива').selectOption('custom');
    await archive.getByLabel('С даты (включительно)').fill('2026-12-01');
    await archive.getByLabel('По дату (не включая)').fill('2026-12-03');
    await cell(archiveMetrics, 'Пригодные MAD-матчи', 3).waitFor();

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
    assert.equal(await page.locator('option').filter({ hasText: 'CurrentNick' }).count(), 0);
    console.log('CS2 analytics: archive period, individual stats, correction, replay, comparison and revocation passed in Chromium');
  } finally {
    await browser.close();
  }
} finally {
  await demo.close();
}
