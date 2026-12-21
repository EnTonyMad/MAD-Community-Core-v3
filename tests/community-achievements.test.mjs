import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  ACHIEVEMENTS_MANAGER_ROLES,
  CommunityAchievementsApplication,
  isCommunityAchievementsListResponse,
} from '../modules/community/src/community-achievements.ts';
import { createCommunityAchievementsD1Store } from '../apps/api/src/community-achievements-d1-store.ts';
import { createCommunityAchievementsHttpAdapter } from '../apps/api/src/community-achievements-http-adapter.ts';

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

function createAchievementsDb() {
  const sqlite = new DatabaseSync(':memory:');
  for (const file of [
    '../migrations/0005_community_identity_reads.sql',
    '../migrations/0011_community_nickname_periods.sql',
    '../migrations/0017_community_lobby_invitations.sql',
    '../migrations/0018_community_achievements.sql',
    '../migrations/0019_community_remediation_guards.sql',
  ]) {
    sqlite.exec(fs.readFileSync(new URL(file, import.meta.url), 'utf8'));
  }
  sqlite.exec(`
    INSERT INTO community_roster_members (person_ref, revision, identity_status, membership_status, role_status, role_value)
    VALUES
      ('person:president', 'rev-1', 'confirmed', 'active', 'confirmed', 'President'),
      ('person:member', 'rev-1', 'confirmed', 'active', 'confirmed', 'Member');
    INSERT INTO community_nickname_periods (
      nickname_period_id, person_ref, nickname, status, source_kind, start_status, effective_from,
      effective_from_evidence_ref, end_status, effective_until, end_evidence_ref, evidence_ref,
      identity_link_evidence_ref, confirmed_by, confirmed_at
    ) VALUES
      ('np-pres', 'person:president', 'MAD_President', 'confirmed', 'roster-entry', 'unknown', NULL, NULL, 'open', NULL, NULL, 'ev-1', 'link-1', 'admin', '2026-12-01T00:00:00Z'),
      ('np-mem', 'person:member', 'MAD_Player', 'confirmed', 'roster-entry', 'unknown', NULL, NULL, 'open', NULL, NULL, 'ev-2', 'link-2', 'admin', '2026-12-01T00:00:00Z');
  `);
  return { sqlite, db: sqliteD1(sqlite) };
}

test('F06 Achievements registry starts empty, requires verified evidence, deduplicates by Idempotency-Key, and restricts writes to MAD DAD/President', async () => {
  const { db } = createAchievementsDb();
  const store = createCommunityAchievementsD1Store(db);
  const principals = new Map([
    ['person:president', { allowed: true, accessRevision: 'r1', canManage: ACHIEVEMENTS_MANAGER_ROLES.has('President') }],
    ['person:member', { allowed: true, accessRevision: 'r2', canManage: ACHIEVEMENTS_MANAGER_ROLES.has('Member') }],
    ['guest', { allowed: false }],
  ]);

  const app = new CommunityAchievementsApplication({
    async authorizeAchievements(ctx) {
      return principals.get(ctx.principalId) ?? { allowed: false };
    },
  }, store, () => 1_765_000_000_000);

  const http = createCommunityAchievementsHttpAdapter(app, async req => {
    const id = req.headers.get('x-test-principal');
    return id ? { principalId: id, sessionId: `sess-${id}` } : null;
  });

  // Guest denied
  assert.equal((await http.request('/community-life/achievements', { headers: { 'x-test-principal': 'guest' } })).status, 403);

  // President sees empty registry + opaque holder options
  const initRes = await http.request('/community-life/achievements', { headers: { 'x-test-principal': 'person:president' } });
  assert.equal(initRes.status, 200);
  const initBody = await initRes.json();
  assert.equal(isCommunityAchievementsListResponse(initBody), true);
  assert.equal(initBody.status, 'empty');
  assert.equal(initBody.permissions.canManage, true);
  const playerHolder = initBody.holders.find(h => h.nickname === 'MAD_Player');
  assert.ok(playerHolder && playerHolder.memberRef.startsWith('ach-member-'));

  const payload = {
    category: 'record',
    title: { ru: 'Максимум убийств за карту', uk: 'Максимум убивств за мапу', en: 'Most kills in a match' },
    description: { ru: 'Подтверждённый рекорд в официальном матче 5x5.', uk: 'Підтверджений рекорд в офіційному матчі 5x5.', en: 'Verified record in an official 5x5 match.' },
    holderMemberRef: playerHolder.memberRef,
    metricValue: '42 kills',
    evidenceNote: 'Архив матчей MAD Core, подтверждённая запись',
    datePrecision: 'day',
    achievedDate: '2026-11-12',
  };

  // Member cannot create
  const memberCreate = await http.request('/community-life/achievements', {
    method: 'POST',
    headers: { 'x-test-principal': 'person:member', 'Content-Type': 'application/json', 'Idempotency-Key': 'ach-key-001' },
    body: JSON.stringify(payload),
  });
  assert.equal(memberCreate.status, 403);

  // Missing evidenceNote is rejected (IF-02)
  const noEvidence = await http.request('/community-life/achievements', {
    method: 'POST',
    headers: { 'x-test-principal': 'person:president', 'Content-Type': 'application/json', 'Idempotency-Key': 'ach-key-002' },
    body: JSON.stringify({ ...payload, evidenceNote: '   ' }),
  });
  assert.equal(noEvidence.status, 400);
  assert.equal((await noEvidence.json()).error, 'evidence_required');

  // President creates and deduplicates
  const created1 = await http.request('/community-life/achievements', {
    method: 'POST',
    headers: { 'x-test-principal': 'person:president', 'Content-Type': 'application/json', 'Idempotency-Key': 'ach-key-001' },
    body: JSON.stringify(payload),
  });
  assert.equal(created1.status, 201);
  const c1 = await created1.json();
  assert.equal(c1.item.holderNickname, 'MAD_Player');

  const created2 = await http.request('/community-life/achievements', {
    method: 'POST',
    headers: { 'x-test-principal': 'person:president', 'Content-Type': 'application/json', 'Idempotency-Key': 'ach-key-001' },
    body: JSON.stringify(payload),
  });
  assert.equal(created2.status, 201);
  assert.equal((await created2.json()).item.id, c1.item.id);

  const keyConflict = await http.request('/community-life/achievements', {
    method: 'POST',
    headers: { 'x-test-principal': 'person:president', 'Content-Type': 'application/json', 'Idempotency-Key': 'ach-key-001' },
    body: JSON.stringify({ ...payload, metricValue: '43 kills' }),
  });
  assert.equal(keyConflict.status, 409);
  assert.deepEqual(await keyConflict.json(), { status: 'conflict', error: 'idempotency_conflict' });

  // Member sees verified achievement without raw person_ref or holders list
  const memberList = await (await http.request('/community-life/achievements', { headers: { 'x-test-principal': 'person:member' } })).json();
  assert.equal(memberList.status, 'ready');
  assert.equal(memberList.items.length, 1);
  assert.equal(memberList.holders, undefined);

  // Archive with stale revision rejected (409), valid revision succeeds
  const stale = await http.request(`/community-life/achievements/${c1.item.id}`, {
    method: 'PATCH',
    headers: { 'x-test-principal': 'person:president', 'Content-Type': 'application/json' },
    body: JSON.stringify({ expectedRevision: 99, status: 'archived' }),
  });
  assert.equal(stale.status, 409);

  const archived = await http.request(`/community-life/achievements/${c1.item.id}`, {
    method: 'PATCH',
    headers: { 'x-test-principal': 'person:president', 'Content-Type': 'application/json' },
    body: JSON.stringify({ expectedRevision: 1, status: 'archived', reason: 'Уточнение' }),
  });
  assert.equal(archived.status, 200);

  const memberAfter = await (await http.request('/community-life/achievements', { headers: { 'x-test-principal': 'person:member' } })).json();
  assert.equal(memberAfter.status, 'empty');
});
