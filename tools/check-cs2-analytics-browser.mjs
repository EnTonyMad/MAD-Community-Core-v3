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
    await page.goto(new URL('/cs2-analytics.html', demo.url).href);
    const archive = page.getByRole('region', { name: 'Сводка доступного архива' });
    const results = page.locator('.analytics-results');
    const cell = (panel, label, value) => panel.locator('.info-cell')
      .filter({ has: page.getByText(label, { exact: true }) })
      .getByText(String(value), { exact: true });
    await cell(archive, 'Пригодные MAD-матчи', 5).waitFor();
    await cell(archive, 'Неизвестный исход', 1).waitFor();
    await archive.getByLabel('Период архива').selectOption('custom');
    await archive.getByLabel('С даты (включительно)').fill('2026-12-01');
    await archive.getByLabel('По дату (не включая)').fill('2026-12-03');
    await cell(archive, 'Пригодные MAD-матчи', 3).waitFor();

    await page.getByLabel('Игрок A', { exact: true }).selectOption({ label: 'CurrentNickA' });
    await page.getByRole('button', { name: 'Показать статистику' }).click();
    await page.getByRole('heading', { name: 'Статистика игрока' }).waitFor();
    await cell(results, 'Убийства', 40).waitFor();
    await cell(results, 'Матчи', 4).waitFor();
    await page.getByText('Учитываются только матчи с подтверждённой датой и членством, целиком попадающими в выбранный период.').waitFor();
    await page.getByRole('button', { name: 'EN', exact: true }).click();
    await page.getByText('Only matches with confirmed dates and membership fully within the selected period are included.').waitFor();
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
    await cell(results, 'Убийства · CurrentNickA', 42).waitFor();
    await cell(results, 'Матчи · CurrentNickA', 4).waitFor();

    await page.goto(new URL('/#roster', demo.url).href);
    const member = page.locator('.match-card').filter({ hasText: 'CurrentNickA' }).first();
    await member.getByRole('button', { name: 'Открыть профиль' }).click();
    const unknownHistoryRow = page.locator('.profile-statistics li').filter({ hasText: 'Исход неизвестен' });
    await unknownHistoryRow.first().waitFor();
    assert.ok(await unknownHistoryRow.count() > 0, 'canonical unknown outcomes are explicit in the member match history');
    await page.getByRole('button', { name: 'UK', exact: true }).click();
    await page.locator('.profile-statistics li').filter({ hasText: 'Результат невідомий' }).first().waitFor();
    await page.getByRole('button', { name: 'EN', exact: true }).click();
    await page.locator('.profile-statistics li').filter({ hasText: 'Outcome unknown' }).first().waitFor();

    await page.goto(new URL('/cs2-analytics.html', demo.url).href);
    demo.fixture.setGrant({ active: false, revision: 'access-r2' });
    await page.getByText('Ростер недоступен.', { exact: true }).waitFor();
    await archive.getByText('Сводка недоступна для текущего доступа.').waitFor();
    assert.equal(await results.count(), 0);
    assert.equal(await page.locator('option').filter({ hasText: 'CurrentNick' }).count(), 0);
    console.log('CS2 analytics: archive period, bounded-date explanation, explicit unknown profile outcome, correction, replay, comparison and revocation passed in Chromium');
  } finally {
    await browser.close();
  }
} finally {
  await demo.close();
}
