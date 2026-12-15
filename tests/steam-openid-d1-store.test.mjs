import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { readFile } from 'node:fs/promises';
import { D1SteamIdentityStore } from '../apps/api/src/identity/steam-openid-d1-store.ts';

const NOW = Date.parse('2026-12-16T17:00:00.000Z');
const SCHEMA = new URL('../apps/api/src/identity/steam-auth.schema.sql', import.meta.url);

function d1Adapter(db, { unknownWrites = false } = {}) {
  return {
    prepare(query) {
      let values = [];
      const statement = {
        bind(...next) { values = next; return statement; },
        async first() {
          const row = db.prepare(query).get(...values);
          return row ?? null;
        },
        async run() {
          if (unknownWrites) return { success: true, meta: {} };
          const result = db.prepare(query).run(...values);
          return { success: true, meta: { changes: Number(result.changes) } };
        },
      };
      return statement;
    },
  };
}

function dependencies(db, options = {}) {
  let now = NOW;
  let link = { status: 'confirmed', personRef: 'person:canonical-1', evidenceRef: 'evidence:link', identityRevision: 'identity-r1' };
  let membership = { status: 'active', communityRevision: 'community-r1' };
  let authorization = { status: 'allowed', principalId: 'principal:canonical-1', accessRevision: 'access-r1' };
  const calls = { issue: [], resolve: [] };
  const accountLinks = { async resolveConfirmed() { return link; } };
  const memberships = { async currentMembership() { return membership; } };
  const policy = {
    async authorizeNewSession(input) { calls.issue.push(input); return authorization; },
    async authorizeCurrentSession(input) { calls.resolve.push(input); return authorization; },
  };
  const store = new D1SteamIdentityStore({
    db: d1Adapter(db, options), accountLinks, memberships, authorization: policy, now: () => now,
  });
  return {
    store, calls,
    setNow(value) { now = value; },
    setLink(value) { link = value; },
    setMembership(value) { membership = value; },
    setAuthorization(value) { authorization = value; },
    accountLinks, memberships, policy,
    newStore: () => new D1SteamIdentityStore({ db: d1Adapter(db), accountLinks, memberships, authorization: policy, now: () => now }),
  };
}

async function openDatabase() {
  const db = new DatabaseSync(':memory:');
  db.exec(await readFile(SCHEMA, 'utf8'));
  return db;
}

function issueInput(overrides = {}) {
  return {
    personRef: 'person:canonical-1', provider: 'steam', subject: '76561198000000000',
    authenticationMethod: 'steam-openid-2.0', identityRevision: 'identity-r1',
    expectedCommunityRevision: 'community-r1', notAfter: NOW + 90 * 24 * 60 * 60 * 1000,
    ...overrides,
  };
}

test('D1 sign-in state insert is unique and DELETE RETURNING consumes once, including across store instances', async () => {
  const db = await openDatabase();
  try {
    const f = dependencies(db);
    const hash = 'a'.repeat(64);
    const pending = { callbackUri: 'https://mad.example/auth/steam/callback', expiresAt: NOW + 5 * 60 * 1000 };
    assert.equal(await f.store.createIfAbsent(hash, pending), true);
    assert.equal(await f.store.createIfAbsent(hash, pending), false);

    const otherProcessView = f.newStore();
    const consumed = await Promise.all([f.store.consume(hash, NOW), otherProcessView.consume(hash, NOW)]);
    assert.equal(consumed.filter(Boolean).length, 1);
    assert.ok(consumed.find(Boolean));
    assert.equal(await f.store.consume(hash, NOW), null);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM steam_sign_in_states WHERE state_digest = ?').get(hash).count, 0);
  } finally { db.close(); }
});

test('D1 Access session stores only a token hash and revalidates confirmed identity, membership, Access and expiry after restart', async () => {
  const db = await openDatabase();
  try {
    const f = dependencies(db);
    const issued = await f.store.issueSession(issueInput());
    assert.equal(issued.status, 'issued');
    assert.match(issued.token, /^[A-Za-z0-9_-]{43}$/);
    const row = db.prepare('SELECT * FROM access_sessions WHERE person_ref = ?').get('person:canonical-1');
    assert.equal(row.token_digest, createHash('sha256').update(issued.token).digest('hex'));
    assert.notEqual(row.token_digest, issued.token);
    assert.equal(row.provider_subject, '76561198000000000');
    assert.equal(row.expires_at, NOW + 90 * 24 * 60 * 60 * 1000);

    const restartedStore = f.newStore();
    assert.deepEqual(await restartedStore.resolveCurrentSession(issued.token, NOW + 1), {
      principalId: 'principal:canonical-1', sessionId: row.session_id, accessRevision: 'access-r1',
    });

    f.setAuthorization({ status: 'allowed', principalId: 'principal:canonical-1', accessRevision: 'access-r2' });
    assert.equal((await restartedStore.resolveCurrentSession(issued.token, NOW + 2)).accessRevision, 'access-r2');
    assert.equal(f.calls.resolve.at(-1).issuedAccessRevision, 'access-r1');

    f.setLink({ status: 'confirmed', personRef: 'person:canonical-2', evidenceRef: 'evidence:link-2', identityRevision: 'identity-r2' });
    assert.equal(await restartedStore.resolveCurrentSession(issued.token, NOW + 3), null);
    const invalidated = db.prepare('SELECT revoked_at FROM access_sessions WHERE session_id = ?').get(row.session_id);
    assert.equal(invalidated.revoked_at, NOW + 3);
    f.setLink({ status: 'confirmed', personRef: 'person:canonical-1', evidenceRef: 'evidence:link', identityRevision: 'identity-r1' });
    assert.equal(await restartedStore.resolveCurrentSession(issued.token, NOW + 4), null);
  } finally { db.close(); }
});

test('D1 denies sessions after membership loss or Access revocation and records explicit expiry/revoke state', async () => {
  const db = await openDatabase();
  try {
    const f = dependencies(db);
    const issued = await f.store.issueSession(issueInput({ notAfter: NOW + 1000 }));
    assert.equal(issued.status, 'issued');
    const row = db.prepare('SELECT session_id FROM access_sessions WHERE token_digest = ?').get(createHash('sha256').update(issued.token).digest('hex'));

    f.setMembership({ status: 'inactive' });
    assert.equal(await f.store.resolveCurrentSession(issued.token, NOW + 1), null);
    assert.equal(db.prepare('SELECT revoked_at FROM access_sessions WHERE session_id = ?').get(row.session_id).revoked_at, NOW + 1);

    f.setMembership({ status: 'active', communityRevision: 'community-r1' });
    const again = await f.store.issueSession(issueInput());
    assert.equal(again.status, 'issued');
    f.setAuthorization({ status: 'denied' });
    assert.equal(await f.store.resolveCurrentSession(again.token, NOW + 2), null);
    assert.equal(await f.store.resolveCurrentSession(again.token, NOW + 3), null);

    f.setAuthorization({ status: 'allowed', principalId: 'principal:canonical-1', accessRevision: 'access-r1' });
    const expiring = await f.store.issueSession(issueInput({ notAfter: NOW + 1000 }));
    assert.equal(expiring.status, 'issued');
    assert.equal(await f.store.resolveCurrentSession(expiring.token, NOW + 1000), null);

    const explicitlyRevoked = await f.store.issueSession(issueInput());
    assert.equal(explicitlyRevoked.status, 'issued');
    const revokedCount = await f.newStore().revokePersonSessions('person:canonical-1', NOW + 4);
    assert.equal(revokedCount, 1);
    assert.equal(await f.store.resolveCurrentSession(explicitlyRevoked.token, NOW + 5), null);
  } finally { db.close(); }
});

test('D1 unknown writes and unavailable policy fail closed without returning a session token', async () => {
  const db = await openDatabase();
  try {
    const f = dependencies(db, { unknownWrites: true });
    await assert.rejects(f.store.createIfAbsent('b'.repeat(64), {
      callbackUri: 'https://mad.example/auth/steam/callback', expiresAt: NOW + 300_000,
    }), /outcome is not confirmed/);
    await assert.rejects(f.store.issueSession(issueInput()), /outcome is not confirmed/);
  } finally { db.close(); }

  const db2 = await openDatabase();
  try {
    const f = dependencies(db2);
    f.setAuthorization({ status: 'unknown' });
    assert.deepEqual(await f.store.issueSession(issueInput()), { status: 'unavailable' });
    assert.equal(db2.prepare('SELECT COUNT(*) AS count FROM access_sessions').get().count, 0);
  } finally { db2.close(); }
});
