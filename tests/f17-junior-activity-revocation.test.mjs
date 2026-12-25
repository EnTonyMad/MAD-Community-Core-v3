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

function makeProfile(_profileRef, nickname, history) {
  return {
    projectionContext: '00000000-0000-4000-8000-000000000010',
    nickname,
    role: 'MAD Junior',
    history,
  };
}

async function startJuniorServer() {
  const webRoot = resolve(fileURLToPath(new URL('../apps/web/dist/', import.meta.url)));
  let profileReturns403 = false;
  let releaseDelayedActivity = null;
  let delayNextActivityFor = null;

  const server = createServer(async (incoming, outgoing) => {
    const url = new URL(incoming.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/api/roster') {
      outgoing.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'private, no-store' });
      outgoing.end(JSON.stringify({
        projectionContext: '00000000-0000-4000-8000-000000000001',
        items: [
          { profileRef: 'junior-a', nickname: 'JuniorAlpha', role: 'MAD Junior' },
          { profileRef: 'junior-b', nickname: 'JuniorBeta', role: 'MAD Junior' },
        ],
      }));
      return;
    }
    if (url.pathname === '/api/roster/profiles/junior-a') {
      if (profileReturns403) {
        outgoing.writeHead(403, { 'content-type': 'application/json', 'cache-control': 'private, no-store' });
        outgoing.end('{"error":"restricted"}');
        return;
      }
      outgoing.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'private, no-store' });
      outgoing.end(JSON.stringify(makeProfile('junior-a', 'JuniorAlpha', [
        { cardRef: 'opaque_card_junior_1', date: { status: 'confirmed', precision: 'day', day: '2026-11-20' }, result: 'win', map: { status: 'confirmed', name: 'de_ancient' } },
        { date: { status: 'confirmed', precision: 'day', day: '2026-11-19' }, result: 'loss', map: { status: 'confirmed', name: 'de_nuke' } },
      ])));
      return;
    }
    if (url.pathname === '/api/roster/profiles/junior-b') {
      if (delayNextActivityFor === 'junior-b' && releaseDelayedActivity) {
        delayNextActivityFor = null;
        const gate = releaseDelayedActivity;
        releaseDelayedActivity = null;
        await gate;
      }
      outgoing.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'private, no-store' });
      outgoing.end(JSON.stringify(makeProfile('junior-b', 'JuniorBeta', [
        { cardRef: 'opaque_card_junior_2', date: { status: 'confirmed', precision: 'day', day: '2026-11-21' }, result: 'win', map: { status: 'confirmed', name: 'de_inferno' } },
      ])));
      return;
    }
    if (url.pathname.startsWith('/api/')) {
      outgoing.writeHead(503, { 'content-type': 'application/json' });
      outgoing.end('{"error":"unavailable"}');
      return;
    }
    const requested = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
    let filename = resolve(webRoot, `.${requested}`);
    if (!filename.startsWith(`${webRoot}${process.platform === 'win32' ? '\\' : '/'}`)) {
      outgoing.writeHead(404);
      outgoing.end();
      return;
    }
    try {
      if ((await stat(filename)).isDirectory()) filename = join(filename, 'index.html');
    } catch {
      filename = join(webRoot, 'index.html');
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
    setProfile403: value => { profileReturns403 = value; },
    delayJuniorB: () => {
      delayNextActivityFor = 'junior-b';
      let resolveDelay;
      releaseDelayedActivity = new Promise(res => { resolveDelay = res; });
      return () => resolveDelay?.();
    },
    close: () => new Promise(res => server.close(() => res())),
  };
}

test('PD-08E F17 Junior activity: valid opaque cardRef link, cross-projection 403 cleanup, and delayed response isolation', { timeout: 60000 }, async t => {
  const server = await startJuniorServer();
  let browser;
  t.after(async () => {
    await browser?.close();
    await server.close();
  });

  const chromiumPath = resolveChromiumExecutablePath(chromium);
  browser = await chromium.launch({ headless: true, ...(chromiumPath ? { executablePath: chromiumPath } : {}) });
  const page = await browser.newPage({ viewport: { width: 393, height: 852 } });

  // 1. Load #roster/junior and select JuniorAlpha activity.
  await page.goto(`${server.url}/#roster/junior`, { waitUntil: 'domcontentloaded' });
  await page.locator('#junior-activity-member').waitFor();
  await page.locator('#junior-activity-member').selectOption('junior-a');
  const activityRegion = page.locator('section[aria-labelledby="roster-junior-activity-heading"] ul');
  await activityRegion.waitFor();
  assert.match(await activityRegion.innerText(), /de_ancient/);
  assert.match(await activityRegion.innerText(), /de_nuke/);
  // Only the row with a valid opaque cardRef renders the Open match button.
  assert.equal(await activityRegion.getByRole('button', { name: 'Открыть матч' }).count(), 1);

  // 2. Start a delayed activity read for JuniorBeta, then trigger profile 403 on JuniorAlpha.
  const releaseBeta = server.delayJuniorB();
  await page.locator('#junior-activity-member').selectOption('junior-b');
  await page.waitForTimeout(80);
  server.setProfile403(true);
  const deniedProfileRes = page.waitForResponse(res => new URL(res.url()).pathname === '/api/roster/profiles/junior-a' && res.status() === 403);
  await page.locator('[data-roster-profile-trigger="0"]').click();
  assert.equal((await deniedProfileRes).status(), 403);

  // Old nick/history/link must be immediately cleared and denied state shown.
  await page.waitForFunction(() => !document.body.innerText.includes('de_ancient') && !document.body.innerText.includes('de_nuke'));
  assert.equal(await page.getByRole('button', { name: 'Открыть матч' }).count(), 0);
  assert.equal(await page.locator('#junior-activity-member').count(), 0);

  // 3. Releasing delayed JuniorBeta activity response must NOT resurrect stale data.
  releaseBeta();
  await page.waitForTimeout(200);
  const finalBody = await page.locator('main').innerText();
  assert.doesNotMatch(finalBody, /de_inferno/);
  assert.doesNotMatch(finalBody, /JuniorBeta/);
  assert.equal(await page.getByRole('button', { name: 'Открыть матч' }).count(), 0);
});
