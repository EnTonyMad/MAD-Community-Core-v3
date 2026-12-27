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
    const requested = decodeURIComponent(url.pathname === '/' ? '/public-preview.html' : url.pathname);
    let filename = resolve(webRoot, `.${requested}`);
    if (!filename.startsWith(`${webRoot}/`)) { response.writeHead(404).end(); return; }
    try { if ((await stat(filename)).isDirectory()) filename = join(filename, 'public-preview.html'); }
    catch { filename = join(webRoot, 'public-preview.html'); }
    response.writeHead(200, { 'content-type': contentTypes.get(extname(filename)) ?? 'application/octet-stream' });
    response.end(await readFile(filename));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Preview server did not bind');
  return { url: `http://127.0.0.1:${address.port}`, close: () => new Promise(done => server.close(done)) };
}

const pair = (a, b) => ({ members: [a, b], eligibleMatches: 5, confirmedOutcomes: { wins: 2, draws: 1, losses: 1 }, unknownOutcomeMatches: 1, winPercent: 50, coverage: 'unknown' });
const summary = { period: 'all', confirmedOutcomes: { wins: 0, draws: 0, losses: 0 }, coverage: 'unknown', dateUncertainMatches: 0, eligibleMatches: 0, knownOutcomeMatches: 0, unknownOutcomeMatches: 0, winPercent: null, metrics: { adr: 'unknown', headshotPercent: 'unknown', kd: 'unknown', rating: 'unknown' }, chemistry: [pair('Synthetic Alpha', 'Synthetic Bravo'), pair('Synthetic Charlie', 'Synthetic Delta')] };
const chronicleBody = { status: 'ready', items: [{ id: 'chronicle-synthetic', eventDate: '2026-01-02', datePrecision: 'day', title: { ru: 'Synthetic Chronicle', uk: 'Synthetic Chronicle', en: 'Synthetic Chronicle' }, summary: { ru: 'Synthetic event body', uk: 'Synthetic event body', en: 'Synthetic event body' }, sourceNote: null, status: 'published', revision: 1, updatedAt: '2026-01-02T00:00:00Z' }], permissions: { canEdit: true } };
const mediaItem = { mediaId: 'synthetic-media-approved', category: 'highlight', title: 'Synthetic approved media', description: 'Synthetic media body', sourceKind: 'member-submission', sourceUrl: null, submittedAt: '2026-01-02T00:00:00Z', revision: 1, moderationStatus: 'approved' };

test('F21 chemistry route and F07/F16 focus revalidation stay scoped and clear denied data', { timeout: 60000 }, async t => {
  const server = await startServer();
  let browser;
  t.after(async () => { await browser?.close(); await server.close(); });
  browser = await chromium.launch({ headless: true, ...(resolveChromiumExecutablePath(chromium) ? { executablePath: resolveChromiumExecutablePath(chromium) } : {}) });

  for (const locale of ['ru', 'uk', 'en']) {
    const context = await browser.newContext({ viewport: { width: 393, height: 852 } });
    await context.addInitScript(value => localStorage.setItem('mad.ui.locale', value), locale);
    const page = await context.newPage();
    await page.route('**/api/matches/summary**', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(summary) }));
    await page.goto(`${server.url}/index.html#chemistry`, { waitUntil: 'domcontentloaded' });
    await page.locator('#archive-summary-heading').waitFor();
    assert.equal(await page.locator('.section-tab[href="#chemistry"]').getAttribute('aria-current'), 'page');
    await page.getByRole('searchbox').fill('Alpha');
    await page.getByRole('heading', { name: 'Synthetic Alpha · Synthetic Bravo' }).waitFor();
    assert.equal(await page.getByRole('heading', { name: 'Synthetic Charlie · Synthetic Delta' }).count(), 0);
    await page.locator('.archive-summary__chemistry-row button').click();
    await page.getByRole('searchbox').fill('');
    await page.locator('.archive-summary__chemistry-row').nth(1).getByRole('button').click();
    assert.equal(await page.locator('.archive-summary__chemistry-row button[aria-pressed="true"]').count(), 2);
    await page.locator('.archive-summary__chemistry-compare').waitFor();
    await context.close();
  }

  for (const target of ['chronicle', 'media']) {
    const context = await browser.newContext({ viewport: { width: 1000, height: 850 } });
    const page = await context.newPage();
    let reads = 0;
    const apiPath = target === 'chronicle' ? '/api/community-life/chronicle' : '/api/community-life/media';
    await page.route(`**${apiPath}`, route => {
      reads++;
      if (reads > 1) return route.fulfill({ status: 403, contentType: 'application/json', body: '{"error":"forbidden"}' });
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(target === 'chronicle'
        ? chronicleBody
        : { status: 'ready', items: [mediaItem], moderationQueue: [], permissions: { canSubmit: true, canModerate: true } }) });
    });
    await page.goto(`${server.url}/index.html${target === 'chronicle' ? '#history' : '#history/media'}`, { waitUntil: 'domcontentloaded' });
    const privateText = target === 'chronicle' ? 'Synthetic event body' : 'Synthetic approved media';
    try { await page.getByText(privateText, { exact: false }).waitFor({ timeout: 3000 }); }
    catch (error) { throw new Error(`${target} fixture did not render (reads=${reads}): ${(await page.locator('body').innerText()).slice(-1200)}`, { cause: error }); }
    assert.equal(reads, 1);
    await page.evaluate(() => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
    });
    await page.waitForFunction(() => document.visibilityState === 'visible');
    await page.waitForTimeout(100);
    assert.equal(reads, 2, `${target} coalesces the rapid blur/focus sequence into one revalidation`);
    await page.getByText(privateText, { exact: false }).waitFor({ state: 'detached' });
    assert.equal(await page.getByText(privateText, { exact: false }).count(), 0, `${target} clears prior content after confirmed denial`);
    await context.close();
  }
});
