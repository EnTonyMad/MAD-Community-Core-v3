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
  // 00:30 on Dec 20 in Kyiv while UTC is still Dec 19. The response remains
  // an isolated Worker fixture; add authorized test rows to exercise ordering.
  await page.clock.install({ time: new Date('2026-12-19T22:30:00Z') });
  const timedEvents = [
    ['past-kyiv-day', '2026-12-19', '2026-12-19T23:55:00+02:00'],
    ['past-today', '2026-12-20', '2026-12-20T00:10:00+02:00'],
    ['second-future', '2026-12-20', '2026-12-20T02:00:00+02:00'],
    ['date-only', '2026-12-20', null],
    ['first-future', '2026-12-20', '2026-12-20T01:00:00+02:00'],
    ['next-day', '2026-12-21', '2026-12-21T09:00:00+02:00'],
  ].map(([key, date, time]) => ({
    key: `synthetic-${key}`, date,
    title: { ru: key, uk: `uk ${key}`, en: `en ${key}` },
    description: { ru: 'fixture', uk: 'fixture', en: 'fixture' },
    time: time ? { status: 'confirmed', value: time } : { status: 'unknown' },
  }));
  const homeRoute = '**/api/community-life/home';
  await page.route(homeRoute, async route => {
    const response = await route.fetch();
    const body = await response.json();
    body.calendar = { status: 'ready', items: timedEvents };
    await route.fulfill({ response, json: body });
  });
  await page.goto(`${demo.url}/#home`);

  const compactLinks = () => page.locator('.calendar-compact__link');
  await compactLinks().nth(2).waitFor();
  assert.equal(await compactLinks().count(), 3, 'the home widget stays capped at three authorized events');
  assert.deepEqual(await compactLinks().locator('h3').allTextContents(), ['first-future', 'second-future', 'date-only']);
  assert.deepEqual(await compactLinks().locator('span').allTextContents(), ['01:00', '02:00', 'Время неизвестно']);
  await page.getByRole('button', { name: 'UK', exact: true }).press('Enter');
  assert.deepEqual(await compactLinks().locator('h3').allTextContents(), ['uk first-future', 'uk second-future', 'uk date-only']);
  await page.getByRole('button', { name: 'EN', exact: true }).press('Enter');
  assert.deepEqual(await compactLinks().locator('h3').allTextContents(), ['en first-future', 'en second-future', 'en date-only']);
  assert.deepEqual(await compactLinks().locator('span').allTextContents(), ['01:00', '02:00', 'Time unknown']);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true, 'home has no horizontal overflow at mobile width');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('button', { name: 'RU', exact: true }).press('Enter');

  await page.unroute(homeRoute);
  await page.clock.setFixedTime(new Date('2026-12-20T12:00:00Z'));
  await page.reload();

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
    upcomingOrder: ['first-future', 'second-future', 'date-only'],
    pastTimedEventsExcluded: true, kyivUtcDateBoundary: true, cappedAtThree: true,
    localizedTitlesAndTimes: ['ru', 'uk', 'en'], mobileWidth: 390,
    monthChanged: 'Dec 2026 -> Jan 2027', backRestoredHome: true,
    keyboardCrossedYearBoundary: true, emptyDayPreservedAcrossModes: true,
    keyboardCrossedFebruaryBoundary: true, keyboardLocales: ['ru', 'uk', 'en'],
    queryKeys: ['date'], noEntityIdentifier: true, revokedFeedShowsNoEvent: true,
  }));
} finally {
  await browser.close();
  await demo.close();
}
