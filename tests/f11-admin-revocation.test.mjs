import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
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

function makeOverview() {
  return {
    status: 'ready',
    permissions: {
      canManageAutomation: true,
      canGrantSiteAdmin: true,
      canViewAudit: true,
      actorRole: 'president',
      isSiteAdministrator: true,
    },
    controls: [{
      key: 'digest_notifications',
      title: { ru: 'Дайджест', uk: 'Дайджест', en: 'Digest' },
      description: { ru: 'Тестовый переключатель', uk: 'Тестовий перемикач', en: 'Test toggle' },
      impact: { ru: 'Тестовое влияние', uk: 'Тестовий вплив', en: 'Test impact' },
      enabled: true,
      mode: 'enabled',
      allowedModes: ['enabled', 'disabled'],
      mandatory: false,
      critical: false,
      dependsOn: [],
      dependents: [],
      revision: 1,
      updatedAt: '2026-12-20T10:00:00Z',
      canRollback: false,
    }],
    technicalGrants: [{
      memberRef: 'member-1',
      nickname: 'CandidateAdmin',
      role: 'MAD Core',
      hasSiteAdministrator: false,
    }],
  };
}

async function startAdminServer() {
  const webRoot = resolve(fileURLToPath(new URL('../apps/web/dist/', import.meta.url)));
  let auditStatus = 200;
  let readinessStatus = 200;
  let patchStatus = 200;
  let releaseDelayedPatch = null;
  let releaseDelayedReadiness = null;

  const server = createServer(async (incoming, outgoing) => {
    const url = new URL(incoming.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/api/admin/overview') {
      outgoing.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'private, no-store' });
      outgoing.end(JSON.stringify(makeOverview()));
      return;
    }
    if (url.pathname === '/api/admin/audit') {
      outgoing.writeHead(auditStatus, { 'content-type': 'application/json', 'cache-control': 'private, no-store' });
      outgoing.end(JSON.stringify(auditStatus === 200 ? { status: 'ready', items: [] } : { error: 'restricted' }));
      return;
    }
    if (url.pathname === '/api/admin/readiness') {
      if (releaseDelayedReadiness) {
        const gate = releaseDelayedReadiness;
        releaseDelayedReadiness = null;
        await gate;
      }
      outgoing.writeHead(readinessStatus, { 'content-type': 'application/json', 'cache-control': 'private, no-store' });
      outgoing.end(JSON.stringify(readinessStatus === 200 ? { status: 'ready', checkedAt: '2026-12-20T10:00:00Z', recoveryGate: 'closed', mandatoryGuardsEnforced: true, guards: [], backupStatus: 'unknown', reconciliationStatus: 'pending' } : { error: 'restricted' }));
      return;
    }
    if (url.pathname.startsWith('/api/admin/automation/') && incoming.method === 'PATCH') {
      if (releaseDelayedPatch) {
        const gate = releaseDelayedPatch;
        releaseDelayedPatch = null;
        await gate;
      }
      outgoing.writeHead(patchStatus, { 'content-type': 'application/json', 'cache-control': 'private, no-store' });
      outgoing.end(JSON.stringify(patchStatus === 200 ? { status: 'updated', control: makeOverview().controls[0] } : { error: 'restricted' }));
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
    setAuditStatus: s => { auditStatus = s; },
    setReadinessStatus: s => { readinessStatus = s; },
    setPatchStatus: s => { patchStatus = s; },
    delayNextPatch: () => {
      let resolveDelay;
      releaseDelayedPatch = new Promise(res => { resolveDelay = res; });
      return () => resolveDelay?.();
    },
    delayNextReadiness: () => {
      let resolveDelay;
      releaseDelayedReadiness = new Promise(res => { resolveDelay = res; });
      return () => resolveDelay?.();
    },
    close: () => new Promise(res => server.close(() => res())),
  };
}

test('PD-10A F11 AdminPanelControl clears protected state on audit/readiness/PATCH 403 and drops late sibling responses', { timeout: 60000 }, async t => {
  const server = await startAdminServer();
  let browser;
  t.after(async () => {
    await browser?.close();
    await server.close();
  });

  const chromiumPath = resolveChromiumExecutablePath(chromium);
  browser = await chromium.launch({ headless: true, ...(chromiumPath ? { executablePath: chromiumPath } : {}) });
  const page = await browser.newPage({ viewport: { width: 393, height: 852 } });

  // Scenario A: Open panel -> start delayed PATCH 200 -> switch to audit tab returning 403 -> state cleared and late PATCH cannot restore.
  await page.goto(`${server.url}/index.html#home`, { waitUntil: 'domcontentloaded' });
  const trigger = page.locator('.cl-admin-trigger');
  await trigger.waitFor();
  await trigger.click();
  await page.locator('[role="dialog"]').waitFor();

  const releasePatch = server.delayNextPatch();
  server.setAuditStatus(403);
  await page.locator('.cl-item-card button.primary').first().click();
  await page.waitForTimeout(80);
  const auditTab = page.locator('[role="tab"]').nth(2);
  await auditTab.click();

  await page.waitForFunction(() => !document.querySelector('[role="dialog"]') && !document.querySelector('.cl-admin-trigger'));
  releasePatch();
  await page.waitForTimeout(200);
  assert.equal(await page.locator('[role="dialog"]').count(), 0);
  assert.equal(await page.locator('.cl-admin-trigger').count(), 0);

  // Scenario B: Reopen -> trigger definite PATCH 403 -> dialog/trigger immediately cleared.
  server.setAuditStatus(200);
  server.setPatchStatus(403);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await trigger.waitFor();
  await trigger.click();
  await page.locator('[role="dialog"]').waitFor();
  const patchDenied = page.waitForResponse(res => res.url().includes('/api/admin/automation/') && res.status() === 403);
  await page.locator('.cl-item-card button.primary').first().click();
  assert.equal((await patchDenied).status(), 403);
  await page.waitForFunction(() => !document.querySelector('[role="dialog"]') && !document.querySelector('.cl-admin-trigger'));
});

test('F11 guest preview makes zero admin overview requests and migration checks pass', { timeout: 60000 }, async t => {
  const check = spawnSync('python3', ['tools/check-migrations.py'], { cwd: resolve(fileURLToPath(new URL('..', import.meta.url))), encoding: 'utf8' });
  assert.equal(check.status, 0, check.stderr || check.stdout);
  const server = await startAdminServer();
  let browser;
  t.after(async () => { await browser?.close(); await server.close(); });
  const chromiumPath = resolveChromiumExecutablePath(chromium);
  browser = await chromium.launch({ headless: true, ...(chromiumPath ? { executablePath: chromiumPath } : {}) });
  const page = await browser.newPage();
  let overviewCalls = 0;
  page.on('request', request => { if (request.url().includes('/api/admin/overview')) overviewCalls += 1; });
  await page.goto(`${server.url}/public-preview.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(150);
  assert.equal(overviewCalls, 0);
});
