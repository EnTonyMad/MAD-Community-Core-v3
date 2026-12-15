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
  page.on('request', request => {
    if (new URL(request.url()).pathname === paths.operations && request.method() === 'POST') mutationRequests.push(request.postDataJSON());
  });
  await context.addCookies([{ name: cookieName, value: firstCookie.slice(firstCookie.indexOf('=') + 1), url: demo.url, httpOnly: true, sameSite: 'Strict' }]);
  await page.goto(`${demo.url}/#roster`, { waitUntil: 'domcontentloaded' });
  const panel = page.getByTestId('member-removal-admin');
  await panel.waitFor();
  assert.equal(await panel.getByText('Synthetic Removal Target').count(), 1);
  await panel.getByRole('button', { name: 'Удалить синтетическую цель' }).click();
  await panel.getByRole('button', { name: 'Подтвердить' }).click();
  await panel.getByRole('status').filter({ hasText: 'Синтетический ростер обновлён' }).waitFor();
  assert.deepEqual(mutationRequests, [{ operation: 'memberRemove' }]);
  const beforeRestart = await request(demo.url, paths.roster, { cookie: firstCookie });
  assert.equal(beforeRestart.status, 200);
  assert.equal(beforeRestart.body.items.some(item => item.nickname === 'Synthetic Removal Target'), false);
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

  const restartedContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await restartedContext.addCookies([{ name: cookieName, value: reauthenticated.cookie.slice(reauthenticated.cookie.indexOf('=') + 1), url: demo.url, httpOnly: true, sameSite: 'Strict' }]);
  const restartedPage = await restartedContext.newPage();
  await restartedPage.goto(`${demo.url}/#roster`, { waitUntil: 'domcontentloaded' });
  const restartedPanel = restartedPage.getByTestId('member-removal-admin');
  await restartedPanel.waitFor();
  await restartedPanel.getByRole('status').filter({ hasText: 'Синтетической цели нет' }).waitFor();
  assert.equal(await restartedPanel.getByRole('button', { name: 'Удалить синтетическую цель' }).count(), 0, 'UI shows persisted absence and offers no repeat action');

  const duplicate = await request(demo.url, paths.operations, { cookie: reauthenticated.cookie, body: { operation: 'memberRemove' } });
  assert.equal(duplicate.status, 200, 'the server accepts an idempotent retry');
  const auditAfterRestart = persistedAudit();
  assert.deepEqual(auditAfterRestart, auditBeforeRestart, 'the same single audit event survives restart and retry');
  assert.equal((await request(demo.url, paths.roster, { cookie: reauthenticated.cookie })).body.items.some(item => item.nickname === 'Synthetic Removal Target'), false);
  assert.deepEqual(mutationRequests, [{ operation: 'memberRemove' }], 'browser submitted only the fixed operation once');
  console.log(JSON.stringify({
    result: 'PASS', browser: 'Chromium', runtime: 'tools/demo-connected-matches.mjs --synthetic-identity-admin --identity-sqlite <same-file>',
    loopback: '127.0.0.1', processRestart: true, sameDatabaseFile: true,
    checks: ['explicit synthetic sign-in; no automatic session', 'UI confirmation removed synthetic target', 'same CLI restarted with same SQLite file', 'old session rejected after restart', 'reauthenticated UI shows target absent and action hidden', 'one audit event persisted unchanged after restart and idempotent retry'],
    uiMutationRequests: mutationRequests.length, auditEventsAfterRestart: auditAfterRestart.length,
  }, null, 2));
  await restartedContext.close();
} finally {
  await browser?.close();
  await demo?.stop();
  await rm(folder, { recursive: true, force: true });
}
