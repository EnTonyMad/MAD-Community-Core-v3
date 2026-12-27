import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { chromium } from 'playwright';
import { resolveChromiumExecutablePath } from './support/chromium-executable.mjs';

const webRoot = resolve(fileURLToPath(new URL('../apps/web/dist/', import.meta.url)));
const contentTypes = new Map([['.html', 'text/html; charset=utf-8'], ['.js', 'text/javascript; charset=utf-8'], ['.css', 'text/css; charset=utf-8'], ['.svg', 'image/svg+xml']]);
const projectionContext = '123e4567-e89b-42d3-a456-426614174000';
const profileRef = `preview-${'b'.repeat(64)}`;
const rosterItem = { profileRef, nickname: 'Synthetic Face', role: 'Synthetic Member' };

async function startServer() {
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const requested = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
    const filename = resolve(webRoot, `.${requested}`);
    if (!filename.startsWith(`${webRoot}/`)) { response.writeHead(404).end(); return; }
    try { await stat(filename); }
    catch { response.writeHead(404).end(); return; }
    response.writeHead(200, { 'content-type': contentTypes.get(extname(filename)) ?? 'application/octet-stream' });
    response.end(await readFile(filename));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Local test server did not bind');
  return { url: `http://127.0.0.1:${address.port}`, close: () => new Promise(done => server.close(done)) };
}

test('Roster revalidates once on return and ignores an older authorized response after denial', { timeout: 60000 }, async t => {
  const server = await startServer();
  const chromiumPath = resolveChromiumExecutablePath(chromium);
  const browser = await chromium.launch({ headless: true, ...(chromiumPath ? { executablePath: chromiumPath } : {}) });
  t.after(async () => { await browser.close(); await server.close(); });
  const context = await browser.newContext({ viewport: { width: 393, height: 844 } });
  const page = await context.newPage();
  let rosterReads = 0;
  let releaseStale;
  let announceStale;
  const staleStarted = new Promise(resolveStarted => { announceStale = resolveStarted; });
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/roster') {
      rosterReads++;
      if (rosterReads === 3) {
        announceStale();
        await new Promise(resolveStale => { releaseStale = resolveStale; });
        try { await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ projectionContext, items: [rosterItem] }) }); } catch { /* request was aborted by the newer authorization check */ }
        return;
      }
      if (rosterReads === 4) return route.fulfill({ status: 403, contentType: 'application/json', body: '{"error":"restricted"}' });
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ projectionContext, items: [rosterItem] }) });
    }
    if (url.pathname.startsWith('/api/roster/profiles/')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ projectionContext, nickname: 'Synthetic authorized profile', role: 'Synthetic Member', history: [], membershipHistory: 'unknown' }) });
    }
    return route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"unavailable"}' });
  });

  await page.goto(`${server.url}/index.html#home`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Synthetic Face', exact: true }).click();
  await page.getByRole('heading', { name: 'Synthetic authorized profile', exact: true }).waitFor();
  assert.equal(rosterReads, 2, 'Home Faces is confirmed by a fresh RosterView response before profile read');

  await page.evaluate(() => {
    window.dispatchEvent(new Event('blur'));
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('blur'));
    window.dispatchEvent(new Event('focus'));
  });
  await staleStarted;
  await page.waitForTimeout(80);
  assert.equal(rosterReads, 3, 'rapid blur/focus is coalesced to one roster revalidation');
  assert.equal(await page.getByRole('heading', { name: 'Synthetic authorized profile', exact: true }).count(), 0,
    'the old selected profile is hidden while revalidation is pending');

  const deniedRosterResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/roster' && response.status() === 403);
  await page.evaluate(() => { window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('focus')); });
  await deniedRosterResponse;
  await page.getByText(/Доступ к ростеру запрещён|Profile unavailable|Профіль недоступний/i).waitFor();
  assert.equal(rosterReads, 4, 'a separate return performs one new permission check');
  releaseStale();
  await page.waitForTimeout(80);
  assert.equal(await page.getByRole('heading', { name: 'Synthetic authorized profile', exact: true }).count(), 0,
    'a superseded authorized response cannot restore protected profile content after 403');
  await context.close();
});
