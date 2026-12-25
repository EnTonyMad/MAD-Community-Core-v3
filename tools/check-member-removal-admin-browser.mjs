import assert from 'node:assert/strict';
import { createIdentityAdminHttpFixture } from './identity-admin/local-http-fixture.mjs';
import { SYNTHETIC_IDENTITY_HTTP_PATHS as paths } from './identity-admin/local-http-contract.mjs';
import { createSyntheticMatchesHttpHarness } from '../tests/support/matches-http-harness.mjs';
import { startConnectedMatchesDemo } from './demo-connected-matches.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const privatePaths = [paths.session, paths.roster, paths.operations, paths.memberRemoveReadiness];
const browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
let identity;
let demo;
let denyNextMutation = false;

async function startFixture() {
  identity = await createIdentityAdminHttpFixture({ optIn: true });
  const matches = createSyntheticMatchesHttpHarness({ scenario: 'archive' });
  const combined = {
    async fetch(request) {
      const url = new URL(request.url);
      if (privatePaths.includes(url.pathname)) {
        if (denyNextMutation && url.pathname === paths.operations && request.method === 'POST') {
          denyNextMutation = false;
          identity.composition.revokePrincipal('president');
        }
        const body = ['GET', 'HEAD'].includes(request.method) ? undefined : await request.arrayBuffer();
        return fetch(new URL(`${url.pathname}${url.search}`, identity.baseUrl), { method: request.method, headers: request.headers, ...(body ? { body } : {}) });
      }
      return matches.fetch(request);
    },
    async close() { await Promise.all([identity.close(), matches.close()]); },
  };
  demo = await startConnectedMatchesDemo({ fixture: combined, privatePaths });
}
await startFixture();

async function signIn(fixtureId) {
  const response = await fetch(`${identity.baseUrl}${paths.session}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fixtureId }),
  });
  assert.equal(response.status, 200);
  return response.headers.get('set-cookie').split(';', 1)[0];
}
async function openRoster(fixtureId) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const cookie = await signIn(fixtureId);
  await context.addCookies([{ name: cookie.slice(0, cookie.indexOf('=')), value: cookie.slice(cookie.indexOf('=') + 1), url: demo.url, httpOnly: true, sameSite: 'Strict' }]);
  const page = await context.newPage();
  await page.goto(`${demo.url}/#roster`, { waitUntil: 'domcontentloaded' });
  await page.locator('.roster-connected').waitFor();
  return { context, page };
}

try {
  // Denied capability: no action or protected target is rendered.
  const denied = await openRoster('member');
  await denied.page.waitForTimeout(100);
  assert.equal(await denied.page.getByTestId('member-removal-admin').count(), 0);
  await denied.context.close();

  // Revocation between opening the confirmation and submission must fail closed.
  const revoked = await openRoster('president');
  const panel = revoked.page.getByTestId('member-removal-admin');
  await panel.waitFor();
  assert.equal(await panel.getByText('Synthetic Removal Target').count(), 1);
  await panel.getByRole('button', { name: 'Удалить синтетическую цель' }).click();
  await panel.getByRole('alertdialog').waitFor();
  await panel.getByRole('button', { name: 'Отмена' }).click();
  assert.equal(identity.composition.readAudit().length, 0, 'cancel performs no mutation');
  await panel.getByRole('button', { name: 'Удалить синтетическую цель' }).click();
  denyNextMutation = true;
  await panel.getByRole('button', { name: 'Подтвердить' }).click();
  await revoked.page.waitForFunction(() => !document.querySelector('[data-testid="member-removal-admin"]'));
  assert.equal(identity.composition.readAudit().length, 0, 'revoked capability performs no mutation');
  await revoked.context.close();
  await demo.close();
  await startFixture();

  // Success: readiness and the target come from the server; POST body is exactly the operation.
  const success = await openRoster('president');
  const successfulPanel = success.page.getByTestId('member-removal-admin');
  await successfulPanel.waitFor();
  const operationRequests = [];
  success.page.on('request', request => {
    if (new URL(request.url()).pathname === paths.operations && request.method() === 'POST') {
      operationRequests.push({ body: request.postDataJSON(), headers: request.headers() });
    }
  });
  await successfulPanel.getByRole('button', { name: 'Удалить синтетическую цель' }).click();
  const confirm = successfulPanel.getByRole('button', { name: 'Подтвердить' });
  await confirm.dblclick({ delay: 20 });
  await successfulPanel.getByRole('status').filter({ hasText: 'Синтетический ростер обновлён' }).waitFor();
  assert.equal(await successfulPanel.getByRole('button', { name: 'Удалить синтетическую цель' }).count(), 0);
  assert.equal(await successfulPanel.getByText('Synthetic Removal Target').count(), 0, 'updated roster no longer contains the fixed synthetic target');
  assert.equal(operationRequests.length, 1, 'rapid repeated UI submission sends one mutation');
  assert.deepEqual(operationRequests[0].body, { operation: 'memberRemove' }, 'client sends no target, idempotency key, role, or procedure evidence');
  assert.equal(identity.composition.readAudit().length, 1);

  // Retry of the same server-owned operation is idempotent and does not add another audit event.
  const cookie = (await success.context.cookies(demo.url)).find(item => item.name === 'mad_synthetic_identity_session');
  const retry = await fetch(`${demo.url}${paths.operations}`, {
    method: 'POST', headers: { cookie: `${cookie.name}=${cookie.value}`, 'content-type': 'application/json' },
    body: JSON.stringify({ operation: 'memberRemove' }),
  });
  assert.equal(retry.status, 200);
  assert.equal(identity.composition.readAudit().length, 1, 'server idempotency preserves a single audit event');
  await success.context.close();

  console.log(JSON.stringify({
    result: 'PASS', browser: 'Chromium', scope: 'loopback synthetic fixture only',
    checks: ['unauthorized capability hidden', 'cancel no mutation', 'server revocation at mutation returns denial and clears action', 'success posts exact operation-only body', 'rapid repeat emits one request', 'roster refreshed and fixed target removed', 'server retry audit remains single'],
    mutationRequestCount: operationRequests.length, auditEvents: identity.composition.readAudit().length,
  }, null, 2));
} finally {
  await browser.close();
  await demo.close();
}
