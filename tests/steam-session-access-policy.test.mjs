import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFile } from 'node:fs/promises';
import { createD1SteamCommunityReaders } from '../modules/community/src/persistence/d1-steam-readers.ts';
import { D1SteamIdentityStore } from '../apps/api/src/identity/steam-openid-d1-store.ts';
import {
  ApprovedSteamSessionAuthorization,
  createD1SteamAccessBinding,
  MAD_ACCESS_POLICY_REVISION,
  SteamInternalMatchReadAccess,
} from '../apps/api/src/identity/steam-session-access-policy.ts';

const NOW = Date.parse('2026-12-15T19:42:00.000Z');
const SUBJECT = '76561198000000000';
const PERSON = 'person:policy-fixture-01';

function d1Adapter(db) {
  return {
    async batch(statements) { return Promise.all(statements.map(statement => statement.run())); },
    prepare(query) {
      let values = [];
      const statement = {
        bind(...next) { values = next; return statement; },
        async first() { return db.prepare(query).get(...values) ?? null; },
        async all() { return { success: true, results: db.prepare(query).all(...values) }; },
        async run() {
          const result = db.prepare(query).run(...values);
          return { success: true, meta: { changes: Number(result.changes) } };
        },
      };
      return statement;
    },
  };
}

async function databaseWithMember(role = 'Member', revision = 'community-policy-r1') {
  const db = new DatabaseSync(':memory:');
  db.exec(await readFile(new URL('../migrations/0004_identity_sessions.sql', import.meta.url), 'utf8'));
  db.exec(await readFile(new URL('../migrations/0005_community_identity_reads.sql', import.meta.url), 'utf8'));
  db.prepare(`INSERT INTO community_external_account_links (
    account_link_id, provider, subject, person_ref, status, evidence_ref, confirmed_by, valid_from, valid_until
  ) VALUES (?, 'steam', ?, ?, 'confirmed', ?, ?, ?, NULL)`).run(
    'link:policy-fixture-01', SUBJECT, PERSON, 'evidence:policy-fixture-01',
    'person:synthetic-confirmer-01', '2026-12-01T00:00:00.000Z',
  );
  db.prepare(`INSERT INTO community_roster_members (
    person_ref, revision, identity_status, membership_status, role_status, role_value
  ) VALUES (?, ?, 'confirmed', 'active', 'confirmed', ?)`).run(PERSON, revision, role);
  return db;
}

function storeFor(db, { now = NOW } = {}) {
  const database = d1Adapter(db);
  const community = createD1SteamCommunityReaders(database);
  const authorization = new ApprovedSteamSessionAuthorization();
  return {
    community,
    authorization,
    sessions: new D1SteamIdentityStore({ db: database, ...community, authorization, now: () => now }),
    matchAccess(nowValue = now) { return new SteamInternalMatchReadAccess(this.sessions, () => nowValue); },
  };
}

async function issue(sessions, community, expectedCommunityRevision = 'community-policy-r1') {
  const link = await community.accountLinks.resolveConfirmed({ provider: 'steam', subject: SUBJECT, at: NOW });
  assert.equal(link.status, 'confirmed');
  return sessions.issueSession({
    personRef: PERSON,
    provider: 'steam',
    subject: SUBJECT,
    authenticationMethod: 'steam-openid-2.0',
    identityRevision: link.identityRevision,
    expectedCommunityRevision,
    notAfter: NOW + 60_000,
  });
}

test('approved member session policy grants current internal match reads and binds policy, identity, and roster revisions', async () => {
  const db = await databaseWithMember();
  try {
    const f = storeFor(db);
    assert.equal(MAD_ACCESS_POLICY_REVISION, 'mad-access-policy-1.0');
    const issued = await issue(f.sessions, f.community);
    assert.equal(issued.status, 'issued');
    const principal = await f.sessions.resolveCurrentSession(issued.token, NOW + 1);
    assert.ok(principal);
    const context = { principalId: principal.principalId, sessionId: principal.sessionId };
    const access = f.matchAccess(NOW + 1);
    const list = await access.authorizeList(context);
    assert.equal(list.allowed, true);
    assert.equal(list.accessRevision, principal.accessRevision);
    assert.ok(list.fields.includes('result'));
    assert.ok(list.fields.includes('playerStatistics'));
    assert.deepEqual(await access.authorizeCard(context, 'match-canonical-01'), list);
    assert.deepEqual(await access.authorizeCard(context, ''), { allowed: false, accessRevision: 'access-denied' });

    // A change to the canonical membership revision makes the session's access revision stale.
    db.prepare('UPDATE community_roster_members SET revision = ? WHERE person_ref = ?')
      .run('community-policy-r2', PERSON);
    assert.deepEqual(await access.authorizeList(context), { allowed: false, accessRevision: 'access-denied' });
    const persisted = db.prepare('SELECT revoked_at FROM access_sessions WHERE session_id = ?').get(principal.sessionId);
    assert.equal(persisted.revoked_at, NOW + 1);
  } finally { db.close(); }
});

test('candidate access and technical permission do not become match access; policy-managed roles fail closed', async () => {
  const candidateDb = await databaseWithMember('Candidate');
  try {
    const f = storeFor(candidateDb);
    const issued = await issue(f.sessions, f.community);
    assert.equal(issued.status, 'issued');
    const principal = await f.sessions.resolveCurrentSession(issued.token, NOW + 1);
    assert.ok(principal);
    assert.equal(principal.accessScope.system, 'public-card');
    assert.deepEqual(await f.matchAccess(NOW + 1).authorizeList({ principalId: principal.principalId, sessionId: principal.sessionId }), {
      allowed: false,
      accessRevision: principal.accessRevision,
    });
  } finally { candidateDb.close(); }

  const leadershipDb = await databaseWithMember('Vice-President');
  try {
    const f = storeFor(leadershipDb);
    const issued = await issue(f.sessions, f.community);
    assert.equal(issued.status, 'issued');
    const principal = await f.sessions.resolveCurrentSession(issued.token, NOW + 1);
    assert.ok(principal);
    assert.equal(principal.accessScope.system, 'policy-managed');
    assert.deepEqual(await f.matchAccess(NOW + 1).authorizeList({ principalId: principal.principalId, sessionId: principal.sessionId }), {
      allowed: false,
      accessRevision: principal.accessRevision,
    });
  } finally { leadershipDb.close(); }

  const technicalOnly = new SteamInternalMatchReadAccess({
    async resolveCurrentSessionForTrustedContext(context) {
      return {
        principalId: context.principalId,
        sessionId: context.sessionId,
        accessRevision: 'access-technical-only',
        accessScope: { system: 'policy-managed', technical: 'full', organizationalProcedures: 'separate', privateTelegram: 'policy-managed' },
      };
    },
  });
  assert.deepEqual(await technicalOnly.authorizeList({ principalId: 'person:x', sessionId: 'session:x' }), {
    allowed: false,
    accessRevision: 'access-technical-only',
  });
});

test('stale policy revision is revoked and an altered client identity cannot resolve a server session', async () => {
  const db = await databaseWithMember();
  try {
    const f = storeFor(db);
    const issued = await issue(f.sessions, f.community);
    assert.equal(issued.status, 'issued');
    const principal = await f.sessions.resolveCurrentSession(issued.token, NOW + 1);
    assert.ok(principal);
    db.prepare('UPDATE access_sessions SET access_revision = ? WHERE session_id = ?')
      .run('access-from-obsolete-policy', principal.sessionId);
    assert.deepEqual(await f.matchAccess(NOW + 2).authorizeList({ principalId: PERSON, sessionId: principal.sessionId }), {
      allowed: false,
      accessRevision: 'access-denied',
    });
    assert.equal(db.prepare('SELECT revoked_at FROM access_sessions WHERE session_id = ?').get(principal.sessionId).revoked_at, NOW + 2);

    assert.equal(await f.sessions.resolveCurrentSessionForTrustedContext({ principalId: 'person:attacker', sessionId: principal.sessionId }, NOW + 3), null);
  } finally { db.close(); }
});

test('C production binding exposes only existing Steam routes and shares its durable store with match Access', async () => {
  const db = await databaseWithMember();
  try {
    const binding = createD1SteamAccessBinding({
      db: d1Adapter(db),
      publicOrigin: 'https://mad.example',
      startPath: '/auth/steam',
      callbackPath: '/auth/steam/callback',
      successPath: '/matches',
      sessionCookieName: '__Host-mad_session',
      now: () => NOW,
    });
    assert.deepEqual(binding.binding.privateRoutes.paths, ['/auth/steam', '/auth/steam/callback']);
    const issued = await issue(binding.binding.sessions, createD1SteamCommunityReaders(d1Adapter(db)));
    assert.equal(issued.status, 'issued');
    const principal = await binding.binding.sessions.resolveCurrentSession(issued.token, NOW + 1);
    assert.ok(principal);
    assert.equal((await binding.matchAccess.authorizeList({
      principalId: principal.principalId, sessionId: principal.sessionId,
    })).allowed, true);
  } finally { db.close(); }
});
