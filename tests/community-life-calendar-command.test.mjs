import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { composeCommunityLifeCalendarCommandApplication } from '../modules/community/src/community-life-calendar-command.ts';
import { createCommunityLifeCalendarCommandAdapter } from '../apps/api/src/community-life-calendar-command-adapter.ts';
import { fetchPublicPreview } from '../apps/api/src/preview-worker.ts';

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

test('loopback HTTP test interface calls the module endpoint with trusted synthetic context', async () => {
  const f = fixture();
  const adapter = createCommunityLifeCalendarCommandAdapter({ application: f.app, async resolveContext(request) {
    return request.headers.get('x-test-session') === 'synthetic-organizer' ? context : null;
  } });
  const server = createServer(async (incoming, outgoing) => {
    try {
      const headers = new Headers();
      for (const [name, value] of Object.entries(incoming.headers)) {
        if (typeof value === 'string') headers.set(name, value);
      }
      const chunks = [];
      for await (const chunk of incoming) chunks.push(chunk);
      const request = new Request(`http://${incoming.headers.host}${incoming.url}`, {
        method: incoming.method,
        headers,
        ...(chunks.length ? { body: Buffer.concat(chunks), duplex: 'half' } : {}),
      });
      const response = await adapter.fetch(request);
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      outgoing.writeHead(500);
      outgoing.end();
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    const endpoint = `http://127.0.0.1:${address.port}/community-life/calendar/events`;
    const unauthorized = await fetch(endpoint, { method: 'POST', headers: { 'Idempotency-Key': 'synthetic-http-1' }, body: JSON.stringify(input) });
    assert.equal(unauthorized.status, 401);
    assert.match(unauthorized.headers.get('cache-control') ?? '', /no-store/);
    assert.equal(f.calls.length, 0);

    const headers = { 'Idempotency-Key': 'synthetic-http-1', 'x-test-session': 'synthetic-organizer', 'Content-Type': 'application/json' };
    const response = await fetch(endpoint, { method: 'POST', headers, body: JSON.stringify(input) });
    assert.equal(response.status, 201);
    assert.match(response.headers.get('cache-control') ?? '', /no-store/);
    assert.equal((await response.json()).event.synthetic, true);
    const repeated = await fetch(endpoint, { method: 'POST', headers, body: JSON.stringify(input) });
    assert.equal(repeated.status, 200);
    assert.equal((await repeated.json()).status, 'replayed');
    assert.equal(f.events.size, 1);
    assert.equal(f.audit.length, 1);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('public Preview has no calendar write route and never reaches the synthetic command port', async () => {
  let assetRequests = 0;
  const response = await fetchPublicPreview(new Request('https://preview.invalid/api/community-life/calendar/events', {
    method: 'POST', headers: { 'Idempotency-Key': 'synthetic-public-preview-attempt' }, body: JSON.stringify(input),
  }), { ASSETS: { async fetch() { assetRequests += 1; return new Response('asset'); } } });
  assert.equal(response.status, 405);
  assert.deepEqual(await response.json(), { error: 'method_not_allowed' });
  assert.equal(response.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive');
  assert.equal(assetRequests, 0);
});
