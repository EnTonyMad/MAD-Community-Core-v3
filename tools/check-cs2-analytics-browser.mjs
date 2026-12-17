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
    const requests = { roster: 0, profiles: 0, summary: 0 };
    const activeRequests = { roster: 0, profiles: 0, summary: 0 };
    const maxActiveRequests = { roster: 0, profiles: 0, summary: 0 };
    const requestKind = request => {
      const url = new URL(request.url());
      if (url.pathname === '/api/roster') return 'roster';
      if (url.pathname.startsWith('/api/roster/profiles/')) return 'profiles';
      if (url.pathname === '/api/matches/summary') return 'summary';
      return null;
    };
    let failNextSummary = false;
    let delayed503Period = null;
    let chemistryOverride = null;
    const chemistryPairs = [
      { members: ['CurrentNickA', 'CurrentNickB'], eligibleMatches: 6, confirmedOutcomes: { wins: 3, draws: 1, losses: 1 }, unknownOutcomeMatches: 1, winPercent: 60, coverage: 'unknown' },
      { members: ['CurrentNickA', 'MAD-3'], eligibleMatches: 5, confirmedOutcomes: { wins: 2, draws: 1, losses: 1 }, unknownOutcomeMatches: 1, winPercent: 50, coverage: 'unknown' },
    ];
    await page.addInitScript(() => {
      const originalFetch = window.fetch.bind(window);
      window.fetch = async (...args) => {
        const response = await originalFetch(...args);
        const url = new URL(typeof args[0] === 'string' ? args[0] : args[0].url, location.href);
        if (url.pathname !== '/api/matches/summary' || response.status !== 503 || !window.__delayExactSummary503) return response;
        await response.arrayBuffer();
        window.__delayExactSummary503 = false;
        return new Response(new ReadableStream({
          start(controller) {
            window.__delayedSummary503Started?.();
            window.__releaseDelayedSummary503 = () => {
              controller.enqueue(new TextEncoder().encode('{"error":"service_unavailable"}'));
              controller.close();
            };
          },
        }), { status: 503, headers: { 'content-type': 'application/json' } });
      };
    });
    await page.route('**/api/matches/summary**', async route => {
      const url = new URL(route.request().url());
      if (delayed503Period && url.searchParams.get('period') === delayed503Period) {
        delayed503Period = null;
        await route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"service_unavailable"}' });
        return;
      }
      if (failNextSummary) {
        failNextSummary = false;
        await route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"temporary_unavailable"}' });
      } else if (chemistryOverride) {
        const response = await route.fetch();
        const body = await response.json();
        if (chemistryOverride === 'absent') delete body.chemistry;
        else if (chemistryOverride === 'empty') body.chemistry = [];
        else if (chemistryOverride === 'pairs-short') body.chemistry = chemistryPairs.slice(0, 1);
        else body.chemistry = chemistryPairs;
        await route.fulfill({ response, json: body });
      } else await route.continue();
    });
    page.on('request', request => {
      const kind = requestKind(request);
      if (!kind) return;
      requests[kind]++;
      activeRequests[kind]++;
      maxActiveRequests[kind] = Math.max(maxActiveRequests[kind], activeRequests[kind]);
    });
    const finishRequest = request => { const kind = requestKind(request); if (kind) activeRequests[kind] = Math.max(0, activeRequests[kind] - 1); };
    page.on('requestfinished', finishRequest);
    page.on('requestfailed', finishRequest);
    const waitForRequestDelta = (before, delta, timeout = 8000) => new Promise((resolve, reject) => {
      const done = () => Object.keys(delta).every(key => requests[key] >= before[key] + delta[key]);
      const finish = () => { clearTimeout(timer); page.off('request', onRequest); resolve({ ...requests }); };
      const onRequest = () => { if (done()) finish(); };
      const timer = setTimeout(() => { page.off('request', onRequest); reject(new Error(`protected request delta timed out: ${JSON.stringify({ before, delta, requests })}`)); }, timeout);
      page.on('request', onRequest);
      if (done()) finish();
    });
    await page.goto(new URL('/cs2-analytics.html', demo.url).href);
    const archive = page.locator('.archive-summary');
    const chemistry = archive.getByRole('region', { name: 'MAD Chemistry' });
  const archiveMetrics = archive.locator('.archive-summary__grid');
  const results = page.getByRole('region', { name: 'Статистика игрока' });
  const cell = (panel, label, value) => panel.locator('dt.info-cell__label')
      .filter({ hasText: new RegExp(`^${label}$`) })
      .locator('xpath=..')
      .locator('.info-cell__value')
      .filter({ hasText: new RegExp(`^${String(value)}$`) });
    await cell(archiveMetrics, 'Пригодные MAD-матчи', 5).waitFor();
    await cell(archiveMetrics, 'Неизвестный исход', 1).waitFor();

    const chemistryCopy = {
      ru: { absent: 'Сервер не вернул данные MAD Chemistry для выбранного периода; причина по этому ответу неизвестна.', empty: 'В доступных данных за выбранный период нет пары, достигшей порога в 5 совместных матчей.' },
      uk: { absent: 'Сервер не повернув дані MAD Chemistry для вибраного періоду; з цієї відповіді причина невідома.', empty: 'У доступних даних за вибраний період немає пари, що досягла порога у 5 спільних матчів.' },
      en: { absent: 'The server did not return MAD Chemistry data for this period; this response does not establish why.', empty: 'No pair in the available data for this period met the threshold of 5 shared matches.' },
    };
    for (const [locale, labels] of Object.entries(chemistryCopy)) {
      await page.getByRole('button', { name: locale.toUpperCase(), exact: true }).click();
      for (const [state, label] of [['absent', labels.absent], ['empty', labels.empty]]) {
        chemistryOverride = state;
        const response = page.waitForResponse(value => new URL(value.url()).pathname === '/api/matches/summary' && value.status() === 200);
        await archive.getByRole('button').first().click();
        await response;
        await chemistry.getByText(label, { exact: true }).waitFor();
        assert.equal(await chemistry.getByText(/доступу|access|доступу/i).count(), 0, 'an omitted Chemistry field is not presented as an access denial');
        const layout = await page.evaluate(() => ({ width: innerWidth, scrollWidth: document.documentElement.scrollWidth }));
        assert.ok(layout.scrollWidth <= layout.width, `localized Chemistry copy overflows the 390px viewport: ${JSON.stringify(layout)}`);
      }
    }
    chemistryOverride = null;
    await page.getByRole('button', { name: 'RU', exact: true }).click();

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
      assert.equal(await pairRows.count(), 2, `${locale} search keeps distinct pair rows that share one nickname`);
      assert.equal(await pairRows.nth(0).locator('h4').innerText(), 'CurrentNickA · CurrentNickB');
      assert.equal(await pairRows.nth(1).locator('h4').innerText(), 'CurrentNickA · MAD-3');
      await pairRows.nth(0).getByRole('button', { name: selectLabel }).click();
      await pairRows.nth(1).getByRole('button', { name: selectLabel }).click();
      const chemistryCompare = chemistry.getByRole('region', { name: compareLabel });
      await chemistryCompare.waitFor();
      if (locale === 'ru') {
        assert.equal(await cell(chemistryCompare, 'WIN%', '60%').count(), 1, 'comparison shows the first server-issued WIN% unchanged');
        assert.equal(await cell(chemistryCompare, 'WIN%', '50%').count(), 1, 'comparison shows the second server-issued WIN% unchanged');
        assert.equal(await cell(chemistryCompare, 'Совместные матчи', 6).count(), 1, 'comparison shows the first server-issued match count');
        assert.equal(await cell(chemistryCompare, 'Совместные матчи', 5).count(), 1, 'comparison shows the second server-issued match count');
        assert.equal(await cell(chemistryCompare, 'Победы', 3).count(), 1);
        assert.equal(await cell(chemistryCompare, 'Победы', 2).count(), 1);
        assert.equal(await cell(chemistryCompare, 'Ничьи', 1).count(), 2);
        assert.equal(await cell(chemistryCompare, 'Поражения', 1).count(), 2);
        assert.equal(await cell(chemistryCompare, 'Неизвестный исход', 1).count(), 2, 'unknown outcomes remain explicit for both pairs');
      }
      const chemistryNav = await page.evaluate(() => ({ url: location.href, stored: Object.values(localStorage).join('|') }));
      assert.doesNotMatch(chemistryNav.url + chemistryNav.stored, /CurrentNickA|CurrentNickB|MAD-3/, 'pair nicknames and the comparison stay out of URLs and storage');
      const layout = await page.evaluate(() => ({ width: innerWidth, scrollWidth: document.documentElement.scrollWidth }));
      assert.ok(layout.scrollWidth <= layout.width, `localized pair comparison overflows: ${JSON.stringify(layout)}`);
      chemistryOverride = 'pairs-short';
      const shortenedPairs = page.waitForResponse(value => new URL(value.url()).pathname === '/api/matches/summary' && value.status() === 200);
      await archive.getByRole('button').first().click();
      await shortenedPairs;
      assert.equal(await chemistry.getByRole('region', { name: compareLabel }).count(), 0, 'a new summary clears a selection whose pair is no longer present');
      assert.equal(await chemistry.locator('.archive-summary__chemistry-row [aria-pressed="true"]').count(), 0, 'stale selected rows are cleared on a new summary');
      assert.equal(await chemistrySearch.inputValue(), '', 'search is cleared when a new protected summary is issued');
    }
    chemistryOverride = null;
    await page.getByRole('button', { name: 'RU', exact: true }).click();

    const delayedBodyStarted = page.evaluate(() => new Promise(resolve => { window.__delayedSummary503Started = resolve; }));
    await page.evaluate(() => { window.__delayExactSummary503 = true; });
    delayed503Period = 'current-month';
    await page.getByLabel('Период архива').selectOption('current-month');
    await delayedBodyStarted;
    const freshPeriodSummary = page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname === '/api/matches/summary' && url.searchParams.get('period') === 'current-year' && response.status() === 200;
    });
    await page.getByLabel('Период архива').selectOption('current-year');
    await freshPeriodSummary;
    await archiveMetrics.waitFor();
    await page.evaluate(() => window.__releaseDelayedSummary503());
    await page.waitForTimeout(50);
    assert.equal(await archive.getByText(/503 service_unavailable/).count(), 0, 'a delayed 503 body from the prior period cannot replace a fresh authorized period summary');
    assert.equal(await archiveMetrics.count(), 1, 'fresh authorized summary remains visible after the prior exact 503 body resolves');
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
    await cell(results, 'Пригодные матчи', 4).waitFor();
    await cell(results, 'Матчи с известным исходом', 3).waitFor();
    await cell(results, 'Неизвестный исход', 1).waitFor();
    await cell(results, 'WIN%', '33,3%').waitFor();
    await cell(results, 'Охват доступной истории', 'Неизвестен').waitFor();

    assert.equal(demo.fixture.acceptSyntheticCorrection({
      matchId: 'canonical-match-private-a', expectedRevision: 'match-r1', revision: 'match-correction-r2',
      personId: 'person-private-a', statistics: { kills: 12, deaths: 4, assists: 4 },
    }), true);
    await page.getByRole('button', { name: 'Показать статистику' }).click();
    await cell(results, 'Убийства', 42).waitFor();
    assert.equal(demo.fixture.redeliverSyntheticCanonicalRevision({
      matchId: 'canonical-match-private-a', expectedRevision: 'match-correction-r2', revision: 'match-correction-replay-r3',
    }), true);
    await page.getByLabel('Игрок B', { exact: true }).selectOption({ label: 'CurrentNickB' });
    await page.getByRole('button', { name: 'Сравнить', exact: true }).click();
    const comparison = page.getByRole('region', { name: 'Сравнение игроков' });
    await cell(comparison, 'Убийства · CurrentNickA', 42).waitFor();
    await cell(comparison, 'Матчи · CurrentNickA', 4).waitFor();

    const afterExplicitComparison = { ...requests };
    const activePoll = waitForRequestDelta(afterExplicitComparison, { roster: 1, profiles: 2, summary: 1 });
    await activePoll;
    const afterActivePoll = { ...requests };
    assert.ok(afterActivePoll.roster >= afterExplicitComparison.roster + 1 && afterActivePoll.profiles >= afterExplicitComparison.profiles + 2 && afterActivePoll.summary >= afterExplicitComparison.summary + 1, 'the active protected views revalidate on their existing five-second cadence');
    assert.deepEqual(maxActiveRequests, { roster: 1, profiles: 1, summary: 1 }, 'each protected data view performs at most one active request at a time');

    const hideAndReturn = async state => page.evaluate(next => {
      if (!Object.prototype.hasOwnProperty.call(document, '__testVisibility')) {
        Object.defineProperty(document, '__testVisibility', { value: 'visible', writable: true, configurable: true });
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => document.__testVisibility });
      }
      document.__testVisibility = next;
      document.dispatchEvent(new Event('visibilitychange'));
      if (next === 'visible') window.dispatchEvent(new Event('focus'));
    }, state);
    await hideAndReturn('hidden');
    await page.waitForTimeout(100);
    const whileHidden = { ...requests };
    await page.waitForTimeout(5500);
    assert.deepEqual(requests, whileHidden, 'hidden tab pauses all protected view checks');
    const beforeResume = { ...requests };
    const resumePoll = waitForRequestDelta(beforeResume, { roster: 1, profiles: 2, summary: 1 });
    await hideAndReturn('visible');
    await resumePoll;
    assert.deepEqual(requests, { roster: beforeResume.roster + 1, profiles: beforeResume.profiles + 2, summary: beforeResume.summary + 1 }, 'resume sends exactly one refresh per active protected view');

    const summaryGridBefore503 = await archiveMetrics.count();
    const summary503 = page.waitForResponse(response => new URL(response.url()).pathname === '/api/matches/summary' && response.status() === 503, { timeout: 8000 });
    failNextSummary = true;
    await summary503;
    assert.equal(await archiveMetrics.count(), summaryGridBefore503, 'temporary summary 503 retains the last confirmed data');
    await page.waitForResponse(response => new URL(response.url()).pathname === '/api/matches/summary' && response.status() === 200, { timeout: 8000 });
    assert.equal(await archiveMetrics.count(), summaryGridBefore503, 'the summary recovers on the next periodic check');

    chemistryOverride = 'pairs';
    const selectedPairsResponse = page.waitForResponse(value => new URL(value.url()).pathname === '/api/matches/summary' && value.status() === 200);
    await archive.getByRole('button').first().click();
    await selectedPairsResponse;
    const finalChemistry = archive.getByRole('region', { name: 'MAD Chemistry' });
    await finalChemistry.locator('.archive-summary__chemistry-row').nth(0).getByRole('button', { name: 'Выбрать для сравнения' }).click();
    await finalChemistry.locator('.archive-summary__chemistry-row').nth(1).getByRole('button', { name: 'Выбрать для сравнения' }).click();
    await finalChemistry.getByRole('region', { name: 'Сравнение выбранных пар' }).waitFor();
    chemistryOverride = null;
    demo.fixture.setGrant({ active: false, revision: 'access-r2' });
    await Promise.all([
      page.getByText('Ростер недоступен.', { exact: true }).waitFor(),
      archive.getByText('Сводка недоступна для текущего доступа.').waitFor(),
    ]);
    assert.equal(await archive.getByRole('region', { name: 'MAD Chemistry' }).getByRole('region', { name: 'Сравнение выбранных пар' }).count(), 0, 'access revocation clears selected pair comparison');
    assert.equal(await results.count(), 0);
    assert.equal(await archiveMetrics.count(), 0, 'revocation clears the confirmed archive summary too');
    assert.equal(await page.locator('option').filter({ hasText: 'CurrentNick' }).count(), 0);
    console.log(JSON.stringify({ browser: 'Chromium', synthetic: true, viewport: '390x844', checks: ['archive period', 'Chemistry omitted-vs-empty localized RU/UA/EN', 'Chemistry nickname search', 'two-row pair comparison with server-issued W/D/L/unknown/WIN% values', 'new summary clears removed-pair selection', 'pair selection remains in-memory only', 'individual stats', 'correction', 'replay', 'comparison', 'active protected-view revalidation within five-second cadence', 'hidden-tab pause', 'single revalidation on return', 'summary 503 retention and recovery', 'idle active-tab revocation clears roster, profiles, and pair selection'], maxConcurrentRequestsByView: maxActiveRequests, requestCountsAtComparison: afterExplicitComparison, requestCountsAfterActivePoll: afterActivePoll, requestCountsBeforeResume: beforeResume, requestCountsFinal: requests, accessRevokedWithoutUserAction: true }));
  } finally {
    await browser.close();
  }
} finally {
  await demo.close();
}
