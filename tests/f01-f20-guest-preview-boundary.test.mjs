import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { chromium } from 'playwright';
import { resolveChromiumExecutablePath } from './support/chromium-executable.mjs';

const contentTypes = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.woff2', 'font/woff2'],
]);

async function startPublicPreviewServer() {
  const webRoot = resolve(fileURLToPath(new URL('../apps/web/dist/', import.meta.url)));
  const protectedRequests = [];
  const publicRequests = [];
  const discordRequests = [];
  let delayNextMatchResponse = false;
  let delayedMatchRequestStarted = false;
  let delayedMatchResponseCompleted = false;
  let releaseDelayedMatchResponse;

  const server = createServer(async (incoming, outgoing) => {
    const url = new URL(incoming.url ?? '/', 'http://127.0.0.1');
    if (url.pathname.startsWith('/api/discord')) discordRequests.push(`${incoming.method} ${url.pathname}`);
    if (url.pathname.startsWith('/api/community-life/')) {
      protectedRequests.push(`${incoming.method} ${url.pathname}`);
      outgoing.writeHead(503, { 'content-type': 'application/json', 'cache-control': 'private, no-store' });
      outgoing.end('{"error":"unavailable"}');
      return;
    }
    if (url.pathname === '/api/matches') {
      publicRequests.push(url.pathname);
      if (delayNextMatchResponse) {
        delayNextMatchResponse = false;
        delayedMatchRequestStarted = true;
        await new Promise(resolveDelay => { releaseDelayedMatchResponse = resolveDelay; });
        delayedMatchResponseCompleted = true;
      }
      outgoing.writeHead(200, { 'content-type': 'application/json' });
      outgoing.end(JSON.stringify({
        projectionContext: '00000000-0000-4000-8000-000000000001',
        items: [{
          cardRef: 'opaque-preview-card-1',
          revision: 'rev-1',
          matchDate: { status: 'confirmed', precision: 'date-time', instant: '2026-12-20T18:00:00Z' },
          map: { status: 'confirmed', name: 'de_mirage' },
          result: 'unknown',
          score: { status: 'unknown' },
          completeness: 'incomplete',
        }],
        nextCursor: null,
      }));
      return;
    }
    if (url.pathname === '/api/matches/summary') {
      publicRequests.push(url.pathname);
      outgoing.writeHead(200, { 'content-type': 'application/json' });
      outgoing.end(JSON.stringify({
        eligibleMatches: 0,
        wins: 0,
        losses: 0,
        draws: 0,
        unknownOutcomes: 0,
      }));
      return;
    }
    if (url.pathname === '/api/roster') {
      publicRequests.push(url.pathname);
      outgoing.writeHead(200, { 'content-type': 'application/json' });
      outgoing.end(JSON.stringify({
        projectionContext: '00000000-0000-4000-8000-000000000002',
        items: [{
          profileRef: 'member-alpha',
          nickname: 'AlphaPlayer',
          role: 'MAD Core',
        }],
      }));
      return;
    }
    if (url.pathname.startsWith('/api/')) {
      outgoing.writeHead(503, { 'content-type': 'application/json' });
      outgoing.end('{"error":"unavailable"}');
      return;
    }
    const requested = decodeURIComponent(url.pathname === '/' ? '/public-preview.html' : url.pathname);
    let filename = resolve(webRoot, `.${requested}`);
    if (!filename.startsWith(`${webRoot}${process.platform === 'win32' ? '\\' : '/'}`)) {
      outgoing.writeHead(404);
      outgoing.end();
      return;
    }
    try {
      if ((await stat(filename)).isDirectory()) filename = join(filename, 'public-preview.html');
    } catch {
      filename = join(webRoot, 'public-preview.html');
    }
    outgoing.writeHead(200, {
      'content-type': contentTypes.get(extname(filename)) ?? 'application/octet-stream',
      'x-content-type-options': 'nosniff',
    });
    outgoing.end(await readFile(filename));
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Static server did not bind');
  return {
    url: `http://127.0.0.1:${address.port}`,
    protectedRequests,
    publicRequests,
    discordRequests,
    delayNextMatchResponse() { delayNextMatchResponse = true; },
    get delayedMatchRequestStarted() { return delayedMatchRequestStarted; },
    get delayedMatchResponseCompleted() { return delayedMatchResponseCompleted; },
    releaseDelayedMatchResponse() { releaseDelayedMatchResponse?.(); },
    close: () => new Promise(res => server.close(() => res())),
  };
}

const LOCALE_CHECKS = [
  { locale: 'ru', restrictedRe: /ограничен/i, discordUnavailableRe: /не подключены доверенный источник актуального голосового снимка/i, retryNames: ['Повторить загрузку', 'Повторить проверку', 'Проверить снова'] },
  { locale: 'uk', restrictedRe: /обмежен/i, discordUnavailableRe: /не підключено довірене джерело актуального голосового знімка/i, retryNames: ['Повторити завантаження', 'Повторити перевірку', 'Перевірити знову'] },
  { locale: 'en', restrictedRe: /restricted/i, discordUnavailableRe: /trusted live voice snapshot source and approved channel scope are not connected/i, retryNames: ['Retry Community Life', 'Retry check', 'Check again'] },
];

const PROTECTED_ROUTES = [
  '#home',
  '#calendar',
  '#achievements',
  '#history',
  '#history/media',
  '#assembly',
  '#assembly/charter',
];

test('PD-08B/PD-08C guest public Preview issues zero protected Community Life requests across Home and all 5 direct views in RU/UK/EN', { timeout: 60000 }, async t => {
  const server = await startPublicPreviewServer();
  let browser;
  t.after(async () => {
    await browser?.close();
    await server.close();
  });

  const chromiumPath = resolveChromiumExecutablePath(chromium);
  browser = await chromium.launch({ headless: true, ...(chromiumPath ? { executablePath: chromiumPath } : {}) });
  const page = await browser.newPage({ viewport: { width: 393, height: 852 } });

  for (const check of LOCALE_CHECKS) {
    await page.goto(`${server.url}/#home`, { waitUntil: 'domcontentloaded' });
    await page.locator('.public-preview-banner').waitFor();
    await page.evaluate(loc => {
      try { window.localStorage.setItem('mad.ui.locale', loc); } catch {}
    }, check.locale);
    if (check.locale === 'uk') server.delayNextMatchResponse();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('.public-preview-banner').waitFor();

    for (const route of PROTECTED_ROUTES) {
      const delayedHomeMatches = check.locale === 'uk' && route === '#home';
      await page.goto(`${server.url}/${route}`, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(route === '#home' && check.locale === 'ru' ? 5600 : 120);
      const mainText = await page.locator('main').innerText();
      if (route === '#home') {
        const discordCard = page.getByRole('region', { name: 'Discord Online', exact: true });
        await discordCard.waitFor({ state: 'visible' });
        assert.match(await discordCard.innerText(), check.discordUnavailableRe, `${check.locale} Home must state the missing trusted Discord input`);
      }
      assert.match(mainText, check.restrictedRe, `${check.locale} ${route} must show localized restricted status`);
      assert.doesNotMatch(mainText, /Не удалось загрузить данные|Не вдалося завантажити дані|Could not load data/i, `${check.locale} ${route} must not show generic failure`);
      assert.equal(await page.locator('#calendar-create-heading').count(), 0);
      for (const retryName of check.retryNames) {
        assert.equal(await page.getByRole('button', { name: retryName, exact: true }).count(), 0, `${check.locale} ${route} must not show retry button ${retryName}`);
      }
      if (delayedHomeMatches) {
        assert.equal(server.delayedMatchRequestStarted, true, 'the test held the home matches request open');
        assert.equal(server.delayedMatchResponseCompleted, false, 'the home request is still loading during the no-retry assertion');
        server.releaseDelayedMatchResponse();
      }
    }
  }

  // Real public read-only archive and roster remain live.
  await page.goto(`${server.url}/#matches`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.body.innerText.includes('de_mirage') || document.body.innerText.includes('Mirage'));
  await page.goto(`${server.url}/#roster`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.body.innerText.includes('AlphaPlayer'));

  assert.equal(server.publicRequests.includes('/api/matches'), true);
  assert.equal(server.publicRequests.includes('/api/roster'), true);
  assert.deepEqual(server.discordRequests, [], 'Home unavailable state must not make a guest Discord request');
  assert.deepEqual(server.protectedRequests, [], 'guest public Preview must issue zero /api/community-life/* requests across all routes and locales');
});
