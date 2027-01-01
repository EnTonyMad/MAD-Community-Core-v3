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
const profileRef = `preview-${'a'.repeat(64)}`;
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
    const content = await readFile(filename);
    response.end(requested === '/index.html' ? content.toString('utf8').replace('</head>', '<script id="mad-runtime-bootstrap" type="application/json">{"steamStartPath":"/auth/steam/start","steamLogoutPath":"/auth/steam/logout"}</script></head>') : content);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Local test server did not bind');
  return { url: `http://127.0.0.1:${address.port}`, close: () => new Promise(done => server.close(done)) };
}

const listResponse = items => ({ projectionContext, items });

test('Home Faces opens only the profile confirmed by a fresh roster and falls back safely', { timeout: 60000 }, async t => {
  const server = await startServer();
  const chromiumPath = resolveChromiumExecutablePath(chromium);
  const browser = await chromium.launch({ headless: true, ...(chromiumPath ? { executablePath: chromiumPath } : {}) });
  t.after(async () => { await browser.close(); await server.close(); });

  async function visit(mode) {
    const context = await browser.newContext({ viewport: { width: 393, height: 844 } });
    const page = await context.newPage();
    let rosterReads = 0;
    const profilePaths = [];
    await page.route('**/api/**', async route => {
      const url = new URL(route.request().url());
      if (url.pathname === '/api/roster') {
        rosterReads++;
        if (mode === 'guest') return route.fulfill({ status: 403, contentType: 'application/json', body: '{"error":"restricted"}' });
        const items = rosterReads === 1 || mode !== 'missing' ? [rosterItem] : [];
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(listResponse(items)) });
      }
      if (url.pathname.startsWith('/api/roster/profiles/')) {
        profilePaths.push(url.pathname);
        if (mode === 'denied') return route.fulfill({ status: 403, contentType: 'application/json', body: '{"error":"restricted"}' });
        const profile = { projectionContext, nickname: 'Synthetic authorized profile', role: 'Synthetic Member', history: [] };
        if (mode !== 'history-omitted') profile.membershipHistory = mode === 'history-confirmed'
          ? [{ from: { status: 'confirmed', precision: 'day', day: '2022-01-01' }, to: null }]
          : 'unknown';
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(profile) });
      }
      return route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"unavailable"}' });
    });
    await page.goto(`${server.url}/index.html#home`, { waitUntil: 'domcontentloaded' });
    const face = page.getByRole('button', { name: 'Synthetic Face', exact: true });
    if (mode === 'guest') {
      await page.getByRole('link', { name: 'Войти через Steam' }).waitFor();
      await page.getByText('Доступ ограничен', { exact: true }).first().waitFor();
      assert.equal(await page.locator('.home-faces').count(), 0);
      assert.equal(await page.getByRole('button', { name: 'Выйти из MAD' }).count(), 0);
      return { context, page, profilePaths, get rosterReads() { return rosterReads; } };
    }
    await face.waitFor();
    await page.getByRole('button', { name: 'Выйти из MAD' }).waitFor();
    assert.equal(await page.getByRole('link', { name: 'Войти через Steam' }).count(), 0);
    await face.focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => location.hash === '#roster');
    await page.getByRole('heading', { level: 1, name: 'Ростер', exact: true }).waitFor();
    return { context, page, profilePaths, get rosterReads() { return rosterReads; } };
  }

  const guest = await visit('guest');
  await guest.context.close();

  const allowed = await visit('allowed');
  await allowed.page.getByRole('heading', { name: 'Synthetic authorized profile', exact: true }).waitFor();
  assert.equal(allowed.rosterReads, 2, 'the profile is matched against the fresh roster response');
  assert.equal(allowed.profilePaths.length, 1, 'a confirmed reference uses the existing protected profile endpoint');
  assert.equal(await allowed.page.evaluate(ref => !location.href.includes(ref), profileRef), true, 'the opaque ref is not placed in the URL');
  await allowed.page.getByRole('heading', { name: 'Периоды членства', exact: true }).waitFor();
  await allowed.page.getByText(/История членства неизвестна/).waitFor();
  for (const [locale, heading, unknown] of [
    ['UK', 'Періоди членства', 'Історія членства невідома'],
    ['EN', 'Membership periods', 'Membership history is unknown'],
    ['RU', 'Периоды членства', 'История членства неизвестна'],
  ]) {
    await allowed.page.getByRole('button', { name: locale, exact: true }).click();
    await allowed.page.getByRole('heading', { name: heading, exact: true }).waitFor();
    await allowed.page.getByText(new RegExp(unknown)).waitFor();
  }
  await allowed.context.close();

  const omitted = await visit('history-omitted');
  await omitted.page.getByRole('heading', { name: 'Synthetic authorized profile', exact: true }).waitFor();
  assert.equal(await omitted.page.getByRole('heading', { name: 'Периоды членства', exact: true }).count(), 0,
    'an omitted field is not represented as an unknown or empty membership history');
  await omitted.context.close();

  const confirmed = await visit('history-confirmed');
  await confirmed.page.getByRole('heading', { name: 'Synthetic authorized profile', exact: true }).waitFor();
  await confirmed.page.getByText(/2022.*по настоящее время/).waitFor();
  await confirmed.context.close();

  const missing = await visit('missing');
  await missing.page.locator('#roster-list-heading').waitFor();
  assert.equal(missing.profilePaths.length, 0, 'a ref absent from the fresh roster never triggers a profile request');
  assert.equal(await missing.page.getByRole('heading', { name: 'Synthetic authorized profile', exact: true }).count(), 0);
  await missing.context.close();

  const denied = await visit('denied');
  await denied.page.locator('.match-list').waitFor();
  assert.equal(denied.profilePaths.length, 1, 'the selected ref is checked once and is not retried after denial');
  assert.equal(denied.rosterReads, 3, 'after profile denial, a fresh authorized roster restores the generic view');
  assert.equal(await denied.page.getByRole('heading', { name: 'Synthetic authorized profile', exact: true }).count(), 0);
  assert.equal(await denied.page.evaluate(ref => !location.href.includes(ref), profileRef), true);
  await denied.context.close();
});

test('Junior activity keeps authorized all-history scope and can manually retry a timed-out read', { timeout: 60000 }, async t => {
  const server = await startServer();
  const chromiumPath = resolveChromiumExecutablePath(chromium);
  const browser = await chromium.launch({ headless: true, ...(chromiumPath ? { executablePath: chromiumPath } : {}) });
  let releaseHangingProfile;
  t.after(async () => { releaseHangingProfile?.(); await browser.close(); await server.close(); });
  const context = await browser.newContext({ viewport: { width: 393, height: 844 } });
  const page = await context.newPage();
  const juniorRef = `preview-${'b'.repeat(64)}`;
  const matchRef = `preview-${'c'.repeat(64)}`;
  const requests = [];
  let hangNextProfile = false;
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    const response = body => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname === '/api/roster') return response(listResponse([
      rosterItem, { profileRef: juniorRef, nickname: 'Synthetic Junior', role: 'MAD Junior' },
    ]));
    if (url.pathname.startsWith('/api/roster/profiles/')) {
      requests.push({ path: url.pathname, period: url.searchParams.get('period'), scope: url.searchParams.get('scope') });
      if (hangNextProfile) {
        hangNextProfile = false;
        await new Promise(resolveHangingProfile => { releaseHangingProfile = resolveHangingProfile; });
        try { return await response({ projectionContext, nickname: 'Synthetic Junior', role: 'MAD Junior', history: [] }); }
        catch { return; } // The client's bounded read timeout has already cancelled this synthetic request.
      }
      // The backend requires an explicit non-strict scope for historical admission and card references.
      const history = url.searchParams.get('scope') === 'all' ? [{
        cardRef: matchRef, date: { status: 'confirmed', precision: 'day', day: '2025-01-01' },
        result: 'win', map: { status: 'confirmed', name: 'de_vertigo' },
      }] : [];
      return response({ projectionContext, nickname: 'Synthetic Junior', role: 'MAD Junior', history });
    }
    return route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"unavailable"}' });
  });
  await page.goto(`${server.url}/index.html#roster/junior`, { waitUntil: 'domcontentloaded' });
  const selector = page.locator('#junior-activity-member');
  await selector.waitFor();
  assert.equal(await selector.locator(`option[value="${rosterItem.profileRef}"]`).count(), 0);
  await selector.selectOption(juniorRef);
  await page.getByRole('button', { name: 'Открыть матч', exact: true }).waitFor();
  assert.deepEqual(requests, [{ path: `/api/roster/profiles/${juniorRef}`, period: 'all', scope: 'all' }]);
  await selector.selectOption('');
  hangNextProfile = true;
  await selector.selectOption(juniorRef);
  await page.getByText('Не удалось загрузить активность.', { exact: true }).waitFor({ timeout: 15_000 });
  assert.equal(await selector.inputValue(), juniorRef, 'the selected Junior stays selected after a timed-out activity read');
  assert.equal(await page.getByRole('button', { name: 'Открыть матч', exact: true }).count(), 0, 'stale activity is cleared while the profile read is uncertain');
  assert.equal(await page.getByRole('button', { name: 'Повторить чтение', exact: true }).count(), 1, 'timeout exposes the existing manual retry');
  assert.deepEqual(requests.at(-1), { path: `/api/roster/profiles/${juniorRef}`, period: 'all', scope: 'all' });
  releaseHangingProfile?.();
  releaseHangingProfile = undefined;
  await page.getByRole('button', { name: 'Повторить чтение', exact: true }).click();
  await page.getByRole('button', { name: 'Открыть матч', exact: true }).waitFor();
  assert.equal(requests.length, 3, 'recovery is one deliberate retry rather than an automatic repeated request');
  assert.ok(requests.every(request => request.period === 'all' && request.scope === 'all'), 'the bounded retry preserves all-history scope');
  await context.close();
});
