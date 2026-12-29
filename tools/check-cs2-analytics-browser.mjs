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
    let wrappedMetricOverride = null;
    let wrappedMetricProfileIndex = 0;
    let ratioOverride = null;
    let ratioProfileIndex = 0;
    const chemistryPairs = [
      { members: ['CurrentNickA', 'CurrentNickB'], eligibleMatches: 6, confirmedOutcomes: { wins: 3, draws: 1, losses: 1 }, unknownOutcomeMatches: 1, winPercent: 60, coverage: 'unknown' },
      { members: ['CurrentNickA', 'MAD-3'], eligibleMatches: 5, confirmedOutcomes: { wins: 2, draws: 1, losses: 1 }, unknownOutcomeMatches: 1, winPercent: 50, coverage: 'unknown' },
    ];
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
        else if (chemistryOverride === 'empty') body.chemistry = [];
        else if (chemistryOverride === 'pairs-short') body.chemistry = chemistryPairs.slice(0, 1);
        else body.chemistry = chemistryPairs;
        return route.fulfill({ response, json: body });
      }
      return summaryFailureStatus
        ? route.fulfill({ status: summaryFailureStatus, body: '' })
        : route.continue();
    });
    await page.route('**/api/roster/profiles/**', async route => {
      if (!wrappedMetricOverride && !ratioOverride) { await route.fallback(); return; }
      const response = await route.fetch();
      const body = await response.json();
      if (wrappedMetricOverride && body.statistics?.wrapped) {
        const side = wrappedMetricProfileIndex++ % 2;
        if (wrappedMetricOverride === 'both-absent' || (wrappedMetricOverride === 'one-zero' && side === 0)) {
          delete body.statistics.wrapped;
        } else if (wrappedMetricOverride === 'one-zero') {
          const wrapped = body.statistics.wrapped;
          wrapped.unknownOutcomeMatches = 0;
          wrapped.eligibleMatches = wrapped.knownOutcomeMatches;
        }
      }
      if (ratioOverride && body.statistics) {
        const side = ratioProfileIndex++ % 2;
        if (ratioOverride === 'different-denominators') {
          body.statistics.winPercent = side === 0
            ? { status: 'confirmed', numerator: 1, denominator: 2, coverage: 'incomplete' }
            : { status: 'confirmed', numerator: 2, denominator: 5, coverage: 'complete' };
        } else if (ratioOverride === 'one-unknown') {
          body.statistics.accuracy = side === 0
            ? { status: 'unknown' }
            : { status: 'confirmed', numerator: 12, denominator: 20, coverage: 'complete' };
        }
      }
      await route.fulfill({ response, json: body });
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
    // All six visible archive cards count, including the unknown concession;
    // strict keeps only the five eligible cards and its single unknown outcome.
    await cell(archiveMetrics, 'Доступные матчи архива', 6).waitFor();
    await cell(archiveMetrics, 'Неизвестный исход', 2).waitFor();
    await archive.getByLabel('Выборка статистики').selectOption('strict');
    await cell(archiveMetrics, 'Подтверждённые CS2 5×5', 5).waitFor();
    await cell(archiveMetrics, 'Неизвестный исход', 1).waitFor();
    await archive.getByLabel('Выборка статистики').selectOption('all');
    await cell(archiveMetrics, 'Доступные матчи архива', 6).waitFor();
    const chemistry = archive.getByRole('region', { name: 'MAD Chemistry' });
    const chemistryCopy = {
      RU: { absent: 'Сервер не вернул данные MAD Chemistry для выбранного периода; причина по этому ответу неизвестна.', empty: 'В доступных данных за выбранный период нет пары, достигшей порога в 5 совместных матчей.' },
      UK: { absent: 'Сервер не повернув дані MAD Chemistry для вибраного періоду; з цієї відповіді причина невідома.', empty: 'У доступних даних за вибраний період немає пари, що досягла порога у 5 спільних матчів.' },
      EN: { absent: 'The server did not return MAD Chemistry data for this period; this response does not establish why.', empty: 'No pair in the available data for this period met the threshold of 5 shared matches.' },
    };
    for (const [locale, labels] of Object.entries(chemistryCopy)) {
      await page.getByRole('button', { name: locale, exact: true }).click();
      for (const [state, label] of [['absent', labels.absent], ['empty', labels.empty]]) {
        chemistryOverride = state;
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

    await page.goto(new URL('/#roster', demo.url).href);
    const profileMember = page.locator('.match-card').filter({ hasText: 'CurrentNickA' }).first();
    await profileMember.getByRole('button', { name: 'Открыть профиль' }).click();
    const unknownHistoryRow = page.locator('.profile-statistics li').filter({ hasText: 'Исход неизвестен' });
    await unknownHistoryRow.first().waitFor();
    assert.ok(await unknownHistoryRow.count() > 0, 'canonical unknown outcomes are explicit in member match history');
    await page.getByRole('button', { name: 'UK', exact: true }).click();
    await page.locator('.profile-statistics li').filter({ hasText: 'Результат невідомий' }).first().waitFor();
    await page.getByRole('button', { name: 'EN', exact: true }).click();
    await page.locator('.profile-statistics li').filter({ hasText: 'Outcome unknown' }).first().waitFor();
    await page.goto(new URL('/cs2-analytics.html', demo.url).href);

    for (const [locale, searchLabel, selectLabel, compareLabel, noMatches] of [
      ['ru', 'Поиск пары по нику', 'Выбрать для сравнения', 'Сравнение выбранных пар', 'Совпадений нет.'],
      ['uk', 'Пошук пари за ніком', 'Вибрати для порівняння', 'Порівняння вибраних пар', 'Збігів немає.'],
      ['en', 'Search pairs by nickname', 'Select for comparison', 'Selected pair comparison', 'No matches found.'],
    ]) {
      await page.getByRole('button', { name: locale.toUpperCase(), exact: true }).click();
      chemistryOverride = 'pairs';
      const pairResponse = page.waitForResponse(value => new URL(value.url()).pathname === '/api/matches/summary' && value.status() === 200);
      await archive.getByRole('button').first().click();
      await pairResponse;
      const chemistrySearch = chemistry.getByRole('searchbox', { name: searchLabel });
      await chemistrySearch.fill('no-such-member');
      await chemistry.getByText(noMatches, { exact: true }).waitFor();
      await chemistrySearch.fill('currentnicka');
      const pairRows = chemistry.locator('.archive-summary__chemistry-row');
      assert.equal(await pairRows.count(), 2, `${locale} search keeps distinct pairs that share a nickname`);
      assert.equal(await pairRows.nth(0).locator('h4').innerText(), 'CurrentNickA · CurrentNickB');
      assert.equal(await pairRows.nth(1).locator('h4').innerText(), 'CurrentNickA · MAD-3');
      await pairRows.nth(0).getByRole('button', { name: selectLabel }).click();
      await pairRows.nth(1).getByRole('button', { name: selectLabel }).click();
      const chemistryCompare = chemistry.getByRole('region', { name: compareLabel });
      await chemistryCompare.waitFor();
      if (locale === 'ru') {
        assert.equal(await cell(chemistryCompare, 'WIN%', '60%').count(), 1, 'the first server-issued WIN% is shown unchanged');
        assert.equal(await cell(chemistryCompare, 'WIN%', '50%').count(), 1, 'the second server-issued WIN% is shown unchanged');
        assert.equal(await cell(chemistryCompare, 'Совместные матчи', 6).count(), 1);
        assert.equal(await cell(chemistryCompare, 'Совместные матчи', 5).count(), 1);
        assert.equal(await cell(chemistryCompare, 'Победы', 3).count(), 1);
        assert.equal(await cell(chemistryCompare, 'Победы', 2).count(), 1);
        assert.equal(await cell(chemistryCompare, 'Ничьи', 1).count(), 2);
        assert.equal(await cell(chemistryCompare, 'Поражения', 1).count(), 2);
        assert.equal(await cell(chemistryCompare, 'Неизвестный исход', 1).count(), 2, 'unknown outcomes remain explicit for both pairs');
      }
      const chemistryNav = await page.evaluate(() => ({ url: location.href, stored: Object.values(localStorage).join('|') }));
      assert.doesNotMatch(chemistryNav.url + chemistryNav.stored, /CurrentNickA|CurrentNickB|MAD-3/, 'pair nicknames and selections stay out of URL and storage');
      const layout = await page.evaluate(() => ({ width: innerWidth, scrollWidth: document.documentElement.scrollWidth }));
      assert.ok(layout.scrollWidth <= layout.width, `localized pair comparison overflows: ${JSON.stringify(layout)}`);
      if (locale === 'ru') {
        const changedPeriod = page.waitForResponse(value => new URL(value.url()).searchParams.get('period') === 'current-month' && value.status() === 200);
        await archive.getByLabel('Период архива').selectOption('current-month');
        await changedPeriod;
        assert.equal(await chemistry.getByRole('region', { name: compareLabel }).count(), 0, 'changing period clears the selected comparison');
        assert.equal(await chemistry.locator('.archive-summary__chemistry-row [aria-pressed="true"]').count(), 0);
        assert.equal(await chemistry.getByRole('searchbox', { name: searchLabel }).inputValue(), '');
        const restoredPeriod = page.waitForResponse(value => new URL(value.url()).searchParams.get('period') === 'all' && value.status() === 200);
        await archive.getByLabel('Период архива').selectOption('all');
        await restoredPeriod;
      }
      chemistryOverride = 'pairs-short';
      const shortenedPairs = page.waitForResponse(value => new URL(value.url()).pathname === '/api/matches/summary' && value.status() === 200);
      await archive.getByRole('button').first().click();
      await shortenedPairs;
      await page.waitForFunction(() => document.querySelectorAll('.archive-summary__chemistry-row [aria-pressed="true"]').length === 0
        && document.querySelector('#chemistry-nickname-search')?.value === '');
      assert.equal(await chemistry.getByRole('region', { name: compareLabel }).count(), 0, 'a fresh summary clears a selection no longer present');
      assert.equal(await chemistry.locator('.archive-summary__chemistry-row [aria-pressed="true"]').count(), 0);
      assert.equal(await chemistrySearch.inputValue(), '', 'nickname search clears after a fresh protected summary');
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
    await cell(archiveMetrics, 'Доступные матчи архива', 3).waitFor();

    await page.getByLabel('Игрок A', { exact: true }).selectOption({ label: 'CurrentNickA' });
    await page.getByRole('button', { name: 'Показать статистику' }).click();
    await page.getByRole('heading', { name: 'Статистика игрока' }).waitFor();
    await cell(results, 'Убийства', 40).waitFor();
    await cell(results, 'Матчи', 4).waitFor();
    await page.getByText('Учитываются только матчи с подтверждённой датой и членством, целиком попадающими в выбранный период.', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'analytics-results-heading', 'an explicit statistics read focuses its localized results heading');
    await page.getByRole('button', { name: 'EN', exact: true }).click();
    await page.getByText('Only matches with confirmed dates and membership fully within the selected period are included.', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'EN', 'changing locale after a read does not steal focus');
    assert.equal(await page.locator('#analytics-results-heading').innerText(), 'Player statistics');
    assert.equal(await page.locator('.analytics-results > .panel-head .panel-note').innerText(), 'All time', 'the result period is localized');
    await page.getByRole('button', { name: 'RU', exact: true }).click();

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
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'analytics-results-heading', 'an explicit comparison focuses its results');
    ratioOverride = 'different-denominators';
    ratioProfileIndex = 0;
    const differentDenominatorResponses = Promise.all([0, 1].map(() => page.waitForResponse(response => new URL(response.url()).pathname.startsWith('/api/roster/profiles/') && response.status() === 200)));
    await page.getByRole('button', { name: 'Сравнить', exact: true }).click();
    await differentDenominatorResponses;
    await comparison.getByText('50,0% · 1/2 · Неполное покрытие', { exact: true }).waitFor();
    await comparison.getByText('40,0% · 2/5 · Полное покрытие', { exact: true }).waitFor();
    const readMetricCells = async () => Promise.all([
      comparison.locator('dt.info-cell__label').allTextContents(),
      comparison.locator('dd.info-cell__value').allTextContents(),
    ]);
    let [metricLabels, metricValues] = await readMetricCells();
    const winText = metricLabels.map((label, index) => `${label}: ${metricValues[index] ?? ''}`).filter(value => value.startsWith('WIN% ·')).join(' | ');
    assert.match(winText, /50,0% · 1\/2 · Неполное покрытие/, 'the first server-issued value, numerator/denominator and incomplete coverage remain visible');
    assert.match(winText, /40,0% · 2\/5 · Полное покрытие/, 'the second server-issued value, numerator/denominator and complete coverage remain visible');
    await comparison.getByText('WIN%: Разные знаменатели — значения нельзя напрямую сравнивать', { exact: true }).waitFor();
    ratioOverride = 'one-unknown';
    ratioProfileIndex = 0;
    const oneUnknownRatioResponses = Promise.all([0, 1].map(() => page.waitForResponse(response => new URL(response.url()).pathname.startsWith('/api/roster/profiles/') && response.status() === 200)));
    await page.getByRole('button', { name: 'Сравнить', exact: true }).click();
    await oneUnknownRatioResponses;
    await comparison.getByText('60,0% · 12/20 · Полное покрытие', { exact: true }).waitFor();
    [metricLabels, metricValues] = await readMetricCells();
    const accuracyValues = metricLabels.map((label, index) => ({ label, value: metricValues[index] ?? '' }))
      .filter(cell => cell.label.startsWith('S.ACC ·')).map(cell => cell.value.trim());
    assert.equal(accuracyValues.filter(value => value.includes('—')).length, 1, 'an unknown ratio remains unknown rather than becoming zero');
    assert.equal(accuracyValues.filter(value => value.includes('60,0% · 12/20 · Полное покрытие')).length, 1, 'the independently confirmed paired ratio remains visible');
    assert.equal(await comparison.getByText(/^S\.ACC:/).count(), 0, 'an unknown ratio does not receive a false denominator comparison warning');
    ratioOverride = null;
    wrappedMetricOverride = 'one-zero';
    wrappedMetricProfileIndex = 0;
    const oneWrappedResponses = Promise.all([0, 1].map(() => page.waitForResponse(response => new URL(response.url()).pathname.startsWith('/api/roster/profiles/') && response.status() === 200)));
    await page.getByRole('button', { name: 'Сравнить', exact: true }).click();
    await oneWrappedResponses;
    const unknownA = comparison.locator('dt.info-cell__label').filter({ hasText: /^Неизвестный исход · CurrentNickA$/ }).locator('xpath=..').locator('.info-cell__value');
    const unknownB = comparison.locator('dt.info-cell__label').filter({ hasText: /^Неизвестный исход · CurrentNickB$/ }).locator('xpath=..').locator('.info-cell__value');
    await unknownA.waitFor();
    await unknownB.waitFor();
    assert.match(await unknownA.innerText(), /^—/, 'missing wrapped outcome count is displayed as unknown');
    assert.match(await unknownB.innerText(), /^0(?:\n|$)/, 'a confirmed zero remains visible');
    wrappedMetricOverride = 'both-absent';
    wrappedMetricProfileIndex = 0;
    const noWrappedResponses = Promise.all([0, 1].map(() => page.waitForResponse(response => new URL(response.url()).pathname.startsWith('/api/roster/profiles/') && response.status() === 200)));
    await page.getByRole('button', { name: 'Сравнить', exact: true }).click();
    await noWrappedResponses;
    assert.equal(await cell(comparison, 'Неизвестный исход · CurrentNickA', '—').count(), 0, 'the row is omitted when both profiles lack the unknown outcome field');
    assert.equal(await cell(comparison, 'Неизвестный исход · CurrentNickB', 0).count(), 0);
    wrappedMetricOverride = null;

    const selectedA = await page.locator('#analytics-player-a').inputValue();
    const selectedB = await page.locator('#analytics-player-b').inputValue();
    const readsBeforeResume = profileReads;
    await page.locator('#analytics-period').focus();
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
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'analytics-period', 'background revalidation never steals focus from the active control');

    chemistryOverride = 'pairs';
    const selectedPairsResponse = page.waitForResponse(value => new URL(value.url()).pathname === '/api/matches/summary' && value.status() === 200);
    await archive.getByRole('button').first().click();
    await selectedPairsResponse;
    await chemistry.locator('.archive-summary__chemistry-row').nth(0).getByRole('button', { name: 'Выбрать для сравнения' }).click();
    await chemistry.locator('.archive-summary__chemistry-row').nth(1).getByRole('button', { name: 'Выбрать для сравнения' }).click();
    await chemistry.getByRole('region', { name: 'Сравнение выбранных пар' }).waitFor();
    chemistryOverride = null;
    await page.locator('#analytics-period').focus();
    demo.fixture.setGrant({ active: false, revision: 'access-r2' });
    await page.getByText('Ростер недоступен.', { exact: true }).waitFor();
    await archive.getByText('Сводка недоступна для текущего доступа.').waitFor();
    assert.equal(await chemistry.getByRole('region', { name: 'Сравнение выбранных пар' }).count(), 0, 'revocation clears selected pair comparison');
    assert.equal(await results.count(), 0);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'analytics-period', 'access revocation clears protected results without moving focus back to them');
    assert.equal(await page.locator('option').filter({ hasText: 'CurrentNick' }).count(), 0);
    console.log('CS2 analytics: archive period, individual stats, correction, replay, comparison and revocation passed in Chromium');
  } finally {
    await browser.close();
  }
} finally {
  await demo.close();
}
