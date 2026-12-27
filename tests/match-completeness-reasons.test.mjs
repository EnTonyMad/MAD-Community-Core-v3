import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { chromium } from 'playwright';
import { resolveChromiumExecutablePath } from './support/chromium-executable.mjs';

const rows = [
  { cardRef: 'synthetic-unknown-result', revision: 'r1', result: 'unknown', completeness: 'incomplete', composition: { status: 'unknown' } },
  { cardRef: 'synthetic-known-result', revision: 'r1', result: 'win', completeness: 'incomplete', matchFormat: '5v5' },
  { cardRef: 'synthetic-omitted-format', revision: 'r1', completeness: 'incomplete' },
];

const cards = {
  'synthetic-unknown-result': { revision: 'r1', result: 'unknown', completeness: 'incomplete', composition: { status: 'unknown' }, participants: [
    { side: null, kind: 'unknown' },
  ] },
  'synthetic-known-result': { revision: 'r1', result: 'win', completeness: 'incomplete', participants: [
    { side: 0, kind: 'member', statistics: {
      kills: 12, deaths: 8, assists: 3, damage: null, roundsPlayed: 16, headshotKills: 4, plusMinus: 4,
      kast: { status: 'unknown' }, rating: { status: 'unknown' }, accuracy: { status: 'unknown' },
    } },
    { side: null, kind: 'unknown' },
  ] },
};

async function startServer() {
  const webRoot = resolve(fileURLToPath(new URL('../apps/web/dist/', import.meta.url)));
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const json = value => { response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'private, no-store' }); response.end(JSON.stringify(value)); };
    if (url.pathname === '/api/matches') return json({ projectionContext: '00000000-0000-4000-8000-000000000081', items: rows, nextCursor: null });
    if (url.pathname.startsWith('/api/matches/')) {
      const cardRef = decodeURIComponent(url.pathname.slice('/api/matches/'.length));
      return cards[cardRef]
        ? json({ projectionContext: '00000000-0000-4000-8000-000000000081', ...cards[cardRef] })
        : json({ error: 'not_found' });
    }
    if (url.pathname === '/api/roster') return json({ projectionContext: '00000000-0000-4000-8000-000000000081', items: [] });
    if (url.pathname.startsWith('/api/')) return json({ error: 'unavailable' });
    let filename = resolve(webRoot, `.${decodeURIComponent(url.pathname === '/' ? '/public-preview.html' : url.pathname)}`);
    if (!filename.startsWith(`${webRoot}/`)) { response.writeHead(404).end(); return; }
    try { if ((await stat(filename)).isDirectory()) filename = join(filename, 'index.html'); }
    catch { response.writeHead(404).end(); return; }
    response.writeHead(200, { 'content-type': new Map([['.html', 'text/html; charset=utf-8'], ['.js', 'text/javascript; charset=utf-8'], ['.css', 'text/css; charset=utf-8']]).get(extname(filename)) ?? 'application/octet-stream' });
    response.end(await readFile(filename));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Synthetic Preview server did not bind');
  return { url: `http://127.0.0.1:${address.port}`, close: () => new Promise(done => server.close(done)) };
}

test('incomplete match cards explain only explicit unknowns in RU, UK and EN (synthetic projection)', { timeout: 60000 }, async t => {
  const server = await startServer();
  let browser;
  t.after(async () => { await browser?.close(); await server.close(); });
  const chromiumPath = resolveChromiumExecutablePath(chromium);
  browser = await chromium.launch({ headless: true, ...(chromiumPath ? { executablePath: chromiumPath } : {}) });
  const cases = [
    { locale: 'ru', result: 'исход неизвестен', composition: 'состав не подтверждён', metrics: 'часть доступной личной статистики неизвестна', details: 'Откройте карточку матча для доступных подробностей', format: 'формат неизвестен' },
    { locale: 'uk', result: 'результат невідомий', composition: 'склад не підтверджено', metrics: 'частина доступної особистої статистики невідома', details: 'Відкрийте картку матчу для доступних подробиць', format: 'формат невідомий' },
    { locale: 'en', result: 'outcome unknown', composition: 'line-up unconfirmed', metrics: 'some available player statistics are unknown', details: 'Open the match card for available details', format: 'format unknown' },
  ];
  for (const check of cases) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await context.addInitScript(locale => localStorage.setItem('mad.ui.locale', locale), check.locale);
    const page = await context.newPage();
    await page.goto(`${server.url}/public-preview.html#home`, { waitUntil: 'domcontentloaded' });
    const list = page.locator('.home-match-list');
    await list.getByText(check.result, { exact: false }).waitFor();
    const first = list.locator('.home-match').nth(0);
    assert.match(await first.innerText(), new RegExp(check.result, 'i'));
    assert.match(await first.innerText(), new RegExp(check.composition, 'i'));
    const second = await list.locator('.home-match').nth(1).innerText();
    assert.match(second, new RegExp(check.details, 'i'), 'the participant-free list offers a truthful details affordance');
    assert.doesNotMatch(second, new RegExp(check.metrics, 'i'), 'the list does not infer unknown player statistics');
    const third = await list.locator('.home-match').nth(2).innerText();
    assert.doesNotMatch(third, new RegExp(check.format, 'i'), 'an omitted format is not mislabeled as an explicit unknown');
    assert.match(JSON.stringify(rows[1]), /"result":"win"/);
    assert.equal('participants' in rows[1], false, 'the synthetic list response has the same participant-free shape as the real list projection');
    await list.locator('.home-match').nth(1).locator('a').click();
    await page.locator('#matches .match-completeness-reason').getByText(check.metrics, { exact: true }).waitFor();
    const expanded = await page.locator('#matches').innerText();
    assert.match(expanded, /win|победа|перемога/i, 'known outcome remains visible while permitted detail reports unknown metrics');
    const unknownDetails = cards['synthetic-unknown-result'].participants;
    assert.equal(unknownDetails[0].kind, 'unknown');
    assert.equal('statistics' in unknownDetails[0], false, 'restricted rows without projected statistics do not establish metric unknowns');
    await page.goto(`${server.url}/public-preview.html#home`, { waitUntil: 'domcontentloaded' });
    await page.locator('.home-match-list').waitFor();
    await page.locator('.home-match').nth(0).locator('a').click();
    const restrictedOnlyExpanded = page.locator('#matches .match-card.expanded').first();
    await restrictedOnlyExpanded.waitFor();
    assert.doesNotMatch(await restrictedOnlyExpanded.innerText(), new RegExp(check.metrics, 'i'), 'unknown outcome and restricted-only detail do not imply player metrics are unknown');
    assert.match(third, /incomplete|неполные|неповні/i);
    await context.close();
  }
});
