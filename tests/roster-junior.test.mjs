import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createCloudflareApiWorker, createD1SteamAccessComposition } from '../apps/api/src/index.ts';
import { accessScopeForConfirmedRole } from '../apps/api/src/identity/steam-openid-d1-store.ts';
import { createD1SteamCommunityReaders } from '../modules/community/src/persistence/d1-steam-readers.ts';
import { isMadJuniorMember, isRosterList, isRosterProfile, MAD_JUNIOR_ROLE, selectRosterMembersForView } from '../apps/web/src/roster-projection.ts';

function sqliteD1(db) {
  const bind = (sql, values = []) => ({
    bind: (...next) => bind(sql, next),
    async first() { return db.prepare(sql).get(...values) ?? null; },
    async all() { return { success: true, results: db.prepare(sql).all(...values) }; },
    async run() {
      const result = db.prepare(sql).run(...values);
      return { success: true, meta: { changes: Number(result.changes) } };
    },
  });
  return {
    prepare: sql => bind(sql),
    async batch(statements) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const results = [];
        for (const statement of statements) results.push(await statement.all());
        db.exec('COMMIT');
        return results;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

test('F17 MAD Junior selector filters strictly by canonical confirmed role without inferring from nickname', () => {
  const members = [
    { profileRef: 'ref-a', nickname: 'MAD Junior Lookalike', role: 'Member' },
    { profileRef: 'ref-b', nickname: 'RookieOne', role: MAD_JUNIOR_ROLE },
    { profileRef: 'ref-c', nickname: null, role: MAD_JUNIOR_ROLE },
    { profileRef: 'ref-d', nickname: 'UnknownRole', role: null },
    { profileRef: 'ref-e', nickname: 'Captain', role: 'President' },
  ];
  assert.equal(isMadJuniorMember(members[0]), false);
  assert.equal(isMadJuniorMember(members[1]), true);
  assert.equal(isMadJuniorMember(members[2]), true);
  assert.equal(isMadJuniorMember(members[3]), false);
  assert.deepEqual(selectRosterMembersForView(members, 'all'), members);
  assert.deepEqual(selectRosterMembersForView(members, 'junior'), [members[1], members[2]]);
});

test('F17 MAD Junior runs on the shared MAD Core roster and session policy with DP-08 preserved', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    for (const file of [
      '0001_foundation_event_receipts.sql',
      '0002_matches_d1_core.sql',
      '0003_matches_read_view_revision.sql',
      '0004_identity_sessions.sql',
      '0005_community_identity_reads.sql',
      '0010_community_lobby_play_intents.sql',
      '0011_community_nickname_periods.sql',
      '0017_community_lobby_invitations.sql',
      '0019_community_remediation_guards.sql',
    ]) {
      db.exec(await readFile(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
    }

    const scope = accessScopeForConfirmedRole('MAD Junior');
    assert.equal(scope.system, 'member');
    assert.equal(scope.privateTelegram, 'denied-dp-08', 'DP-08 keeps private Telegram denied for MAD Junior');
    assert.equal(scope.organizationalProcedures, 'separate');

    db.prepare(`
      INSERT INTO community_roster_members (person_ref, revision, identity_status, membership_status, role_status, role_value)
      VALUES
        ('person-junior-1', 'rev-j1', 'confirmed', 'active', 'confirmed', 'MAD Junior'),
        ('person-member-1', 'rev-m1', 'confirmed', 'active', 'confirmed', 'Member'),
        ('person-junior-former', 'rev-jf', 'confirmed', 'former', 'confirmed', 'MAD Junior')
    `).run();
    db.prepare(`
      INSERT INTO community_nickname_periods (
        nickname_period_id, person_ref, nickname, status, source_kind,
        start_status, effective_from, effective_from_evidence_ref,
        end_status, effective_until, end_evidence_ref,
        evidence_ref, identity_link_evidence_ref, confirmed_by, confirmed_at
      )
      VALUES
        ('np-j1', 'person-junior-1', 'JuniorAce', 'confirmed', 'roster-entry',
         'confirmed', '2026-01-01T00:00:00.000Z', 'ev-from-j1',
         'open', NULL, NULL,
         'ev-j1', 'ev-steam-j1', 'person-president', '2026-01-01T00:00:00.000Z'),
        ('np-m1', 'person-member-1', 'MainRoster', 'confirmed', 'roster-entry',
         'confirmed', '2026-01-01T00:00:00.000Z', 'ev-from-m1',
         'open', NULL, NULL,
         'ev-m1', 'ev-steam-m1', 'person-president', '2026-01-01T00:00:00.000Z')
    `).run();
    db.prepare(`
      INSERT INTO community_external_account_links (account_link_id, provider, subject, person_ref, status, evidence_ref, confirmed_by, valid_from, valid_until)
      VALUES ('link-j1', 'steam', '76561198000000077', 'person-junior-1', 'confirmed', 'ev-steam-j1', 'person-president', NULL, NULL)
    `).run();

    const now = Date.parse('2026-12-17T12:00:00.000Z');
    const d1 = sqliteD1(db);
    const composition = createD1SteamAccessComposition(d1, {
      publicOrigin: 'https://mad.example',
      startPath: '/auth/steam/start',
      callbackPath: '/auth/steam/callback',
      successPath: '/',
      sessionCookieName: '__Host-mad_session',
      now: () => now,
    });
    const community = createD1SteamCommunityReaders(d1);
    const link = await community.accountLinks.resolveConfirmed({ provider: 'steam', subject: '76561198000000077', at: now });
    assert.equal(link.status, 'confirmed');
    const issued = await composition.access.binding.sessions.issueSession({
      personRef: 'person-junior-1',
      provider: 'steam',
      subject: '76561198000000077',
      authenticationMethod: 'steam-openid-2.0',
      identityRevision: link.identityRevision,
      expectedCommunityRevision: 'rev-j1',
      notAfter: now + 60_000,
    });
    assert.equal(issued.status, 'issued');
    const cookie = `__Host-mad_session=${issued.token}`;

    const worker = createCloudflareApiWorker(() => composition.dependencies);
    const rosterResponse = await worker.fetch(new Request('https://mad.example/api/roster', { headers: { cookie } }), { DB: d1 });
    assert.equal(rosterResponse.status, 200);
    const roster = await rosterResponse.json();
    assert.equal(isRosterList(roster), true);

    const juniors = selectRosterMembersForView(roster.items, 'junior');
    assert.equal(juniors.length, 1);
    assert.equal(juniors[0].nickname, 'JuniorAce');
    assert.equal(juniors[0].role, 'MAD Junior');
    assert.ok(juniors[0].profileRef);

    const profileResponse = await worker.fetch(
      new Request(`https://mad.example/api/roster/profiles/${encodeURIComponent(juniors[0].profileRef)}?period=all`, { headers: { cookie } }),
      { DB: d1 },
    );
    assert.equal(profileResponse.status, 200);
    const profile = await profileResponse.json();
    assert.equal(isRosterProfile(profile), true);
    assert.equal(profile.nickname, 'JuniorAce');
    assert.equal(profile.role, 'MAD Junior');

    // Revoking Junior membership immediately blocks shared roster and profile reads.
    db.prepare(`UPDATE community_roster_members SET membership_status = 'former', revision = 'rev-j2' WHERE person_ref = 'person-junior-1'`).run();
    const revokedRoster = await worker.fetch(new Request('https://mad.example/api/roster', { headers: { cookie } }), { DB: d1 });
    assert.equal(revokedRoster.status, 403);
    const revokedProfile = await worker.fetch(
      new Request(`https://mad.example/api/roster/profiles/${encodeURIComponent(juniors[0].profileRef)}?period=all`, { headers: { cookie } }),
      { DB: d1 },
    );
    assert.equal(revokedProfile.status, 404);
  } finally {
    db.close();
  }
});
