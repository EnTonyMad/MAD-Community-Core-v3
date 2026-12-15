import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createSyntheticMatchesHttpHarness } from '../tests/support/matches-http-harness.mjs';
import { SYNTHETIC_IDENTITY_HTTP_PATHS as paths } from './identity-admin/local-http-contract.mjs';
import { startConnectedMatchesDemo } from './demo-connected-matches.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const folder = await mkdtemp(join(tmpdir(), 'mad-f-wave2-persistence-'));
const filename = join(folder, 'owner.sqlite');
let run;
let demo;
let matches;
let browser;

async function startIdentityProcess() {
  const child = fork(new URL('../tests/support/identity-admin-process.mjs', import.meta.url), [filename]);
  const [baseUrl] = await Promise.race([
    once(child, 'message'),
    once(child, 'exit').then(([code]) => { throw new Error(`identity process exited before ready: ${code}`); }),
  ]);
  async function request(path, { body, cookie } = {}) {
    const response = await fetch(baseUrl + path, {
      method: body ? 'POST' : 'GET',
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    assert.match(response.headers.get('cache-control') ?? '', /no-store/);
    return { status: response.status, cookie: response.headers.get('set-cookie')?.split(';', 1)[0], body: await response.json() };
  }
  async function audit() {
    const reply = once(child, 'message');
    child.send('audit');
    const [events] = await reply;
    return events;
  }
  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const stopped = once(child, 'exit');
    child.kill('SIGKILL');
    await stopped;
  }
  return { baseUrl, child, request, audit, stop };
}

try {
  run = await startIdentityProcess();
  matches = createSyntheticMatchesHttpHarness({ scenario: 'archive' });
  const pathsSet = new Set([paths.session, paths.roster, paths.operations, paths.memberRemoveReadiness]);
  const combinedFixture = {
    async fetch(request) {
      const url = new URL(request.url);
      if (pathsSet.has(url.pathname)) {
        const body = ['GET', 'HEAD'].includes(request.method) ? undefined : await request.arrayBuffer();
        return fetch(new URL(`${url.pathname}${url.search}`, run.baseUrl), {
          method: request.method, headers: request.headers, ...(body ? { body } : {}),
        });
      }
      return matches.fetch(request);
    },
    async close() { await matches.close(); },
  };
  demo = await startConnectedMatchesDemo({ fixture: combinedFixture, privatePaths: [...pathsSet] });
  browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });

  const signin = await run.request(paths.session, { body: { provider: 'steam', assertion: 'stub-president' } });
  assert.equal(signin.status, 200);
  const initialCookie = signin.cookie;
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const cookieName = initialCookie.slice(0, initialCookie.indexOf('='));
  const cookieValue = initialCookie.slice(initialCookie.indexOf('=') + 1);
  await context.addCookies([{ name: cookieName, value: cookieValue, url: demo.url, httpOnly: true, sameSite: 'Strict' }]);
  const page = await context.newPage();
  const mutationRequests = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname === paths.operations && request.method() === 'POST') mutationRequests.push(request.postDataJSON());
  });
  await page.goto(`${demo.url}/#roster`, { waitUntil: 'domcontentloaded' });
  const panel = page.getByTestId('member-removal-admin');
  await panel.waitFor();
  assert.equal(await panel.getByText('Synthetic Removal Target').count(), 1);
  await panel.getByRole('button', { name: 'Удалить синтетическую цель' }).click();
  await panel.getByRole('button', { name: 'Подтвердить' }).click();
  await panel.getByRole('status').filter({ hasText: 'Синтетический ростер обновлён' }).waitFor();
  assert.deepEqual(mutationRequests, [{ operation: 'memberRemove' }]);
  const beforeRestart = await run.request(paths.roster, { cookie: initialCookie });
  assert.equal(beforeRestart.status, 200);
  assert.equal(beforeRestart.body.items.some(item => item.nickname === 'Synthetic Removal Target'), false);
  const auditBeforeRestart = await run.audit();
  assert.equal(auditBeforeRestart.length, 1);

  // Kill the loopback identity process, preserving only the established SQLite owner store.
  await run.stop();
  run = await startIdentityProcess();
  assert.equal((await run.request(paths.roster, { cookie: initialCookie })).status, 401, 'process-local session is invalid after restart');

  const reauthenticated = await run.request(paths.session, { body: { provider: 'steam', assertion: 'stub-president' } });
  assert.equal(reauthenticated.status, 200);
  const restartedRoster = await run.request(paths.roster, { cookie: reauthenticated.cookie });
  assert.equal(restartedRoster.status, 200);
  assert.equal(restartedRoster.body.items.some(item => item.nickname === 'Synthetic Removal Target'), false, 'SQLite state survives process death');
  const auditAfterRestart = await run.audit();
  assert.deepEqual(auditAfterRestart, auditBeforeRestart, 'the same single audit event survives restart');

  await context.addCookies([{
    name: cookieName,
    value: reauthenticated.cookie.slice(reauthenticated.cookie.indexOf('=') + 1),
    url: demo.url, httpOnly: true, sameSite: 'Strict',
  }]);
  await page.reload({ waitUntil: 'domcontentloaded' });
  const restartedPanel = page.getByTestId('member-removal-admin');
  await restartedPanel.waitFor();
  await restartedPanel.getByRole('status').filter({ hasText: 'Синтетической цели нет' }).waitFor();
  assert.equal(await restartedPanel.getByRole('button', { name: 'Удалить синтетическую цель' }).count(), 0, 'UI reflects persisted absence and offers no repeat action');

  const duplicate = await run.request(paths.operations, { cookie: reauthenticated.cookie, body: { operation: 'memberRemove' } });
  assert.equal(duplicate.status, 200, 'the server accepts an idempotent retry');
  assert.deepEqual(await run.audit(), auditBeforeRestart, 'retry adds no second audit event');
  const finalRoster = await run.request(paths.roster, { cookie: reauthenticated.cookie });
  assert.equal(finalRoster.body.items.some(item => item.nickname === 'Synthetic Removal Target'), false);
  assert.equal(mutationRequests.length, 1, 'the UI issued exactly one mutation');

  console.log(JSON.stringify({
    result: 'PASS', browser: 'Chromium', persistence: 'SQLite openSyntheticIdentityState from identity-admin-restart.test.mjs',
    processRestart: true, sameDatabaseFile: true,
    checks: ['UI readiness and confirmation', 'UI mutation body is operation-only', 'server roster updated before restart', 'identity adapter process killed and restarted', 'old process session rejected', 'reauthenticated server roster remains updated', 'UI shows target absent and hides action', 'one audit event survives restart', 'idempotent retry does not add audit event'],
    uiMutationRequests: mutationRequests.length, auditEventsAfterRestart: auditAfterRestart.length,
  }, null, 2));
  await context.close();
} finally {
  await browser?.close();
  await demo?.close();
  await run?.stop();
  await rm(folder, { recursive: true, force: true });
}
