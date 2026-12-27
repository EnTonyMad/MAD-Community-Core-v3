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

async function blurFocusRace(page) {
  await page.evaluate(() => {
    window.dispatchEvent(new Event('blur'));
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('blur'));
    window.dispatchEvent(new Event('focus'));
  });
}

const achievement = {
  id: 'synthetic-achievement', category: 'milestone',
  title: { ru: 'Synthetic achievement', uk: 'Synthetic achievement', en: 'Synthetic achievement' },
  description: { ru: 'Synthetic read-only item', uk: 'Synthetic read-only item', en: 'Synthetic read-only item' },
  holderNickname: null, metricValue: null, evidenceNote: 'Synthetic fixture', achievedDate: null,
  datePrecision: 'unknown', status: 'verified', revision: 1, updatedAt: '2026-01-02T00:00:00Z',
};
const achievementHolder = { memberRef: 'synthetic-holder', nickname: 'Synthetic holder option', role: 'Member' };
const homeFeed = { chronicle: { status: 'empty', items: [] }, calendar: { status: 'empty', items: [] }, assembly: { status: 'empty', items: [] }, lobby: { status: 'restricted' } };

test('F19/F06/F11/F09 revalidate focused protected views and invalidate stale create work', { timeout: 60000 }, async t => {
  const server = await startServer();
  let browser;
  t.after(async () => { await browser?.close(); await server.close(); });
  browser = await chromium.launch({ headless: true, ...(resolveChromiumExecutablePath(chromium) ? { executablePath: resolveChromiumExecutablePath(chromium) } : {}) });

  // Assembly: the focus/visibility race produces one read, and confirmed denial clears its private projection.
  {
    const context = await browser.newContext({ viewport: { width: 1000, height: 850 } });
    const page = await context.newPage();
    let reads = 0;
    await page.route('**/api/community-life/assembly', route => {
      reads++;
      return reads === 1
        ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ready', threads: [{ threadId: 'synthetic-thread', title: 'Synthetic assembly topic', summary: 'Synthetic discussion body', status: 'open', createdAt: '2026-01-02T00:00:00Z', updatedAt: '2026-01-02T00:00:00Z', revision: 1, replies: [] }], permissions: { canPropose: true, canReply: true, canArchive: false } }) })
        : route.fulfill({ status: 403, contentType: 'application/json', body: '{"error":"forbidden"}' });
    });
    await page.goto(`${server.url}/index.html#assembly`, { waitUntil: 'domcontentloaded' });
    await page.getByText('Synthetic assembly topic', { exact: true }).waitFor();
    await blurFocusRace(page);
    await page.waitForFunction(() => document.visibilityState === 'visible');
    await page.waitForTimeout(80);
    assert.equal(reads, 2, 'Assembly queues exactly one read after rapid blur/focus');
    await page.getByText('Synthetic assembly topic', { exact: true }).waitFor({ state: 'detached' });
    assert.equal(await page.getByText('Synthetic assembly topic', { exact: true }).count(), 0, 'Assembly clears private rows after denial');
    await context.close();
  }

  // Achievements: a ready-to-ready permission downgrade removes write affordances and holder choices, retaining allowed reads.
  {
    const context = await browser.newContext({ viewport: { width: 1000, height: 850 } });
    const page = await context.newPage();
    let reads = 0;
    await page.route('**/api/community-life/achievements**', route => {
      if (route.request().method() === 'PATCH') return route.fulfill({ status: 409, contentType: 'application/json', body: '{"status":"conflict"}' });
      reads++;
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ready', items: [achievement], permissions: { canManage: reads < 3 }, holders: [achievementHolder] }) });
    });
    await page.goto(`${server.url}/index.html#achievements`, { waitUntil: 'domcontentloaded' });
    await page.getByText('Synthetic achievement', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Исправить показатель или основание', exact: true }).click();
    const editForm = page.locator('.cl-form-card');
    await editForm.waitFor();
    await editForm.locator('input').nth(1).fill('Synthetic changed basis');
    await editForm.getByRole('button', { name: 'Сохранить исправление', exact: true }).click();
    await page.getByRole('region', { name: 'Реестр подтверждённых достижений MAD' }).getByRole('alert').waitFor();
    assert.equal(reads, 2, 'the synthetic conflict read returns a current allowed revision');
    await blurFocusRace(page);
    await page.waitForTimeout(80);
    assert.equal(reads, 3, 'Achievements coalesces rapid blur/focus into one revalidation');
    await editForm.waitFor({ state: 'detached' });
    assert.equal(await page.getByText('Synthetic achievement', { exact: true }).count(), 1, 'permitted achievement read remains visible');
    assert.equal(await page.getByText('Synthetic holder option', { exact: true }).count(), 0, 'the write-only holder choice is removed');
    assert.ok(await page.getByText('Актуальная разрешённая версия показана ниже. Ваши изменения сохранены. Проверьте поля и подтвердите отдельным действием.', { exact: true }).count() >= 1, 'previous conflict remains visible after a write permission downgrade');
    await context.close();
  }

  // Admin: reopening a trusted panel then losing access closes it and clears its contents.
  {
    const context = await browser.newContext({ viewport: { width: 1000, height: 850 } });
    const page = await context.newPage();
    let reads = 0;
    await page.route('**/api/admin/overview', route => {
      reads++;
      return reads === 1
        ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ready', permissions: { canManageAutomation: false, canGrantSiteAdmin: false, canViewAudit: false, actorRole: 'Synthetic role', isSiteAdministrator: false }, controls: [], technicalGrants: [] }) })
        : route.fulfill({ status: 403, contentType: 'application/json', body: '{"error":"forbidden"}' });
    });
    await page.goto(`${server.url}/index.html#home`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Открыть панель управления администратора' }).click();
    await page.getByRole('dialog').waitFor();
    await blurFocusRace(page);
    await page.waitForTimeout(80);
    assert.equal(reads, 2, 'Admin coalesces rapid blur/focus into one overview read');
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    assert.equal(await page.getByRole('heading', { name: 'Панель администратора MAD', exact: true }).count(), 0);
    await context.close();
  }

  // Calendar: capability revocation clears the draft and invalidates an in-flight create response; restored capability starts blank with a new key.
  {
    const context = await browser.newContext({ viewport: { width: 1000, height: 850 } });
    const page = await context.newPage();
    let capabilityReads = 0;
    const createKeys = [];
    let releaseCreate;
    let announceCreate;
    const createStarted = new Promise(resolveStarted => { announceCreate = resolveStarted; });
    await page.route('**/api/community-life/home', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(homeFeed) }));
    await page.route('**/api/community-life/calendar/events', async route => {
      if (route.request().method() === 'GET') {
        capabilityReads++;
        if (capabilityReads === 2) return route.fulfill({ status: 403, contentType: 'application/json', body: '{"error":"forbidden"}' });
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ allowed: true, audiences: ['Synthetic audience'] }) });
      }
      createKeys.push(route.request().headers()['idempotency-key']);
      if (createKeys.length === 1) {
        announceCreate();
        await new Promise(resolveCreate => { releaseCreate = resolveCreate; });
      }
      return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ status: 'created', event: { id: 'synthetic-created-event', revision: `synthetic-r${createKeys.length}`, title: 'Synthetic draft', description: 'Synthetic description', time: '2027-01-01T12:00:00Z' } }) });
    });
    await page.goto(`${server.url}/index.html#calendar`, { waitUntil: 'domcontentloaded' });
    const createForm = page.locator('#calendar-create-heading').locator('..').locator('..').locator('form');
    await createForm.waitFor();
    const inputs = createForm.locator('input');
    await inputs.nth(0).fill('Synthetic draft');
    await createForm.locator('textarea').fill('Synthetic description');
    await inputs.nth(1).fill('2027-01-01T12:00');
    const firstPost = page.waitForResponse(response => new URL(response.url()).pathname === '/api/community-life/calendar/events' && response.request().method() === 'POST');
    await createForm.getByRole('button', { name: 'Сохранить событие', exact: true }).click();
    await createStarted;
    const firstKey = createKeys[0];
    await blurFocusRace(page);
    await page.waitForTimeout(100);
    assert.equal(capabilityReads, 2, 'Calendar capability refresh is coalesced');
    await page.locator('#calendar-create-heading').waitFor({ state: 'detached' });
    releaseCreate();
    await firstPost;
    await page.waitForTimeout(30);
    await blurFocusRace(page);
    await page.waitForTimeout(100);
    assert.equal(capabilityReads, 3, 'Calendar capability returns on the next visibility cycle');
    await page.locator('#calendar-create-heading').waitFor();
    const restoredForm = page.locator('#calendar-create-heading').locator('..').locator('..').locator('form');
    assert.equal(await restoredForm.locator('input').nth(0).inputValue(), '', 're-enabled creation starts with a cleared title draft');
    await restoredForm.locator('input').nth(0).fill('Synthetic draft');
    await restoredForm.locator('textarea').fill('Synthetic description');
    await restoredForm.locator('input').nth(1).fill('2027-01-01T12:00');
    await restoredForm.getByRole('button', { name: 'Сохранить событие', exact: true }).click();
    await page.waitForFunction(() => document.body.innerText.includes('Synthetic draft'));
    assert.equal(createKeys.length, 2);
    assert.notEqual(createKeys[1], firstKey, 'capability loss clears the old create idempotency key');
    await context.close();
  }
});
