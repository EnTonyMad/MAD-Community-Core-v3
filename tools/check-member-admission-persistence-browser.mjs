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
const folder = await mkdtemp(join(tmpdir(), 'mad-member-admission-'));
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

async function addSessionCookie(context, baseUrl, cookie) {
  const name = cookie.slice(0, cookie.indexOf('='));
  await context.addCookies([{ name, value: cookie.slice(cookie.indexOf('=') + 1), url: baseUrl, httpOnly: true, sameSite: 'Strict' }]);
}

async function visibleRoster(page) {
  await page.locator('.roster-connected .match-card').first().waitFor();
  const count = Number(await page.locator('[aria-labelledby="roster-list-heading"] .panel-counter').innerText());
  return { count, text: await page.locator('.roster-connected .match-list').innerText() };
}

function trackOperations(page) {
  const requests = [];
  const statuses = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname === paths.operations && request.method() === 'POST') requests.push(request.postDataJSON());
  });
  page.on('response', response => {
    if (new URL(response.url()).pathname === paths.operations && response.request().method() === 'POST') statuses.push(response.status());
  });
  return { requests, statuses };
}

try {
  demo = await startDemo();
  assert.match(new URL(demo.url).hostname, /^127\.0\.0\.1$/);
  browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });

  const presidentSignIn = await request(demo.url, paths.session, { body: { provider: 'steam', assertion: 'stub-president' } });
  assert.equal(presidentSignIn.status, 200);
  const presidentCookie = presidentSignIn.cookie;
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await addSessionCookie(context, demo.url, presidentCookie);
  const page = await context.newPage();
  const operationLog = trackOperations(page);
  await page.goto(`${demo.url}/#roster`, { waitUntil: 'domcontentloaded' });

  const before = await visibleRoster(page);
  assert.equal(before.count, 7, 'the canonical synthetic roster starts at seven active members');
  assert.doesNotMatch(before.text, /Synthetic Admission Target/);
  const mainBefore = await request(demo.url, '/api/roster', { cookie: presidentCookie });
  assert.equal(mainBefore.status, 200);
  assert.equal(mainBefore.body.items.length, before.count);

  const panel = page.getByTestId('member-admission-admin');
  await panel.waitFor();
  await panel.getByRole('button', { name: 'Принять синтетического участника' }).click();
  const beforeTimeOrigin = await page.evaluate(() => performance.timeOrigin);
  await panel.getByRole('button', { name: 'Подтвердить' }).click();
  await panel.getByRole('status').filter({ hasText: 'основной ростер вырос на одного участника' }).waitFor({ timeout: 5000 });

  const after = await visibleRoster(page);
  assert.equal(after.count, before.count + 1, 'the primary roster counter moves from N to N+1');
  assert.match(after.text, /Synthetic Admission Target/);
  assert.equal(await page.evaluate(() => performance.timeOrigin), beforeTimeOrigin, 'the primary roster refreshed without a document reload');
  assert.deepEqual(operationLog.requests, [{ operation: 'memberAdmit' }], 'the UI sends only the approved operation; target, role and idempotency are server-owned');
  assert.deepEqual(operationLog.statuses, [200]);

  const directAfter = await request(demo.url, '/api/roster', { cookie: presidentCookie });
  assert.equal(directAfter.status, 200);
  const admitted = directAfter.body.items.find(item => item.nickname === 'Synthetic Admission Target');
  assert.equal(admitted?.role, 'Member');
  const auditBeforeRestart = persistedAudit();
  assert.equal(auditBeforeRestart.length, 1);
  assert.equal(auditBeforeRestart[0].action, 'memberAdmit');
  assert.equal(auditBeforeRestart[0].evidenceKind, 'membership-admission-confirmed');

  // A non-President session has roster read access but the server refuses admission.
  const memberSignIn = await request(demo.url, paths.session, { body: { provider: 'alternative', assertion: 'stub-warden' } });
  assert.equal(memberSignIn.status, 200);
  const memberContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await addSessionCookie(memberContext, demo.url, memberSignIn.cookie);
  const memberPage = await memberContext.newPage();
  const memberOperationLog = trackOperations(memberPage);
  await memberPage.goto(`${demo.url}/#roster`, { waitUntil: 'domcontentloaded' });
  const memberBefore = await visibleRoster(memberPage);
  assert.equal(memberBefore.count, after.count);
  const memberPanel = memberPage.getByTestId('member-admission-admin');
  await memberPanel.waitFor();
  await memberPanel.getByRole('button', { name: 'Принять синтетического участника' }).click();
  const refusedResponse = memberPage.waitForResponse(response => new URL(response.url()).pathname === paths.operations && response.request().method() === 'POST');
  await memberPanel.getByRole('button', { name: 'Подтвердить' }).click();
  await refusedResponse;
  assert.deepEqual(memberOperationLog.requests, [{ operation: 'memberAdmit' }]);
  assert.equal(memberOperationLog.statuses.length, 1);
  assert.ok([401, 403].includes(memberOperationLog.statuses[0]), 'server refuses or revokes the non-President session');
  const memberAfterRefusal = await visibleRoster(memberPage);
  assert.equal(memberAfterRefusal.count, memberBefore.count, 'the denied write does not revoke the member’s separate roster read access');
  assert.match(memberAfterRefusal.text, /Synthetic Admission Target/, 'the separately authorized roster read remains available after the write denial');
  const afterDeniedServerRead = await request(demo.url, '/api/roster', { cookie: presidentCookie });
  assert.equal(afterDeniedServerRead.status, 200);
  assert.equal(afterDeniedServerRead.body.items.length, memberBefore.count, 'a non-President refusal leaves the canonical roster unchanged');
  assert.equal(persistedAudit().length, 1, 'denial does not add an audit event');
  await memberContext.close();

  await context.close();
  await demo.stop();
  demo = null;
  assert.deepEqual(persistedAudit(), auditBeforeRestart, 'the admission audit is durable before process restart');

  demo = await startDemo();
  assert.equal((await request(demo.url, paths.roster, { cookie: presidentCookie })).status, 401, 'the old process session is invalid after restart');
  const reauthenticated = await request(demo.url, paths.session, { body: { provider: 'steam', assertion: 'stub-president' } });
  assert.equal(reauthenticated.status, 200);
  const restartedRoster = await request(demo.url, '/api/roster', { cookie: reauthenticated.cookie });
  assert.equal(restartedRoster.status, 200);
  assert.equal(restartedRoster.body.items.length, 8);
  assert.equal(restartedRoster.body.items.find(item => item.nickname === 'Synthetic Admission Target')?.role, 'Member');

  const restartedContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await addSessionCookie(restartedContext, demo.url, reauthenticated.cookie);
  const restartedPage = await restartedContext.newPage();
  const replayLog = trackOperations(restartedPage);
  await restartedPage.goto(`${demo.url}/#roster`, { waitUntil: 'domcontentloaded' });
  const afterRestartInUi = await visibleRoster(restartedPage);
  assert.equal(afterRestartInUi.count, 8);
  assert.match(afterRestartInUi.text, /Synthetic Admission Target/);
  const replayPanel = restartedPage.getByTestId('member-admission-admin');
  await replayPanel.waitFor();
  await replayPanel.getByRole('button', { name: 'Принять синтетического участника' }).click();
  await replayPanel.getByRole('button', { name: 'Подтвердить' }).click();
  await replayPanel.getByRole('status').filter({ hasText: 'Сервер отказал в операции' }).waitFor();
  assert.deepEqual(replayLog.requests, [{ operation: 'memberAdmit' }]);
  assert.deepEqual(replayLog.statuses, [409], 'the server refuses a second admission for the already-active target');
  assert.equal((await visibleRoster(restartedPage)).count, 8);
  const auditAfterReplay = persistedAudit();
  assert.deepEqual(auditAfterReplay, auditBeforeRestart, 'repeat does not create another audit event');
  assert.equal(auditAfterReplay.length, 1);

  console.log(JSON.stringify({
    result: 'PASS', browser: 'Chromium', runtime: 'tools/demo-connected-matches.mjs --synthetic-identity-admin --identity-sqlite <same-file>',
    loopback: '127.0.0.1', processRestart: true, sameDatabaseFile: true,
    checks: [
      'explicit synthetic President session; no client role or target input',
      'primary roster initially contains seven active members and excludes the fixed former candidate',
      'President admission confirmed through UI and authorized server operation',
      'server-owned membership-admission-confirmed evidence recorded in one audit event',
      'primary roster updates 7 to 8 without document reload and shows the admitted member as Member',
      'non-President refusal leaves roster and audit unchanged',
      'same SQLite state survives process restart; old session rejected and reauthentication sees eight members',
      'repeated admission is refused as already-active and does not add a second audit event',
    ],
    operationStatuses: [...operationLog.statuses, ...memberOperationLog.statuses, ...replayLog.statuses],
    rosterBefore: before.count, rosterAfter: after.count, rosterAfterRestart: afterRestartInUi.count,
    auditEventsAfterRestart: auditAfterReplay.length,
  }, null, 2));
  await restartedContext.close();
} finally {
  await browser?.close();
  await demo?.stop();
  await rm(folder, { recursive: true, force: true });
}
