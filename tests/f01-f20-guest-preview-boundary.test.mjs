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

  const server = createServer(async (incoming, outgoing) => {
    const url = new URL(incoming.url ?? '/', 'http://127.0.0.1');
    if (url.pathname.startsWith('/api/community-life/')) {
      protectedRequests.push(`${incoming.method} ${url.pathname}`);
      outgoing.writeHead(503, { 'content-type': 'application/json', 'cache-control': 'private, no-store' });
      outgoing.end('{"error":"unavailable"}');
      return;
    }
    if (url.pathname === '/api/matches') {
      publicRequests.push(url.pathname);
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
    close: () => new Promise(res => server.close(() => res())),
  };
}

test('PD-08B guest public Preview suppresses protected Community Life polling and keeps public reads live', { timeout: 60000 }, async t => {
  const server = await startPublicPreviewServer();
  let browser;
  t.after(async () => {
    await browser?.close();
    await server.close();
  });

  const chromiumPath = resolveChromiumExecutablePath(chromium);
  browser = await chromium.launch({ headless: true, ...(chromiumPath ? { executablePath: chromiumPath } : {}) });
  const page = await browser.newPage({ viewport: { width: 393, height: 852 } });

  // 1. Visit #home in public Preview and wait beyond the 5s poll interval.
  await page.goto(`${server.url}/#home`, { waitUntil: 'domcontentloaded' });
  await page.locator('.public-preview-banner').waitFor();
  await page.waitForTimeout(6000);
  const homeText = await page.locator('body').innerText();
  assert.doesNotMatch(homeText, /Не удалось загрузить данные/);
  assert.match(homeText, /Доступ ограничен/);
  assert.match(homeText, /Сервис подбора состава пока не подключён/);
  assert.equal(await page.getByRole('button', { name: 'Повторить загрузку' }).count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Повторить проверку' }).count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Хочу играть' }).count(), 0);

  // 2. Visit #calendar in public Preview: honest restricted state, no retry/create UI.
  await page.goto(`${server.url}/#calendar`, { waitUntil: 'domcontentloaded' });
  await page.locator('.community-life__widget').first().waitFor();
  const calText = await page.locator('main').innerText();
  assert.match(calText, /Доступ ограничен/);
  assert.doesNotMatch(calText, /Не удалось загрузить данные/);
  assert.equal(await page.locator('#calendar-create-heading').count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Повторить загрузку' }).count(), 0);

  // 3. Visit #matches and #roster: public read-only API calls remain live.
  await page.goto(`${server.url}/#matches`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.body.innerText.includes('de_mirage') || document.body.innerText.includes('Mirage'));
  await page.goto(`${server.url}/#roster`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.body.innerText.includes('AlphaPlayer'));

  assert.equal(server.publicRequests.includes('/api/matches'), true);
  assert.equal(server.publicRequests.includes('/api/roster'), true);
  const polledProtected = server.protectedRequests.filter(entry =>
    entry.includes('/api/community-life/home')
    || entry.includes('/api/community-life/lobby/intent')
    || entry.includes('/api/community-life/calendar/events'),
  );
  assert.deepEqual(polledProtected, [], 'guest public Preview must issue zero home/lobby/calendar protected requests');
  assert.equal(server.protectedRequests.length, new Set(server.protectedRequests).size, 'no protected endpoint may be polled repeatedly');
});
