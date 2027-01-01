import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { chromium } from 'playwright';
import { resolveChromiumExecutablePath } from './support/chromium-executable.mjs';

const projectionContext = '00000000-0000-4000-8000-000000000092';
const cardRef = `preview-match-${'9'.repeat(64)}`;
const profileRef = `preview-${'8'.repeat(64)}`;
const webRoot = resolve(fileURLToPath(new URL('../apps/web/dist/', import.meta.url)));

const confirmedStats = {
  kills: 18, deaths: 12, assists: 6, damage: 3060, roundsPlayed: 40, headshotKills: 8,
  plusMinus: 6, kast: { status: 'confirmed', numerator: 32, denominator: 40, coverage: 'complete' },
  rating: { status: 'confirmed', value: 1.15, coverage: 'complete' },
  accuracy: { status: 'confirmed', numerator: 57, denominator: 80, coverage: 'complete' },
  sAccPercent: 71.2,
};
const unknownStats = {
  kills: null, deaths: null, assists: null, damage: null, roundsPlayed: null, headshotKills: null,
  plusMinus: null, kast: { status: 'unknown' }, rating: { status: 'unknown' }, accuracy: { status: 'unknown' },
};
const detail = {
  projectionContext,
  revision: 'synthetic-detail-r1',
  result: 'win',
  completeness: 'incomplete',
  map: { status: 'confirmed', name: 'de_vertigo' },
  matchDate: { status: 'confirmed', precision: 'date-time', instant: '2026-11-24T01:19:00Z' },
  score: { status: 'confirmed', sides: [{ score: 13 }, { score: 4 }], madSide: 0 },
  composition: { status: 'unknown' },
  participants: [
    { side: 0, kind: 'member', matchNickname: 'Historical Fixture', currentMadNickname: 'Current Fixture', organizationRole: 'Member', profileRef, statistics: confirmedStats },
    { side: 0, kind: 'member', matchNickname: 'Second Fixture', currentMadNickname: 'Second Fixture', organizationRole: 'Member', profileRef: `preview-${'7'.repeat(64)}`, statistics: unknownStats },
    { side: 1, kind: 'member', matchNickname: 'Third Fixture', currentMadNickname: null, organizationRole: 'Member', profileRef: `preview-${'6'.repeat(64)}`, statistics: confirmedStats },
    { side: null, kind: 'unknown', matchNickname: 'Unknown Fixture', currentMadNickname: null, organizationRole: null },
  ],
};

async function startServer() {
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const json = (status, value) => {
      response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'private, no-store' });
      response.end(JSON.stringify(value));
    };
    if (url.pathname === '/api/matches/coverage') return json(200, {
      canonicalMatches: 1, canonicalIncompleteMatches: 1, quarantinedMatches: 2,
      eligibleMatches: 0, unknownScopeMatches: 1, coverage: 'incomplete',
    });
    if (url.pathname === '/api/matches') return json(200, {
      projectionContext,
      items: [{ cardRef, revision: 'synthetic-list-r1', result: 'win', completeness: 'incomplete',
        map: detail.map, matchDate: detail.matchDate, score: detail.score }],
      nextCursor: null,
    });
    if (url.pathname === `/api/matches/${cardRef}`) return json(200, detail);
    if (url.pathname.startsWith(`/api/matches/profiles/${profileRef}`)) return json(200, {
      projectionContext, nickname: 'Current Fixture', role: 'Member',
    });
    if (url.pathname.startsWith('/api/')) return json(503, { error: 'unavailable' });

    let filename = resolve(webRoot, `.${decodeURIComponent(url.pathname === '/' ? '/public-preview.html' : url.pathname)}`);
    if (!filename.startsWith(`${webRoot}/`)) { response.writeHead(404); response.end(); return; }
    try { if ((await stat(filename)).isDirectory()) filename = join(filename, 'index.html'); }
    catch { response.writeHead(404); response.end(); return; }
    const mime = new Map([
      ['.html', 'text/html; charset=utf-8'], ['.js', 'text/javascript; charset=utf-8'],
      ['.css', 'text/css; charset=utf-8'], ['.svg', 'image/svg+xml'], ['.png', 'image/png'],
    ]).get(extname(filename)) ?? 'application/octet-stream';
    response.writeHead(200, { 'content-type': mime });
    response.end(await readFile(filename));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Synthetic match fixture server did not bind');
  return { url: `http://127.0.0.1:${address.port}`, close: () => new Promise(resolveClose => server.close(resolveClose)) };
}

test('historical match detail stays compact and preserves metrics, profile return focus, coverage and mobile scroll (synthetic fixture)', { timeout: 30000 }, async t => {
  const server = await startServer();
  let browser;
  t.after(async () => { await browser?.close(); await server.close(); });
  const executablePath = resolveChromiumExecutablePath(chromium);
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  const page = await browser.newPage({ viewport: { width: 1365, height: 900 } });
  let coverageReads = 0;
  await page.route('**/api/matches/coverage', route => ++coverageReads === 1
    ? route.fulfill({ status: 503, body: '' })
    : route.continue());
  await page.goto(`${server.url}/public-preview.html#matches`, { waitUntil: 'domcontentloaded' });

  const coverage = page.locator('.archive-coverage-panel');
  const retryCoverage = coverage.getByRole('button', { name: 'Повторить', exact: true });
  await retryCoverage.click();
  await coverage.getByText('1', { exact: true }).first().waitFor();
  assert.equal(coverageReads, 2);
  assert.equal(await retryCoverage.count(), 0);
  assert.match(await coverage.innerText(), /Доступны в архиве \(неполные\)\s+1/);
  assert.match(await coverage.innerText(), /В карантине \(не в архиве\)\s+2/);
  assert.match(await coverage.innerText(), /Подтверждены для строгой CS2 5×5\s+0/);
  assert.match(await coverage.innerText(), /2 записей в карантине исключены/);
  assert.match(await coverage.innerText(), /строгая статистика CS2 5×5 не подтверждена для 1 записей/i);
  assert.match(await coverage.innerText(), /полнота архива неизвестна/i);
  assert.doesNotMatch(await coverage.innerText(), /D1|read-only|statisticalScope/);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await coverage.locator('.archive-coverage-grid').evaluate(element => getComputedStyle(element).gridTemplateColumns.split(' ').length), 3,
    'mobile archive coverage keeps its three compact columns');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true,
    'mobile archive coverage does not add horizontal overflow');
  await page.setViewportSize({ width: 1365, height: 900 });

  const card = page.locator('article.match-card').filter({ hasText: 'de_vertigo' });
  await card.waitFor();
  await card.getByRole('button', { name: 'Открыть сведения', exact: true }).click();
  assert.match(await card.innerText(), /13 : 4/);
  assert.match(await card.innerText(), /Победа/);
  assert.match(await card.innerText(), /Неполные данные/);
  const composition = card.getByRole('status');
  await composition.getByText('Состав не подтверждён', { exact: true }).waitFor();
  assert.equal(await card.locator('.composition-info-grid').count(), 0, 'unknown composition uses a short inline status, not a full-width stat cell');
  const table = card.locator('.player-stats-table');
  await table.getByText('Historical Fixture', { exact: true }).waitFor();
  assert.match(await table.innerText(), /Current Fixture/);
  assert.match(await table.innerText(), /Member/);
  assert.match(await table.innerText(), /Сторона 1/);
  assert.match(await table.innerText(), /Сторона 2/);
  assert.match(await table.locator('tbody tr').nth(3).innerText(), /—/, 'unknown side remains unknown');
  assert.match(await table.innerText(), /18\/12\/6/);
  assert.match(await table.innerText(), /76\.5/);
  assert.match(await table.innerText(), /44\.4%/);
  assert.match(await table.innerText(), /80\.0%/);
  assert.match(await table.innerText(), /1\.15/);
  assert.match(await table.innerText(), /71\.2%/);
  assert.match(await table.locator('tbody tr').nth(1).innerText(), /—/, 'unconfirmed participant metrics remain unknown, not zero');
  const profileTrigger = card.getByRole('button', { name: 'Открыть профиль: Historical Fixture', exact: true });
  assert.equal(await profileTrigger.count(), 1);
  await profileTrigger.focus();
  await profileTrigger.press('Enter');
  await page.getByRole('heading', { name: 'Current Fixture', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Вернуться к матчу', exact: true }).click();
  await page.waitForFunction(expectedRef => {
    const active = document.activeElement;
    return active instanceof HTMLButtonElement && active.dataset.profileTriggerCard === expectedRef;
  }, cardRef);
  await page.screenshot({ path: '/tmp/mad-match-detail-compact-desktop.png', fullPage: true });

  for (const [locale, unknownCopy, coverageCopy, opponentLabel] of [
    ['UK', 'Склад не підтверджено', 'повнота архіву невідома', 'Суперник'],
    ['EN', 'Line-up not confirmed', 'archive completeness is unknown', 'Opponent'],
    ['RU', 'Состав не подтверждён', 'полнота архива неизвестна', 'Соперник'],
  ]) {
    await page.getByRole('button', { name: locale, exact: true }).click();
    await card.getByRole('status').getByText(unknownCopy, { exact: true }).waitFor();
    assert.match((await coverage.innerText()).toLocaleLowerCase(), new RegExp(coverageCopy, 'i'));
    assert.match(await card.locator('.match-score').innerText(), new RegExp(`MAD 13 : 4 ${opponentLabel}`));
  }

  detail.score = { status: 'confirmed', sides: [{ score: 1 }, { score: 9 }], madSide: 1 };
  await page.reload({ waitUntil: 'domcontentloaded' });
  const reversedCard = page.locator('article.match-card').filter({ hasText: 'de_vertigo' });
  await reversedCard.getByRole('button', { name: 'Открыть сведения', exact: true }).click();
  assert.match(await reversedCard.locator('.match-score').innerText(), /MAD 9 : 1 Соперник/, 'explicit second-side orientation moves MAD first and labels both sides');

  detail.score = { status: 'confirmed', sides: [{ score: 1 }, { score: 9 }] };
  await page.reload({ waitUntil: 'domcontentloaded' });
  const unorientedCard = page.locator('article.match-card').filter({ hasText: 'de_vertigo' });
  await unorientedCard.getByRole('button', { name: 'Открыть сведения', exact: true }).click();
  for (const [locale, message, result] of [
    ['UK', 'Рахунок без прив’язки до сторони MAD', 'Перемога'],
    ['EN', 'Score is not assigned to a confirmed MAD side', 'Win'],
    ['RU', 'Счёт без привязки к стороне MAD', 'Победа'],
  ]) {
    await page.getByRole('button', { name: locale, exact: true }).click();
    assert.match(await unorientedCard.locator('.match-score').innerText(), /1 : 9/, 'raw side order is preserved when MAD orientation is unknown');
    await unorientedCard.getByText(message, { exact: true }).waitFor();
    assert.match(await unorientedCard.locator('.match-result[data-result]').innerText(), new RegExp(result), 'match result remains independent of score orientation');
  }
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true, `page has no horizontal overflow at ${width}px`);
    const scroller = card.locator('.player-table-scroll');
    assert.equal(await scroller.evaluate(element => element.clientWidth <= element.parentElement.clientWidth), true, `participant table remains contained at ${width}px`);
    assert.equal(await scroller.evaluate(element => element.scrollWidth > element.clientWidth), true, `wide metrics remain available in a local table scroller at ${width}px`);
    assert.equal(await scroller.evaluate(element => {
      const action = element.querySelector('[data-profile-trigger="0"]');
      return !!action && action.getBoundingClientRect().right <= element.getBoundingClientRect().right + 1;
    }), true, `profile action remains visible without horizontal scrolling at ${width}px`);
    if (width === 320) await page.screenshot({ path: '/tmp/mad-match-detail-compact-320.png', fullPage: true });
  }
});
