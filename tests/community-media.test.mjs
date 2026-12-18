import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createCloudflareApiWorker, createD1SteamAccessComposition } from '../apps/api/src/index.ts';
import { createD1SteamCommunityReaders } from '../modules/community/src/persistence/d1-steam-readers.ts';
import { isCommunityMediaListResponse, validatePermittedMediaUrl } from '../modules/community/src/community-media.ts';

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

test('F16 media URL validation allows only HTTPS permitted community hosts and rejects unsafe schemes', () => {
  assert.deepEqual(validatePermittedMediaUrl(null), { ok: true, value: null });
  assert.deepEqual(validatePermittedMediaUrl(''), { ok: true, value: null });
  assert.equal(validatePermittedMediaUrl('https://youtu.be/dQw4w9WgXcQ').ok, true);
  assert.equal(validatePermittedMediaUrl('https://t.me/madcommunity/123').ok, true);
  assert.equal(validatePermittedMediaUrl('https://cdn.discordapp.com/attachments/1/2/clip.mp4').ok, true);
  assert.equal(validatePermittedMediaUrl('http://youtu.be/abc').ok, false);
  assert.equal(validatePermittedMediaUrl('javascript:alert(1)').ok, false);
  assert.equal(validatePermittedMediaUrl('https://evil.example/payload').ok, false);
  assert.equal(validatePermittedMediaUrl('https://user:pass@t.me/channel').ok, false);
});

test('F16 MAD Media enforces empty initial state, member submission into moderation queue, contextual moderation, safe removal, and audit trail', async () => {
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
      '0017_community_lobby_invitations.sql',
      '0019_community_remediation_guards.sql',
    ]) {
      db.exec(await readFile(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
    }

    db.prepare(`
      INSERT INTO community_roster_members (person_ref, revision, identity_status, membership_status, role_status, role_value)
      VALUES
        ('person-member', 'rev-m1', 'confirmed', 'active', 'confirmed', 'Member'),
        ('person-warden', 'rev-w1', 'confirmed', 'active', 'confirmed', 'Warden'),
        ('person-guest', 'rev-g1', 'confirmed', 'active', 'confirmed', 'Guest')
    `).run();
    db.prepare(`
      INSERT INTO community_external_account_links (account_link_id, provider, subject, person_ref, status, evidence_ref, confirmed_by, valid_from, valid_until)
      VALUES
        ('link-m', 'steam', '76561198000000201', 'person-member', 'confirmed', 'ev-m', 'person-president', NULL, NULL),
        ('link-w', 'steam', '76561198000000202', 'person-warden', 'confirmed', 'ev-w', 'person-president', NULL, NULL),
        ('link-g', 'steam', '76561198000000203', 'person-guest', 'confirmed', 'ev-g', 'person-president', NULL, NULL)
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
      assert.equal(link.status, 'confirmed');
      const session = await composition.access.binding.sessions.issueSession({
        personRef, provider: 'steam', subject, authenticationMethod: 'steam-openid-2.0',
        identityRevision: link.identityRevision, expectedCommunityRevision: rev, notAfter: now + 60_000,
      });
      assert.equal(session.status, 'issued');
      return `__Host-mad_session=${session.token}`;
    };

    const memberCookie = await issueFor('person-member', '76561198000000201', 'rev-m1');
    const wardenCookie = await issueFor('person-warden', '76561198000000202', 'rev-w1');
    const guestCookie = await issueFor('person-guest', '76561198000000203', 'rev-g1');
    const worker = createCloudflareApiWorker(() => composition.dependencies);

    // Unauthenticated and Guest denied; invalid category rejected.
    assert.equal((await worker.fetch(new Request('https://mad.example/api/community-life/media'), { DB: d1 })).status, 401);
    assert.equal((await worker.fetch(new Request('https://mad.example/api/community-life/media', { headers: { cookie: guestCookie } }), { DB: d1 })).status, 403);
    assert.equal((await worker.fetch(new Request('https://mad.example/api/community-life/media?category=unknown', { headers: { cookie: memberCookie } }), { DB: d1 })).status, 400);

    // Initial state is empty (zero fake publications), regular member has canSubmit=true, canModerate=false, and no moderationQueue.
    const initialMember = await worker.fetch(new Request('https://mad.example/api/community-life/media', { headers: { cookie: memberCookie } }), { DB: d1 });
    assert.equal(initialMember.status, 200);
    const initialBody = await initialMember.json();
    assert.equal(isCommunityMediaListResponse(initialBody), true);
    assert.deepEqual(initialBody, { status: 'empty', items: [], permissions: { canSubmit: true, canModerate: false } });

    // Member submits a highlight with a permitted HTTPS URL; unapproved host is rejected.
    const badUrl = await worker.fetch(new Request('https://mad.example/api/community-life/media', {
      method: 'POST',
      headers: { cookie: memberCookie, 'content-type': 'application/json', 'idempotency-key': 'media-bad-1' },
      body: JSON.stringify({ category: 'highlight', title: 'Clip', description: 'Clutch round', sourceUrl: 'https://unapproved.invalid/x' }),
    }), { DB: d1 });
    assert.equal(badUrl.status, 400);

    const submitPayload = JSON.stringify({
      category: 'highlight',
      title: 'Mirage 1v3 clutch',
      description: 'Submitted by member for moderation review.',
      sourceUrl: 'https://youtu.be/testclip123',
    });
    const created = await worker.fetch(new Request('https://mad.example/api/community-life/media', {
      method: 'POST',
      headers: { cookie: memberCookie, 'content-type': 'application/json', 'idempotency-key': 'media-sub-1' },
      body: submitPayload,
    }), { DB: d1 });
    assert.equal(created.status, 201);
    const createdBody = await created.json();
    assert.equal(createdBody.status, 'submitted');
    assert.equal(createdBody.item.moderationStatus, 'pending');
    assert.equal(JSON.stringify(createdBody).includes('person-member'), false, 'raw actor person_ref must never leak');

    // Same idempotency key replays cleanly; different payload conflicts (409).
    const replayed = await worker.fetch(new Request('https://mad.example/api/community-life/media', {
      method: 'POST',
      headers: { cookie: memberCookie, 'content-type': 'application/json', 'idempotency-key': 'media-sub-1' },
      body: submitPayload,
    }), { DB: d1 });
    assert.equal(replayed.status, 200);
    assert.equal((await replayed.json()).status, 'replayed');

    const conflict = await worker.fetch(new Request('https://mad.example/api/community-life/media', {
      method: 'POST',
      headers: { cookie: memberCookie, 'content-type': 'application/json', 'idempotency-key': 'media-sub-1' },
      body: JSON.stringify({ category: 'meme', title: 'Different', description: 'Different payload' }),
    }), { DB: d1 });
    assert.equal(conflict.status, 409);

    // Pending submission is NOT visible in approved gallery yet, and regular member cannot moderate it.
    const stillEmpty = await (await worker.fetch(new Request('https://mad.example/api/community-life/media', { headers: { cookie: memberCookie } }), { DB: d1 })).json();
    assert.equal(stillEmpty.status, 'empty');
    const forbiddenMod = await worker.fetch(new Request(`https://mad.example/api/community-life/media/${createdBody.item.mediaId}/moderation`, {
      method: 'POST',
      headers: { cookie: memberCookie, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'approve', expectedRevision: 1 }),
    }), { DB: d1 });
    assert.equal(forbiddenMod.status, 403);

    // Warden sees pending item in moderationQueue and approves it.
    const wardenList = await (await worker.fetch(new Request('https://mad.example/api/community-life/media', { headers: { cookie: wardenCookie } }), { DB: d1 })).json();
    assert.equal(isCommunityMediaListResponse(wardenList), true);
    assert.equal(wardenList.permissions.canModerate, true);
    assert.equal(wardenList.moderationQueue.length, 1);

    const approved = await worker.fetch(new Request(`https://mad.example/api/community-life/media/${createdBody.item.mediaId}/moderation`, {
      method: 'POST',
      headers: { cookie: wardenCookie, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'approve', expectedRevision: 1 }),
    }), { DB: d1 });
    assert.equal(approved.status, 200);
    assert.deepEqual(await approved.json(), { status: 'moderated', mediaId: createdBody.item.mediaId, action: 'approve', revision: 2 });

    // Approved item now appears in category=highlight and category=all, not in category=meme.
    const highlightGallery = await (await worker.fetch(new Request('https://mad.example/api/community-life/media?category=highlight', { headers: { cookie: memberCookie } }), { DB: d1 })).json();
    assert.equal(highlightGallery.status, 'ready');
    assert.equal(highlightGallery.items.length, 1);
    const memeGallery = await (await worker.fetch(new Request('https://mad.example/api/community-life/media?category=meme', { headers: { cookie: memberCookie } }), { DB: d1 })).json();
    assert.equal(memeGallery.status, 'empty');

    // Stale revision fails with 409; safe removal clears source_url and hides the item.
    const staleRemove = await worker.fetch(new Request(`https://mad.example/api/community-life/media/${createdBody.item.mediaId}/moderation`, {
      method: 'POST',
      headers: { cookie: wardenCookie, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'remove', expectedRevision: 1 }),
    }), { DB: d1 });
    assert.equal(staleRemove.status, 409);

    const removed = await worker.fetch(new Request(`https://mad.example/api/community-life/media/${createdBody.item.mediaId}/moderation`, {
      method: 'POST',
      headers: { cookie: wardenCookie, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'remove', expectedRevision: 2, reason: 'Owner cleanup' }),
    }), { DB: d1 });
    assert.equal(removed.status, 200);

    const storedRow = db.prepare('SELECT moderation_status, source_url FROM community_media_items WHERE media_id = ?').get(createdBody.item.mediaId);
    assert.equal(storedRow.moderation_status, 'removed');
    assert.equal(storedRow.source_url, null, 'safe removal clears stored source_url');
    const auditCount = db.prepare('SELECT COUNT(*) AS count FROM community_media_audit WHERE media_id = ?').get(createdBody.item.mediaId).count;
    assert.equal(auditCount, 3, 'submitted, approved, and removed audit rows are all recorded');
  } finally {
    db.close();
  }
});
