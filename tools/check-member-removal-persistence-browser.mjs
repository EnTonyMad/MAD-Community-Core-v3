import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { openSyntheticIdentityState } from './identity-admin/local-state-store.mjs';
import { SYNTHETIC_IDENTITY_HTTP_PATHS as paths } from './identity-admin/local-http-contract.mjs';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const runtime = fileURLToPath(new URL('./demo-connected-matches.mjs', import.meta.url));
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const folder = await mkdtemp(join(tmpdir(), 'mad-f-wave2-persistence-'));
const filename = join(folder, 'owner.sqlite');
let demo;
let browser;

async function startDemo() {
  const child = spawn(process.execPath, [runtime, '--synthetic-identity-admin', '--identity-sqlite', filename], {
    cwd: repoRoot,
    env: { ...process.env, MAD_MATCH_DEMO_PORT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  let errors = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { errors += chunk; });
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`demo did not become ready: ${output}\n${errors}`)), 10_000);
    const inspect = () => {
      const match = output.match(/Synthetic connected matches demo: (http:\/\/127\.0\.0\.1:\d+)/);
      if (match) { clearTimeout(timer); resolve(match[1]); }
      if (child.exitCode !== null || child.signalCode !== null) {
        clearTimeout(timer);
        reject(new Error(`demo exited before ready: ${output}\n${errors}`));
      }
    };
    child.stdout.on('data', inspect);
    child.once('exit', inspect);
  });
  return {
    child, url,
    async stop() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exited = once(child, 'exit');
      child.kill('SIGTERM');
      await exited;
    },
  };
}

async function request(baseUrl, path, { body, cookie } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  assert.match(response.headers.get('cache-control') ?? '', /no-store/);
  return { status: response.status, cookie: response.headers.get('set-cookie')?.split(';', 1)[0], body: await response.json() };
}

async function visibleMainRoster(page) {
  await page.locator('.roster-connected .match-card').first().waitFor();
  const counter = await page.locator('[aria-labelledby="roster-list-heading"] .panel-counter').innerText();
  return { count: Number(counter), text: await page.locator('.roster-connected .match-list').innerText() };
}

function persistedAudit() {
  const store = openSyntheticIdentityState(filename);
  try {
    return store.loadOrInitialize({ people: [], communityRevision: 1, accessRevision: 1, auditEvents: [], commandReceipts: [] }).state.auditEvents;
  } finally { store.close(); }
}

try {
  demo = await startDemo();
  assert.match(new URL(demo.url).hostname, /^127\.0\.0\.1$/);
  browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });

  const signin = await request(demo.url, paths.session, { body: { provider: 'steam', assertion: 'stub-president' } });
  assert.equal(signin.status, 200);
  const firstCookie = signin.cookie;
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const cookieName = firstCookie.slice(0, firstCookie.indexOf('='));
  const page = await context.newPage();
  const mutationRequests = [];
  const mutationStatuses = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname === paths.operations && request.method() === 'POST') mutationRequests.push(request.postDataJSON());
  });
  page.on('response', response => {
    if (new URL(response.url()).pathname === paths.operations && response.request().method() === 'POST') mutationStatuses.push(response.status());
  });
  await context.addCookies([{ name: cookieName, value: firstCookie.slice(firstCookie.indexOf('=') + 1), url: demo.url, httpOnly: true, sameSite: 'Strict' }]);
  await page.goto(`${demo.url}/#roster`, { waitUntil: 'domcontentloaded' });
  const rosterBefore = await visibleMainRoster(page);
  assert.match(rosterBefore.text, /Synthetic Removal Target/, 'the authorized main roster reads the identity SQLite projection');
  const directMainRoster = await request(demo.url, '/api/roster', { cookie: firstCookie });
  assert.equal(directMainRoster.status, 200);
  assert.equal(directMainRoster.body.items.length, rosterBefore.count);
  assert.equal(directMainRoster.body.items.some(item => item.nickname === 'Synthetic Removal Target'), true);

  // The same approved DTO profile route remains backed by the identity roster application.
  await page.locator('[data-roster-profile-trigger="0"]').click();
  await page.locator('#roster-profile-heading').waitFor();
  await page.getByRole('button', { name: 'Вернуться к ростеру' }).click();
  await visibleMainRoster(page);

  let revokeNextReadiness = false;
  await page.route('**/member-remove/readiness', async route => {
    if (revokeNextReadiness && route.request().method() === 'GET') {
      revokeNextReadiness = false;
      await route.fulfill({ status: 403, contentType: 'application/json', headers: { 'cache-control': 'private, no-store' }, body: '{"error":"restricted"}' });
      return;
    }
    await route.continue();
  });
  const panel = page.getByTestId('member-removal-admin');
  await panel.waitFor();
  await panel.getByRole('button', { name: 'Удалить синтетическую цель' }).click();
  revokeNextReadiness = true;
  await panel.getByRole('button', { name: 'Подтвердить' }).click();
  await panel.waitFor({ state: 'detached' });
  const rosterAfterRevocation = await visibleMainRoster(page);
  assert.equal(rosterAfterRevocation.count, rosterBefore.count, 'revoked readiness leaves the main roster count unchanged');
  assert.match(rosterAfterRevocation.text, /Synthetic Removal Target/, 'revoked readiness leaves the target in the main roster');
  assert.equal(mutationRequests.length, 0, 'revoked readiness prevents the mutation request');
  assert.equal(persistedAudit().length, 0, 'revoked readiness creates no persistent audit event');

  let rejectNextMutation = true;
  await page.route('**/__synthetic/identity/operations', async route => {
    if (rejectNextMutation && route.request().method() === 'POST' && new URL(route.request().url()).pathname === paths.operations) {
      rejectNextMutation = false;
      await route.fulfill({ status: 403, contentType: 'application/json', headers: { 'cache-control': 'private, no-store' }, body: '{"error":"restricted"}' });
      return;
    }
    await route.continue();
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await visibleMainRoster(page);
  await panel.waitFor();
  await panel.getByRole('button', { name: 'Удалить синтетическую цель' }).click();
  await panel.getByRole('button', { name: 'Подтвердить' }).click();
  await panel.waitFor({ state: 'detached' });
  const rosterAfterRefusal = await visibleMainRoster(page);
  assert.equal(rosterAfterRefusal.count, rosterBefore.count, 'a refused action leaves the main roster count unchanged');
  assert.match(rosterAfterRefusal.text, /Synthetic Removal Target/, 'a refused action leaves the target in the main roster');
  assert.equal(persistedAudit().length, 0, 'a refused action creates no persistent audit event');

  // Restore the authorized action, then make the first post-commit primary-roster read fail once.
  await page.reload({ waitUntil: 'domcontentloaded' });
  const rosterAfterReload = await visibleMainRoster(page);
  assert.equal(rosterAfterReload.count, rosterBefore.count);
  let failNextMainRosterRefresh = false;
  await page.route('**/api/roster', async route => {
    if (failNextMainRosterRefresh && new URL(route.request().url()).pathname === '/api/roster') {
      failNextMainRosterRefresh = false;
      await route.fulfill({ status: 503, contentType: 'application/json', headers: { 'cache-control': 'private, no-store' }, body: '{"error":"temporary_unavailable"}' });
      return;
    }
    await route.continue();
  });
  const beforeSuccessTimeOrigin = await page.evaluate(() => performance.timeOrigin);
  const successPanel = page.getByTestId('member-removal-admin');
  await successPanel.waitFor();
  await successPanel.getByRole('button', { name: 'Удалить синтетическую цель' }).click();
  failNextMainRosterRefresh = true;
  await successPanel.getByRole('button', { name: 'Подтвердить' }).click();
  await successPanel.getByRole('alert').filter({ hasText: 'основной ростер не удалось обновить' }).waitFor();
  assert.equal(await successPanel.getByRole('status').filter({ hasText: 'Синтетический ростер обновлён' }).count(), 0, 'failed primary refresh is not shown as synchronized success');
  const retryRosterSync = successPanel.getByRole('button', { name: 'Повторить обновление ростера' });
  await retryRosterSync.click();
  await successPanel.getByRole('status').filter({ hasText: 'Синтетический ростер обновлён' }).waitFor();
  const rosterAfterSuccess = await visibleMainRoster(page);
  assert.equal(rosterAfterSuccess.count, rosterBefore.count - 1, 'main roster counter changes from N to N-1 after the successful read');
  assert.doesNotMatch(rosterAfterSuccess.text, /Synthetic Removal Target/);
  assert.equal(await page.evaluate(() => performance.timeOrigin), beforeSuccessTimeOrigin, 'main roster refreshed without a document reload');
  assert.deepEqual(mutationRequests, [{ operation: 'memberRemove' }, { operation: 'memberRemove' }]);
  assert.deepEqual(mutationStatuses, [403, 200]);
  const beforeRestart = await request(demo.url, paths.roster, { cookie: firstCookie });
  assert.equal(beforeRestart.status, 200);
  assert.equal(beforeRestart.body.items.some(item => item.nickname === 'Synthetic Removal Target'), false);
  const mainRosterBeforeRestart = await request(demo.url, '/api/roster', { cookie: firstCookie });
  assert.equal(mainRosterBeforeRestart.body.items.length, rosterBefore.count - 1);
  await context.close();

  // Stop the exact CLI process and relaunch the same command with the same file.
  await demo.stop();
  demo = null;
  const auditBeforeRestart = persistedAudit();
  assert.equal(auditBeforeRestart.length, 1, 'one audit event is committed before restart');

  demo = await startDemo();
  assert.equal((await request(demo.url, paths.roster, { cookie: firstCookie })).status, 401, 'process-local session is invalid after restart');
  const reauthenticated = await request(demo.url, paths.session, { body: { provider: 'steam', assertion: 'stub-president' } });
  assert.equal(reauthenticated.status, 200);
  const restartedRoster = await request(demo.url, paths.roster, { cookie: reauthenticated.cookie });
  assert.equal(restartedRoster.status, 200);
  assert.equal(restartedRoster.body.items.some(item => item.nickname === 'Synthetic Removal Target'), false, 'SQLite state survives process death');
  const mainRosterAfterRestart = await request(demo.url, '/api/roster', { cookie: reauthenticated.cookie });
  assert.equal(mainRosterAfterRestart.status, 200);
  assert.equal(mainRosterAfterRestart.body.items.length, rosterBefore.count - 1);
  assert.equal(mainRosterAfterRestart.body.items.some(item => item.nickname === 'Synthetic Removal Target'), false);

  const restartedContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await restartedContext.addCookies([{ name: cookieName, value: reauthenticated.cookie.slice(reauthenticated.cookie.indexOf('=') + 1), url: demo.url, httpOnly: true, sameSite: 'Strict' }]);
  const restartedPage = await restartedContext.newPage();
  await restartedPage.goto(`${demo.url}/#roster`, { waitUntil: 'domcontentloaded' });
  const rosterAfterRestartInUi = await visibleMainRoster(restartedPage);
  assert.equal(rosterAfterRestartInUi.count, rosterBefore.count - 1);
  assert.doesNotMatch(rosterAfterRestartInUi.text, /Synthetic Removal Target/);
  assert.equal(await restartedPage.getByTestId('member-removal-admin').count(), 0, 'UI hides action after persisted target removal');

  const duplicate = await request(demo.url, paths.operations, { cookie: reauthenticated.cookie, body: { operation: 'memberRemove' } });
  assert.equal(duplicate.status, 200, 'the server accepts an idempotent retry');
  const auditAfterRestart = persistedAudit();
  assert.deepEqual(auditAfterRestart, auditBeforeRestart, 'the same single audit event survives restart and retry');
  assert.equal((await request(demo.url, paths.roster, { cookie: reauthenticated.cookie })).body.items.some(item => item.nickname === 'Synthetic Removal Target'), false);
  assert.deepEqual(mutationRequests, [{ operation: 'memberRemove' }, { operation: 'memberRemove' }], 'the UI submits the fixed operation once for refusal and once for the confirmed action');
  console.log(JSON.stringify({
    result: 'PASS', browser: 'Chromium', runtime: 'tools/demo-connected-matches.mjs --synthetic-identity-admin --identity-sqlite <same-file>',
    loopback: '127.0.0.1', processRestart: true, sameDatabaseFile: true,
    checks: ['explicit synthetic sign-in; no automatic session', 'main roster target and N counter read from identity state', 'roster profile still reads through the same authorized projection', 'revoked readiness prevents mutation and leaves main roster and audit unchanged', 'refused UI action leaves main roster and audit unchanged', 'confirmed UI action removes target; primary roster refresh retry reaches N-1 without document reload', 'sync failure is not shown as successful refresh', 'same CLI restarted with same SQLite file', 'old session rejected after restart', 'reauthenticated main roster and UI remain at N-1 with target absent', 'one audit event persisted unchanged after restart and idempotent retry'],
    uiMutationRequests: mutationRequests.length, operationStatuses: mutationStatuses, mainRosterBefore: rosterBefore.count,
    mainRosterAfter: rosterAfterSuccess.count, mainRosterAfterRestart: rosterAfterRestartInUi.count, auditEventsAfterRestart: auditAfterRestart.length,
  }, null, 2));
  await restartedContext.close();
} finally {
  await browser?.close();
  await demo?.stop();
  await rm(folder, { recursive: true, force: true });
}
