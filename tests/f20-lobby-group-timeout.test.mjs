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
  let activeReads = 0;
  let posts = 0;
  let respondPosts = 0;
  let lastIdempotencyKey = '';
  let invitationCreated = false;
  let intentActive = true;
  let intentReads = 0;
  let holdNextActiveRead = false;
  let holdActiveReads = false;
  const heldReadReleases = [];
  let heldReadStarted;
  let releaseHeldRead;
  const nextHeldRead = new Promise(resolve => { heldReadStarted = resolve; });
  const activeProjection = () => ({
    status: 'ready',
    activeMembers: [
      { memberRef: 'lobby-member-aaaaaaaaaaaaaaaa', nickname: 'Synthetic You', role: 'Member', expiresAt: '2027-01-01T00:00:00.000Z', isSelf: true },
      { memberRef: 'lobby-member-bbbbbbbbbbbbbbbb', nickname: 'Synthetic Partner', role: 'Member', expiresAt: '2027-01-01T00:00:00.000Z', isSelf: false },
    ],
    invitations: invitationCreated ? [{ id: 'lobby-inv-synthetic-1', direction: 'outgoing', counterpartyNickname: 'Synthetic Partner', counterpartyRole: 'Member', status: 'pending', revision: 1 }] : [],
  });
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/api/community-life/home' && request.method === 'GET') {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        chronicle: { status: 'error' }, calendar: { status: 'error' }, assembly: { status: 'error' }, lobby: { status: 'error' },
      }));
      return;
    }
    if (url.pathname === '/api/community-life/lobby/intent' && request.method === 'GET') {
      intentReads += 1;
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ status: 'ready', intent: intentActive ? { status: 'active', expiresAt: '2027-01-01T00:00:00.000Z' } : { status: 'none' } }));
      return;
    }
    if (url.pathname === '/api/community-life/lobby/intent' && (request.method === 'POST' || request.method === 'DELETE')) {
      intentActive = request.method === 'POST';
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ status: 'ready', intent: intentActive ? { status: 'active', expiresAt: '2027-01-01T00:00:00.000Z' } : { status: 'none' } }));
      return;
    }
    if (url.pathname === '/api/community-life/lobby/active' && request.method === 'GET') {
      activeReads += 1;
      if (holdNextActiveRead || holdActiveReads) {
        holdNextActiveRead = false;
        if (heldReadReleases.length === 0) heldReadStarted();
        await new Promise(resolve => { heldReadReleases.push(resolve); });
      }
      response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'private, no-store' }).end(JSON.stringify(activeProjection()));
      return;
    }
    if (url.pathname === '/api/community-life/lobby/invitations' && request.method === 'POST') {
      posts += 1;
      lastIdempotencyKey = String(request.headers['idempotency-key'] ?? '');
      invitationCreated = true;
      // Simulate a committed request whose response is lost. The browser's abort
      // must not cause a second POST; a fresh protected GET carries the truth.
      return;
    }
    if (/^\/api\/community-life\/lobby\/invitations\/[^/]+\/respond$/.test(url.pathname) && request.method === 'POST') {
      respondPosts += 1;
      // Simulate a response that disappears while the canonical state stays unchanged.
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
  if (!address || typeof address === 'string') throw new Error('synthetic preview did not bind');
  return {
    url: `http://127.0.0.1:${address.port}`,
    get posts() { return posts; },
    get respondPosts() { return respondPosts; },
    get lastIdempotencyKey() { return lastIdempotencyKey; },
    get activeReads() { return activeReads; },
    get intentReads() { return intentReads; },
    setIntentActive(value) { intentActive = value; },
    holdNextRead() { holdNextActiveRead = true; holdActiveReads = true; },
    waitForHeldRead: () => nextHeldRead,
    releaseRead() { holdActiveReads = false; for (const release of heldReadReleases.splice(0)) release(); releaseHeldRead?.(); },
    close: () => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }),
  };
}

test('F20 lost invitation POST is bounded and reconciled by one fresh protected GET', { timeout: 60000 }, async t => {
  const component = await readFile(new URL('../apps/web/src/community-life/lobby-group-panel.tsx', import.meta.url), 'utf8');
  assert.equal([...component.matchAll(/await postWithTimeout\(/g)].length, 2, 'send and respond share the bounded POST path');
  assert.match(component, /signal: controller\.signal/);
  assert.match(component, /expectedRevision: invitation\.revision, action/);
  assert.match(component, /'Idempotency-Key': makeIdempotencyKey\(\)/);
  const server = await startSyntheticPreview();
  let browser;
  t.after(async () => { await browser?.close(); await server.close(); });
  const executablePath = resolveChromiumExecutablePath(chromium);
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  const context = await browser.newContext({ viewport: { width: 1100, height: 900 } });
  const page = await context.newPage();
  await page.clock.install();
  await page.goto(`${server.url}/#home`, { waitUntil: 'domcontentloaded' });
  const lobby = page.locator('section[aria-label="MAD Lobby"]');
  const invite = lobby.getByRole('button', { name: 'Пригласить', exact: true });
  await invite.waitFor();
  assert.equal(server.activeReads, 1, 'initial protected active-members read completed');

  server.holdNextRead();
  await invite.click();
  await page.clock.runFor(8_100);
  await server.waitForHeldRead();
  assert.equal(server.posts, 1, 'the mutation is not automatically retried');
  assert.match(server.lastIdempotencyKey, /^lobby-inv-/);
  await lobby.getByRole('alert').filter({ hasText: 'Ответ на действие не получен' }).waitFor();
  assert.equal(await lobby.getByText('Synthetic Partner', { exact: true }).count(), 0, 'stale protected members are cleared while outcome is unconfirmed');
  assert.equal(await lobby.getByRole('button', { name: 'Пригласить', exact: true }).count(), 0, 'another mutation cannot start before a valid read');

  server.releaseRead();
  await lobby.getByText('Исходящее · Ожидает ответа').waitFor();
  assert.equal(server.posts, 1, 'one fresh GET confirms the server projection without replaying POST');
  assert.equal(await lobby.getByRole('alert').count(), 0, 'uncertainty clears only after a valid protected projection');
  await context.close();
});

test('F20 own-intent change cancels a pending POST, clears stale data, and unlocks after a fresh GET', { timeout: 60000 }, async t => {
  const server = await startSyntheticPreview();
  let browser;
  t.after(async () => { await browser?.close(); await server.close(); });
  const executablePath = resolveChromiumExecutablePath(chromium);
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  const context = await browser.newContext({ viewport: { width: 1100, height: 900 } });
  const page = await context.newPage();
  await page.clock.install();
  await page.goto(`${server.url}/#home`, { waitUntil: 'domcontentloaded' });
  const lobby = page.locator('section[aria-label="MAD Lobby"]');
  const invite = lobby.getByRole('button', { name: 'Пригласить', exact: true });
  await invite.waitFor();
  server.holdNextRead();
  const postStarted = page.waitForRequest(request => new URL(request.url()).pathname === '/api/community-life/lobby/invitations' && request.method() === 'POST');
  await invite.click();
  await postStarted;
  const intentWithdrawn = page.waitForResponse(response => new URL(response.url()).pathname === '/api/community-life/lobby/intent' && response.request().method() === 'DELETE');
  await lobby.getByRole('button', { name: 'Отозвать намерение', exact: true }).click();
  await intentWithdrawn;
  await server.waitForHeldRead();
  await lobby.getByRole('alert').filter({ hasText: 'Ответ на действие не получен' }).waitFor();
  assert.equal(server.posts, 1, 'prop change aborts the existing request without replay');
  assert.equal(await lobby.getByText('Synthetic Partner', { exact: true }).count(), 0, 'previous active members are hidden before reconciliation');
  assert.equal(await lobby.getByRole('button', { name: 'Пригласить', exact: true }).count(), 0, 'the old ready action is unavailable before reconciliation');

  server.releaseRead();
  await lobby.getByText('Synthetic Partner', { exact: true }).first().waitFor();
  assert.equal(await lobby.getByRole('alert').count(), 0, 'the protected GET clears uncertainty and busy state');
  const intentActivated = page.waitForResponse(response => new URL(response.url()).pathname === '/api/community-life/lobby/intent' && response.request().method() === 'POST');
  await lobby.getByRole('button', { name: 'Хочу играть', exact: true }).click();
  await intentActivated;
  await invite.waitFor();
  assert.equal(await invite.isDisabled(), false, 'a subsequent valid read leaves the action available');
  assert.equal(server.posts, 1, 'recovery never repeats the uncertain POST');

  const respondStarted = page.waitForRequest(request => new URL(request.url()).pathname.endsWith('/respond') && request.method() === 'POST');
  await lobby.getByRole('button', { name: 'Отозвать', exact: true }).click();
  await respondStarted;
  await page.clock.runFor(8_100);
  await lobby.getByText('Исходящее · Ожидает ответа').waitFor();
  assert.equal(server.respondPosts, 1, 'respond timeout is also not replayed');
  assert.equal(await lobby.getByText('Статус приглашения обновлён.', { exact: true }).count(), 0, 'an unchanged fresh GET does not report the respond action as successful');
  await context.close();
});
