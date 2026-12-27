import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { chromium } from 'playwright';
import { resolveChromiumExecutablePath } from './support/chromium-executable.mjs';
import { createCloudflareApiWorker } from '../apps/api/src/index.ts';
import { updateCalendarEvent } from '../apps/web/src/community-life/community-life-calendar-client.ts';
import { createCommunityLifeCalendarCommandAdapter } from '../apps/api/src/community-life-calendar-command-adapter.ts';
import { createCommunityLifeCalendarD1Store } from '../apps/api/src/community-life-calendar-d1-store.ts';
import { composeCommunityLifeReadApplication } from '../modules/community/src/community-life-application.ts';
import { composeCommunityLifeCalendarCommandApplication } from '../modules/community/src/community-life-calendar-command.ts';
import { CommunityLifeFreshnessFence } from '../modules/community/src/community-life-freshness.ts';
import { createSyntheticCommunityLifeContent } from '../modules/community/src/community-life-synthetic-content.ts';
import { startConnectedMatchesDemo } from '../tools/demo-connected-matches.mjs';

const organizer = { principalId: 'synthetic-president', sessionId: 'synthetic-president-session' };
const member = { principalId: 'synthetic-member', sessionId: 'synthetic-member-session' };
const audience = 'synthetic-event-audience';
const fields = ['date', 'title', 'description', 'time'];
const kyivDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit' });

async function openD1(path) {
  const miniflare = new Miniflare(convertV4MiniflareOptions({
    workers: [{ name: 'community-calendar-d1-test', modules: true, script: 'export default { fetch() { return new Response("local-d1"); } };', d1Databases: { DB: 'community-calendar-d1-synthetic-id' } }],
    resourcePersistencePath: path,
  }));
  return { miniflare, db: await miniflare.getD1Database('DB') };
}

async function applyMigration(db, source) {
  const statements = source.trim().split(/;(?=\s*CREATE\b)/i).map(statement => statement.trim()).filter(Boolean);
  for (const statement of statements) await db.prepare(statement).run();
}

function createApplication(db, state) {
  const store = createCommunityLifeCalendarD1Store({
    db,
    baseContent: createSyntheticCommunityLifeContent(),
    canCommit: async command => state.currentAccess
      && command.accessRevision === state.accessRevision
      && command.actorId === organizer.principalId
      && command.event.audience === audience,
    canReadAudience: candidate => state.readAudience && candidate === audience,
    now: () => state.clock++,
    createId: () => `${state.canonicalIds ? 'calendar' : 'synthetic-calendar'}-d1-${state.nextId++}`,
  });
  const access = {
    async authorize(context, area) {
      const allowed = context.principalId === organizer.principalId && area === 'calendar' && state.currentAccess;
      return allowed ? { allowed: true, accessRevision: state.accessRevision, fields } : { allowed: false, accessRevision: state.accessRevision };
    },
  };
  const commandAccess = {
    async authorizeEventOrganization(context, event) {
      const allowed = context.principalId === organizer.principalId && state.currentAccess && event.audience === audience;
      return { allowed, accessRevision: state.accessRevision };
    },
  };
  const commandAdapter = createCommunityLifeCalendarCommandAdapter({
    application: composeCommunityLifeCalendarCommandApplication({ access: commandAccess, commands: store }),
    async resolveContext(request) {
      const session = request.headers.get('x-test-session');
      if (session === organizer.sessionId) return organizer;
      if (session === member.sessionId) return member;
      return null;
    },
  });
  const resolver = async request => {
      const session = request.headers.get('x-test-session');
      if (session === organizer.sessionId) return organizer;
      if (session === member.sessionId) return member;
      return null;
  };
  const worker = createCloudflareApiWorker(() => ({
    reads: {
      // The existing Worker composition requires a Matches feature, but this
      // scenario exercises only Community Life routes.
      matches: { application: {}, resolvePrincipal: resolver },
      communityLife: {
        application: composeCommunityLifeReadApplication({ access, content: store, freshness: new CommunityLifeFreshnessFence() }),
        resolvePrincipal: resolver,
      },
    },
    routeMounts: [{ basePath: '/api', application: commandAdapter }],
  }));
  return { worker, bindings: { DB: db }, store };
}

test('D1 calendar command and existing home read ports share authorized events across local D1 reopen', { timeout: 30000 }, async t => {
  const persistencePath = await mkdtemp(join(tmpdir(), 'mad-community-calendar-d1-'));
  let miniflare;
  t.after(async () => { await miniflare?.dispose(); await rm(persistencePath, { recursive: true, force: true }); });
  const migration = await readFile(new URL('../migrations/0007_community_calendar_creations.sql', import.meta.url), 'utf8');
  let opened = await openD1(persistencePath);
  miniflare = opened.miniflare;
  await applyMigration(opened.db, migration);
  const state = { currentAccess: true, readAudience: true, accessRevision: 'synthetic-access-r1', clock: Date.parse('2026-12-15T10:00:00Z'), nextId: 1 };
  let composed = createApplication(opened.db, state);
  const send = (session, path, method, body, key) => composed.worker.fetch(new Request(new URL(path, 'https://synthetic-worker.test'), {
    method,
    headers: {
      ...(session ? { 'x-test-session': session } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(key ? { 'idempotency-key': key } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }), composed.bindings);
  const uiFetch = (session, input, init) => {
    const headers = new Headers(init?.headers);
    headers.set('x-test-session', session);
    return composed.worker.fetch(new Request(new URL(String(input), 'https://synthetic-worker.test'), { ...init, headers }), composed.bindings);
  };

  const base = { title: 'Synthetic Kyiv practice', description: 'Synthetic D1 persistence check', audience };
  const late = { ...base, time: '2026-12-20T23:30:00+02:00' };
  const early = { ...base, title: 'Synthetic earlier practice', time: '2026-12-20T22:00:00+02:00' };
  const nextKyivDay = { ...base, title: 'Synthetic next Kyiv day', time: '2026-12-21T00:30:00+02:00' };
  assert.equal((await send(member.sessionId, '/api/community-life/calendar/events', 'POST', late, 'member-denied')).status, 403);
  assert.equal((await send(null, '/api/community-life/calendar/events', 'POST', late, 'guest-denied')).status, 401);
  assert.equal((await send(organizer.sessionId, '/api/community-life/calendar/events', 'POST', late, 'calendar-late')).status, 201);
  const createdEarly = await send(organizer.sessionId, '/api/community-life/calendar/events', 'POST', early, 'calendar-early');
  assert.equal(createdEarly.status, 201);
  const earlyId = (await createdEarly.json()).event.id;
  const createdBoundary = await send(organizer.sessionId, '/api/community-life/calendar/events', 'POST', nextKyivDay, 'calendar-next-kyiv-day');
  assert.equal(createdBoundary.status, 201);
  const boundaryId = (await createdBoundary.json()).event.id;
  const createdLate = await send(organizer.sessionId, '/api/community-life/calendar/events', 'POST', late, 'calendar-late');
  // The same create receipt is replayed instead of allocating another event.
  assert.equal(createdLate.status, 200);
  const lateId = (await createdLate.json()).event.id;
  const replay = await send(organizer.sessionId, '/api/community-life/calendar/events', 'POST', early, 'calendar-early');
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).event.id, earlyId);

  const change = {
    expected: { revision: 'synthetic-r1', title: late.title, description: late.description, time: late.time },
    title: 'Synthetic Kyiv practice, rescheduled',
    description: 'Synthetic D1 edit, same event',
    time: '2026-12-22T01:15:00+02:00',
  };
  const patchPath = `/api/community-life/calendar/events/${lateId}`;
  const clientChange = { eventId: lateId, ...change };
  const update = await updateCalendarEvent(clientChange, { idempotencyKey: 'calendar-change-1', fetcher: (input, init) => uiFetch(organizer.sessionId, input, init) });
  assert.equal(update.status, 'updated');
  assert.equal(update.event.id, lateId);
  assert.equal(update.event.revision, 'synthetic-r2');
  const updateReplay = await updateCalendarEvent(clientChange, { idempotencyKey: 'calendar-change-1', fetcher: (input, init) => uiFetch(organizer.sessionId, input, init) });
  assert.equal(updateReplay.status, 'replayed');
  assert.equal(updateReplay.event.id, lateId);
  assert.equal((await send(member.sessionId, patchPath, 'PATCH', change, 'member-change')).status, 403);
  const staleChange = {
    ...change,
    expected: { ...change.expected, title: change.title, description: change.description, time: change.time },
    title: 'Stale overwrite attempt',
  };
  assert.equal((await send(organizer.sessionId, patchPath, 'PATCH', staleChange, 'calendar-stale-change')).status, 409);

  let response = await send(organizer.sessionId, '/api/community-life/home', 'GET');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control'), /no-store/);
  let result = await response.json();
  assert.equal(result.calendar.status, 'ready');
  const first = result.calendar.items.find(item => item.key === earlyId);
  assert.deepEqual(first, {
    key: earlyId, date: '2026-12-20',
    title: { ru: early.title, uk: early.title, en: early.title },
    description: { ru: early.description, uk: early.description, en: early.description },
    revision: 'synthetic-r1',
    time: { status: 'confirmed', value: early.time },
  });
  assert.deepEqual(result.calendar.items.filter(item => item.date === '2026-12-20').map(item => item.key), [earlyId]);
  assert.equal(kyivDate.format(new Date(nextKyivDay.time)), '2026-12-21');
  assert.equal(result.calendar.items.find(item => item.key === boundaryId).date, '2026-12-21');
  const editedInFeed = result.calendar.items.filter(item => item.key === lateId);
  assert.equal(editedInFeed.length, 1, 'editing preserves one event identity and never creates a second event');
  assert.deepEqual(editedInFeed[0].title, { ru: change.title, uk: change.title, en: change.title });
  assert.deepEqual(editedInFeed[0].time, { status: 'confirmed', value: change.time });

  const privateResponse = await send(member.sessionId, '/api/community-life/home', 'GET');
  assert.deepEqual((await privateResponse.json()).calendar, { status: 'restricted' });
  state.readAudience = false;
  response = await send(organizer.sessionId, '/api/community-life/home', 'GET');
  result = await response.json();
  assert.equal(result.calendar.items.some(item => item.key === earlyId), false);
  state.readAudience = true;

  await miniflare.dispose();
  opened = await openD1(persistencePath);
  miniflare = opened.miniflare;
  composed = createApplication(opened.db, state);
  response = await send(organizer.sessionId, '/api/community-life/home', 'GET');
  result = await response.json();
  assert.deepEqual(result.calendar.items.filter(item => item.date === '2026-12-20').map(item => item.key), [earlyId]);
  assert.equal(result.calendar.items.find(item => item.key === boundaryId).date, '2026-12-21');
  assert.equal(result.calendar.items.find(item => item.key === earlyId).title.en, early.title);
  const restoredEdited = result.calendar.items.filter(item => item.key === lateId);
  assert.equal(restoredEdited.length, 1);
  assert.equal(restoredEdited[0].date, '2026-12-22');
  assert.equal(restoredEdited[0].revision, 'synthetic-r2');
  assert.equal(restoredEdited[0].title.en, change.title);
  assert.deepEqual(restoredEdited[0].time, { status: 'confirmed', value: change.time });
  const persistedVersions = await opened.db.prepare(`
    SELECT actor_id, event_json FROM community_calendar_creations
    WHERE json_extract(event_json, '$.id') = ?
  `).bind(lateId).all();
  assert.equal(persistedVersions.results.length, 2, 'the initial event and one change audit snapshot retain the same identity');
  assert.deepEqual(persistedVersions.results.map(row => JSON.parse(row.event_json).audience), [audience, audience]);
  assert.deepEqual(persistedVersions.results.map(row => row.actor_id), [organizer.principalId, organizer.principalId]);

  // Exercise the actual Calendar UI against the same Worker and Miniflare D1.
  // The fixed test cookie is translated to a trusted test session by this
  // loopback-only fixture; no application authorization logic is bypassed.
  const repeatedHour = { title: 'Synthetic repeated-hour event', description: 'Original exact instant', time: '2026-10-25T03:30:45+03:00', audience };
  const concurrentTime = '2026-10-25T04:45:30+02:00';
  const repeatedCreated = await send(organizer.sessionId, '/api/community-life/calendar/events', 'POST', repeatedHour, 'calendar-repeated-hour');
  assert.equal(repeatedCreated.status, 201);
  const repeatedEvent = (await repeatedCreated.json()).event;
  const browserFixture = {
    async fetch(request) {
      const headers = new Headers(request.headers);
      const session = /(?:^|;\s*)calendar_test_session=([^;]+)/.exec(headers.get('cookie') ?? '')?.[1];
      if (session === organizer.sessionId || session === member.sessionId) headers.set('x-test-session', session);
      return composed.worker.fetch(new Request(request, { headers }), composed.bindings);
    },
    async close() {},
  };
  const demo = await startConnectedMatchesDemo({ port: 0, fixture: browserFixture });
  const chromiumPath = resolveChromiumExecutablePath(chromium);
  const browser = await chromium.launch({ headless: true, ...(chromiumPath ? { executablePath: chromiumPath } : {}) });
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: 'Europe/Kyiv' });
    await context.addCookies([{ name: 'calendar_test_session', value: organizer.sessionId, url: demo.url }]);
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    await page.goto(`${demo.url}/#calendar`);
    await page.getByRole('heading', { name: 'Календарь', exact: true }).waitFor();
    const editButton = () => page.getByRole('button', { name: 'Изменить событие', exact: true });
    const eventHeading = () => page.locator('.community-life__event-details').getByRole('heading', { name: 'Synthetic repeated-hour event', exact: true });
    await eventHeading().waitFor();
    await editButton().click();
    const titleField = page.getByLabel('Название', { exact: true });
    const timeField = page.getByLabel('Дата и время · Europe/Kyiv', { exact: true });
    assert.equal(await timeField.inputValue(), '2026-10-25T03:30');
    await titleField.fill('Text edited, exact moment retained');
    const textOnlyResponse = page.waitForResponse(response => new URL(response.url()).pathname.endsWith(`/${repeatedEvent.id}`)
      && response.request().method() === 'PATCH');
    await page.getByRole('button', { name: 'Сохранить изменения', exact: true }).click();
    const textOnly = await textOnlyResponse;
    assert.equal(textOnly.status(), 200);
    assert.equal(textOnly.request().postDataJSON().time, repeatedHour.time,
      'editing text without touching the ambiguous datetime submits the exact original instant');
    await page.reload();
    await page.getByRole('heading', { name: 'Text edited, exact moment retained', exact: true }).waitFor();
    assert.equal(await page.getByText(repeatedHour.time, { exact: true }).count(), 1,
      'the exact timestamp remains visible after reading the persisted event again');

    await editButton().click();
    await timeField.fill('2026-10-25T04:15');
    await titleField.fill('Unique time chosen');
    const uniqueResponse = page.waitForResponse(response => new URL(response.url()).pathname.endsWith(`/${repeatedEvent.id}`)
      && response.request().method() === 'PATCH');
    await page.getByRole('button', { name: 'Сохранить изменения', exact: true }).click();
    const unique = await uniqueResponse;
    assert.equal(unique.status(), 200);
    assert.equal(unique.request().postDataJSON().time, '2026-10-25T02:15:00Z');
    await page.reload();
    await page.getByRole('heading', { name: 'Unique time chosen', exact: true }).waitFor();
    assert.equal(await page.getByText('2026-10-25T02:15:00Z', { exact: true }).count(), 1);

    await editButton().click();
    await titleField.fill('Draft stays while time is checked');
    let invalidPatchCount = 0;
    const countInvalidPatch = request => {
      if (new URL(request.url()).pathname.endsWith(`/${repeatedEvent.id}`) && request.method() === 'PATCH') invalidPatchCount += 1;
    };
    page.on('request', countInvalidPatch);
    await timeField.fill('2026-10-25T03:15');
    await page.getByRole('button', { name: 'Сохранить изменения', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: 'Выберите однозначное время' }).waitFor();
    assert.equal(await titleField.inputValue(), 'Draft stays while time is checked');
    assert.equal(invalidPatchCount, 0, 'ambiguous autumn time is rejected before PATCH');
    await page.getByRole('button', { name: 'UK', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: 'Виберіть однозначний час' }).waitFor();
    await page.getByRole('button', { name: 'EN', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: 'Choose an unambiguous time' }).waitFor();
    await page.getByRole('button', { name: 'RU', exact: true }).click();
    await timeField.fill('2026-03-29T03:30');
    await page.getByRole('button', { name: 'Сохранить изменения', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: 'Такого времени не существует' }).waitFor();
    assert.equal(invalidPatchCount, 0, 'nonexistent spring time is rejected before PATCH');
    page.off('request', countInvalidPatch);
    await page.getByRole('button', { name: 'Отмена', exact: true }).click();

    // Concurrently revise the stored instant. A 409 rebase with an untouched
    // time field must submit the new server's precise seconds and offset.
    await editButton().click();
    await titleField.fill('Draft kept through conflict');
    const beforeConflictFeed = await (await send(organizer.sessionId, '/api/community-life/home', 'GET')).json();
    const beforeConflict = beforeConflictFeed.calendar.items.find(item => item.key === repeatedEvent.id);
    const concurrent = await send(organizer.sessionId, `/api/community-life/calendar/events/${repeatedEvent.id}`, 'PATCH', {
      expected: { revision: beforeConflict.revision, title: beforeConflict.title.en, description: beforeConflict.description.en, time: beforeConflict.time.value },
      title: 'Concurrent server title', description: beforeConflict.description.en, time: concurrentTime,
    }, 'calendar-concurrent-time');
    assert.equal(concurrent.status, 200);
    const conflictResponse = page.waitForResponse(response => new URL(response.url()).pathname.endsWith(`/${repeatedEvent.id}`)
      && response.request().method() === 'PATCH');
    await page.getByRole('button', { name: 'Сохранить изменения', exact: true }).click();
    assert.equal((await conflictResponse).status(), 409);
    await page.getByRole('button', { name: 'Продолжить с текущей версией', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Продолжить с текущей версией', exact: true }).click();
    assert.equal(await titleField.inputValue(), 'Draft kept through conflict');
    assert.equal(await timeField.inputValue(), '2026-10-25T04:45');
    const rebasedResponse = page.waitForResponse(response => new URL(response.url()).pathname.endsWith(`/${repeatedEvent.id}`)
      && response.request().method() === 'PATCH');
    await page.getByRole('button', { name: 'Сохранить изменения', exact: true }).click();
    const rebased = await rebasedResponse;
    assert.equal(rebased.status(), 200);
    assert.equal(rebased.request().postDataJSON().time, concurrentTime,
      'explicit 409 continuation keeps the latest server timestamp when the user did not edit time');
    const rebasedBody = await rebased.json();
    const laterCanonical = await send(organizer.sessionId, `/api/community-life/calendar/events/${repeatedEvent.id}`, 'PATCH', {
      expected: { revision: rebasedBody.event.revision, title: rebasedBody.event.title, description: rebasedBody.event.description, time: rebasedBody.event.time },
      title: 'Later canonical event version', description: 'Confirmed by the next protected projection', time: rebasedBody.event.time,
    }, 'calendar-later-canonical-version');
    assert.equal(laterCanonical.status, 200, 'the isolated D1 Worker accepts a subsequent authorized revision');
    assert.equal((await laterCanonical.json()).event.revision, 'synthetic-r6');
    await page.getByRole('heading', { name: 'Later canonical event version', exact: true }).waitFor();
    assert.equal(await page.getByRole('heading', { name: 'Draft kept through conflict', exact: true }).count(), 0,
      'the next confirmed projection replaces the successful local edit without reloading');
    await page.reload();
    await page.getByRole('heading', { name: 'Later canonical event version', exact: true }).waitFor();
    assert.equal(await page.getByText(concurrentTime, { exact: true }).count(), 1);

    // Revocation between editing and submit still stops the write and clears
    // the protected editor when the Worker reauthorizes the PATCH.
    await editButton().click();
    await titleField.fill('This draft must disappear after revoke');
    state.currentAccess = false;
    state.accessRevision = 'synthetic-access-r3';
    const deniedResponse = page.waitForResponse(response => new URL(response.url()).pathname.endsWith(`/${repeatedEvent.id}`)
      && response.request().method() === 'PATCH');
    await page.getByRole('button', { name: 'Сохранить изменения', exact: true }).click();
    assert.equal((await deniedResponse).status(), 403);
    assert.equal(await page.getByText('This draft must disappear after revoke', { exact: true }).count(), 0);
    assert.equal(await page.getByRole('button', { name: 'Изменить событие', exact: true }).count(), 0);
    await context.close();
  } finally {
    await browser.close();
    await demo.close();
  }
  const repeatedVersions = await opened.db.prepare(`
    SELECT event_json FROM community_calendar_creations WHERE json_extract(event_json, '$.id') = ?
  `).bind(repeatedEvent.id).all();
  assert.deepEqual(repeatedVersions.results.map(row => JSON.parse(row.event_json).time), [
    repeatedHour.time, repeatedHour.time, '2026-10-25T02:15:00Z', concurrentTime, concurrentTime, concurrentTime,
  ], 'text edit, conflict rebase, and next canonical version preserve the precise D1 moments; rejected times and revoked write add no version');

  // Canonical production IDs and revisions traverse create, protected list, edit and stale conflict.
  state.currentAccess = true;
  state.accessRevision = 'synthetic-access-r4';
  state.canonicalIds = true;
  const canonicalInput = { ...base, title: 'Community practice', time: '2026-12-23T18:00:00+02:00' };
  const canonicalCreate = await send(organizer.sessionId, '/api/community-life/calendar/events', 'POST', canonicalInput, 'calendar-canonical-create');
  assert.equal(canonicalCreate.status, 201);
  const canonicalEvent = (await canonicalCreate.json()).event;
  assert.match(canonicalEvent.id, /^calendar-/);
  assert.equal(canonicalEvent.revision, 'r1');
  assert.equal(canonicalEvent.synthetic, undefined);
  const canonicalFeed = await (await send(organizer.sessionId, '/api/community-life/home', 'GET')).json();
  assert.equal(canonicalFeed.calendar.items.find(item => item.key === canonicalEvent.id).revision, 'r1');
  const canonicalPath = `/api/community-life/calendar/events/${canonicalEvent.id}`;
  const canonicalEdit = { expected: { revision: 'r1', title: canonicalInput.title, description: canonicalInput.description, time: canonicalInput.time }, title: 'Community practice updated', description: 'Updated community event', time: '2026-12-23T19:00:00+02:00' };
  const canonicalUpdate = await send(organizer.sessionId, canonicalPath, 'PATCH', canonicalEdit, 'calendar-canonical-edit');
  assert.equal(canonicalUpdate.status, 200);
  assert.equal((await canonicalUpdate.json()).event.revision, 'r2');
  const canonicalStale = await send(organizer.sessionId, canonicalPath, 'PATCH', { ...canonicalEdit, title: 'Stale community change' }, 'calendar-canonical-stale');
  assert.equal(canonicalStale.status, 409);
  state.canonicalIds = false;

  state.currentAccess = false;
  state.accessRevision = 'synthetic-access-r5';
  assert.equal((await send(organizer.sessionId, patchPath, 'PATCH', { ...change, expected: { revision: 'synthetic-r2', title: change.title, description: change.description, time: change.time }, title: 'Revoked write' }, 'calendar-revoked')).status, 403);
  response = await send(organizer.sessionId, '/api/community-life/home', 'GET');
  assert.deepEqual((await response.json()).calendar, { status: 'restricted' });
});
