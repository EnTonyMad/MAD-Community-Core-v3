import test from 'node:test';
import assert from 'node:assert/strict';
import { composeCommunityLifeCalendarCommandApplication } from '../modules/community/src/community-life-calendar-command.ts';
import { createCommunityLifeCalendarCommandAdapter } from '../apps/api/src/community-life-calendar-command-adapter.ts';

const context = { principalId: 'synthetic-organizer-1', sessionId: 'synthetic-session-1' };
const input = { title: 'Synthetic game night', time: '2026-12-20T18:00:00+02:00', description: 'Synthetic event only', audience: 'synthetic-internal-event' };

function fixture({ decisions, onAuthorize, onCommit } = {}) {
  const calls = [];
  const events = new Map();
  const audit = [];
  let currentAccessRevision = 'synthetic-access-r1';
  const access = {
    async authorizeEventOrganization(who) {
      onAuthorize?.(who);
      return decisions?.shift() ?? { allowed: true, accessRevision: 'synthetic-access-r1' };
    },
  };
  const commands = {
    async commit(command) {
      calls.push(command);
      onCommit?.({ revoke() { currentAccessRevision = 'synthetic-access-r2'; } });
      if (command.accessRevision !== currentAccessRevision) return { status: 'denied' };
      const prior = events.get(command.commandId);
      if (prior) return prior.digest === command.digest
        ? { status: 'replayed', event: prior.event }
        : { status: 'conflict' };
      const event = { ...command.event, id: `synthetic-event-${events.size + 1}`, revision: 'synthetic-r1', synthetic: true };
      events.set(command.commandId, { digest: command.digest, event });
      audit.push({ kind: 'synthetic-calendar-event-created', commandId: command.commandId, actorId: command.actorId, eventId: event.id });
      return { status: 'committed', event };
    },
  };
  return { app: composeCommunityLifeCalendarCommandApplication({ access, commands }), calls, events, audit };
}

test('creates a synthetic Calendar event once with one audit fact and no participant/notification effects', async () => {
  const f = fixture();
  const result = await f.app.createEvent(context, 'synthetic-command-1', input);
  assert.equal(result.status, 'created');
  assert.equal(result.event.synthetic, true);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.audit, [{ kind: 'synthetic-calendar-event-created', commandId: 'synthetic-command-1', actorId: context.principalId, eventId: result.event.id }]);
  assert.equal(JSON.stringify(f.audit).includes('notification'), false);
  assert.equal(JSON.stringify(f.audit).includes('participant'), false);
});

test('denied or revoked organizer is checked before the persistence boundary', async () => {
  const denied = fixture({ decisions: [{ allowed: false, accessRevision: 'synthetic-r1' }] });
  assert.equal((await denied.app.createEvent(context, 'synthetic-denied', input)).status, 'denied');
  assert.equal(denied.calls.length, 0);

  const revoked = fixture({ decisions: [
    { allowed: true, accessRevision: 'synthetic-r1' },
    { allowed: false, accessRevision: 'synthetic-r2' },
  ] });
  assert.equal((await revoked.app.createEvent(context, 'synthetic-revoked', input)).status, 'denied');
  assert.equal(revoked.calls.length, 0);

  const revokedAtCommit = fixture({ onCommit({ revoke }) { revoke(); } });
  assert.equal((await revokedAtCommit.app.createEvent(context, 'synthetic-revoked-at-commit', input)).status, 'denied');
  assert.equal(revokedAtCommit.events.size, 0);
  assert.equal(revokedAtCommit.audit.length, 0);
});

test('same command and payload replay once; changed payload conflicts without a second event/audit', async () => {
  const f = fixture();
  assert.equal((await f.app.createEvent(context, 'synthetic-repeat', input)).status, 'created');
  assert.equal((await f.app.createEvent(context, 'synthetic-repeat', input)).status, 'replayed');
  assert.equal((await f.app.createEvent(context, 'synthetic-repeat', { ...input, title: 'Changed title' })).status, 'conflict');
  assert.equal(f.events.size, 1);
  assert.equal(f.audit.length, 1);
});

test('module HTTP adapter requires trusted context and keeps responses private/no-store', async () => {
  const f = fixture();
  const adapter = createCommunityLifeCalendarCommandAdapter({ application: f.app, async resolveContext() { return null; } });
  const unauthorized = await adapter.request('/community-life/calendar/events', { method: 'POST', headers: { 'Idempotency-Key': 'synthetic-http-1' }, body: JSON.stringify(input) });
  assert.equal(unauthorized.status, 401);
  assert.equal(unauthorized.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(f.calls.length, 0);

  const authenticated = createCommunityLifeCalendarCommandAdapter({ application: f.app, async resolveContext() { return context; } });
  const response = await authenticated.request('/community-life/calendar/events', { method: 'POST', headers: { 'Idempotency-Key': 'synthetic-http-1', 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
  assert.equal(response.status, 201);
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
  assert.equal((await response.json()).event.synthetic, true);
});
