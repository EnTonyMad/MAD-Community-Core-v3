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
const folder = await mkdtemp(join(tmpdir(), 'mad-admission-reconcile-'));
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
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { errors += chunk; });
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`demo did not become ready: ${output}\n${errors}`)), 10_000);
    const inspect = () => {
      const match = output.match(/Synthetic connected matches demo: (http:\/\/127\.0\.0\.1:\d+)/);
      if (match) { clearTimeout(timer); resolve(match[1]); }
      if (child.exitCode !== null || child.signalCode !== null) { clearTimeout(timer); reject(new Error(`demo exited before ready: ${output}\n${errors}`)); }
    };
    child.stdout.on('data', inspect); child.once('exit', inspect);
  });
  return { child, url, async stop() { if (child.exitCode === null && child.signalCode === null) { const exited = once(child, 'exit'); child.kill('SIGTERM'); await exited; } } };
}

async function request(baseUrl, path, body) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'content-type': 'application/json' } : {},
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: response.status, cookie: response.headers.get('set-cookie')?.split(';', 1)[0], body: await response.json() };
}

function auditEvents() {
  const state = openSyntheticIdentityState(filename);
  try { return state.loadOrInitialize({ people: [], communityRevision: 1, accessRevision: 1, auditEvents: [], commandReceipts: [] }).state.auditEvents; }
  finally { state.close(); }
}

async function addSession(context, baseUrl, cookie) {
  const index = cookie.indexOf('=');
  await context.addCookies([{ name: cookie.slice(0, index), value: cookie.slice(index + 1), url: baseUrl, httpOnly: true, sameSite: 'Strict' }]);
}

try {
  demo = await startDemo();
  assert.equal(new URL(demo.url).hostname, '127.0.0.1');
  browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
  const signIn = await request(demo.url, paths.session, { provider: 'steam', assertion: 'stub-president' });
  assert.equal(signIn.status, 200);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await addSession(context, demo.url, signIn.cookie);
  const page = await context.newPage();
  const mutations = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname === paths.operations && request.method() === 'POST') mutations.push(request.postDataJSON());
  });
  await page.route(`**${paths.operations}`, async route => {
    const response = await route.fetch();
    assert.equal(response.status(), 200, 'the server committed the canonical operation');
    assert.deepEqual(await response.json(), { status: 'committed', operation: 'memberAdmit' });
    await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'cache-control': 'no-store' }, body: JSON.stringify({ status: 'committed', operation: 'unrecognized-response' }) });
  });
  await page.goto(`${demo.url}/#roster`, { waitUntil: 'domcontentloaded' });
  const list = page.locator('[aria-labelledby="roster-list-heading"]');
  await list.locator('.match-card').first().waitFor();
  assert.equal(Number(await list.locator('.panel-counter').innerText()), 7);
  const panel = page.getByTestId('member-admission-admin');
  await panel.waitFor();
  await panel.getByRole('button', { name: 'Принять синтетического участника' }).click();
  await panel.getByRole('button', { name: 'Подтвердить' }).click();
  await panel.getByRole('alert').filter({ hasText: 'Ответ сервера не подтверждён' }).waitFor();
  await list.getByText('Synthetic Admission Target').waitFor();
  assert.equal(Number(await list.locator('.panel-counter').innerText()), 8, 'read refresh shows the server-committed projection');
  assert.deepEqual(mutations, [{ operation: 'memberAdmit' }]);
  const retry = panel.getByRole('button', { name: 'Сверить ростер (только чтение)' });
  await retry.click();
  await panel.getByRole('status').filter({ hasText: 'Ответ операции по-прежнему не подтверждён' }).waitFor();
  assert.deepEqual(mutations, [{ operation: 'memberAdmit' }], 'reconciliation does not repeat the mutation');
  const after = await request(demo.url, '/api/roster');
  assert.equal(after.status, 401, 'the primary roster route remains protected without a session cookie');
  const audit = auditEvents();
  assert.equal(audit.length, 1);
  assert.equal(audit[0].action, 'memberAdmit');
  assert.equal(audit[0].evidenceKind, 'membership-admission-confirmed');

  console.log(JSON.stringify({
    result: 'PASS', browser: 'Chromium', runtime: 'tools/demo-connected-matches.mjs --synthetic-identity-admin --identity-sqlite <same-file>',
    loopback: '127.0.0.1', uncertainResponseSimulated: 'server committed; browser received an unrecognized 200 response',
    primaryRoster: '7→8 after read-only refresh', mutationRequests: mutations.length, mutationBody: mutations[0], auditEvents: audit.length,
    checks: [
      'server committed memberAdmit before the client received an unrecognized response',
      'UI disclosed uncertain outcome and refreshed the canonical primary roster',
      'explicit reconciliation control performs only a roster read',
      'no repeated POST; one persisted membership-admission-confirmed audit event',
      'no client target, role, or evidence fields were sent',
    ],
  }, null, 2));
  await context.close();
} finally {
  await browser?.close();
  await demo?.stop();
  await rm(folder, { recursive: true, force: true });
}
