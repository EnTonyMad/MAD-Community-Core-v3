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
    page.on('request', request => {
      const url = new URL(request.url());
      if (url.pathname === '/api/roster') requests.roster++;
      if (url.pathname.startsWith('/api/roster/profiles/')) requests.profiles++;
      if (url.pathname === '/api/matches/summary') requests.summary++;
    });
    await page.goto(new URL('/cs2-analytics.html', demo.url).href);
    const archive = page.getByRole('region', { name: 'Сводка доступного архива' });
  const archiveMetrics = archive.locator('.archive-summary__grid');
  const results = page.getByRole('region', { name: 'Статистика игрока' });
  const cell = (panel, label, value) => panel.locator('dt.info-cell__label')
      .filter({ hasText: new RegExp(`^${label}$`) })
      .locator('xpath=..')
      .locator('.info-cell__value')
      .filter({ hasText: new RegExp(`^${String(value)}$`) });
    await cell(archiveMetrics, 'Пригодные MAD-матчи', 5).waitFor();
    await cell(archiveMetrics, 'Неизвестный исход', 1).waitFor();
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
    await page.waitForTimeout(5500);
    assert.deepEqual(requests, afterExplicitComparison, 'active analytics screen does not poll roster, profiles, or summary');

    const hideAndReturn = async state => page.evaluate(next => {
      if (!Object.prototype.hasOwnProperty.call(document, '__testVisibility')) {
        Object.defineProperty(document, '__testVisibility', { value: 'visible', writable: true, configurable: true });
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => document.__testVisibility });
      }
      document.__testVisibility = next;
      document.dispatchEvent(new Event('visibilitychange'));
      if (next === 'visible') window.dispatchEvent(new Event('focus'));
    }, state);
    let resumedProfiles = 0;
    let resolveProfiles;
    const profileResponses = new Promise(resolve => { resolveProfiles = resolve; });
    const onProfileResponse = response => {
      if (new URL(response.url()).pathname.startsWith('/api/roster/profiles/') && ++resumedProfiles === 2) resolveProfiles();
    };
    page.on('response', onProfileResponse);
    const rosterResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/roster');
    const summaryResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/matches/summary');
    await hideAndReturn('hidden');
    await page.waitForTimeout(100);
    assert.deepEqual(requests, afterExplicitComparison, 'hidden tab starts no polling requests');
    await hideAndReturn('visible');
    await Promise.all([profileResponses, rosterResponse, summaryResponse]);
    page.off('response', onProfileResponse);
    assert.deepEqual(requests, { roster: afterExplicitComparison.roster + 1, profiles: afterExplicitComparison.profiles + 2, summary: afterExplicitComparison.summary + 1 }, 'resume sends one authorized refresh per active data view');

    demo.fixture.setGrant({ active: false, revision: 'access-r2' });
    await page.getByRole('button', { name: 'Обновить ростер', exact: true }).click();
    await page.getByText('Ростер недоступен.', { exact: true }).waitFor();
    await archive.getByRole('button', { name: 'Обновить', exact: true }).click();
    await archive.getByText('Сводка недоступна для текущего доступа.').waitFor();
    assert.equal(await results.count(), 0);
    assert.equal(await archiveMetrics.count(), 0, 'revocation clears the confirmed archive summary too');
    assert.equal(await page.locator('option').filter({ hasText: 'CurrentNick' }).count(), 0);
    console.log(JSON.stringify({ browser: 'Chromium', synthetic: true, checks: ['archive period', 'individual stats', 'correction', 'replay', 'comparison', 'no active-tab polling for 5.5s', 'one revalidation on hidden-tab return', 'manual roster/summary refresh clears after revocation'], requestCountsAtComparison: afterExplicitComparison, requestCountsAtResume: requests, accessRevoked: true }));
  } finally {
    await browser.close();
  }
} finally {
  await demo.close();
}
