import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Hono } from 'hono';
import { createCommunityLifeCalendarCommandAdapter } from '../apps/api/src/community-life-calendar-command-adapter.ts';
import { createCommunityLifeReadHttpAdapter } from '../apps/api/src/community-life-read-adapter.ts';
import { fetchPublicPreview } from '../apps/api/src/preview-worker.ts';
import { composeCommunityLifeReadApplication } from '../modules/community/src/community-life-application.ts';
import { composeCommunityLifeCalendarCommandApplication } from '../modules/community/src/community-life-calendar-command.ts';
import { CommunityLifeFreshnessFence } from '../modules/community/src/community-life-freshness.ts';
import { createSyntheticCommunityLifeContent } from '../modules/community/src/community-life-synthetic-content.ts';
import { openSyntheticCalendarStore } from '../modules/community/src/testing/synthetic-calendar-store.mjs';
import { startConnectedMatchesDemo } from '../tools/demo-connected-matches.mjs';
import { createCalendarEvent } from '../apps/web/src/community-life/community-life-calendar-client.ts';
import { localCalendarDateTimeWithOffset, localCalendarTimeZoneLabel } from '../apps/web/src/community-life/community-life-calendar-time.mjs';

const actor = { principalId: 'synthetic-calendar-organizer', sessionId: 'synthetic-organizer-session' };
const audience = 'synthetic-event-audience';
const event = { title: 'Synthetic restart practice', description: 'Synthetic training session', time: '2026-12-20T18:00:00+02:00', audience };
const homePath = '/api/community-life/home';
const commandPath = '/api/community-life/calendar/events';

test('Calendar time zone, selected day and canonical ordering survive authorized creation and store restart', async t => {
  const root = await mkdtemp(join(tmpdir(), 'mad-calendar-'));
  const path = join(root, 'synthetic-calendar.sqlite');
  let server;
  t.after(async () => {
    try { await server?.close(); }
    finally { await rm(root, { recursive: true, force: true }); }
  });

  let allowed = true;
  let visible = true;
  let accessRevision = 'synthetic-access-r1';
  let revokeAtCommit = false;
  let store;
  function revoke() {
    allowed = false;
    accessRevision = 'synthetic-access-r2';
  }
  function decide(who, requestedAudience) {
    return {
      allowed: allowed && who.principalId === actor.principalId && who.sessionId === actor.sessionId && requestedAudience === audience,
      accessRevision,
    };
  }
  async function start() {
    store = openSyntheticCalendarStore(path, {
      canCommit(command) {
        if (revokeAtCommit) revoke();
        return command.accessRevision === accessRevision && decide(
          { principalId: command.actorId, sessionId: command.sessionId }, command.event.audience,
        ).allowed;
      },
    });
    const resolveContext = async request => request.headers.get('x-test-session') === actor.sessionId ? actor : null;
    const router = new Hono();
    router.route('/api', createCommunityLifeCalendarCommandAdapter({
      application: composeCommunityLifeCalendarCommandApplication({
        access: { authorizeEventOrganization: async (context, input) => decide(context, input.audience) },
        commands: store,
      }),
      resolveContext,
    }));
    router.route('/api', createCommunityLifeReadHttpAdapter(composeCommunityLifeReadApplication({
      access: { async authorize(context, area) {
        return area === 'calendar' && decide(context, audience).allowed
          ? { allowed: true, accessRevision, fields: ['date', 'title', 'description', 'time'] }
          : { allowed: false, accessRevision };
      } },
      content: store.contentFor(createSyntheticCommunityLifeContent(), category => visible && decide(actor, category).allowed),
      freshness: new CommunityLifeFreshnessFence(),
    }), resolveContext));
    const currentStore = store;
    try {
      server = await startConnectedMatchesDemo({
        port: 0,
        fixture: { fetch: request => router.fetch(request), close: async () => currentStore.close() },
      });
    } catch (error) {
      currentStore.close();
      throw error;
    }
  }
  const session = { 'x-test-session': actor.sessionId };
  const post = (body, key = 'synthetic-practice-1', headers = session) => fetch(server.url + commandPath, {
    method: 'POST', body: JSON.stringify(body),
    headers: { 'content-type': 'application/json', 'idempotency-key': key, ...headers },
  });
  async function calendar() {
    const result = await fetch(server.url + homePath, { headers: session });
    assert.equal(result.status, 200);
    assert.match(result.headers.get('cache-control'), /no-store/);
    return (await result.json()).calendar;
  }
  const createFromCalendarForm = (input, idempotencyKey) => createCalendarEvent(input, {
    idempotencyKey,
    fetcher: (url, init) => fetch(new URL(url, server.url), {
      ...init,
      headers: { ...Object.fromEntries(new Headers(init?.headers)), 'x-test-session': actor.sessionId },
    }),
  });

  await start();
  assert.equal((await post(event, 'synthetic-guest-attempt', {})).status, 401);
  assert.equal((await post({ ...event, audience: 'synthetic-ungranted' })).status, 403);
  assert.equal((await post({ ...event, time: '2026-02-30T18:00:00Z' })).status, 400);
  assert.deepEqual(store.readAuditForTest(), []);

  const clientResult = await createFromCalendarForm(event, 'synthetic-practice-1');
  assert.equal(clientResult.status, 'created');
  const saved = clientResult.event;
  // Deliberately create the later instant first. The second timestamp carries
  // a different explicit offset but represents an earlier instant that day.
  const later = await createFromCalendarForm({ ...event, title: 'Synthetic later offset event', time: '2026-12-20T23:00:00+05:00' }, 'synthetic-later-offset');
  const earlier = await createFromCalendarForm({ ...event, title: 'Synthetic earlier offset event', time: '2026-12-20T19:00:00+02:00' }, 'synthetic-earlier-offset');
  assert.equal(later.status, 'created');
  assert.equal(earlier.status, 'created');

  // Reproduce browser-local serialization in a zone whose DST transition is
  // outside Europe/Kyiv. Keep the selected local day even when UTC crosses it.
  const previousTimeZone = process.env.TZ;
  let lateLocalTime;
  let earlyLocalTime;
  let timeZoneHint;
  try {
    process.env.TZ = 'America/Los_Angeles';
    lateLocalTime = localCalendarDateTimeWithOffset('2026-03-08T23:45');
    earlyLocalTime = localCalendarDateTimeWithOffset('2026-03-08T00:15');
    timeZoneHint = localCalendarTimeZoneLabel('2026-03-08T23:45');
    assert.equal(localCalendarDateTimeWithOffset('2026-03-08T02:30'), null, 'nonexistent spring-forward wall time is rejected before POST');
    assert.equal(localCalendarDateTimeWithOffset('2026-11-01T01:30'), null, 'ambiguous fall-back time is rejected instead of silently choosing an offset');
  } finally {
    if (previousTimeZone === undefined) delete process.env.TZ;
    else process.env.TZ = previousTimeZone;
  }
  assert.equal(lateLocalTime, '2026-03-08T23:45-07:00');
  assert.equal(earlyLocalTime, '2026-03-08T00:15-08:00');
  assert.match(timeZoneHint, /America\/Los_Angeles · UTC-07:00/);
  const lateCalendarEvent = await createFromCalendarForm({ ...event, title: 'Synthetic Los Angeles late event', time: lateLocalTime }, 'synthetic-la-late');
  const earlyCalendarEvent = await createFromCalendarForm({ ...event, title: 'Synthetic Los Angeles early event', time: earlyLocalTime }, 'synthetic-la-early');
  assert.equal(lateCalendarEvent.status, 'created');
  assert.equal(earlyCalendarEvent.status, 'created');
  const projected = (await calendar()).items.find(item => item.key === saved.id);
  assert.deepEqual(projected, {
    key: saved.id, date: '2026-12-20',
    title: { en: event.title, ru: event.title, uk: event.title },
    description: { en: event.description, ru: event.description, uk: event.description },
    time: { status: 'confirmed', value: event.time },
  });
  const audit = store.readAuditForTest();
  assert.equal(audit.length, 5);
  assert.equal(audit[0].eventId, saved.id);
  assert.equal(audit[0].actorId, actor.principalId);
  assert.equal(audit[0].accessRevision, accessRevision);
  const ordered = (await calendar()).items;
  assert.deepEqual(ordered.filter(item => item.date === '2026-12-20').map(item => item.key), [saved.id, earlier.event.id, later.event.id]);
  assert.deepEqual(ordered.filter(item => item.date === '2026-03-08').map(item => item.key), [earlyCalendarEvent.event.id, lateCalendarEvent.event.id]);
  assert.deepEqual(ordered.find(item => item.key === earlyCalendarEvent.event.id), {
    key: earlyCalendarEvent.event.id, date: '2026-03-08',
    title: { en: 'Synthetic Los Angeles early event', ru: 'Synthetic Los Angeles early event', uk: 'Synthetic Los Angeles early event' },
    description: { en: event.description, ru: event.description, uk: event.description },
    time: { status: 'confirmed', value: earlyLocalTime },
  });
  assert.deepEqual(ordered.find(item => item.key === lateCalendarEvent.event.id).time, { status: 'confirmed', value: lateLocalTime });
  assert.deepEqual(ordered.find(item => item.key === 'synthetic-calendar-2026-a').time, { status: 'unknown' });

  await server.close();
  server = undefined;
  await start();
  const afterRestart = (await calendar()).items;
  assert.deepEqual(afterRestart.find(item => item.key === saved.id), projected);
  assert.deepEqual(afterRestart.filter(item => item.date === '2026-12-20').map(item => item.key), [saved.id, earlier.event.id, later.event.id]);
  assert.deepEqual(afterRestart.filter(item => item.date === '2026-03-08').map(item => item.key), [earlyCalendarEvent.event.id, lateCalendarEvent.event.id]);
  assert.deepEqual(afterRestart.find(item => item.key === lateCalendarEvent.event.id).time, { status: 'confirmed', value: lateLocalTime });
  const replay = await post(event);
  assert.equal(replay.status, 200);
  const replayBody = await replay.json();
  assert.equal(replayBody.status, 'replayed');
  assert.equal(replayBody.event.id, saved.id);
  assert.equal((await post({ ...event, title: 'Synthetic conflicting practice' })).status, 409);
  visible = false;
  assert.equal((await calendar()).items.some(item => item.key === saved.id), false);
  visible = true;

  const previewEnv = { ASSETS: { async fetch() { throw new Error('API must not request an asset'); } } };
  const publicPost = await fetchPublicPreview(new Request('https://preview.invalid' + commandPath, {
    method: 'POST', body: JSON.stringify(event), headers: session,
  }), previewEnv);
  assert.equal(publicPost.status, 405);
  const publicHome = await fetchPublicPreview(new Request('https://preview.invalid' + homePath, { headers: session }), previewEnv);
  assert.equal(publicHome.status, 200);
  assert.equal((await publicHome.json()).calendar.items.some(item => item.key === saved.id), false);

  revokeAtCommit = true;
  assert.equal((await post(event, 'synthetic-revoked-before-commit')).status, 403);
  assert.equal((await post(event)).status, 403);
  assert.deepEqual(await calendar(), { status: 'restricted' });
  assert.deepEqual(store.readAuditForTest(), audit);
});
