import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createCloudflareApiWorker, createD1SteamAccessComposition } from '../apps/api/src/index.ts';
import { createD1SteamCommunityReaders } from '../modules/community/src/persistence/d1-steam-readers.ts';

function sqliteD1(db) {
  const statement = (sql, values = []) => ({
    sql, bind: (...next) => statement(sql, next),
    async first() { return db.prepare(sql).get(...values) ?? null; },
    async all() { return { success: true, results: db.prepare(sql).all(...values) }; },
    async run() { const result = db.prepare(sql).run(...values); return { success: true, meta: { changes: Number(result.changes) } }; },
  });
  return {
    prepare: sql => statement(sql),
    async batch(statements) {
      db.exec('BEGIN IMMEDIATE');
      try { const out = []; for (const item of statements) out.push(/^\s*SELECT\b/i.test(item.sql) ? await item.all() : await item.run()); db.exec('COMMIT'); return out; }
      catch (error) { db.exec('ROLLBACK'); throw error; }
    },
  };
}

test('PM-12 authenticated Charter publishing and multi-module D1 HTTP flows', async () => {
  const raw = new DatabaseSync(':memory:');
  try {
    const migrations = (await readdir(new URL('../migrations/', import.meta.url))).filter(name => /^\d{4}_.*\.sql$/.test(name)).sort();
    assert.equal(migrations.length, 23);
    for (const migration of migrations) raw.exec(await readFile(new URL(`../migrations/${migration}`, import.meta.url), 'utf8'));
    raw.prepare(`INSERT INTO community_roster_members (person_ref, revision, identity_status, membership_status, role_status, role_value)
      VALUES ('person-dad','r-dad','confirmed','active','confirmed','MAD DAD'), ('person-member','r-member','confirmed','active','confirmed','Member'), ('person-admin-target','r-target','confirmed','active','confirmed','Member')`).run();
    raw.prepare(`INSERT INTO community_external_account_links (account_link_id, provider, subject, person_ref, status, evidence_ref, confirmed_by, valid_from, valid_until)
      VALUES ('link-dad','steam','76561198000000901','person-dad','confirmed','ev-dad','person-dad',NULL,NULL), ('link-member','steam','76561198000000902','person-member','confirmed','ev-member','person-dad',NULL,NULL), ('link-target','steam','76561198000000903','person-admin-target','confirmed','ev-target','person-dad',NULL,NULL)`).run();
    raw.prepare(`INSERT INTO community_nickname_periods (nickname_period_id, person_ref, nickname, status, source_kind, start_status, effective_from, effective_from_evidence_ref, end_status, effective_until, end_evidence_ref, evidence_ref, identity_link_evidence_ref, confirmed_by, confirmed_at)
      VALUES ('np-dad','person-dad','MAD_Dad','confirmed','roster-entry','unknown',NULL,NULL,'open',NULL,NULL,'ev-dad','link-dad','person-dad','2026-12-01T00:00:00Z'), ('np-member','person-member','MAD_Member','confirmed','roster-entry','unknown',NULL,NULL,'open',NULL,NULL,'ev-member','link-member','person-dad','2026-12-01T00:00:00Z'), ('np-target','person-admin-target','MAD_Target','confirmed','roster-entry','unknown',NULL,NULL,'open',NULL,NULL,'ev-target','link-target','person-dad','2026-12-01T00:00:00Z')`).run();
    const now = Date.parse('2026-12-27T12:00:00Z');
    const d1 = sqliteD1(raw);
    const composition = createD1SteamAccessComposition(d1, { publicOrigin: 'https://mad.example', startPath: '/auth/steam/start', callbackPath: '/auth/steam/callback', successPath: '/', sessionCookieName: '__Host-mad_session', now: () => now });
    const readers = createD1SteamCommunityReaders(d1);
    const issue = async (person, subject, revision) => {
      const link = await readers.accountLinks.resolveConfirmed({ provider: 'steam', subject, at: now });
      assert.equal(link.status, 'confirmed');
      const session = await composition.access.binding.sessions.issueSession({ personRef: person, provider: 'steam', subject, authenticationMethod: 'steam-openid-2.0', identityRevision: link.identityRevision, expectedCommunityRevision: revision, notAfter: now + 60_000 });
      assert.equal(session.status, 'issued'); return `__Host-mad_session=${session.token}`;
    };
    const dad = await issue('person-dad', '76561198000000901', 'r-dad');
    const member = await issue('person-member', '76561198000000902', 'r-member');
    const worker = createCloudflareApiWorker(() => composition.dependencies);
    const request = (path, cookie = dad, { method = 'GET', body, key, headers = {} } = {}) => worker.fetch(new Request(`https://mad.example${path}`, { method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}), ...(key ? { 'idempotency-key': key } : {}), ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) }), { DB: d1 });
    const checked = async (response, statuses) => {
      assert.ok(statuses.includes(response.status), `${response.status}: ${await response.clone().text()}`);
      assert.match(response.headers.get('cache-control') ?? '', /private.*no-store/i);
      const text = await response.clone().text();
      for (const internal of ['person-dad', 'person-member', '76561198000000901', '76561198000000902']) assert.equal(text.includes(internal), false, `leaked internal identity ${internal}`);
      const body = await response.clone().json().catch(() => null);
      const scan = value => {
        if (!value || typeof value !== 'object') return;
        for (const [key, item] of Object.entries(value)) {
          assert.equal(['personRef', 'person_ref', 'actorRef', 'actor_ref', 'steamId', 'steam_id'].includes(key), false, `leaked internal field ${key}`);
          scan(item);
        }
      };
      scan(body);
      return response;
    };
    const localized = (en) => ({ ru: `Тест ${en}`, uk: `Тест ${en}`, en });
    const charterBefore = await checked(await request('/api/community-life/charter'), [200]);
    const before = await charterBefore.json(); assert.equal(before.canPublish, true);
    const memberCharter = await checked(await request('/api/community-life/charter', member), [200]); assert.equal((await memberCharter.json()).canPublish, false);
    const revision = { revisionId: 'charter-v2', versionLabel: 'v2.0', effectiveAt: '2026-12-28T00:00:00Z', sourceRef: 'owner-published:charter-v2', title: localized('Charter v2'), summary: localized('Initial revision'), sections: [{ sectionId: 'section-1', number: '1', heading: localized('Principles'), paragraphs: [localized('Initial clause')] }], confirmCritical: true };
    assert.equal((await checked(await request('/api/community-life/charter/revisions', member, { method: 'POST', key: 'pm12-charter-member', body: revision }), [403])).status, 403);
    assert.equal((await checked(await request('/api/community-life/charter/revisions', dad, { method: 'POST', key: 'pm12-charter-publish', body: revision }), [201])).status, 201);
    const charterAfter = await (await checked(await request('/api/community-life/charter'), [200])).json();
    assert.equal(charterAfter.revisions.length, before.revisions.length + 1); assert.equal(charterAfter.currentRevisionId, 'charter-v2');
    assert.equal(charterAfter.revisions[0].effectiveAt, revision.effectiveAt); assert.ok(charterAfter.revisions[0].publishedAt);

    const calendar = await (await checked(await request('/api/community-life/calendar/events', dad, { method: 'POST', key: 'pm12-calendar-create', body: { title: 'PM12 session', description: 'Test session', time: '2026-12-29T18:00:00Z', audience: 'training' } }), [201])).json();
    const event = calendar.event; assert.match(event.id, /^calendar-/); assert.equal(event.revision, 'r1');
    const calendarUpdated = await (await checked(await request(`/api/community-life/calendar/events/${event.id}`, dad, { method: 'PATCH', key: 'pm12-calendar-update', body: { title: 'PM12 updated', description: event.description, time: event.time, expected: { revision: 'r1', title: event.title, description: event.description, time: event.time } } }), [200])).json();
    assert.equal(calendarUpdated.event.revision, 'r2');

    const adminOverview = await (await checked(await request('/api/admin/overview'), [200])).json();
    const target = adminOverview.technicalGrants.find(item => item.nickname === 'MAD_Target');
    assert.ok(target, 'seeded target must be available for a scoped technical grant');
    const grantResponse = await request('/api/admin/technical-grants/site-administrator', dad, { method: 'POST', key: 'pm12-site-admin-grant', body: { memberRef: target.memberRef, confirmCritical: true } });
    assert.equal(grantResponse.status, 200, `response=${await grantResponse.clone().text()}`);
    const granted = await checked(grantResponse, [200]);
    const revoked = await checked(await request('/api/admin/technical-grants/site-administrator/revoke', dad, { method: 'POST', key: 'pm12-site-admin-revoke', body: { memberRef: target.memberRef, confirmCritical: true, reason: 'PM-12 authenticated verification' } }), [200]);
    const audit = await (await checked(await request('/api/admin/audit'), [200])).json(); assert.ok(audit.items.length > 0); assert.equal((await revoked.json()).status, 'revoked');

    const intent = await checked(await request('/api/community-life/lobby/intent', dad, { method: 'POST', body: {} }), [200]);
    await checked(await request('/api/community-life/lobby/intent', member, { method: 'POST', body: {} }), [200]);
    const lobby = await (await checked(await request('/api/community-life/lobby/active'), [200])).json();
    const targetMember = lobby.activeMembers.find(item => !item.isSelf); assert.ok(targetMember);
    const invitation = await (await checked(await request('/api/community-life/lobby/invitations', dad, { method: 'POST', key: 'pm12-lobby-invite', body: { targetMemberRef: targetMember.memberRef, note: 'Join the PM12 test session' } }), [201])).json();
    await checked(await request(`/api/community-life/lobby/invitations/${invitation.invitation.id}/respond`, member, { method: 'POST', body: { expectedRevision: 1, action: 'accept' } }), [200, 201]); assert.ok(intent);

    await checked(await request('/api/community-life/chronicle', dad, { method: 'POST', key: 'pm12-chronicle', body: { eventDate: '2026-12-27', datePrecision: 'day', title: localized('PM12 Chronicle'), summary: localized('Verified test event') } }), [201]);
    const achievementList = await (await checked(await request('/api/community-life/achievements'), [200])).json();
    const holder = achievementList.holders.find(item => item.nickname === 'MAD_Dad');
    await checked(await request('/api/community-life/achievements', dad, { method: 'POST', key: 'pm12-achievement', body: { category: 'milestone', title: localized('PM12 milestone'), description: localized('Verified end-to-end'), holderMemberRef: holder.memberRef, evidenceNote: 'Synthetic integration test evidence', datePrecision: 'day', achievedDate: '2026-12-27' } }), [201]);
    await checked(await request('/api/community-life/media', dad, { method: 'POST', key: 'pm12-media', body: { category: 'highlight', title: 'PM12 media item', description: 'Synthetic permitted media', sourceUrl: 'https://youtu.be/testclip123' } }), [201]);
    const thread = await (await checked(await request('/api/community-life/assembly/threads', dad, { method: 'POST', key: 'pm12-assembly', body: { title: 'PM12 assembly topic', summary: 'A discussion-only test proposal' } }), [201])).json();
    await checked(await request(`/api/community-life/assembly/threads/${thread.thread.threadId}/replies`, dad, { method: 'POST', key: 'pm12-assembly-reply', body: { body: 'A test discussion reply' } }), [201]);
  } finally { raw.close(); }
});
