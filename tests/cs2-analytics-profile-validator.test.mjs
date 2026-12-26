import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { chromium } from 'playwright';
import { resolveChromiumExecutablePath } from './support/chromium-executable.mjs';

const projectionContext = '00000000-0000-4000-8000-000000000010';
const profiles = {
  'profile-alpha': {
    projectionContext,
    history: [{ cardRef: 'preview_match_opaque_alpha', date: { status: 'confirmed', precision: 'day', day: '2026-12-01' }, result: 'win', map: { status: 'confirmed', name: 'Synthetic Map' } }],
    statistics: statistics(12),
  },
  'profile-beta': {
    projectionContext,
    history: [{ cardRef: 'preview_match_opaque_beta', date: { status: 'confirmed', precision: 'day', day: '2026-12-02' }, result: 'loss', map: { status: 'confirmed', name: 'Synthetic Map' } }],
    statistics: statistics(7),
  },
  'profile-invalid-wdl': { projectionContext, statistics: { ...statistics(1), losses: 1 } },
  'profile-invalid-ratio': { projectionContext, statistics: { ...statistics(1), winPercent: { status: 'confirmed', numerator: Infinity, denominator: 1, coverage: 'complete' } } },
};
function statistics(matches) {
  return {
    matches, wins: 1, draws: 0, losses: matches - 1,
    kills: 18, deaths: 11, assists: 4, plusMinus: 7, plusMinusCoverage: 'complete',
    kd: { status: 'confirmed', numerator: 18, denominator: 11, coverage: 'complete' },
    adr: { status: 'unknown' }, headshotPercent: { status: 'unknown' },
    winPercent: { status: 'confirmed', numerator: 1, denominator: matches, coverage: 'incomplete' },
    kast: { status: 'unknown' }, rating: { status: 'unknown' }, accuracy: { status: 'unknown' },
    completeness: 'incomplete',
    wrapped: { eligibleMatches: matches, knownOutcomeMatches: matches, unknownOutcomeMatches: 0,
      confirmedOutcomes: { wins: 1, draws: 0, losses: matches - 1 }, winPercent: 100 / matches, coverage: 'unknown' },
  };
}

async function startServer() {
  const webRoot = resolve(fileURLToPath(new URL('../apps/web/dist/', import.meta.url)));
  const calls = [];
  const contentTypes = new Map([['.html', 'text/html; charset=utf-8'], ['.js', 'text/javascript; charset=utf-8'], ['.css', 'text/css; charset=utf-8'], ['.svg', 'image/svg+xml']]);
  const server = createServer(async (incoming, outgoing) => {
    const url = new URL(incoming.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/api/roster') {
      outgoing.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'private, no-store' });
      outgoing.end(JSON.stringify({ projectionContext, items: [
        { profileRef: 'profile-alpha', nickname: 'Alpha', role: 'Member' },
        { profileRef: 'profile-beta', nickname: 'Beta', role: 'Member' },
        { profileRef: 'profile-invalid-wdl', nickname: 'Invalid WDL', role: 'Member' },
        { profileRef: 'profile-invalid-ratio', nickname: 'Invalid ratio', role: 'Member' },
      ] }));
      return;
    }
    if (url.pathname.startsWith('/api/roster/profiles/')) {
      const profileRef = decodeURIComponent(url.pathname.slice('/api/roster/profiles/'.length));
      calls.push({ profileRef, period: url.searchParams.get('period') });
      const profile = profiles[profileRef];
      outgoing.writeHead(profile ? 200 : 404, { 'content-type': 'application/json', 'cache-control': 'private, no-store' });
      const body = JSON.stringify(profile ?? { error: 'not_found' });
      outgoing.end(profileRef === 'profile-invalid-ratio' ? body.replace('"numerator":null', '"numerator":1e400') : body);
      return;
    }
    if (url.pathname.startsWith('/api/')) {
      outgoing.writeHead(503, { 'content-type': 'application/json', 'cache-control': 'private, no-store' });
      outgoing.end('{"error":"unavailable"}');
      return;
    }
    let filename = resolve(webRoot, `.${decodeURIComponent(url.pathname === '/' ? '/cs2-analytics.html' : url.pathname)}`);
    if (!filename.startsWith(`${webRoot}/`)) { outgoing.writeHead(404); outgoing.end(); return; }
    try { if ((await stat(filename)).isDirectory()) filename = join(filename, 'index.html'); }
    catch { outgoing.writeHead(404); outgoing.end(); return; }
    outgoing.writeHead(200, { 'content-type': contentTypes.get(extname(filename)) ?? 'application/octet-stream' });
    outgoing.end(await readFile(filename));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Analytics test server did not bind');
  return { url: `http://127.0.0.1:${address.port}`, calls, close: () => new Promise(resolveClose => server.close(resolveClose)) };
}

test('CS2 analytics accepts the public Preview profile DTO for one and two all-time profiles', { timeout: 30000 }, async t => {
  const server = await startServer();
  let browser;
  t.after(async () => { await browser?.close(); await server.close(); });
  const chromiumPath = resolveChromiumExecutablePath(chromium);
  browser = await chromium.launch({ headless: true, ...(chromiumPath ? { executablePath: chromiumPath } : {}) });
  const page = await browser.newPage();
  await page.goto(`${server.url}/cs2-analytics.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('#analytics-player-a')?.disabled === false);
  await page.locator('#analytics-player-a').selectOption('profile-alpha');
  await page.locator('#analytics-player-b').selectOption('profile-beta');
  await page.getByRole('button', { name: 'Сравнить', exact: true }).click();
  await page.locator('.analytics-results').first().waitFor();
  assert.equal(server.calls.length, 2, 'two-player comparison fetched both authorized all-time profiles');
  assert.equal(await page.locator('.analytics-player-head strong').allInnerTexts().then(rows => rows.length), 2);
  assert.ok(await page.locator('.analytics-metric-grid .info-cell').count() > 0, 'the comparison metric grid is rendered');
  assert.match(await page.locator('.analytics-results').first().innerText(), /18\/11/, 'confirmed K/D values render while unknown fields stay unknown');

  await page.locator('#analytics-player-b').selectOption('');
  const beforeSingle = server.calls.length;
  await page.getByRole('button', { name: 'Показать статистику', exact: true }).click();
  await page.locator('.analytics-results').first().waitFor();
  assert.equal(server.calls.length, beforeSingle + 1, 'one-player view fetched only the selected authorized profile');
  assert.equal(await page.locator('#analytics-results-heading').innerText(), 'Статистика игрока');
  assert.match(await page.locator('.analytics-results').first().innerText(), /18\/11/);

  for (const [index, invalidRef] of ['profile-invalid-wdl', 'profile-invalid-ratio'].entries()) {
    if (index > 0) {
      await page.reload();
      await page.waitForFunction(() => document.querySelector('#analytics-player-a')?.disabled === false);
    }
    await page.locator('#analytics-player-a').selectOption(invalidRef);
    await page.getByRole('button', { name: 'Показать статистику', exact: true }).click();
    await page.getByText('Не удалось проверить выбранные профили. Повторите запрос.', { exact: true }).waitFor();
    assert.equal(await page.locator('.analytics-results').count(), 0, `invalid projection ${invalidRef} is rejected without rendering metrics`);
  }
});
