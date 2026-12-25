import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createCloudflareApiWorker, createD1SteamAccessComposition } from '../apps/api/src/index.ts';
import { createD1SteamCommunityReaders } from '../modules/community/src/persistence/d1-steam-readers.ts';
import { isCommunityAssemblyListResponse } from '../modules/community/src/community-assembly.ts';

function sqliteD1(db) {
  const bind = (sql, values = []) => ({
    sql,
    values,
    bind: (...next) => bind(sql, next),
    async first() { return db.prepare(sql).get(...values) ?? null; },
    async all() { return { success: true, results: db.prepare(sql).all(...values), meta: { changes: 0 } }; },
    async run() {
      const result = db.prepare(sql).run(...values);
      return { success: true, results: [], meta: { changes: Number(result.changes) } };
    },
  });
  return {
    prepare: sql => bind(sql),
    async batch(statements) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const results = [];
        for (const statement of statements) {
          results.push(/^\s*SELECT\b/i.test(statement.sql) ? await statement.all() : await statement.run());
        }
        db.exec('COMMIT');
        return results;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

test('F19 MAD Assembly persists discussion-only proposals and replies without voting, enforces roles and archiving', async () => {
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
      '0012_community_charter_revisions.sql',
      '0013_community_media_items.sql',
      '0014_community_assembly_threads.sql',
      '0017_community_lobby_invitations.sql',
      '0019_community_remediation_guards.sql',
    ]) {
      db.exec(await readFile(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
    }

    db.prepare(`
      INSERT INTO community_roster_members (person_ref, revision, identity_status, membership_status, role_status, role_value)
      VALUES
        ('person-member', 'rev-m1', 'confirmed', 'active', 'confirmed', 'Member'),
        ('person-warden', 'rev-w1', 'confirmed', 'active', 'confirmed', 'Main Warden'),
        ('person-guest', 'rev-g1', 'confirmed', 'active', 'confirmed', 'Guest')
    `).run();
    db.prepare(`
      INSERT INTO community_external_account_links (account_link_id, provider, subject, person_ref, status, evidence_ref, confirmed_by, valid_from, valid_until)
      VALUES
        ('link-m', 'steam', '76561198000000301', 'person-member', 'confirmed', 'ev-m', 'person-president', NULL, NULL),
        ('link-w', 'steam', '76561198000000302', 'person-warden', 'confirmed', 'ev-w', 'person-president', NULL, NULL),
        ('link-g', 'steam', '76561198000000303', 'person-guest', 'confirmed', 'ev-g', 'person-president', NULL, NULL)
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
    const issueFor = async (personRef, subject, rev) => {
      const link = await community.accountLinks.resolveConfirmed({ provider: 'steam', subject, at: now });
      const session = await composition.access.binding.sessions.issueSession({
        personRef, provider: 'steam', subject, authenticationMethod: 'steam-openid-2.0',
        identityRevision: link.identityRevision, expectedCommunityRevision: rev, notAfter: now + 60_000,
      });
      assert.equal(session.status, 'issued');
      return `__Host-mad_session=${session.token}`;
    };

    const memberCookie = await issueFor('person-member', '76561198000000301', 'rev-m1');
    const wardenCookie = await issueFor('person-warden', '76561198000000302', 'rev-w1');
    const guestCookie = await issueFor('person-guest', '76561198000000303', 'rev-g1');
    const worker = createCloudflareApiWorker(() => composition.dependencies);

    assert.equal((await worker.fetch(new Request('https://mad.example/api/community-life/assembly'), { DB: d1 })).status, 401);
    assert.equal((await worker.fetch(new Request('https://mad.example/api/community-life/assembly', { headers: { cookie: guestCookie } }), { DB: d1 })).status, 403);

    const initial = await (await worker.fetch(new Request('https://mad.example/api/community-life/assembly', { headers: { cookie: memberCookie } }), { DB: d1 })).json();
    assert.equal(isCommunityAssemblyListResponse(initial), true);
    assert.deepEqual(initial, { status: 'empty', threads: [], permissions: { canPropose: true, canReply: true, canArchive: false } });

    // Voting fields are strictly rejected at the API contract boundary.
    const rejectVoteField = await worker.fetch(new Request('https://mad.example/api/community-life/assembly/threads', {
      method: 'POST',
      headers: { cookie: memberCookie, 'content-type': 'application/json', 'idempotency-key': 'vote-reject-1' },
      body: JSON.stringify({ title: 'Test', summary: 'Test', votes: 5 }),
    }), { DB: d1 });
    assert.equal(rejectVoteField.status, 400);

    // Member creates proposal thread (idempotent replay supported).
    const payload = JSON.stringify({ title: 'Practice map rotation', summary: 'Discuss map pool order for weekly sessions.' });
    const created = await worker.fetch(new Request('https://mad.example/api/community-life/assembly/threads', {
      method: 'POST',
      headers: { cookie: memberCookie, 'content-type': 'application/json', 'idempotency-key': 'asm-t1' },
      body: payload,
    }), { DB: d1 });
    assert.equal(created.status, 201);
    const createdBody = await created.json();
    assert.equal(createdBody.status, 'created');
    assert.equal(JSON.stringify(createdBody).includes('person-member'), false);
    for (const forbidden of ['vote', 'ballot', 'tally']) {
      assert.equal(JSON.stringify(createdBody).toLowerCase().includes(forbidden), false);
    }

    const replay = await worker.fetch(new Request('https://mad.example/api/community-life/assembly/threads', {
      method: 'POST',
      headers: { cookie: memberCookie, 'content-type': 'application/json', 'idempotency-key': 'asm-t1' },
      body: payload,
    }), { DB: d1 });
    assert.equal(replay.status, 200);
    assert.equal((await replay.json()).status, 'replayed');

    // Member adds reply; member cannot archive; Main Warden archives; archived thread rejects new replies.
    const reply = await worker.fetch(new Request(`https://mad.example/api/community-life/assembly/threads/${createdBody.thread.threadId}/replies`, {
      method: 'POST',
      headers: { cookie: memberCookie, 'content-type': 'application/json', 'idempotency-key': 'asm-r1' },
      body: JSON.stringify({ body: 'Suggesting Ancient and Mirage first.' }),
    }), { DB: d1 });
    assert.equal(reply.status, 201);

    const memberArchiveDenied = await worker.fetch(new Request(`https://mad.example/api/community-life/assembly/threads/${createdBody.thread.threadId}/status`, {
      method: 'POST',
      headers: { cookie: memberCookie, 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'archived', expectedRevision: 1 }),
    }), { DB: d1 });
    assert.equal(memberArchiveDenied.status, 403);

    const archived = await worker.fetch(new Request(`https://mad.example/api/community-life/assembly/threads/${createdBody.thread.threadId}/status`, {
      method: 'POST',
      headers: { cookie: wardenCookie, 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'archived', expectedRevision: 1 }),
    }), { DB: d1 });
    assert.equal(archived.status, 200);

    const replyAfterArchive = await worker.fetch(new Request(`https://mad.example/api/community-life/assembly/threads/${createdBody.thread.threadId}/replies`, {
      method: 'POST',
      headers: { cookie: memberCookie, 'content-type': 'application/json', 'idempotency-key': 'asm-r2' },
      body: JSON.stringify({ body: 'Late reply' }),
    }), { DB: d1 });
    assert.equal(replyAfterArchive.status, 409);

    const finalList = await (await worker.fetch(new Request('https://mad.example/api/community-life/assembly', { headers: { cookie: wardenCookie } }), { DB: d1 })).json();
    assert.equal(isCommunityAssemblyListResponse(finalList), true);
    assert.equal(finalList.threads.length, 1);
    assert.equal(finalList.threads[0].status, 'archived');
    assert.equal(finalList.threads[0].replies.length, 1);
  } finally {
    db.close();
  }
});
