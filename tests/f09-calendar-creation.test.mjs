import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { chromium } from 'playwright';
import { createCloudflareApiWorker } from '../apps/api/src/index.ts';
import { createCommunityLifeCalendarCommandAdapter } from '../apps/api/src/community-life-calendar-command-adapter.ts';
import { createCommunityLifeCalendarD1Store } from '../apps/api/src/community-life-calendar-d1-store.ts';
import { fetchPublicPreview } from '../apps/api/src/preview-worker.ts';
import { composeCommunityLifeReadApplication } from '../modules/community/src/community-life-application.ts';
import { composeCommunityLifeCalendarCommandApplication } from '../modules/community/src/community-life-calendar-command.ts';
import { CommunityLifeFreshnessFence } from '../modules/community/src/community-life-freshness.ts';
import { createSyntheticCommunityLifeContent } from '../modules/community/src/community-life-synthetic-content.ts';
import { resolveChromiumExecutablePath } from './support/chromium-executable.mjs';

async function startWorkerUiServer(worker, getBindings) {
  const webRoot = resolve(fileURLToPath(new URL('../apps/web/dist/', import.meta.url)));
  const contentTypes = new Map([['.html', 'text/html; charset=utf-8'], ['.js', 'text/javascript; charset=utf-8'], ['.css', 'text/css; charset=utf-8'], ['.svg', 'image/svg+xml'], ['.woff2', 'font/woff2']]);
  const server = createServer(async (incoming, outgoing) => {
    try {
      const url = new URL(incoming.url ?? '/', 'http://127.0.0.1');
      if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
        const headers = new Headers();
        for (const [name, value] of Object.entries(incoming.headers)) {
          if (Array.isArray(value)) for (const item of value) headers.append(name, item);
          else if (value !== undefined) headers.set(name, value);
        }
        const chunks = [];
        if (!['GET', 'HEAD'].includes(incoming.method ?? 'GET')) for await (const chunk of incoming) chunks.push(Buffer.from(chunk));
        const body = Buffer.concat(chunks);
        const request = new Request(`https://worker.invalid${url.pathname}${url.search}`, {
          method: incoming.method ?? 'GET', headers, ...(body.length ? { body, duplex: 'half' } : {}),
        });
        const response = await worker.fetch(request, getBindings());
        outgoing.writeHead(response.status, Object.fromEntries(response.headers.entries()));
        outgoing.end(Buffer.from(await response.arrayBuffer()));
        return;
      }
      const requested = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
      let filename = resolve(webRoot, `.${requested}`);
      if (!filename.startsWith(`${webRoot}${process.platform === 'win32' ? '\\' : '/'}`)) { outgoing.writeHead(404); outgoing.end(); return; }
      try { if ((await stat(filename)).isDirectory()) filename = join(filename, 'index.html'); }
      catch { filename = join(webRoot, 'index.html'); }
      outgoing.writeHead(200, { 'content-type': contentTypes.get(extname(filename)) ?? 'application/octet-stream', 'x-content-type-options': 'nosniff' });
      outgoing.end(await readFile(filename));
    } catch {
      outgoing.writeHead(500, { 'content-type': 'application/json', 'cache-control': 'private, no-store' });
      outgoing.end('{"error":"test_worker_failure"}');
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Worker UI server did not bind a local TCP port');
  return { server, url: `http://127.0.0.1:${address.port}`, close: () => new Promise(res => server.close(() => res())) };
}

const organizer = { principalId: 'synthetic-organizer', sessionId: 'synthetic-organizer-session' };
const member = { principalId: 'synthetic-member', sessionId: 'synthetic-member-session' };
const approvedAudience = 'synthetic-approved-audience';
const readFields = ['date', 'title', 'description', 'time'];

async function openD1(persistencePath) {
  const miniflare = new Miniflare(convertV4MiniflareOptions({
    workers: [{
      name: 'f09-calendar-creation-test',
      modules: true,
      script: 'export default { fetch() { return new Response("local-d1"); } };',
      d1Databases: { DB: 'f09-calendar-creation-d1-id' },
    }],
    resourcePersistencePath: persistencePath,
  }));
  return { miniflare, db: await miniflare.getD1Database('DB') };
}

async function applyMigration(db, source) {
  const statements = source.trim().split(/;(?=\s*CREATE\b)/i).map(statement => statement.trim()).filter(Boolean);
  for (const statement of statements) await db.prepare(statement).run();
}

function createWorker(db, state) {
  const store = createCommunityLifeCalendarD1Store({
    db,
    baseContent: createSyntheticCommunityLifeContent(),
    canCommit: async command => state.organizerAllowed
      && command.accessRevision === state.accessRevision
      && command.actorId === organizer.principalId
      && command.event.audience === approvedAudience,
    canReadAudience: candidate => candidate === approvedAudience,
    now: () => state.clock++,
    createId: () => `synthetic-calendar-f09-${state.nextId++}`,
  });
  const access = {
    async authorize(context, area) {
      const allowed = area === 'calendar' && (
        (context.principalId === organizer.principalId && state.organizerCanRead)
        || context.principalId === member.principalId
      );
      return allowed
        ? { allowed: true, accessRevision: state.accessRevision, fields: readFields }
        : { allowed: false, accessRevision: state.accessRevision };
    },
  };
  const commandAccess = {
    async authorizeEventOrganization(context, event) {
      const allowed = context.principalId === organizer.principalId
        && state.organizerAllowed
        && event.audience === approvedAudience;
      return { allowed, accessRevision: state.accessRevision };
    },
    async resolveCreatableAudiences(context) {
      if (context.principalId === organizer.principalId && state.organizerAllowed) {
        return [approvedAudience];
      }
      return [];
    },
  };
  const resolver = async request => {
    const session = request.headers.get('x-test-session');
    if (session === organizer.sessionId) return organizer;
    if (session === member.sessionId) return member;
    return null;
  };
  const commandAdapter = createCommunityLifeCalendarCommandAdapter({
    application: composeCommunityLifeCalendarCommandApplication({ access: commandAccess, commands: store }),
    resolveContext: resolver,
  });
  const worker = createCloudflareApiWorker(() => ({
    reads: {
      matches: { application: {}, resolvePrincipal: resolver },
      communityLife: {
        application: composeCommunityLifeReadApplication({ access, content: store, freshness: new CommunityLifeFreshnessFence() }),
        resolvePrincipal: resolver,
      },
    },
    routeMounts: [{ basePath: '/api', application: commandAdapter }],
  }));
  return { worker, bindings: { DB: db } };
}

test('F09 protected calendar creation: server-approved audience, Worker->D1->UI, draft preservation, and revocation', { timeout: 60000 }, async t => {
  const persistencePath = await mkdtemp(join(tmpdir(), 'mad-f09-calendar-'));
  let miniflare;
  let uiServer;
  let browser;
  t.after(async () => {
    await browser?.close();
    await uiServer?.close();
    await miniflare?.dispose();
    await rm(persistencePath, { recursive: true, force: true });
  });

  const migration = await readFile(new URL('../migrations/0007_community_calendar_creations.sql', import.meta.url), 'utf8');
  const opened = await openD1(persistencePath);
  miniflare = opened.miniflare;
  await applyMigration(opened.db, migration);

  const state = {
    organizerAllowed: true,
    organizerCanRead: true,
    accessRevision: 'synthetic-access-r1',
    clock: Date.parse('2026-12-15T10:00:00Z'),
    nextId: 1,
  };
  const { worker, bindings } = createWorker(opened.db, state);

  // 1. Unauthenticated capability read returns 401.
  const unauthCap = await worker.fetch(new Request('https://worker.invalid/api/community-life/calendar/events'), bindings);
  assert.equal(unauthCap.status, 401);

  // 2. Public Preview stays strictly read-only with no creation capability.
  const previewCap = await fetchPublicPreview(new Request('https://preview.invalid/api/community-life/calendar/events'));
  assert.equal(previewCap.status, 503);
  assert.deepEqual(await previewCap.json(), { error: 'unavailable' });

  // 3. Non-organizer member receives allowed=false and empty audiences.
  const memberCap = await worker.fetch(new Request('https://worker.invalid/api/community-life/calendar/events', {
    headers: { 'x-test-session': member.sessionId },
  }), bindings);
  assert.equal(memberCap.status, 200);
  assert.deepEqual(await memberCap.json(), { allowed: false, audiences: [] });

  uiServer = await startWorkerUiServer(worker, () => bindings);
  const chromiumPath = resolveChromiumExecutablePath(chromium);
  browser = await chromium.launch({ headless: true, ...(chromiumPath ? { executablePath: chromiumPath } : {}) });

  let activeSession = member.sessionId;
  let forceNextPostStatus = null;
  const capturedPosts = [];

  const page = await browser.newPage({ viewport: { width: 393, height: 852 } });
  await page.route('**/api/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === '/api/community-life/calendar/events' && request.method() === 'POST') {
      const bodyText = request.postData() ?? '';
      capturedPosts.push({
        body: bodyText ? JSON.parse(bodyText) : null,
        idempotencyKey: request.headers()['idempotency-key'] ?? null,
      });
      if (forceNextPostStatus !== null) {
        const status = forceNextPostStatus;
        forceNextPostStatus = null;
        await route.fulfill({
          status,
          headers: { 'content-type': 'application/json', 'cache-control': 'private, no-store' },
          body: JSON.stringify({ status: status === 409 ? 'conflict' : 'denied' }),
        });
        return;
      }
    }
    const headers = { ...request.headers(), 'x-test-session': activeSession };
    const response = await route.fetch({ headers });
    await route.fulfill({ response });
  });

  // 4. Member sees no create form.
  await page.goto(`${uiServer.url}/#calendar`, { waitUntil: 'domcontentloaded' });
  await page.locator('.calendar-view').waitFor();
  await page.waitForTimeout(250);
  assert.equal(await page.locator('#calendar-create-heading').count(), 0);

  // 5. Organizer sees create form with server-approved audience only.
  activeSession = organizer.sessionId;
  await page.goto(`${uiServer.url}/#home`, { waitUntil: 'domcontentloaded' });
  await page.goto(`${uiServer.url}/#calendar`, { waitUntil: 'domcontentloaded' });
  await page.locator('#calendar-create-heading').waitFor();
  const audienceOptions = await page.locator('.community-life__create-form select option').allTextContents();
  assert.deepEqual(audienceOptions, [approvedAudience]);

  // 6. Create event using Europe/Kyiv time (2026-12-20T23:30+02:00 === 2026-12-20T21:30:00Z).
  const form = page.locator('.community-life__create-form');
  await form.locator('input[type="text"], input:not([type])').first().fill('F09 Kyiv scrim');
  await form.locator('textarea').fill('Created via protected UI flow');
  await form.locator('input[type="datetime-local"]').fill('2026-12-20T23:30');

  const createResponsePromise = page.waitForResponse(
    response => new URL(response.url()).pathname === '/api/community-life/calendar/events' && response.request().method() === 'POST',
  );
  await form.locator('button[type="submit"]').click();
  const createResponse = await createResponsePromise;
  assert.equal(createResponse.status(), 201);
  const createdBody = await createResponse.json();
  assert.equal(createdBody.status, 'created');
  assert.equal(createdBody.event.time, '2026-12-20T21:30:00Z');
  assert.equal(capturedPosts.length, 1);
  assert.equal(capturedPosts[0].body.audience, approvedAudience);
  assert.equal(capturedPosts[0].body.time, '2026-12-20T21:30:00Z');
  assert.ok(capturedPosts[0].idempotencyKey && capturedPosts[0].idempotencyKey.length > 0);

  // Canonical saved event renders immediately without reload and matches home read projection.
  await page.locator('.community-life__event', { hasText: 'F09 Kyiv scrim' }).waitFor();
  const homeRes = await worker.fetch(new Request('https://worker.invalid/api/community-life/home', {
    headers: { 'x-test-session': organizer.sessionId },
  }), bindings);
  assert.equal(homeRes.status, 200);
  const homeBody = await homeRes.json();
  const canonical = homeBody.calendar.items.find(item => item.key === createdBody.event.id);
  assert.ok(canonical);
  assert.equal(canonical.date, '2026-12-20');
  assert.equal(canonical.revision, 'synthetic-r1');

  // 7. Conflict (409) preserves draft and reuses same idempotency key on identical retry.
  await form.locator('input[type="text"], input:not([type])').first().fill('Conflict draft event');
  await form.locator('textarea').fill('Draft must remain after 409');
  await form.locator('input[type="datetime-local"]').fill('2026-12-21T20:00');
  forceNextPostStatus = 409;
  const conflictPromise = page.waitForResponse(
    response => new URL(response.url()).pathname === '/api/community-life/calendar/events' && response.request().method() === 'POST',
  );
  await form.locator('button[type="submit"]').click();
  assert.equal((await conflictPromise).status(), 409);
  assert.equal(await form.locator('input[type="text"], input:not([type])').first().inputValue(), 'Conflict draft event');
  assert.equal(await form.locator('textarea').inputValue(), 'Draft must remain after 409');
  assert.equal(await form.locator('input[type="datetime-local"]').inputValue(), '2026-12-21T20:00');
  const conflictKey = capturedPosts[1].idempotencyKey;

  // Retrying the identical draft reuses the same idempotency key.
  const retryPromise = page.waitForResponse(
    response => new URL(response.url()).pathname === '/api/community-life/calendar/events' && response.request().method() === 'POST',
  );
  await form.locator('button[type="submit"]').click();
  assert.equal((await retryPromise).status(), 201);
  assert.equal(capturedPosts[2].idempotencyKey, conflictKey);

  // 8. Revocation (403) clears protected content/draft and hides the create form.
  await form.locator('input[type="text"], input:not([type])').first().fill('Revoked draft event');
  await form.locator('textarea').fill('Should be cleared on 403');
  await form.locator('input[type="datetime-local"]').fill('2026-12-22T19:00');
  state.organizerAllowed = false;
  state.organizerCanRead = false;
  const deniedPromise = page.waitForResponse(
    response => new URL(response.url()).pathname === '/api/community-life/calendar/events' && response.request().method() === 'POST',
  );
  await form.locator('button[type="submit"]').click();
  assert.equal((await deniedPromise).status(), 403);
  await page.waitForFunction(() => !document.querySelector('#calendar-create-heading'));
  assert.equal(await page.locator('.community-life__event', { hasText: 'F09 Kyiv scrim' }).count(), 0);
});
