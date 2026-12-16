import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { startConnectedMatchesDemo } from './demo-connected-matches.mjs';

const demo = await startConnectedMatchesDemo({ port: 0 });
const browser = await chromium.launch({
  headless: true,
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
});
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 }, timezoneId: 'Europe/Kyiv',
  });
  page.setDefaultTimeout(8000);
  // Put the synthetic January event in the upcoming range while December is current.
  await page.clock.install({ time: new Date('2026-12-20T12:00:00Z') });
  await page.goto(`${demo.url}/#home`);

  const eventLink = () => page.locator('.calendar-compact__link')
    .filter({ hasText: 'Синтетическая встреча состава' });
  await eventLink().waitFor();
  assert.equal(await eventLink().getAttribute('href'), '?date=2027-01-08#calendar');
  await eventLink().click();
  await page.locator('main#calendar').waitFor();
  await page.getByRole('heading', { name: 'Январь 2027' }).waitFor();
  await page.locator('.community-life__event-details')
    .getByRole('heading', { name: 'Синтетическая встреча состава' }).waitFor();
  assert.deepEqual(await page.evaluate(() => ({
    search: location.search, hash: location.hash,
    keys: [...new URLSearchParams(location.search).keys()],
  })), { search: '?date=2027-01-08', hash: '#calendar', keys: ['date'] });

  await page.goBack();
  await page.locator('main#home').waitFor();
  await eventLink().waitFor();

  // Keyboard movement must cross month/year boundaries and keep an empty day
  // selected when the presentation changes to Agenda and back.
  await eventLink().click();
  await page.getByRole('heading', { name: 'Январь 2027' }).waitFor();
  await page.locator('.community-life__period button').first().press('Enter');
  await page.getByRole('heading', { name: 'Декабрь 2026' }).waitFor();
  await page.locator('.community-life__calendar [data-day="31"]').focus();
  await page.keyboard.press('ArrowRight');
  await page.getByRole('heading', { name: 'Январь 2027' }).waitFor();
  const selectedJanFirst = page.locator('.community-life__calendar [data-date="2027-01-01"]');
  await selectedJanFirst.waitFor();
  assert.equal(await selectedJanFirst.getAttribute('aria-pressed'), 'true');
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-date')), '2027-01-01');
  await page.locator('.community-life__event-details time[datetime="2027-01-01"]').waitFor();
  await page.getByRole('button', { name: 'Повестка' }).press('Enter');
  const selectedEmptyAgendaDay = page.locator('.calendar-agenda__day[aria-pressed="true"] time[datetime="2027-01-01"]');
  await selectedEmptyAgendaDay.waitFor();
  await page.locator('.community-life__event-details time[datetime="2027-01-01"]').waitFor();
  assert.equal(await page.locator('.community-life__event-details .community-life__empty').innerText(), 'На этот день событий нет.');
  await page.getByRole('button', { name: 'Месяц' }).press('Enter');
  assert.equal(await page.locator('.community-life__calendar [data-date="2027-01-01"]').getAttribute('aria-pressed'), 'true');

  await page.locator('.community-life__period button').last().press('Enter');
  await page.getByRole('heading', { name: 'Февраль 2027' }).waitFor();
  await page.locator('.community-life__calendar [data-date="2027-02-28"]').focus();
  await page.keyboard.press('ArrowRight');
  await page.getByRole('heading', { name: 'Март 2027' }).waitFor();
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-date')), '2027-03-01');
  await page.keyboard.press('ArrowLeft');
  await page.getByRole('heading', { name: 'Февраль 2027' }).waitFor();
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-date')), '2027-02-28');

  for (const [locale, labels] of Object.entries({
    UK: { agenda: 'Перелік', month: 'Місяць', noDay: 'На цей день подій немає.' },
    EN: { agenda: 'Agenda', month: 'Month', noDay: 'No events on this day.' },
  })) {
    await page.getByRole('button', { name: locale, exact: true }).press('Enter');
    await page.locator('.community-life__period button').first().press('Enter');
    await page.locator('.community-life__period button').first().press('Enter');
    await page.locator('.community-life__calendar [data-date="2026-12-31"]').focus();
    await page.keyboard.press('ArrowRight');
    await page.locator('.community-life__calendar [data-date="2027-01-01"]').waitFor();
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-date')), '2027-01-01', `${locale} keeps focus across year boundary`);
    await page.getByRole('button', { name: labels.agenda, exact: true }).press('Enter');
    const selectedEmptyDay = page.locator('.calendar-agenda__day[aria-pressed="true"] time[datetime="2027-01-01"]');
    await selectedEmptyDay.waitFor();
    assert.equal(await page.locator('.community-life__event-details .community-life__empty').innerText(), labels.noDay);
    await page.getByRole('button', { name: labels.month, exact: true }).press('Enter');
    assert.equal(await page.locator('.community-life__calendar [data-date="2027-01-01"]').getAttribute('aria-pressed'), 'true');
    await page.locator('.community-life__period button').last().press('Enter');
    await page.locator('.community-life__calendar [data-date="2027-02-28"]').focus();
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-date')), '2027-03-01', `${locale} crosses February boundary`);
    await page.keyboard.press('ArrowLeft');
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-date')), '2027-02-28', `${locale} returns across February boundary`);
  }
  await page.getByRole('button', { name: 'RU', exact: true }).press('Enter');
  await page.goBack();
  await page.locator('main#home').waitFor();
  await eventLink().waitFor();

  // A server-side revocation between the feed display and the next transition
  // must not expose a cached event in Calendar.
  demo.fixture.setGrant({ active: false, revision: 'access-revoked' });
  await eventLink().click();
  await page.locator('main#calendar').waitFor();
  await page.locator('.community-life__empty').waitFor();
  assert.equal(await page.locator('.community-life__event-details .community-life__event').count(), 0);
  assert.equal(await page.getByText('Синтетическая встреча состава', { exact: true }).count(), 0);

  console.log(JSON.stringify({
    browser: 'Chromium', synthetic: true, eventDay: '2027-01-08',
    monthChanged: 'Dec 2026 -> Jan 2027', backRestoredHome: true,
    keyboardCrossedYearBoundary: true, emptyDayPreservedAcrossModes: true,
    keyboardCrossedFebruaryBoundary: true, keyboardLocales: ['ru', 'uk', 'en'],
    queryKeys: ['date'], noEntityIdentifier: true, revokedFeedShowsNoEvent: true,
  }));
} finally {
  await browser.close();
  await demo.close();
}
