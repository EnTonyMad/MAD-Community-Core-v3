import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  CommunityChronicleApplication,
  CHRONICLE_EDITOR_ROLES,
  isCommunityChronicleListResponse,
} from '../modules/community/src/community-chronicle.ts';
import { createCommunityChronicleD1Store } from '../apps/api/src/community-chronicle-d1-store.ts';
import { createCommunityChronicleHttpAdapter } from '../apps/api/src/community-chronicle-http-adapter.ts';

function sqliteD1(sqlite) {
  const statement = (sql, params = []) => ({
    bind: (...next) => statement(sql, next),
    all: async () => ({ success: true, results: sqlite.prepare(sql).all(...params) }),
    first: async () => sqlite.prepare(sql).get(...params) ?? null,
    run: async () => ({ success: true, meta: { changes: Number(sqlite.prepare(sql).run(...params).changes) } }),
    _sql: sql,
    _params: params,
  });
  return {
    prepare: sql => statement(sql),
    batch: async statements => statements.map(st => {
      if (/^\s*SELECT\b/i.test(st._sql)) {
        return { success: true, results: sqlite.prepare(st._sql).all(...st._params) };
      }
      const res = sqlite.prepare(st._sql).run(...st._params);
      return { success: true, meta: { changes: Number(res.changes) } };
    }),
  };
}

function createChronicleDb() {
  const sqlite = new DatabaseSync(':memory:');
  for (const file of [
    '../migrations/0005_community_identity_reads.sql',
    '../migrations/0015_community_chronicle_entries.sql',
    '../migrations/0016_community_admin_controls.sql',
    '../migrations/0017_community_lobby_invitations.sql',
    '../migrations/0019_community_remediation_guards.sql',
  ]) {
    sqlite.exec(fs.readFileSync(new URL(file, import.meta.url), 'utf8'));
  }
  sqlite.exec(`
    INSERT INTO community_roster_members (person_ref, revision, identity_status, membership_status, role_status, role_value)
    VALUES
      ('member', 'rev-1', 'confirmed', 'active', 'confirmed', 'Member'),
      ('president', 'rev-1', 'confirmed', 'active', 'confirmed', 'President'),
      ('site-admin', 'rev-1', 'confirmed', 'active', 'confirmed', 'Member');
    INSERT INTO community_technical_grants (
      person_ref, grant_key, status, granted_by_ref, granted_at, note, idempotency_key
    ) VALUES (
      'site-admin', 'site_administrator', 'active', 'president', 1765000000000, 'test', 'grant-seed-001'
    );
  `);
  return { sqlite, db: sqliteD1(sqlite) };
}

test('F07 Chronicle starts empty, allows internal reads, and restricts writes to MAD DAD, President, or Site Administrator', async () => {
  const { db } = createChronicleDb();
  const store = createCommunityChronicleD1Store(db);
  const principals = new Map([
    ['member', { allowed: true, accessRevision: 'r1', canEdit: false }],
    ['president', { allowed: true, accessRevision: 'r2', canEdit: CHRONICLE_EDITOR_ROLES.has('President') }],
    ['site-admin', { allowed: true, accessRevision: 'r3', canEdit: true }],
    ['guest', { allowed: false }],
  ]);

  const app = new CommunityChronicleApplication({
    async authorizeChronicle(ctx) {
      return principals.get(ctx.principalId) ?? { allowed: false };
    },
  }, store, () => 1_765_000_000_000);

  const http = createCommunityChronicleHttpAdapter(app, async req => {
    const id = req.headers.get('x-test-principal');
    return id ? { principalId: id, sessionId: `sess-${id}` } : null;
  });

  // Guest denied
  const guestRes = await http.request('/community-life/chronicle', { headers: { 'x-test-principal': 'guest' } });
  assert.equal(guestRes.status, 403);

  // Member sees honest empty state and cannot edit
  const emptyRes = await http.request('/community-life/chronicle', { headers: { 'x-test-principal': 'member' } });
  assert.equal(emptyRes.status, 200);
  const emptyBody = await emptyRes.json();
  assert.equal(isCommunityChronicleListResponse(emptyBody), true);
  assert.equal(emptyBody.status, 'empty');
  assert.deepEqual(emptyBody.items, []);
  assert.equal(emptyBody.permissions.canEdit, false);

  const validPayload = {
    eventDate: '2018-09-01',
    datePrecision: 'day',
    title: { ru: 'Основание MAD', uk: 'Заснування MAD', en: 'Founding of MAD' },
    summary: { ru: 'Официальный старт сообщества.', uk: 'Офіційний старт спільноти.', en: 'Official launch of the community.' },
    sourceNote: 'Хартия MAD',
  };

  // Member create denied
  const deniedCreate = await http.request('/community-life/chronicle', {
    method: 'POST',
    headers: { 'x-test-principal': 'member', 'Content-Type': 'application/json', 'Idempotency-Key': 'chronicle-key-001' },
    body: JSON.stringify(validPayload),
  });
  assert.equal(deniedCreate.status, 403);

  // President create succeeds and deduplicates by Idempotency-Key
  const created1 = await http.request('/community-life/chronicle', {
    method: 'POST',
    headers: { 'x-test-principal': 'president', 'Content-Type': 'application/json', 'Idempotency-Key': 'chronicle-key-001' },
    body: JSON.stringify(validPayload),
  });
  assert.equal(created1.status, 201);
  const c1Body = await created1.json();
  assert.equal(c1Body.item.revision, 1);

  const created2 = await http.request('/community-life/chronicle', {
    method: 'POST',
    headers: { 'x-test-principal': 'president', 'Content-Type': 'application/json', 'Idempotency-Key': 'chronicle-key-001' },
    body: JSON.stringify(validPayload),
  });
  assert.equal(created2.status, 201);
  const c2Body = await created2.json();
  assert.equal(c2Body.item.id, c1Body.item.id);

  // Site Administrator edits with optimistic revision; stale revision returns 409
  const updated = await http.request(`/community-life/chronicle/${c1Body.item.id}`, {
    method: 'PATCH',
    headers: { 'x-test-principal': 'site-admin', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      expectedRevision: 1,
      eventDate: '2018-09',
      datePrecision: 'month',
      reason: 'Уточнение точности даты',
    }),
  });
  assert.equal(updated.status, 200);
  const uBody = await updated.json();
  assert.equal(uBody.item.revision, 2);
  assert.equal(uBody.item.datePrecision, 'month');

  const stale = await http.request(`/community-life/chronicle/${c1Body.item.id}`, {
    method: 'PATCH',
    headers: { 'x-test-principal': 'site-admin', 'Content-Type': 'application/json' },
    body: JSON.stringify({ expectedRevision: 1, status: 'archived' }),
  });
  assert.equal(stale.status, 409);

  // Archive hides entry from regular members while keeping it visible to editors
  const archived = await http.request(`/community-life/chronicle/${c1Body.item.id}`, {
    method: 'PATCH',
    headers: { 'x-test-principal': 'president', 'Content-Type': 'application/json' },
    body: JSON.stringify({ expectedRevision: 2, status: 'archived', reason: 'Перенос в архив' }),
  });
  assert.equal(archived.status, 200);

  const memberAfter = await (await http.request('/community-life/chronicle', { headers: { 'x-test-principal': 'member' } })).json();
  assert.equal(memberAfter.status, 'empty');
  const adminAfter = await (await http.request('/community-life/chronicle', { headers: { 'x-test-principal': 'site-admin' } })).json();
  assert.equal(adminAfter.status, 'ready');
  assert.equal(adminAfter.items.length, 1);
  assert.equal(adminAfter.items[0].status, 'archived');
});
