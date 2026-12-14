import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fetchPublicPreview } from '../apps/api/src/preview-worker.ts';
import { SYNTHETIC_IDENTITY_HTTP_PATHS as paths } from '../tools/identity-admin/local-http-contract.mjs';

function nextMessage(child) {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      child.off('message', onMessage);
      child.off('exit', onExit);
      child.off('error', onError);
    };
    const onMessage = message => { cleanup(); resolve(message); };
    const onExit = (code, signal) => onError(new Error(`Unexpected child exit: ${code ?? signal}`));
    const onError = error => { cleanup(); reject(error); };
    child.once('message', onMessage);
    child.once('exit', onExit);
    child.once('error', onError);
  });
}

async function start(database) {
  const child = fork(new URL('../tools/unified-p0-process.mjs', import.meta.url), [database]);
  const { url } = await nextMessage(child);
  async function request(path, status, { cookie, body } = {}) {
    const response = await fetch(new URL(path, url), {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        'x-mad-role': 'President',
        ...(cookie ? { cookie } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    assert.equal(response.status, status, path);
    assert.match(response.headers.get('cache-control'), /no-store/);
    return response;
  }
  return {
    pid: child.pid,
    request,
    async signIn(fixtureId) {
      const response = await request(paths.session, 200, { body: { fixtureId } });
      const cookie = response.headers.get('set-cookie').split(';', 1)[0];
      assert.match(cookie, /^mad_p0_session=[0-9a-f-]{36}$/);
      return cookie;
    },
    async command(kind, cookie) {
      const pending = nextMessage(child);
      child.send({ id: kind, kind, cookie });
      const message = await pending;
      assert.equal(message.id, kind);
      assert.equal(message.error, undefined);
      return message.result;
    },
    async close() {
      const exit = once(child, 'exit');
      child.disconnect();
      assert.deepEqual(await exit, [0, null]);
    },
  };
}

const listPath = '/api/matches?limit=2';
async function readMatch(server, cookie) {
  const { items } = await (await server.request(listPath, 200, { cookie })).json();
  assert.equal(items.length, 1);
  const cardPath = '/api/matches/' + encodeURIComponent(items[0].cardRef);
  const card = await (await server.request(cardPath, 200, { cookie })).json();
  const profilePath = '/api/matches/profiles/' + encodeURIComponent(card.participants.find(row => row.profileRef).profileRef);
  const profile = await (await server.request(profilePath, 200, { cookie })).json();
  assert.equal(profile.statistics.matches, 1);
  assert.equal(profile.statistics.kills, 18);
  return { revision: card.revision, statistics: profile.statistics, cardPath, profilePath };
}

test('authorized loopback import and administration, then recovery in another process', { timeout: 15000 }, async () => {
  const rejected = await fetchPublicPreview(new Request('https://preview.invalid' + paths.session, {
    method: 'POST', body: '{}',
  }), {});
  assert.equal(rejected.status, 405);
  const directory = await mkdtemp(join(tmpdir(), 'mad-p0-'));
  const database = join(directory, 'fixture.sqlite');
  let server;
  try {
    server = await start(database);
    const firstPid = server.pid;
    await server.request(listPath, 403);
    const member = await server.signIn('removal-target-member');
    const president = await server.signIn('president');
    await server.request(paths.operations, 403, { cookie: member, body: { operation: 'memberRemove' } });
    const before = await server.command('inspect');
    assert.equal(before.manifest.canonical, 0);
    assert.deepEqual(before.audit, []);
    assert.deepEqual(await server.command('import', member), { status: 'forbidden' });
    assert.deepEqual(await server.command('inspect'), before);
    assert.deepEqual(await server.command('import', president), { status: 'accepted' });
    assert.deepEqual(await server.command('import', president), { status: 'replay' });
    const first = await readMatch(server, member);
    const roster = await (await server.request('/api/roster', 200, { cookie: member })).json();
    assert.ok(roster.items.length > 0);
    const community = await (await server.request('/api/community-life/home', 200, { cookie: member })).json();
    for (const area of ['chronicle', 'calendar', 'assembly']) assert.equal(community[area].status, 'ready');
    assert.equal(community.lobby.status, 'unavailable');
    await server.request('/api/community-life/home', 405, { cookie: member, body: {} });
    await server.request(paths.operations, 200, { cookie: president, body: { operation: 'memberRemove' } });
    await server.request(paths.session, 401, { cookie: member });
    await server.request(listPath, 403, { cookie: member });
    await server.request('/api/roster', 403, { cookie: member });
    await server.request('/api/community-life/home', 403, { cookie: member });
    const hidden = await server.request(first.cardPath, 404, { cookie: member });
    const absent = await server.request('/api/matches/absent', 404, { cookie: member });
    assert.deepEqual(await hidden.json(), await absent.json());
    await server.request(first.profilePath, 404, { cookie: member });

    const committed = await server.command('inspect');
    assert.equal(committed.manifest.canonical, 1);
    assert.equal(committed.manifest.receipts, 1);
    assert.equal(committed.outbox.length, 1);
    assert.equal(committed.outbox[0].state, 'delivered');
    assert.equal(committed.contributions.length, 10);
    assert.equal(committed.audit.length, 1);
    assert.equal(committed.audit[0].action, 'memberRemove');
    assert.equal(committed.audit[0].decision, 'committed');
    assert.ok(committed.auditFrozen);
    assert.notEqual(committed.audit[0].beforeAccessRevision, committed.audit[0].afterAccessRevision);

    await server.close();
    server = undefined;
    server = await start(database);
    assert.notEqual(server.pid, firstPid);
    await server.request(paths.session, 401, { cookie: president });
    const fresh = await server.signIn('president');
    await server.request(paths.session, 401, { cookie: president });
    await server.request(listPath, 403, { cookie: president });
    await server.request(paths.session, 401, { cookie: member });
    await server.request(paths.operations, 401, { cookie: president, body: { operation: 'memberRemove' } });
    assert.deepEqual(await server.command('import', president), { status: 'forbidden' });
    assert.deepEqual(await server.command('import', fresh), { status: 'replay' });
    const recovered = await readMatch(server, fresh);
    assert.equal(recovered.revision, first.revision);
    assert.deepEqual(recovered.statistics, first.statistics);
    const restarted = await server.command('inspect');
    for (const field of ['manifest', 'outbox', 'contributions']) assert.deepEqual(restarted[field], committed[field]);
    // The existing #42 owner has no durable audit or membership restore port.
    assert.deepEqual(restarted.audit, []);
    console.log(`PID ${firstPid} → ${server.pid}: 1 receipt, 1 delivered outbox entry, 10 contributions, 18 kills. Old session rejected. #42 audit is process-local.`);
  } finally {
    await server?.close();
    await rm(directory, { recursive: true, force: true });
  }
});
