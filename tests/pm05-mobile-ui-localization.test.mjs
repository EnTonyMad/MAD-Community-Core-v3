import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { chromium } from 'playwright';
import { resolveChromiumExecutablePath } from './support/chromium-executable.mjs';

const webRoot = resolve(fileURLToPath(new URL('../apps/web/dist/', import.meta.url)));
const types = new Map([['.html', 'text/html; charset=utf-8'], ['.js', 'text/javascript; charset=utf-8'], ['.css', 'text/css; charset=utf-8'], ['.svg', 'image/svg+xml']]);

test('PM-05 localized media labels, mobile admin layout, and connected badge state', { timeout: 60000 }, async t => {
  const chromiumPath = resolveChromiumExecutablePath(chromium);
  const browser = await chromium.launch({ headless: true, ...(chromiumPath ? { executablePath: chromiumPath } : {}) });
  t.after(async () => { await browser.close(); });
  const page = await browser.newPage({ viewport: { width: 393, height: 852 } });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.pathname.startsWith('/api/')) {
      let body = { error: 'unavailable' };
      if (url.pathname === '/api/community-life/media') body = { status: 'ready', items: [{ mediaId: 'media-1', category: 'highlight', title: 'Test media', description: 'Fixture description', sourceKind: 'member-submission', sourceUrl: null, submittedAt: '2026-12-20T18:00:00Z', revision: 1, moderationStatus: 'approved' }], permissions: { canSubmit: false, canModerate: false } };
      if (url.pathname === '/api/admin/overview') body = { status: 'ready', permissions: { canManageAutomation: false, canGrantSiteAdmin: false, canViewAudit: false, actorRole: 'admin', isSiteAdministrator: true }, controls: [], technicalGrants: [] };
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    }
    const requested = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
    let filename = resolve(webRoot, `.${requested}`);
    if (!filename.startsWith(`${webRoot}/`)) return route.fulfill({ status: 404 });
    try { if ((await stat(filename)).isDirectory()) filename = join(filename, 'index.html'); }
    catch { return route.fulfill({ status: 404 }); }
    return route.fulfill({ status: 200, contentType: types.get(extname(filename)) ?? 'application/octet-stream', body: await readFile(filename) });
  });

  for (const [locale, expected] of [['ru', 'Подборка · Публикация участника'], ['uk', 'Добірка · Публікація учасника'], ['en', 'Highlight · Member submission']]) {
    await page.goto('http://pm05.test/index.html#home', { waitUntil: 'domcontentloaded' });
    await page.evaluate(value => localStorage.setItem('mad.ui.locale', value), locale);
    await page.reload({ waitUntil: 'domcontentloaded' });
    try { await page.getByText('Test media', { exact: true }).waitFor({ timeout: 5000 }); }
    catch { assert.fail(`media fixture did not render: ${(await page.locator('body').innerText()).slice(0, 1000)}`); }
    const metadata = await page.locator('.cl-home-item .cl-meta-line').innerText();
    assert.equal(metadata, expected);
    assert.doesNotMatch(metadata, /HIGHLIGHT\s*·\s*member-submission/i);
  }

  await page.goto('http://pm05.test/index.html#home', { waitUntil: 'domcontentloaded' });
  await page.locator('.cl-admin-trigger').waitFor();
  await page.locator('.mobile-nav-toggle').click();
  const layout = await page.evaluate(() => {
    const admin = document.querySelector('.cl-admin-trigger').getBoundingClientRect();
    const nav = document.querySelector('.main-nav').getBoundingClientRect();
    return { width: document.documentElement.scrollWidth, overlap: admin.left < nav.right && admin.right > nav.left && admin.top < nav.bottom && admin.bottom > nav.top };
  });
  assert.equal(layout.width, 393, 'page must not overflow horizontally at 393px');
  assert.equal(layout.overlap, false, 'admin trigger must not overlap the visible navigation');
  assert.equal(await page.locator('.demo-badge').count(), 0, 'connected non-synthetic index render must not show a demo badge');
});
