import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { chromium } from 'playwright';
import { resolveChromiumExecutablePath } from './support/chromium-executable.mjs';

const webRoot = resolve(fileURLToPath(new URL('../apps/web/dist/', import.meta.url)));
const contentTypes = new Map([['.html', 'text/html; charset=utf-8'], ['.js', 'text/javascript; charset=utf-8'], ['.css', 'text/css; charset=utf-8']]);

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
  if (!address || typeof address === 'string') throw new Error('Home timeout test server did not bind');
  return { url: `http://127.0.0.1:${address.port}`, close: () => new Promise(done => server.close(done)) };
}

test('Home latest matches times out into a recoverable RU state and retry succeeds (synthetic)', { timeout: 45000 }, async t => {
  const server = await startServer();
  let browser;
  t.after(async () => { await browser?.close(); await server.close(); });
  const chromiumPath = resolveChromiumExecutablePath(chromium);
  browser = await chromium.launch({ headless: true, ...(chromiumPath ? { executablePath: chromiumPath } : {}) });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await context.addInitScript(() => localStorage.setItem('mad.ui.locale', 'ru'));
  const page = await context.newPage();
  let matchReads = 0;
  await page.route('**/api/matches**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname !== '/api/matches' || url.searchParams.get('limit') !== '4') return route.continue();
    matchReads++;
    if (matchReads === 1) {
      await new Promise(resolveDelay => setTimeout(resolveDelay, 15_000));
      try {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ projectionContext: '123e4567-e89b-42d3-a456-426614174000', items: [], nextCursor: null }) });
      } catch { /* The timed-out browser request is already aborted. */ }
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      projectionContext: '123e4567-e89b-42d3-a456-426614174000',
      items: [{ cardRef: 'synthetic-timeout-retry', revision: 'fixture-r1', map: { status: 'confirmed', name: 'Timeout fixture map' }, result: 'unknown', completeness: 'incomplete' }],
      nextCursor: null,
    }) });
  });
  await page.goto(`${server.url}/index.html#home`, { waitUntil: 'domcontentloaded' });
  const matches = page.getByRole('region', { name: 'Последние матчи', exact: true });
  await matches.getByText('Не удалось загрузить', { exact: true }).waitFor({ timeout: 20000 });
  assert.equal(matchReads, 1, 'timeout does not automatically retry the first read');
  const retryResponse = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === '/api/matches' && url.searchParams.get('limit') === '4' && response.status() === 200;
  });
  await matches.getByRole('button', { name: 'Проверить снова', exact: true }).click();
  assert.equal((await retryResponse).status(), 200, 'the user retry receives a successful read');
  await matches.getByRole('heading', { name: /Timeout fixture map/ }).waitFor();
  assert.equal(matchReads, 2, 'one user retry produces the succeeding read');
  await context.close();
});
