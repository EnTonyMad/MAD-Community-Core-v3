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
const contentTypes = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
]);

async function startPreviewServer() {
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const requested = decodeURIComponent(url.pathname === '/' ? '/public-preview.html' : url.pathname);
    let filename = resolve(webRoot, `.${requested}`);
    if (!filename.startsWith(`${webRoot}/`)) {
      response.writeHead(404).end();
      return;
    }
    try {
      if ((await stat(filename)).isDirectory()) filename = join(filename, 'public-preview.html');
    } catch {
      filename = join(webRoot, 'public-preview.html');
    }
    response.writeHead(200, { 'content-type': contentTypes.get(extname(filename)) ?? 'application/octet-stream' });
    response.end(await readFile(filename));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Preview server did not bind');
  return { url: `http://127.0.0.1:${address.port}`, close: () => new Promise(done => server.close(done)) };
}

const locales = [
  { locale: 'ru', archive: 'Матчи', body: /среда выполнения и состояние mad server не подтверждены\. подключение и управление недоступны\./i },
  { locale: 'uk', archive: 'Матчі', body: /середовище виконання та стан mad server не підтверджені\. підключення й керування недоступні\./i },
  { locale: 'en', archive: 'Matches', body: /mad server runtime and status are not confirmed\. connection and management are unavailable\./i },
];

test('F18 is reachable inside CS2 and stays read-only without a server runtime', { timeout: 60000 }, async t => {
  const server = await startPreviewServer();
  let browser;
  t.after(async () => {
    await browser?.close();
    await server.close();
  });

  const chromiumPath = resolveChromiumExecutablePath(chromium);
  browser = await chromium.launch({ headless: true, ...(chromiumPath ? { executablePath: chromiumPath } : {}) });
  for (const check of locales) {
    const context = await browser.newContext({ viewport: { width: 393, height: 852 } });
    await context.addInitScript(locale => localStorage.setItem('mad.ui.locale', locale), check.locale);
    const page = await context.newPage();
    const apiRequests = [];
    await page.route('**/api/**', route => route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"service_unavailable"}' }));
    page.on('request', request => {
      if (new URL(request.url()).pathname.startsWith('/api/')) apiRequests.push(request.url());
    });
    await page.goto(`${server.url}/public-preview.html#matches`, { waitUntil: 'domcontentloaded' });
    await page.locator('#matches h1').waitFor();
    const requestsBeforeServer = apiRequests.length;
    await page.getByRole('link', { name: 'MAD Server', exact: true }).focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => location.hash === '#server');

    assert.equal(await page.locator('#server').getByRole('heading', { name: 'MAD Server', exact: true }).count(), 1, `${check.locale} shows the MAD Server section`);
    assert.match((await page.locator('#server').innerText()).toLowerCase(), check.body, `${check.locale} states that runtime/status are unconfirmed`);
    assert.equal(await page.locator('#server button').count(), 0, 'the unavailable section offers no connect or management action');
    assert.equal(await page.getByRole('link', { name: 'MAD Server', exact: true }).getAttribute('aria-current'), 'page', 'the CS2 tab reflects the active route');
    assert.deepEqual(apiRequests.slice(requestsBeforeServer), [], 'the server status view makes no API/runtime request');

    await page.getByRole('link', { name: check.archive, exact: true }).focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => location.hash === '#matches');
    assert.equal(await page.locator('#matches').getByRole('heading', { level: 1 }).count(), 1, `${check.locale} returns to the match archive`);
    await context.close();
  }
});
