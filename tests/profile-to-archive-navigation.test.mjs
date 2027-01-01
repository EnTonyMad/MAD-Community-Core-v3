import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { resolveChromiumExecutablePath } from './support/chromium-executable.mjs';
import { isOpaqueCardRef } from '../apps/web/src/match-projection.ts';
import { isRosterProfile } from '../apps/web/src/roster-projection.ts';

const VALID_CTX = '11111111-2222-4333-8444-555555555555';
const PAGE1_CARD_REF = `preview-match-${'1'.repeat(64)}`;
const OFF_PAGE_CARD_REF = `preview-match-${'2'.repeat(64)}`;
const DENIED_CARD_REF = `preview-match-${'3'.repeat(64)}`;
const PROFILE_REF = `preview-${'a'.repeat(64)}`;
const DIST_DIR = resolve('apps/web/dist');
const EXPECTED_BUILD_SHA = process.env.MAD_PREVIEW_BUILD_SHA ?? execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const EXPECTED_BUILD_DATE = process.env.MAD_PREVIEW_BUILD_DATE ?? '2026-12-27T00:00:00Z';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
};

test('profile history cardRef validation accepts exact opaque ref and missing ref while denying unsafe/invalid refs', () => {
  assert.equal(isOpaqueCardRef(OFF_PAGE_CARD_REF), true);
  assert.equal(isOpaqueCardRef(''), false);
  assert.equal(isOpaqueCardRef('   '), false);
  assert.equal(isOpaqueCardRef('match:73759741'), false);
  assert.equal(isOpaqueCardRef('../private/path'), false);
  assert.equal(isOpaqueCardRef('a/b/c'), false);
  assert.equal(isOpaqueCardRef('x'.repeat(129)), false);

  assert.equal(isRosterProfile({
    projectionContext: VALID_CTX,
    history: [
      {
        cardRef: OFF_PAGE_CARD_REF,
        date: { status: 'confirmed', precision: 'day', day: '2026-11-23' },
        result: 'win',
        map: { status: 'confirmed', name: 'de_vertigo' },
      },
    ],
  }), true);

  assert.equal(isRosterProfile({
    projectionContext: VALID_CTX,
    history: [
      {
        date: { status: 'confirmed', precision: 'day', day: '2026-11-23' },
        result: 'unknown',
        map: { status: 'unknown' },
      },
    ],
  }), true);

  for (const badRef of ['cstracker:73759741', 'private/match.json', '../escape', 'has space', '']) {
    assert.equal(isRosterProfile({
      projectionContext: VALID_CTX,
      history: [
        {
          cardRef: badRef,
          date: { status: 'confirmed', precision: 'day', day: '2026-11-23' },
          result: 'win',
          map: { status: 'confirmed', name: 'de_vertigo' },
        },
      ],
    }), false);
  }
});

test('roster-to-archive navigation waits for fresh list projection, opens off-page card, and clears stale state on 403', async () => {
  const events = [];
  let denyRosterProfile = false;
  let hangNextRosterProfile = false;
  const profileQueries = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const path = url.pathname;
    if (path === '/api/roster') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        projectionContext: VALID_CTX,
        items: [
          ...Array.from({ length: 28 }, (_, index) => ({ profileRef: `preview-${String(index + 1).padStart(64, '0')}`, nickname: `Synthetic ${index + 1}`, role: 'Member' })),
          { profileRef: PROFILE_REF, nickname: 'PlayerOne', role: 'Member' },
        ],
      }));
      return;
    }
    if (path.startsWith(`/api/roster/profiles/${PROFILE_REF}`)) {
      profileQueries.push(new URL(req.url ?? '/', 'http://127.0.0.1').searchParams);
      if (hangNextRosterProfile) {
        hangNextRosterProfile = false;
        await new Promise(resolvePromise => res.once('close', resolvePromise));
        return;
      }
      if (denyRosterProfile) {
        res.writeHead(403, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'restricted' }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        projectionContext: VALID_CTX,
        nickname: 'PlayerOne',
        role: 'Member',
        history: [
          ...Array.from({ length: 25 }, (_, index) => ({
            date: { status: 'confirmed', precision: 'day', day: `2026-11-${String(1 + index).padStart(2, '0')}` },
            result: 'unknown', map: { status: 'unknown' },
          })),
          { cardRef: OFF_PAGE_CARD_REF, date: { status: 'confirmed', precision: 'day', day: '2026-10-31' }, result: 'win', map: { status: 'confirmed', name: 'de_vertigo' } },
          { cardRef: DENIED_CARD_REF, date: { status: 'confirmed', precision: 'day', day: '2026-10-30' }, result: 'loss', map: { status: 'confirmed', name: 'de_mirage' } },
          { date: { status: 'unknown' }, result: 'unknown', map: { status: 'unknown' } },
        ],
      }));
      return;
    }
    if (path === '/api/matches') {
      events.push('list');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        projectionContext: VALID_CTX,
        items: [
          {
            cardRef: PAGE1_CARD_REF,
            revision: 'rev-1',
            result: 'loss',
            completeness: 'incomplete',
            map: { status: 'confirmed', name: 'de_nuke' },
            matchDate: { status: 'confirmed', precision: 'day', day: '2026-11-24' },
            score: { status: 'confirmed', sides: [{ score: 8 }, { score: 13 }] },
          },
        ],
        nextCursor: 'cursor-page-2',
      }));
      return;
    }
    if (path === `/api/matches/${OFF_PAGE_CARD_REF}`) {
      events.push('card:off-page');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        projectionContext: VALID_CTX,
        revision: 'rev-2',
        result: 'win',
        completeness: 'incomplete',
        map: { status: 'confirmed', name: 'de_vertigo' },
        matchDate: { status: 'confirmed', precision: 'day', day: '2026-11-23' },
        score: { status: 'confirmed', sides: [{ score: 13 }, { score: 4 }] },
        participants: [
          { side: null, kind: 'member', matchNickname: 'PlayerOne', profileRef: PROFILE_REF },
        ],
      }));
      return;
    }
    if (path === `/api/matches/${DENIED_CARD_REF}`) {
      events.push('card:denied');
      res.writeHead(403, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'restricted' }));
      return;
    }
    if (path.startsWith('/api/')) {
      res.writeHead(503, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'unavailable' }));
      return;
    }
    const filePath = path === '/' ? join(DIST_DIR, 'index.html') : join(DIST_DIR, path.slice(1));
    try {
      const content = await readFile(filePath);
      res.writeHead(200, { 'content-type': MIME[extname(filePath)] ?? 'application/octet-stream' });
      res.end(content);
    } catch {
      res.writeHead(404);
      res.end('Not found');
    }
  });

  await new Promise(resolvePromise => server.listen(0, '127.0.0.1', resolvePromise));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const browser = await chromium.launch({ executablePath: resolveChromiumExecutablePath(), headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.goto(`${baseUrl}/#roster`, { waitUntil: 'networkidle' });
    await page.locator('.match-list--roster .match-card').first().waitFor({ state: 'visible' });
    assert.equal(await page.locator('.match-list--roster .match-card').count(), 29);
    const desktopColumns = await page.locator('.match-list--roster').evaluate(node => getComputedStyle(node).gridTemplateColumns.split(' ').length);
    assert.ok(desktopColumns >= 2);
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 844 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true, `no horizontal overflow at ${width}px`);
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`${baseUrl}/#matches`, { waitUntil: 'networkidle' });
    await page.getByRole('searchbox', { name: /Поиск по карте|Search map|Пошук мапи/i }).fill('de_nuke');
    await page.locator('.archive-filters select').last().selectOption('loss');
    await page.getByText(/Совпадений среди загруженных матчей: 1 из 1|Matches among loaded records: 1 of 1|Збігів серед завантажених матчів: 1 з 1/i).waitFor();
    await page.goto(`${baseUrl}/#roster`, { waitUntil: 'networkidle' });
    await page.getByRole('searchbox', { name: /Поиск по текущему нику|Search current nickname|Пошук за поточним ніком/i }).fill('PlayerOne');
    await page.getByRole('button', { name: /Открыть профиль|Open profile|Відкрити профіль/i }).click();
    await page.getByRole('status').filter({ hasText: /25 из 28|25 of 28|25 із 28/i }).waitFor();
    assert.equal(await page.locator('.profile-history-link').count(), 0);
    assert.equal(await page.locator('.profile-history-list li').count(), 25);
    await page.getByRole('button', { name: /Показать все матчи: 28|Show all 28 matches|Показати всі матчі: 28/i }).click();
    await page.waitForSelector(`[data-history-card-ref="${OFF_PAGE_CARD_REF}"]`);

    // Expanding exposes every authorized history row; the unknown row stays noninteractive.
    const buttons = await page.locator('.profile-history-link').count();
    assert.equal(buttons, 2);
    assert.equal(await page.locator('.profile-history-list li').count(), 28);
    assert.match(await page.locator('.profile-history-list').textContent() ?? '', /Исход неизвестен|Outcome unknown|Результат невідомий/i);

    // The roster's own back action restores focus to the filtered profile trigger.
    await page.getByRole('button', { name: /Вернуться к ростеру|Return to roster|Повернутися до ростеру/i }).click();
    await page.waitForFunction(() => document.activeElement?.getAttribute('data-roster-profile-trigger') === '0');
    await page.getByRole('button', { name: /Открыть профиль|Open profile|Відкрити профіль/i }).click();
    await page.getByRole('button', { name: /Показать все матчи: 28|Show all 28 matches|Показати всі матчі: 28/i }).click();
    await page.waitForSelector(`[data-history-card-ref="${OFF_PAGE_CARD_REF}"]`);

    // Click off-page history match: must reload list FIRST, then fetch exact off-page card.
    await page.locator(`[data-history-card-ref="${OFF_PAGE_CARD_REF}"]`).click();
    await page.waitForSelector('#details-direct');
    const directText = await page.locator('#summary-direct').textContent();
    assert.match(directText ?? '', /de_vertigo/i);
    await page.getByRole('status', { name: 'Выбранный матч' }).filter({ hasText: 'Выбранный матч открыт отдельно; он не входит в текущий список результатов.' }).waitFor();
    assert.match(await page.locator('.match-count').innerText(), /^Совпадений среди загруженных матчей: 1 из 1$/,
      'opening the separately selected match does not increment the saved filter result count');
    assert.deepEqual(events.slice(-2), ['list', 'card:off-page']);

    // Now navigate back to roster and click denied (403) match: stale card details must be cleared.
    await page.goto(`${baseUrl}/#roster`, { waitUntil: 'networkidle' });
    await page.getByRole('searchbox', { name: /Поиск по текущему нику|Search current nickname|Пошук за поточним ніком/i }).fill('PlayerOne');
    await page.getByRole('button', { name: /Открыть профиль|Open profile|Відкрити профіль/i }).click();
    await page.getByRole('button', { name: /Показать все матчи: 28|Show all 28 matches|Показати всі матчі: 28/i }).click();
    await page.waitForSelector(`[data-history-card-ref="${DENIED_CARD_REF}"]`);
    await page.locator(`[data-history-card-ref="${DENIED_CARD_REF}"]`).click();
    await page.waitForSelector('.state-card');
    assert.equal(await page.locator('#details-direct').count(), 0);
    assert.equal(events.includes('card:denied'), true);

    // A profile revocation clears the previously authorized history projection.
    await page.goto(`${baseUrl}/#roster`, { waitUntil: 'networkidle' });
    await page.getByRole('searchbox', { name: /Поиск по текущему нику|Search current nickname|Пошук за поточним ніком/i }).fill('PlayerOne');
    await page.getByRole('button', { name: /Открыть профиль|Open profile|Відкрити профіль/i }).click();
    await page.getByRole('button', { name: /Показать все матчи: 28|Show all 28 matches|Показати всі матчі: 28/i }).click();
    await page.getByLabel(/Период статистики|Statistics period/i).selectOption('current-year');
    await page.locator('.profile-history-list').waitFor();
    await page.getByLabel(/Охват|Scope|Охоплення/i).selectOption('historical');
    await page.locator('.profile-history-list').waitFor();
    hangNextRosterProfile = true;
    await page.getByLabel(/Охват|Scope|Охоплення/i).selectOption('strict');
    await page.getByText(/Не удалось загрузить профиль|Could not load profile|Не вдалося завантажити профіль/i).waitFor({ timeout: 15_000 });
    assert.equal(await page.locator('.profile-history-list').count(), 0, 'a timed-out protected profile read leaves no stale history visible');
    assert.equal(await page.getByLabel(/Период статистики|Statistics period/i).inputValue(), 'current-year', 'timeout keeps the selected period for a deliberate retry');
    assert.equal(await page.getByLabel(/Охват|Scope|Охоплення/i).inputValue(), 'strict', 'timeout keeps the selected statistics scope for a deliberate retry');
    assert.equal(profileQueries.at(-1)?.get('period'), 'current-year');
    assert.equal(profileQueries.at(-1)?.get('scope'), 'strict');
    await page.getByRole('alert').getByRole('button', { name: /Повторить чтение профиля|Retry profile read|Повторити читання профілю/i }).click();
    await page.locator('.profile-history-list').waitFor();
    assert.equal(profileQueries.at(-1)?.get('period'), 'current-year', 'manual retry keeps the selected period');
    assert.equal(profileQueries.at(-1)?.get('scope'), 'strict', 'manual retry keeps the selected scope');
    denyRosterProfile = true;
    await page.getByLabel(/Охват|Scope|Охоплення/i).selectOption('all');
    await page.getByText(/Доступ к ростеру запрещён|Profile unavailable|Профіль недоступний/i).waitFor();
    assert.equal(await page.locator('.profile-history-list').count(), 0);
  } finally {
    await browser.close();
    server.close();
  }
});

test('public Preview chrome localizes its access notice and keeps information surfaces flat at narrow widths', async () => {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/api/matches') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        projectionContext: VALID_CTX,
        items: [{
          cardRef: PAGE1_CARD_REF,
          revision: 'synthetic-r1',
          result: 'win',
          completeness: 'incomplete',
          map: { status: 'confirmed', name: 'de_nuke' },
          matchDate: { status: 'confirmed', precision: 'day', day: '2026-11-24' },
          score: { status: 'confirmed', sides: [{ score: 13 }, { score: 4 }] },
        }],
        nextCursor: null,
      }));
      return;
    }
    if (url.pathname.startsWith('/api/')) {
      res.writeHead(503, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'unavailable' }));
      return;
    }
    const filePath = url.pathname === '/' ? join(DIST_DIR, 'public-preview.html') : join(DIST_DIR, url.pathname.slice(1));
    try {
      const content = await readFile(filePath);
      res.writeHead(200, { 'content-type': MIME[extname(filePath)] ?? 'application/octet-stream' });
      res.end(content);
    } catch {
      res.writeHead(404);
      res.end('Not found');
    }
  });

  await new Promise(resolvePromise => server.listen(0, '127.0.0.1', resolvePromise));
  const { port } = server.address();
  const browser = await chromium.launch({ executablePath: resolveChromiumExecutablePath(), headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'networkidle' });
    await page.locator('.match-card').waitFor();
    const banner = page.locator('.public-preview-banner');
    await page.waitForFunction(() => document.querySelector('.public-preview-banner')?.textContent?.startsWith('ПУБЛИЧНЫЙ PREVIEW'));
    assert.equal(await banner.getAttribute('lang'), 'ru');
    assert.equal((await page.locator('.page-heading h1').textContent())?.trim(), 'Архив матчей');
    assert.match(await banner.textContent() ?? '', /^ПУБЛИЧНЫЙ PREVIEW · MAD 3\.0 v0\.1 Preview ·/);
    assert.match(await banner.textContent() ?? '', /v0\.1.*основа данных.*гостевой доступ.*административные функции закрыты/i);

    const buildIdentity = `Build SHA ${EXPECTED_BUILD_SHA} · ${EXPECTED_BUILD_DATE} UTC`;
    assert.equal((await page.locator('.public-preview-build').textContent())?.trim(), buildIdentity);
    await page.getByRole('button', { name: 'UK' }).click();
    await page.waitForFunction(() => document.querySelector('.public-preview-banner')?.textContent?.startsWith('Публічний Preview'));
    assert.equal(await banner.getAttribute('lang'), 'uk');
    assert.match(await banner.textContent() ?? '', /^Публічний Preview · MAD 3\.0 v0\.1 Preview ·.*основа даних.*гостьовий доступ.*адміністративні функції закриті/i);
    assert.equal((await page.locator('.public-preview-build').textContent())?.trim(), buildIdentity);
    await page.getByRole('button', { name: 'EN' }).click();
    await page.waitForFunction(() => document.querySelector('.public-preview-banner')?.textContent?.startsWith('Public Preview'));
    assert.equal(await banner.getAttribute('lang'), 'en');
    assert.match(await banner.textContent() ?? '', /^Public Preview · MAD 3\.0 v0\.1 Preview ·.*data foundation.*guest access.*administrative features are closed/i);
    assert.equal((await page.locator('.public-preview-build').textContent())?.trim(), buildIdentity);

    const passiveAndActionStyles = await page.evaluate(() => {
      const style = selector => {
        const element = document.querySelector(selector);
        return element ? getComputedStyle(element) : null;
      };
      const pageHeading = style('#root .page-heading');
      const panel = style('#root .matches-panel');
      const sectionHeading = style('#root .panel-head');
      const matchCard = style('#root .match-card');
      const action = style('#root .details-button');
      const navigation = style('#root .nav-button');
      return {
        passiveBackgrounds: [pageHeading?.backgroundImage, panel?.backgroundImage, sectionHeading?.backgroundImage, matchCard?.backgroundImage],
        passiveShadows: [pageHeading?.boxShadow, panel?.boxShadow, sectionHeading?.boxShadow, matchCard?.boxShadow],
        actionBackground: action?.backgroundImage,
        navigationBackground: navigation?.backgroundImage,
      };
    });
    assert.deepEqual(passiveAndActionStyles.passiveBackgrounds, ['none', 'none', 'none', 'none']);
    assert.deepEqual(passiveAndActionStyles.passiveShadows, ['none', 'none', 'none', 'none']);
    assert.notEqual(passiveAndActionStyles.actionBackground, 'none');
    assert.notEqual(passiveAndActionStyles.navigationBackground, 'none');

    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 844 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true, `no horizontal overflow at ${width}px`);
    }
  } finally {
    await browser.close();
    server.close();
  }
});
