import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { chromium } from 'playwright';
import { resolveChromiumExecutablePath } from './support/chromium-executable.mjs';

const webRoot = resolve(fileURLToPath(new URL('../apps/web/dist/', import.meta.url)));
const mime = new Map([['.html', 'text/html; charset=utf-8'], ['.js', 'text/javascript; charset=utf-8'], ['.css', 'text/css; charset=utf-8'], ['.svg', 'image/svg+xml']]);

async function startSyntheticPreview() {
  let reads = 0;
  let failNextRead = false;
  const replyKeys = [];
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/api/community-life/assembly' && request.method === 'GET') {
      reads++;
      if (failNextRead) {
        failNextRead = false;
        response.writeHead(503, { 'content-type': 'application/json', 'cache-control': 'private, no-store' }).end('{"error":"unavailable"}');
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'private, no-store' }).end(JSON.stringify({
        status: 'ready', permissions: { canPropose: true, canReply: true, canArchive: true },
        threads: [{ threadId: 'assembly-thread-synthetic-1', title: 'Synthetic topic', summary: 'Local synthetic test only.', status: 'open', createdAt: '2026-12-31T00:00:00.000Z', updatedAt: '2026-12-31T00:00:00.000Z', revision: 1, replies: [] }],
      }));
      return;
    }
    if (url.pathname.endsWith('/replies') && request.method === 'POST') {
      replyKeys.push(String(request.headers['idempotency-key'] ?? ''));
      if (replyKeys.length === 1) return; // First synthetic request never settles; focus revalidation must abort it.
      response.writeHead(201, { 'content-type': 'application/json' }).end(JSON.stringify({ status: 'created', threadId: 'assembly-thread-synthetic-1', reply: { replyId: 'assembly-reply-synthetic-1', body: 'Synthetic reply', createdAt: '2026-12-31T00:01:00.000Z' } }));
      return;
    }
    const requested = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
    let filename = resolve(webRoot, `.${requested}`);
    if (!filename.startsWith(`${webRoot}/`)) { response.writeHead(404).end(); return; }
    try { if ((await stat(filename)).isDirectory()) filename = join(filename, 'index.html'); }
    catch { filename = join(webRoot, 'index.html'); }
    response.writeHead(200, { 'content-type': mime.get(extname(filename)) ?? 'application/octet-stream' });
    response.end(await readFile(filename));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('synthetic Preview did not bind');
  return { url: `http://127.0.0.1:${address.port}`, get reads() { return reads; }, replyKeys, failNextRead() { failNextRead = true; }, close: () => new Promise(done => { server.closeAllConnections(); server.close(done); }) };
}

test('F19 bounds an Assembly reply POST and keeps an epoch-cancelled intent until a fresh read', { timeout: 60000 }, async t => {
  const source = await readFile(new URL('../apps/web/src/community-life/assembly-view.tsx', import.meta.url), 'utf8');
  assert.match(source, /const assemblyMutationTimeoutMs = 8_000/);
  assert.equal([...source.matchAll(/await postWithTimeout\(/g)].length, 3, 'proposal, reply, and status POSTs share a bounded request helper');
  assert.match(source, /replyReconcilePending\.current = true/);
  assert.match(source, /setSelectedId\(intent\.threadId\)/, 'authorized reconciliation restores the thread owning the unresolved reply');
  assert.match(source, /statusSubmitInFlight\.current \|\| statusReconcilePending\.current/, 'status writes are guarded during pending reconciliation');
  const server = await startSyntheticPreview();
  let browser;
  t.after(async () => { await browser?.close(); await server.close(); });
  const executablePath = resolveChromiumExecutablePath(chromium);
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  const context = await browser.newContext({ viewport: { width: 1100, height: 900 } });
  const page = await context.newPage();
  await page.goto(`${server.url}/#assembly`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('heading', { name: 'MAD Assembly', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Открыть обсуждение' }).click();
  const reply = page.getByLabel('Добавить реплику в обсуждение');
  await reply.fill('Synthetic reply');
  const firstPost = page.waitForRequest(request => request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/replies'));
  await page.getByRole('button', { name: 'Отправить реплику' }).click();
  await firstPost;
  assert.equal(server.replyKeys.length, 1);
  assert.equal(await page.getByRole('button', { name: 'К списку тем' }).isDisabled(), true, 'navigation cannot discard a pending reply intent');

  server.failNextRead();
  const failedRead = page.waitForResponse(response => response.request().method() === 'GET' && new URL(response.url()).pathname === '/api/community-life/assembly');
  await page.evaluate(() => { window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('focus')); });
  assert.equal((await failedRead).status(), 503);
  await page.getByText('Сервис MAD Assembly недоступен в текущей конфигурации Worker (503).', { exact: true }).waitFor();
  assert.equal(server.replyKeys.length, 1, 'focus recovery never repeats the pending POST');
  assert.equal(await reply.count(), 0, 'the failed protected read hides the old conversation');

  const freshRead = page.waitForResponse(response => response.request().method() === 'GET' && new URL(response.url()).pathname === '/api/community-life/assembly');
  await page.getByRole('button', { name: 'Проверить снова', exact: true }).click();
  assert.equal((await freshRead).status(), 200);
  await page.getByRole('heading', { name: 'Synthetic topic', exact: true }).waitFor();
  await page.getByText(/Ответ не подтверждён:/).waitFor();
  assert.equal(server.replyKeys.length, 1, 'the fresh GET after 503 still never repeats the POST');
  assert.equal(await page.getByText('Реплика добавлена.', { exact: true }).count(), 0, 'an unchanged fresh GET is not proof of the pending reply');
  assert.equal(await page.getByRole('button', { name: 'К списку тем' }).isDisabled(), true, 'navigation stays locked while the original intent is unresolved');

  const retry = page.waitForRequest(request => request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/replies'));
  await page.getByRole('button', { name: 'Повторить ту же реплику' }).click();
  const retryRequest = await retry;
  assert.equal(server.replyKeys.length, 2, 'only the explicit same-intent retry sends another POST');
  assert.equal(server.replyKeys[1], server.replyKeys[0], 'the retry preserves its idempotency key');
  assert.equal(retryRequest.headers()['idempotency-key'], server.replyKeys[0]);
  await page.getByText('Реплика добавлена.', { exact: true }).waitFor();
  assert.equal(server.reads >= 3, true, 'the revalidated state came from fresh protected GETs after failure and retry');
  await context.close();
});
