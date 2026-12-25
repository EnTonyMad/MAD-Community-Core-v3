import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createUnifiedApplicationRouter } from '../apps/api/src/application-router.ts';
import { createD1SteamCommunityReaders, D1SteamRosterDirectory } from '../modules/community/src/persistence/d1-steam-readers.ts';
import { RosterReadApplication } from '../modules/community/src/roster-application.ts';
import { preflightTemporalRoster } from '../modules/community/src/roster-temporal-preflight.ts';

const now = Date.parse('2026-12-20T12:00:00Z');

function d1Adapter(db) {
  const statement = (sql, values = []) => ({
    bind: (...next) => statement(sql, next),
    async first() { return db.prepare(sql).get(...values) ?? null; },
    async all() { return { success: true, results: db.prepare(sql).all(...values) }; },
    async run() { const result = db.prepare(sql).run(...values); return { success: true, meta: { changes: Number(result.changes) } }; },
  });
  return { prepare: sql => statement(sql) };
}

function fixture({ key, membership = 'active', role = 'Member', steam = null, periods, source = 'present', suppression = 'clear', identity = 'confirmed' }) {
  const evidence = [];
  const ref = (name, claim) => {
    const value = `${key}-${name}`;
    evidence.push({ ref: value, claim, provenance: `synthetic:roster-${key}`, observedAt: '2026-12-20T10:00:00Z' });
    return value;
  };
  const personRef = `person:fixture-${key}`;
  return {
    personRef,
    identity: { status: identity, evidenceRef: ref('identity', 'identity') },
    currentRole: { value: role, evidenceRef: ref('role', 'role') },
    membershipStatus: { value: membership, evidenceRef: ref('membership-status', 'membership-status') },
    periods: periods.map((period, index) => ({
      periodRef: `${key}-period-${index + 1}`,
      start: { ...period.start, evidenceRef: ref(`start-${index + 1}`, 'membership-start') },
      end: { ...period.end, evidenceRef: ref(`end-${index + 1}`, period.end.kind === 'open' ? 'membership-status' : 'membership-end') },
    })),
    steamLinks: steam ? [{ subjectToken: steam, status: 'confirmed', evidenceRef: ref('steam', 'steam-link') }] : [],
    source: { state: source, evidenceRef: ref('source', 'source-state') },
    suppression: { state: suppression, evidenceRef: ref('suppression', 'suppression') },
    evidence,
  };
}

test('offline synthetic roster rehearsal writes only classified current rows and reads them via existing D1 roster API', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mad-roster-rehearsal-'));
  const sqlite = new DatabaseSync(join(dir, 'synthetic.sqlite'));
  try {
    for (const name of ['0005_community_identity_reads.sql', '0011_community_nickname_periods.sql']) {
      sqlite.exec(await readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8'));
    }

    const people = [
      fixture({ key: 'active-steam', role: 'Member', steam: 'synthetic:steam-active', periods: [{ start: { kind: 'known', value: '2025-01-01', precision: 'day' }, end: { kind: 'open' } }] }),
      fixture({ key: 'active-no-steam', role: 'Warden', periods: [{ start: { kind: 'known', value: '2025-02-01', precision: 'day' }, end: { kind: 'open' } }] }),
      fixture({ key: 'former', membership: 'former', periods: [{ start: { kind: 'known', value: '2022-01-01', precision: 'day' }, end: { kind: 'known', value: '2023-01-01', precision: 'day' } }] }),
      fixture({ key: 'rejoin', membership: 'active', periods: [
        { start: { kind: 'known', value: '2022-01-01', precision: 'day' }, end: { kind: 'known', value: '2022-12-01', precision: 'day' } },
        { start: { kind: 'known', value: '2024-01-01', precision: 'day' }, end: { kind: 'open' } },
      ] }),
      fixture({ key: 'deleted', source: 'deleted', suppression: 'confirmed', periods: [{ start: { kind: 'known', value: '2021-01-01', precision: 'day' }, end: { kind: 'known', value: '2021-12-01', precision: 'day' } }] }),
      fixture({ key: 'held', identity: 'conflicted', periods: [{ start: { kind: 'known', value: '2025-01-01', precision: 'day' }, end: { kind: 'open' } }] }),
      fixture({ key: 'present-suppressed', suppression: 'confirmed', periods: [{ start: { kind: 'known', value: '2025-01-01', precision: 'day' }, end: { kind: 'open' } }] }),
      fixture({ key: 'suppression-unknown', source: 'deleted', suppression: 'unknown', periods: [{ start: { kind: 'known', value: '2020-01-01', precision: 'day' }, end: { kind: 'known', value: '2020-12-01', precision: 'day' } }] }),
    ];
    const preflight = preflightTemporalRoster(people);
    const decisions = new Map(preflight.rows.map(row => [row.personRef, row]));
    assert.deepEqual(preflight.writes, []);
    assert.deepEqual([...decisions.values()].filter(row => row.decision === 'classified-no-write').map(row => row.personRef).sort(), [
      'person:fixture-active-no-steam', 'person:fixture-active-steam', 'person:fixture-former', 'person:fixture-rejoin',
    ]);

    // Test-only bounded rehearsal: map only already classified rows to the current canonical projection.
    // No production writer is imported or modified. Membership periods are deliberately not persisted.
    function writeCurrentProjection(person) {
      if (decisions.get(person.personRef)?.decision !== 'classified-no-write') return 0;
      let changes = Number(sqlite.prepare(`INSERT INTO community_roster_members (
        person_ref, revision, identity_status, membership_status, role_status, role_value
      ) VALUES (?, ?, 'confirmed', ?, 'confirmed', ?) ON CONFLICT(person_ref) DO NOTHING`).run(
        person.personRef, `synthetic-revision-${person.personRef}`, person.membershipStatus.value, person.currentRole.value,
      ).changes);
      for (const [index, link] of person.steamLinks.entries()) {
        if (link.status !== 'confirmed') continue;
        changes += Number(sqlite.prepare(`INSERT INTO community_external_account_links (
          account_link_id, provider, subject, person_ref, status, evidence_ref, confirmed_by
        ) VALUES (?, 'steam', ?, ?, 'confirmed', ?, 'synthetic-authority') ON CONFLICT(account_link_id) DO NOTHING`).run(
          `synthetic-link-${person.personRef}-${index}`, link.subjectToken, person.personRef, link.evidenceRef,
        ).changes);
      }
      return changes;
    }
    const firstWriteChanges = people.reduce((sum, person) => sum + writeCurrentProjection(person), 0);
    const replayChanges = people.reduce((sum, person) => sum + writeCurrentProjection(person), 0);
    assert.equal(firstWriteChanges, 5, 'four canonical roster rows plus the one separate synthetic Steam link are inserted');
    assert.equal(replayChanges, 0, 'repeat rehearsal creates no duplicate roster or account-link rows');
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM community_roster_members').get().count, 4);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM community_external_account_links').get().count, 1);
    for (const heldKey of ['deleted', 'held', 'present-suppressed', 'suppression-unknown']) {
      const personRef = `person:fixture-${heldKey}`;
      assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM community_roster_members WHERE person_ref = ?').get(personRef).count, 0);
    }

    const d1 = d1Adapter(sqlite);
    const profileRefs = new Map();
    const personRefs = new Map();
    const directory = new D1SteamRosterDirectory(d1, {
      async profileReferenceFor(personRef) {
        let value = personRefs.get(personRef);
        if (!value) { value = `opaque-profile-${personRefs.size + 1}`; personRefs.set(personRef, value); profileRefs.set(value, personRef); }
        return value;
      },
      async resolveProfileReference(value) { return profileRefs.get(value) ?? null; },
    }, () => now);
    const access = {
      async authorizeRoster() { return { allowed: true, accessRevision: 'synthetic-access-r1', fields: ['memberProfile', 'currentMadNickname', 'organizationRole'] }; },
      async authorizeProfile() { return { allowed: false, accessRevision: 'synthetic-access-r1' }; },
    };
    const reads = new RosterReadApplication(access, directory, { async profile() { return { status: 'not-found' }; } });
    const api = createUnifiedApplicationRouter({ roster: {
      application: reads,
      async resolvePrincipal(request) {
        return request.headers.get('cookie') === 'synthetic_session=accepted'
          ? { principalId: 'person:fixture-active-steam', sessionId: 'synthetic-session' }
          : null;
      },
    } });
    const request = () => api.fetch(new Request('https://local.test/api/roster', { headers: { cookie: 'synthetic_session=accepted' } }));
    const firstRead = await request();
    const replayRead = await request();
    assert.equal(firstRead.status, 200);
    const body = await firstRead.json();
    const replayBody = await replayRead.json();
    assert.deepEqual(body.items, replayBody.items, 'API roster projection is stable after replay');
    assert.equal(body.items.length, 3, 'the API lists active confirmed members and omits former');
    assert.ok(body.items.some(item => item.role === 'Member'));
    assert.ok(body.items.some(item => item.role === 'Warden' && item.nickname === null), 'no-Steam active entry is still represented without inventing a nickname');
    assert.doesNotMatch(JSON.stringify(body), /person:fixture|synthetic:steam-active|synthetic-authority/);

    const memberships = createD1SteamCommunityReaders(d1).memberships;
    assert.deepEqual(await memberships.currentMembership('person:fixture-former'), { status: 'inactive' }, 'former remains a distinct current-membership result');
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name='community_membership_periods'").get().count, 0);
    const periodPrototype = await readFile(new URL('./fixtures/roster-membership-periods.prototype.sql', import.meta.url), 'utf8');
    assert.match(periodPrototype, /CREATE TABLE proposed_membership_periods/);
    assert.match(periodPrototype, /start_state/);
    assert.match(periodPrototype, /end_state/);
    assert.match(periodPrototype, /start_evidence_ref/);
    assert.match(periodPrototype, /end_evidence_ref/);
  } finally {
    sqlite.close();
    await rm(dir, { recursive: true, force: true });
  }
});
