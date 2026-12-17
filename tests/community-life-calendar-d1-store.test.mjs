import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { createCloudflareApiWorker } from '../apps/api/src/index.ts';
import { updateCalendarEvent } from '../apps/web/src/community-life/community-life-calendar-client.ts';
import { createCommunityLifeCalendarCommandAdapter } from '../apps/api/src/community-life-calendar-command-adapter.ts';
import { createCommunityLifeCalendarD1Store } from '../apps/api/src/community-life-calendar-d1-store.ts';
import { composeCommunityLifeReadApplication } from '../modules/community/src/community-life-application.ts';
import { composeCommunityLifeCalendarCommandApplication } from '../modules/community/src/community-life-calendar-command.ts';
import { CommunityLifeFreshnessFence } from '../modules/community/src/community-life-freshness.ts';
import { createSyntheticCommunityLifeContent } from '../modules/community/src/community-life-synthetic-content.ts';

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
    createId: () => `synthetic-calendar-d1-${state.nextId++}`,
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

test('D1 calendar command and existing home read ports share authorized events across local D1 reopen', { timeout: 15000 }, async t => {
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

  state.currentAccess = false;
  state.accessRevision = 'synthetic-access-r2';
  assert.equal((await send(organizer.sessionId, patchPath, 'PATCH', { ...change, expected: { revision: 'synthetic-r2', title: change.title, description: change.description, time: change.time }, title: 'Revoked write' }, 'calendar-revoked')).status, 403);
  response = await send(organizer.sessionId, '/api/community-life/home', 'GET');
  assert.deepEqual((await response.json()).calendar, { status: 'restricted' });
});
