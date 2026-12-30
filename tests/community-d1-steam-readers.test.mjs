import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFile } from 'node:fs/promises';
import { createD1SteamCommunityReaders, D1SteamRosterDirectory } from '../modules/community/src/persistence/d1-steam-readers.ts';
import { D1SteamIdentityStore } from '../apps/api/src/identity/steam-openid-d1-store.ts';
import { RosterReadApplication } from '../modules/community/src/roster-application.ts';
import { createRosterReadHttpAdapter } from '../apps/api/src/roster-read-adapter.ts';

const NOW = Date.parse('2026-12-15T19:42:00.000Z');
const SUBJECT = '76561198000000000';
const PERSON = 'person:controlled-fixture-01';

function d1Adapter(db) {
  return {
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

async function openDatabase() {
  const db = new DatabaseSync(':memory:');
  db.exec(await readFile(new URL('../migrations/0004_identity_sessions.sql', import.meta.url), 'utf8'));
  db.exec(await readFile(new URL('../migrations/0005_community_identity_reads.sql', import.meta.url), 'utf8'));
  db.exec(await readFile(new URL('../migrations/0011_community_nickname_periods.sql', import.meta.url), 'utf8'));
  return db;
}

function insertAccount(db, overrides = {}) {
  const row = {
    id: 'link:synthetic-01', provider: 'steam', subject: SUBJECT, person: PERSON,
    status: 'confirmed', evidence: 'evidence:controlled-fixture-01', confirmedBy: 'person:synthetic-confirming-admin',
    validFrom: '2026-12-01T00:00:00.000Z', validUntil: null,
    ...overrides,
  };
  db.prepare(`INSERT INTO community_external_account_links (
    account_link_id, provider, subject, person_ref, status, evidence_ref, confirmed_by, valid_from, valid_until
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    row.id, row.provider, row.subject, row.person, row.status, row.evidence, row.confirmedBy, row.validFrom, row.validUntil,
  );
}

function insertRoster(db, overrides = {}) {
  const row = {
    person: PERSON, revision: 'community-r1', identityStatus: 'confirmed', membershipStatus: 'active',
    roleStatus: 'confirmed', role: 'Member', ...overrides,
  };
  db.prepare(`INSERT INTO community_roster_members (
    person_ref, revision, identity_status, membership_status, role_status, role_value
  ) VALUES (?, ?, ?, ?, ?, ?)`).run(
    row.person, row.revision, row.identityStatus, row.membershipStatus, row.roleStatus, row.roleStatus === 'confirmed' ? row.role : null,
  );
}

test('D1 Steam identity reader uses only confirmed in-period links and signals conflicting assignments', async () => {
  const db = await openDatabase();
  try {
    const { accountLinks } = createD1SteamCommunityReaders(d1Adapter(db));
    assert.deepEqual(await accountLinks.resolveConfirmed({ provider: 'steam', subject: SUBJECT, at: NOW }), { status: 'unknown' });

    insertAccount(db);
    const confirmed = await accountLinks.resolveConfirmed({ provider: 'steam', subject: SUBJECT, at: NOW });
    assert.equal(confirmed.status, 'confirmed');
    assert.equal(confirmed.personRef, PERSON);
    assert.equal(confirmed.evidenceRef, 'evidence:controlled-fixture-01');
    assert.match(confirmed.identityRevision, /^identity-[0-9a-f]{64}$/);
    assert.deepEqual(await accountLinks.resolveConfirmed({ provider: 'steam', subject: SUBJECT, at: NOW }), confirmed);

    db.prepare('UPDATE community_external_account_links SET valid_from = ? WHERE account_link_id = ?')
      .run(new Date(NOW).toISOString(), 'link:synthetic-01');
    assert.equal((await accountLinks.resolveConfirmed({ provider: 'steam', subject: SUBJECT, at: NOW })).status, 'confirmed');
    db.prepare('UPDATE community_external_account_links SET valid_from = ? WHERE account_link_id = ?')
      .run('2026-12-16T00:00:00.000Z', 'link:synthetic-01');
    assert.deepEqual(await accountLinks.resolveConfirmed({ provider: 'steam', subject: SUBJECT, at: NOW }), { status: 'unknown' });
    db.prepare('UPDATE community_external_account_links SET valid_from = ?, valid_until = ? WHERE account_link_id = ?')
      .run('2026-12-01T00:00:00.000Z', new Date(NOW).toISOString(), 'link:synthetic-01');
    assert.deepEqual(await accountLinks.resolveConfirmed({ provider: 'steam', subject: SUBJECT, at: NOW }), { status: 'unknown' });

    db.prepare('UPDATE community_external_account_links SET valid_until = NULL WHERE account_link_id = ?').run('link:synthetic-01');
    insertAccount(db, { id: 'link:synthetic-02', person: 'person:controlled-fixture-02', evidence: 'evidence:controlled-fixture-02' });
    assert.deepEqual(await accountLinks.resolveConfirmed({ provider: 'steam', subject: SUBJECT, at: NOW }), { status: 'conflicted' });

    db.prepare('DELETE FROM community_external_account_links WHERE account_link_id = ?').run('link:synthetic-02');
    db.prepare('UPDATE community_external_account_links SET status = ?, evidence_ref = NULL, confirmed_by = NULL WHERE account_link_id = ?')
      .run('disputed', 'link:synthetic-01');
    assert.deepEqual(await accountLinks.resolveConfirmed({ provider: 'steam', subject: SUBJECT, at: NOW }), { status: 'unknown' });
  } finally { db.close(); }
});

test('D1 membership reader preserves current role/revision and keeps former, unknown, and conflicted states distinct', async () => {
  const db = await openDatabase();
  try {
    const { memberships } = createD1SteamCommunityReaders(d1Adapter(db));
    assert.deepEqual(await memberships.currentMembership(PERSON), { status: 'unknown' });

    insertRoster(db, { revision: 'community-r7', role: 'President' });
    assert.deepEqual(await memberships.currentMembership(PERSON), {
      status: 'active', communityRevision: 'community-r7', organizationalRole: { status: 'confirmed', value: 'President' },
    });
    db.prepare('UPDATE community_roster_members SET role_status = ?, role_value = NULL WHERE person_ref = ?').run('unknown', PERSON);
    assert.deepEqual(await memberships.currentMembership(PERSON), {
      status: 'active', communityRevision: 'community-r7', organizationalRole: { status: 'unknown' },
    });
    db.prepare('UPDATE community_roster_members SET membership_status = ? WHERE person_ref = ?').run('former', PERSON);
    assert.deepEqual(await memberships.currentMembership(PERSON), { status: 'inactive' });
    db.prepare('UPDATE community_roster_members SET membership_status = ?, identity_status = ? WHERE person_ref = ?')
      .run('unknown', 'unknown', PERSON);
    assert.deepEqual(await memberships.currentMembership(PERSON), { status: 'unknown' });
    db.prepare('UPDATE community_roster_members SET identity_status = ? WHERE person_ref = ?').run('conflicted', PERSON);
    assert.deepEqual(await memberships.currentMembership(PERSON), { status: 'conflicted' });
  } finally { db.close(); }
});

test('D1 roster directory returns confirmed active membership and role while keeping missing nickname unknown', async () => {
  const db = await openDatabase();
  try {
    insertRoster(db, { role: 'President' });
    const referenceCalls = [];
    const references = {
      async profileReferenceFor(personId) { referenceCalls.push(personId); return 'opaque-profile-ref'; },
      async resolveProfileReference(reference) { return reference === 'opaque-profile-ref' ? PERSON : null; },
    };
    const directory = new D1SteamRosterDirectory(d1Adapter(db), references);
    const snapshot = await directory.listMembers();
    assert.match(snapshot.revision, /^community-roster-[0-9a-f]{64}$/);
    assert.match(snapshot.items[0].revision, /^community-r1:nickname-[0-9a-f]{64}$/);
    assert.deepEqual(snapshot.items, [{
      personId: PERSON,
      revision: snapshot.items[0].revision,
      identityStatus: 'confirmed',
      membershipStatus: 'active',
      nickname: { status: 'unknown' },
      role: { status: 'confirmed', value: 'President' },
    }]);
    assert.equal((await directory.getMember(PERSON)).nickname.status, 'unknown');
    assert.equal(await directory.getMember('missing-person'), null);
    assert.equal(await directory.profileReferenceFor(PERSON), 'opaque-profile-ref');
    assert.equal(await directory.resolveProfileReference('opaque-profile-ref'), PERSON);
    assert.deepEqual(referenceCalls, [PERSON]);
    db.prepare('UPDATE community_roster_members SET role_status = ?, role_value = NULL, revision = ? WHERE person_ref = ?')
      .run('unknown', 'community-r2', PERSON);
    const changed = await directory.listMembers();
    assert.notEqual(changed.revision, snapshot.revision, 'the read revision changes when canonical membership projection changes');
    assert.deepEqual(changed.items[0].role, { status: 'unknown' });
  } finally { db.close(); }
});

test('D1 roster snapshots bulk-read only their nickname histories, preserve projection and reject stale or revoked reads', async () => {
  const db = await openDatabase();
  try {
    const persons = Array.from({ length: 29 }, (_, i) => `person:bulk-fixture-${String(i).padStart(2, '0')}`);
    const insertNick = db.prepare(`INSERT INTO community_nickname_periods (
      nickname_period_id, person_ref, nickname, status, source_kind, start_status, effective_from,
      effective_from_evidence_ref, end_status, effective_until, end_evidence_ref, evidence_ref,
      identity_link_evidence_ref, confirmed_by, confirmed_at
    ) VALUES (?, ?, ?, 'confirmed', 'roster-entry', 'confirmed', ?, 'proof:start', ?, ?, 'proof:end',
      'proof:name', 'proof:identity', 'actor:fixture', '2026-12-01T00:00:00.000Z')`);
    for (let i = 0; i < persons.length; i++) {
      insertRoster(db, { person: persons[i], revision: `community-r${i + 1}` });
      if (i !== 28) insertNick.run(`period:current-${i}`, persons[i], `Fixture ${i}`, '2026-12-01T00:00:00.000Z', 'open', null);
    }
    insertNick.run('period:older', persons[0], 'Former fixture name', '2026-11-01T00:00:00.000Z', 'closed', '2026-12-01T00:00:00.000Z');
    const reads = { roster: 0, histories: 0 };
    const base = d1Adapter(db);
    const counted = {
      prepare(query) {
        const statement = base.prepare(query);
        let values = [];
        const wrapper = {
          bind(...next) { values = next; statement.bind(...next); return wrapper; },
          async all() {
            if (query.includes('FROM community_roster_members')) reads.roster++;
            if (query.includes('FROM community_nickname_periods')) {
              reads.histories++;
              assert.deepEqual(new Set(values), new Set(persons));
            }
            return statement.all();
          },
        };
        return wrapper;
      },
    };
    const directory = new D1SteamRosterDirectory(counted, {
      async profileReferenceFor(personId) { return `opaque-${personId}`; },
      async resolveProfileReference() { return null; },
    }, () => NOW);
    let authCalls = 0;
    let mode = 'stable';
    const app = new RosterReadApplication({
      async authorizeRoster() {
        authCalls++;
        if (mode === 'changed' && authCalls === 2) {
          db.prepare('UPDATE community_nickname_periods SET nickname = ? WHERE nickname_period_id = ?')
            .run('Renamed fixture', 'period:current-0');
        }
        if (mode === 'revoked' && authCalls === 3) return { allowed: false, accessRevision: 'revoked' };
        return { allowed: true, accessRevision: 'access-r1', fields: ['memberProfile', 'currentMadNickname', 'organizationRole'] };
      },
      async authorizeProfile() { return { allowed: false, accessRevision: 'unused' }; },
    }, directory, { async profile() { return { status: 'not-found' }; } });
    const context = { principalId: 'synthetic', sessionId: 'synthetic' };
    const stable = await app.list(context);
    assert.equal(stable.status, 'ok');
    assert.equal(authCalls, 3);
    assert.deepEqual(stable.value.items, persons.map((person, i) => ({
      profileRef: `opaque-${person}`, nickname: i === 28 ? null : `Fixture ${i}`, role: 'Member',
    })));
    assert.deepEqual(reads, { roster: 2, histories: 2 });
    mode = 'changed'; authCalls = 0; reads.roster = 0; reads.histories = 0;
    assert.deepEqual(await app.list(context), { status: 'restricted' });
    assert.equal(authCalls, 3);
    assert.deepEqual(reads, { roster: 2, histories: 2 });
    mode = 'revoked'; authCalls = 0; reads.roster = 0; reads.histories = 0;
    assert.deepEqual(await app.list(context), { status: 'restricted' });
    assert.equal(authCalls, 3);
    assert.deepEqual(reads, { roster: 2, histories: 2 });
  } finally { db.close(); }
});

test('D1 session store revalidates through the same Community readers and durably revokes after unknown or former membership', async () => {
  const db = await openDatabase();
  try {
    insertAccount(db);
    insertRoster(db, { revision: 'community-r1', role: 'MAD DAD' });
    const d1 = d1Adapter(db);
    const ports = createD1SteamCommunityReaders(d1);
    const authorizationCalls = [];
    const authorization = {
      async authorizeNewSession(input) {
        authorizationCalls.push(input);
        return { status: 'allowed', principalId: PERSON, accessRevision: 'access-r1' };
      },
      async authorizeCurrentSession(input) {
        authorizationCalls.push(input);
        return { status: 'allowed', principalId: PERSON, accessRevision: 'access-r1' };
      },
    };
    const store = new D1SteamIdentityStore({ db: d1, ...ports, authorization, now: () => NOW });
    const issued = await store.issueSession({
      personRef: PERSON, provider: 'steam', subject: SUBJECT, authenticationMethod: 'steam-openid-2.0',
      identityRevision: (await ports.accountLinks.resolveConfirmed({ provider: 'steam', subject: SUBJECT, at: NOW })).identityRevision,
      expectedCommunityRevision: 'community-r1', notAfter: NOW + 60_000,
    });
    assert.equal(issued.status, 'issued');
    assert.deepEqual(await store.resolveCurrentSession(issued.token, NOW + 1), {
      principalId: PERSON,
      sessionId: db.prepare('SELECT session_id FROM access_sessions').get().session_id,
      accessRevision: 'access-r1',
      accessScope: { system: 'full', technical: 'full', organizationalProcedures: 'separate', privateTelegram: 'policy-managed' },
    });
    assert.equal(authorizationCalls.at(-1).organizationalRole.value, 'MAD DAD');

    const sessionId = db.prepare('SELECT session_id FROM access_sessions').get().session_id;
    db.prepare('UPDATE community_roster_members SET membership_status = ?, revision = ? WHERE person_ref = ?')
      .run('unknown', 'community-r2', PERSON);
    assert.equal(await store.resolveCurrentSession(issued.token, NOW + 2), null);
    assert.equal(db.prepare('SELECT revoked_at FROM access_sessions WHERE session_id = ?').get(sessionId).revoked_at, NOW + 2);
    assert.equal(await store.resolveCurrentSession(issued.token, NOW + 3), null);

    db.prepare('UPDATE community_roster_members SET membership_status = ?, revision = ?, role_status = ?, role_value = ? WHERE person_ref = ?')
      .run('active', 'community-r3', 'confirmed', 'President', PERSON);
    const reissued = await store.issueSession({
      personRef: PERSON, provider: 'steam', subject: SUBJECT, authenticationMethod: 'steam-openid-2.0',
      identityRevision: (await ports.accountLinks.resolveConfirmed({ provider: 'steam', subject: SUBJECT, at: NOW })).identityRevision,
      expectedCommunityRevision: 'community-r3', notAfter: NOW + 60_000,
    });
    assert.equal(reissued.status, 'issued');
    const secondSessionId = db.prepare('SELECT session_id FROM access_sessions WHERE revoked_at IS NULL').get().session_id;
    db.prepare('UPDATE community_roster_members SET role_status = ?, role_value = NULL, revision = ? WHERE person_ref = ?')
      .run('unknown', 'community-r4', PERSON);
    assert.equal(await store.resolveCurrentSession(reissued.token, NOW + 4), null);
    assert.equal(db.prepare('SELECT revoked_at FROM access_sessions WHERE session_id = ?').get(secondSessionId).revoked_at, NOW + 4);
  } finally { db.close(); }
});


test('protected roster profile reads canonical Community membership dates even without match records', async () => {
  const db = await openDatabase();
  try {
    db.exec(await readFile(new URL('../migrations/0022_community_membership_periods_and_roster_import.sql', import.meta.url), 'utf8'));
    const other = 'person:sample-unknown';
    insertRoster(db);
    insertRoster(db, { person: other });
    const insert = db.prepare(`INSERT INTO community_membership_periods (
      membership_period_id, person_ref, start_status, starts_at, start_precision, start_evidence_ref,
      end_status, ends_at, end_precision, end_evidence_ref, source_ref, evidence_ref, confirmed_by, confirmed_at, payload_digest
    ) VALUES (?, ?, ?, ?, ?, 'ev:start', 'open', NULL, NULL, 'ev:end', 'source:fixture', 'ev:period', 'actor:fixture', '2026-12-01T00:00:00.000Z', ?)`);
    insert.run('period:known', PERSON, 'confirmed', '2018-06-17', 'day', 'a'.repeat(64));
    insert.run('period:unknown', other, 'unknown', null, null, 'b'.repeat(64));
    const directory = new D1SteamRosterDirectory(d1Adapter(db), {
      async profileReferenceFor(personId) { return personId === PERSON ? 'known-opaque' : 'unknown-opaque'; },
      async resolveProfileReference(ref) { return ref === 'known-opaque' ? PERSON : ref === 'unknown-opaque' ? other : null; },
    });
    let fields = ['memberProfile', 'profileNickname', 'membershipHistory'];
    let revoked = false;
    const decision = () => revoked ? { allowed: false, accessRevision: 'revoked' } : { allowed: true, fields, accessRevision: 'current' };
    const reads = new RosterReadApplication({ async authorizeRoster() { return decision(); }, async authorizeProfile() { return decision(); } },
      directory, { async profile() { return { status: 'not-found' }; } });
    const app = createRosterReadHttpAdapter(reads, async request => request.headers.get('cookie') === 'session=fixture'
      ? { principalId: PERSON, sessionId: 'fixture' } : null);
    const profile = ref => app.request('/roster/profiles/' + ref, { headers: { cookie: 'session=fixture' } });
    const known = await profile('known-opaque');
    assert.equal(known.status, 200);
    assert.deepEqual((await known.json()).membershipHistory, [{ from: { status: 'confirmed', precision: 'day', day: '2018-06-17' }, to: null }]);
    const unknown = await profile('unknown-opaque');
    assert.equal(unknown.status, 200);
    assert.equal((await unknown.json()).membershipHistory, 'unknown');
    fields = ['memberProfile', 'profileNickname'];
    const withheld = await profile('known-opaque');
    assert.equal(withheld.status, 200);
    assert.equal('membershipHistory' in await withheld.json(), false);
    assert.equal((await app.request('/roster/profiles/known-opaque')).status, 404);
    revoked = true;
    assert.equal((await profile('known-opaque')).status, 404);
  } finally { db.close(); }
});
