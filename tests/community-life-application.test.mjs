import test from 'node:test';
import assert from 'node:assert/strict';
import { composeCommunityLifeReadApplication } from '../modules/community/src/community-life-application.ts';
import { composeSyntheticCommunityLifeReadApplication } from '../modules/community/src/community-life-synthetic-content.ts';
import { CommunityLifeFreshnessFence } from '../modules/community/src/community-life-freshness.ts';
import { composeCommunityLifeLobbyIntentApplication } from '../modules/community/src/community-life-lobby-intent.ts';

const txt = (ru, uk, en) => ({ ru, uk, en });
const syntheticSnapshot = () => ({
  chronicle: [{ key: 'synthetic-chronicle-1', date: '2026-12-03', event: txt('Событие', 'Подія', 'Event'), description: txt('Описание', 'Опис', 'Description'), extraPrivateField: 'must not be projected' }],
  calendar: [{ key: 'synthetic-calendar-1', date: '2026-12-12', title: txt('Игра', 'Гра', 'Game'), description: txt('Демо', 'Демо', 'Demo'), time: { status: 'unknown' } }],
  assembly: [{ key: 'synthetic-assembly-1', title: txt('Тема', 'Тема', 'Topic'), summary: txt('Кратко', 'Коротко', 'Summary'), discussion: [txt('Реплика', 'Відповідь', 'Reply')], voteCount: 999 }],
  lobby: { status: 'unavailable' },
});
const grants = {
  chronicle: ['date', 'event', 'description'],
  calendar: ['date', 'title', 'description', 'time'],
  assembly: ['title', 'summary', 'discussion'],
};
function compose({ snapshot = syntheticSnapshot(), grant = grants, onAuthorize, onRead, freshness = new CommunityLifeFreshnessFence() } = {}) {
  let revision = 'snapshot-1';
  const app = composeCommunityLifeReadApplication({
    access: { async authorize(context, area) { return onAuthorize ? onAuthorize(context, area) : { allowed: Boolean(grant[area]), accessRevision: 'access-1', fields: grant[area] ?? [] }; } },
    content: { async readSnapshot(areas) { onRead?.(areas); return { revision, value: snapshot }; } },
    freshness,
  });
  return { app, setRevision(value) { revision = value; } };
}
const context = { principalId: 'synthetic-test-principal', sessionId: 'synthetic-test-session' };

test('Community Life composition projects approved synthetic fields and preserves unknown calendar time', async () => {
  const { app } = compose();
  const result = await app.home(context);
  assert.equal(result.cachePolicy, 'private-no-store');
  assert.equal(result.chronicle.status, 'ready');
  assert.deepEqual(result.chronicle.items[0], {
    key: 'synthetic-chronicle-1', date: '2026-12-03', event: txt('Событие', 'Подія', 'Event'), description: txt('Описание', 'Опис', 'Description'),
  });
  assert.equal(result.calendar.status, 'ready');
  assert.deepEqual(result.calendar.items[0].time, { status: 'unknown' });
  assert.equal(result.assembly.status, 'ready');
  assert.equal('voteCount' in result.assembly.items[0], false);
  assert.deepEqual(result.lobby, { status: 'unavailable' });
});

test('local synthetic composition supplies Chronicle, Calendar and read-only Assembly fixtures', async () => {
  const app = composeSyntheticCommunityLifeReadApplication({
    async authorize(_context, area) { return { allowed: true, accessRevision: 'synthetic-grant-v1', fields: grants[area] ?? [] }; },
  });
  const result = await app.home(context);
  assert.equal(result.chronicle.status, 'ready');
  assert.equal(result.calendar.status, 'ready');
  assert.equal(result.assembly.status, 'ready');
  assert.equal(result.lobby.status, 'unavailable');
  assert.equal(result.chronicle.items.every(item => item.key.startsWith('synthetic-')), true);
  assert.equal(result.assembly.items.every(item => !('vote' in item) && !('ballot' in item)), true);
});

test('missing grants stay restricted while independent approved projections remain available', async () => {
  let requested;
  const { app } = compose({ grant: { chronicle: grants.chronicle, calendar: [], assembly: grants.assembly }, onRead(areas) { requested = areas; } });
  const result = await app.home(context);
  assert.equal(result.chronicle.status, 'ready');
  assert.equal(result.calendar.status, 'restricted');
  assert.equal(result.assembly.status, 'ready');
  assert.equal(result.lobby.status, 'unavailable');
  assert.deepEqual(requested, ['chronicle', 'assembly']);
});

test('content port is not called if no area has an explicit approved field grant', async () => {
  let reads = 0;
  const { app } = compose({ grant: {}, onRead() { reads += 1; } });
  const result = await app.home(context);
  assert.equal(reads, 0);
  assert.equal(result.chronicle.status, 'restricted');
  assert.equal(result.calendar.status, 'restricted');
  assert.equal(result.assembly.status, 'restricted');
});

test('access revocation after the content read fails closed for the entire projection', async () => {
  const calls = new Map();
  const { app } = compose({ onAuthorize(_context, area) {
    const count = (calls.get(area) ?? 0) + 1; calls.set(area, count);
    return count === 1
      ? { allowed: true, accessRevision: 'access-1', fields: grants[area] }
      : { allowed: false, accessRevision: 'access-2' };
  } });
  const result = await app.home(context);
  assert.equal(result.chronicle.status, 'restricted');
  assert.equal(result.calendar.status, 'restricted');
  assert.equal(result.assembly.status, 'restricted');
  assert.equal(result.cachePolicy, 'private-no-store');
});

test('server freshness invalidation drops a late projection even if the access adapter still returns its earlier revision', async () => {
  const freshness = new CommunityLifeFreshnessFence();
  let notifyStarted;
  let releaseRead;
  const started = new Promise(resolve => { notifyStarted = resolve; });
  const gate = new Promise(resolve => { releaseRead = resolve; });
  let reads = 0;
  const { CommunityLifeReadApplication } = await import('../modules/community/src/community-life-application.ts');
  const app = new CommunityLifeReadApplication(
    { async authorize(_context, area) { return { allowed: true, accessRevision: 'access-1', fields: grants[area] }; } },
    { async readSnapshot() {
      reads += 1;
      if (reads === 1) { notifyStarted(); await gate; }
      return { revision: 'same-source', value: syntheticSnapshot() };
    } },
    freshness,
  );
  const pending = app.home(context);
  await started;
  app.invalidateOnAccessRevocation(context);
  releaseRead();
  const result = await pending;
  assert.equal(result.chronicle.status, 'restricted');
  assert.equal(result.calendar.status, 'restricted');
  assert.equal(result.assembly.status, 'restricted');
});

test('new access revision supersedes older in-flight tokens and invalidate advances the server epoch', () => {
  const fence = new CommunityLifeFreshnessFence();
  const oldToken = fence.capture(context, 'chronicle', 'grant-1');
  assert.equal(fence.isCurrent(context, oldToken), true);
  const currentToken = fence.capture(context, 'chronicle', 'grant-2');
  assert.equal(fence.isCurrent(context, oldToken), false);
  assert.equal(fence.isCurrent(context, currentToken), true);
  fence.invalidate(context, 'chronicle');
  assert.equal(fence.isCurrent(context, currentToken), false);
});

test('revoked server revision cannot be recaptured from a stale Access read', async () => {
  const freshness = new CommunityLifeFreshnessFence();
  freshness.capture(context, 'chronicle', 'revoked-grant');
  let reads = 0;
  const { app } = compose({
    freshness,
    onAuthorize(_context, area) { return { allowed: true, accessRevision: 'revoked-grant', fields: grants[area] }; },
    onRead() { reads += 1; },
  });
  app.invalidateOnAccessRevocation(context, 'chronicle');
  // The authoritative Access adapter is intentionally stale in this fixture; the
  // server-owned revocation hook must still prevent a new read using that grant.
  const result = await app.home(context);
  assert.equal(result.chronicle.status, 'restricted');
  assert.equal(reads, 0);
});

test('changed access revision and changed source snapshot fail closed', async () => {
  let calls = 0;
  const revisionApp = compose({ onAuthorize(_context, area) {
    calls += 1;
    return { allowed: true, accessRevision: calls <= 3 ? 'access-1' : 'access-2', fields: grants[area] };
  } }).app;
  const revisionResult = await revisionApp.home(context);
  assert.equal(revisionResult.chronicle.status, 'restricted');

  let reads = 0;
  // A content port that changes its revision between the read and final check.
  const { CommunityLifeReadApplication } = await import('../modules/community/src/community-life-application.ts');
  const changing = new CommunityLifeReadApplication(
    { async authorize(_context, area) { return { allowed: true, accessRevision: 'access-1', fields: grants[area] }; } },
    { async readSnapshot() { reads += 1; return { revision: reads === 1 ? 'source-1' : 'source-2', value: syntheticSnapshot() }; } },
    new CommunityLifeFreshnessFence(),
  );
  const sourceResult = await changing.home(context);
  assert.equal(sourceResult.chronicle.status, 'restricted');
});

test('repository errors become safe error states without exposing implementation detail', async () => {
  const { CommunityLifeReadApplication } = await import('../modules/community/src/community-life-application.ts');
  const app = new CommunityLifeReadApplication(
    { async authorize(_context, area) { return { allowed: true, accessRevision: 'access-1', fields: grants[area] }; } },
    { async readSnapshot() { throw new Error('private storage detail'); } },
    new CommunityLifeFreshnessFence(),
  );
  const result = await app.home(context);
  assert.equal(result.chronicle.status, 'error');
  assert.equal(result.calendar.status, 'error');
  assert.equal(result.assembly.status, 'error');
  assert.equal(JSON.stringify(result).includes('private storage detail'), false);
});

test('F20 play intent is member-authorized, unique while active, withdrawable and expires after two hours', async () => {
  let now = '2026-12-15T17:00:00.000Z';
  let accessRevision = 'synthetic-member-r1';
  let memberActive = true;
  let record = null;
  let storedWrites = 0;
  let allocated = 0;
  const repository = {
    async activate(input) {
      if (input.accessRevision !== accessRevision) return { status: 'denied' };
      if (record && Date.parse(record.expiresAt) > Date.parse(input.now)) return { status: 'active', intent: record };
      record = { intentId: input.intentId, memberId: input.memberId, createdAt: input.createdAt, expiresAt: input.expiresAt };
      storedWrites += 1;
      return { status: 'created', intent: record };
    },
    async withdraw(input) {
      if (input.accessRevision !== accessRevision) return 'denied';
      if (!record || Date.parse(record.expiresAt) <= Date.parse(input.now)) return 'no-active';
      record = null;
      storedWrites += 1;
      return 'withdrawn';
    },
  };
  const app = composeCommunityLifeLobbyIntentApplication({
    access: { async authorize(who, area) {
      assert.equal(area, 'lobby');
      const allowed = memberActive && who.principalId === context.principalId && who.sessionId === context.sessionId;
      return allowed ? { allowed: true, accessRevision, fields: [] } : { allowed: false, accessRevision };
    } },
    repository,
    clock: { now: () => now },
    allocateIntentId: () => `synthetic-lobby-intent-${++allocated}`,
  });

  const guest = { principalId: 'synthetic-guest', sessionId: 'synthetic-guest-session' };
  assert.deepEqual(await app.expressIntent(guest), { status: 'denied' });
  assert.equal(storedWrites, 0, 'guest denial happens before repository access');

  const [first, repeated] = await Promise.all([app.expressIntent(context), app.expressIntent(context)]);
  assert.equal(first.status, 'created');
  assert.equal(repeated.status, 'already-active');
  assert.deepEqual(first.intent, repeated.intent);
  assert.equal(first.intent.expiresAt, '2026-12-15T19:00:00.000Z');
  assert.equal('memberId' in first.intent, false, 'internal member identity is not in the application projection');
  assert.equal(storedWrites, 1, 'duplicates leave one active intent');

  now = '2026-12-15T18:59:59.999Z';
  assert.equal((await app.expressIntent(context)).status, 'already-active');
  now = '2026-12-15T19:00:00.000Z';
  const renewed = await app.expressIntent(context);
  assert.equal(renewed.status, 'created', 'expiresAt is exclusive; an expired intent no longer occupies the active slot');
  assert.equal(renewed.intent.intentId, 'synthetic-lobby-intent-4');
  assert.equal(renewed.intent.expiresAt, '2026-12-15T21:00:00.000Z');

  assert.deepEqual(await app.withdrawIntent(context), { status: 'withdrawn' });
  assert.deepEqual(await app.withdrawIntent(context), { status: 'no-active' });
  assert.equal(record, null);

  memberActive = false;
  accessRevision = 'synthetic-member-r2';
  assert.deepEqual(await app.expressIntent(context), { status: 'denied' });
  assert.equal(record, null, 'revocation cannot create or retain a current intent through this command');
});

test('F20 refuses an Access revision change before the transactional repository boundary', async () => {
  let reads = 0;
  let writes = 0;
  const app = composeCommunityLifeLobbyIntentApplication({
    access: { async authorize() {
      reads += 1;
      return reads === 1
        ? { allowed: true, accessRevision: 'synthetic-member-r1', fields: [] }
        : { allowed: false, accessRevision: 'synthetic-member-r2' };
    } },
    repository: {
      async activate() { writes += 1; return { status: 'denied' }; },
      async withdraw() { writes += 1; return 'denied'; },
    },
    clock: { now: () => '2026-12-15T17:00:00.000Z' },
    allocateIntentId: () => 'synthetic-lobby-intent-stale',
  });
  assert.deepEqual(await app.expressIntent(context), { status: 'denied' });
  assert.equal(writes, 0);
});

test('F20 repository rejects a stale access revision at the atomic write boundary', async () => {
  let writes = 0;
  const app = composeCommunityLifeLobbyIntentApplication({
    access: { async authorize() { return { allowed: true, accessRevision: 'synthetic-member-r1', fields: [] }; } },
    repository: {
      async activate(input) {
        writes += 1;
        assert.equal(input.accessRevision, 'synthetic-member-r1');
        return { status: 'denied' };
      },
      async withdraw() { writes += 1; return 'denied'; },
    },
    clock: { now: () => '2026-12-15T17:00:00.000Z' },
    allocateIntentId: () => 'synthetic-lobby-intent-race',
  });
  assert.deepEqual(await app.expressIntent(context), { status: 'denied' });
  assert.equal(writes, 1, 'the repository denial is propagated without acknowledging an intent');
});
