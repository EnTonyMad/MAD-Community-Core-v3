import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createCloudflareApiWorker, createD1SteamAccessComposition } from '../apps/api/src/index.ts';
import { createD1SteamCommunityReaders } from '../modules/community/src/persistence/d1-steam-readers.ts';
import { compareCharterRevisions, isCommunityCharterResponse } from '../modules/community/src/community-charter.ts';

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

const loc = (ru, uk, en) => ({ ru, uk, en });

test('F15 compareCharterRevisions computes added, removed, changed, and unchanged sections and paragraphs', () => {
  const rev1 = {
    revisionId: 'charter-v1',
    versionLabel: 'Test Rev 1.0',
    effectiveAt: '2025-01-01T00:00:00Z',
    sourceRef: 'test://verified-charter/v1',
    title: loc('Хартия (тест)', 'Хартія (тест)', 'Charter (test)'),
    summary: loc('Тестовая сводка v1', 'Тестове зведення v1', 'Test summary v1'),
    sections: [
      {
        sectionId: 'sec-1',
        number: '1',
        heading: loc('Общие положения (тест)', 'Загальні положення (тест)', 'General provisions (test)'),
        paragraphs: [
          loc('Тестовый пункт 1.1', 'Тестовий пункт 1.1', 'Test clause 1.1'),
          loc('Тестовый пункт 1.2', 'Тестовий пункт 1.2', 'Test clause 1.2'),
        ],
      },
      {
        sectionId: 'sec-2',
        number: '2',
        heading: loc('Удаляемый раздел (тест)', 'Розділ до видалення (тест)', 'Removed section (test)'),
        paragraphs: [loc('Тестовый пункт 2.1', 'Тестовий пункт 2.1', 'Test clause 2.1')],
      },
    ],
  };
  const rev2 = {
    revisionId: 'charter-v2',
    versionLabel: 'Test Rev 2.0',
    effectiveAt: '2026-01-01T00:00:00Z',
    sourceRef: 'test://verified-charter/v2',
    title: loc('Хартия (тест)', 'Хартія (тест)', 'Charter (test)'),
    summary: loc('Тестовая сводка v2', 'Тестове зведення v2', 'Test summary v2'),
    sections: [
      {
        sectionId: 'sec-1',
        number: '1',
        heading: loc('Общие положения (тест)', 'Загальні положення (тест)', 'General provisions (test)'),
        paragraphs: [
          loc('Тестовый пункт 1.1', 'Тестовий пункт 1.1', 'Test clause 1.1'),
          loc('Тестовый пункт 1.2 (обновлён)', 'Тестовий пункт 1.2 (оновлено)', 'Test clause 1.2 (updated)'),
        ],
      },
      {
        sectionId: 'sec-3',
        number: '2',
        heading: loc('Новый раздел (тест)', 'Новий розділ (тест)', 'Added section (test)'),
        paragraphs: [loc('Тестовый пункт 3.1', 'Тестовий пункт 3.1', 'Test clause 3.1')],
      },
    ],
  };

  const diff = compareCharterRevisions(rev1, rev2);
  assert.deepEqual(diff.summary, { added: 1, removed: 1, changed: 1, unchanged: 0 });
  const sec1 = diff.sections.find(s => s.sectionId === 'sec-1');
  assert.equal(sec1?.kind, 'changed');
  assert.deepEqual(sec1?.paragraphs.map(p => p.kind), ['unchanged', 'removed', 'added']);
  assert.equal(diff.sections.find(s => s.sectionId === 'sec-3')?.kind, 'added');
  assert.equal(diff.sections.find(s => s.sectionId === 'sec-2')?.kind, 'removed');
});

test('F15 detects a renamed and renumbered stable section without treating unchanged paragraphs as edits', () => {
  const revision = (revisionId, section) => ({
    revisionId, versionLabel: revisionId, effectiveAt: '2026-01-01T00:00:00Z', sourceRef: `test://${revisionId}`,
    title: loc('Хартия', 'Хартія', 'Charter'), summary: loc('Сводка', 'Зведення', 'Summary'), sections: [section],
  });
  const from = revision('before', {
    sectionId: 'stable-section', number: '3', heading: loc('Старый заголовок', 'Старий заголовок', 'Old heading'),
    paragraphs: [loc('Одинаковый текст', 'Однаковий текст', 'Same text')],
  });
  const to = revision('after', {
    sectionId: 'stable-section', number: '3.1', heading: loc('Новый заголовок', 'Новий заголовок', 'New heading'),
    paragraphs: [loc('Одинаковый текст', 'Однаковий текст', 'Same text')],
  });
  const diff = compareCharterRevisions(from, to);
  assert.deepEqual(diff.summary, { added: 0, removed: 0, changed: 1, unchanged: 0 });
  assert.equal(diff.sections[0].kind, 'changed');
  assert.equal(diff.sections[0].fromNumber, '3');
  assert.equal(diff.sections[0].toNumber, '3.1');
  assert.deepEqual(diff.sections[0].fromHeading, from.sections[0].heading);
  assert.deepEqual(diff.sections[0].toHeading, to.sections[0].heading);
  assert.deepEqual(diff.sections[0].paragraphs, [{ kind: 'unchanged', text: to.sections[0].paragraphs[0] }]);
});

test('F15 MAD Charter serves empty until verified revisions are loaded, enforces member Access, and reads D1 revisions', async () => {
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
      '0017_community_lobby_invitations.sql',
      '0019_community_remediation_guards.sql',
    ]) {
      db.exec(await readFile(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
    }

    db.prepare(`
      INSERT INTO community_roster_members (person_ref, revision, identity_status, membership_status, role_status, role_value)
      VALUES
        ('person-member', 'rev-m1', 'confirmed', 'active', 'confirmed', 'Member'),
        ('person-guest', 'rev-g1', 'confirmed', 'active', 'confirmed', 'Guest')
    `).run();
    db.prepare(`
      INSERT INTO community_external_account_links (account_link_id, provider, subject, person_ref, status, evidence_ref, confirmed_by, valid_from, valid_until)
      VALUES
        ('link-m', 'steam', '76561198000000101', 'person-member', 'confirmed', 'ev-m', 'person-president', NULL, NULL),
        ('link-g', 'steam', '76561198000000102', 'person-guest', 'confirmed', 'ev-g', 'person-president', NULL, NULL)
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
    const memberLink = await community.accountLinks.resolveConfirmed({ provider: 'steam', subject: '76561198000000101', at: now });
    const guestLink = await community.accountLinks.resolveConfirmed({ provider: 'steam', subject: '76561198000000102', at: now });
    const memberSession = await composition.access.binding.sessions.issueSession({
      personRef: 'person-member', provider: 'steam', subject: '76561198000000101',
      authenticationMethod: 'steam-openid-2.0', identityRevision: memberLink.identityRevision,
      expectedCommunityRevision: 'rev-m1', notAfter: now + 60_000,
    });
    const guestSession = await composition.access.binding.sessions.issueSession({
      personRef: 'person-guest', provider: 'steam', subject: '76561198000000102',
      authenticationMethod: 'steam-openid-2.0', identityRevision: guestLink.identityRevision,
      expectedCommunityRevision: 'rev-g1', notAfter: now + 60_000,
    });
    assert.equal(memberSession.status, 'issued');
    assert.equal(guestSession.status, 'issued');
    const memberCookie = `__Host-mad_session=${memberSession.token}`;
    const guestCookie = `__Host-mad_session=${guestSession.token}`;
    const worker = createCloudflareApiWorker(() => composition.dependencies);

    // Unauthenticated & Guest denied; non-GET & query rejected.
    assert.equal((await worker.fetch(new Request('https://mad.example/api/community-life/charter'), { DB: d1 })).status, 401);
    assert.equal((await worker.fetch(new Request('https://mad.example/api/community-life/charter', { headers: { cookie: guestCookie } }), { DB: d1 })).status, 403);
    assert.equal((await worker.fetch(new Request('https://mad.example/api/community-life/charter?extra=1', { headers: { cookie: memberCookie } }), { DB: d1 })).status, 400);
    assert.equal((await worker.fetch(new Request('https://mad.example/api/community-life/charter', { method: 'POST', headers: { cookie: memberCookie } }), { DB: d1 })).status, 405);

    // Empty database returns honest empty state (zero invented Charter clauses).
    const emptyResponse = await worker.fetch(new Request('https://mad.example/api/community-life/charter', { headers: { cookie: memberCookie } }), { DB: d1 });
    assert.equal(emptyResponse.status, 200);
    assert.match(emptyResponse.headers.get('cache-control') ?? '', /no-store/);
    const emptyBody = await emptyResponse.json();
    assert.equal(isCommunityCharterResponse(emptyBody), true);
    assert.deepEqual(emptyBody, { status: 'empty', currentRevisionId: null, revisions: [] });

    // Insert verified test revisions and confirm ordered read + current revision + revocation.
    const insertRevision = (id, label, order, effectiveAt, isCurrent, sections) => {
      const title = JSON.stringify(loc('Тестовая редакция', 'Тестова редакція', 'Test revision'));
      const summary = JSON.stringify(loc('Тестовая сводка', 'Тестове зведення', 'Test summary'));
      const sectionsJson = JSON.stringify(sections);
      const digest = createHash('sha256').update(`${id}:${sectionsJson}`).digest('hex');
      db.prepare(`
        INSERT INTO community_charter_revisions (
          revision_id, version_label, revision_order, effective_at, published_at,
          source_ref, title_json, summary_json, sections_json, content_digest, is_current
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(id, label, order, effectiveAt, effectiveAt, `test://charter/${id}`, title, summary, sectionsJson, digest, isCurrent);
    };
    insertRevision('test-rev-1', 'v1.0-test', 1, '2025-05-01T00:00:00Z', 0, [
      { sectionId: 's1', number: '1', heading: loc('Раздел 1', 'Розділ 1', 'Section 1'), paragraphs: [loc('Абзац A', 'Абзац A', 'Paragraph A')] },
    ]);
    insertRevision('test-rev-2', 'v2.0-test', 2, '2026-06-01T00:00:00Z', 1, [
      { sectionId: 's1', number: '1', heading: loc('Раздел 1', 'Розділ 1', 'Section 1'), paragraphs: [loc('Абзац A', 'Абзац A', 'Paragraph A'), loc('Абзац B', 'Абзац B', 'Paragraph B')] },
    ]);

    const loadedResponse = await worker.fetch(new Request('https://mad.example/api/community-life/charter', { headers: { cookie: memberCookie } }), { DB: d1 });
    assert.equal(loadedResponse.status, 200);
    const loadedBody = await loadedResponse.json();
    assert.equal(isCommunityCharterResponse(loadedBody), true);
    assert.equal(loadedBody.status, 'ready');
    assert.equal(loadedBody.currentRevisionId, 'test-rev-2');
    assert.deepEqual(loadedBody.revisions.map(r => r.revisionId), ['test-rev-2', 'test-rev-1']);

    // Membership revocation immediately invalidates the active session and denies Charter reads.
    db.prepare(`UPDATE community_roster_members SET membership_status = 'former', revision = 'rev-m2' WHERE person_ref = 'person-member'`).run();
    const revokedResponse = await worker.fetch(new Request('https://mad.example/api/community-life/charter', { headers: { cookie: memberCookie } }), { DB: d1 });
    assert.equal(revokedResponse.status, 401);
  } finally {
    db.close();
  }
});
