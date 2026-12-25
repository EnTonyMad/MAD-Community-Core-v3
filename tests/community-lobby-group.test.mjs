import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  CommunityLobbyGroupApplication,
  isCommunityLobbyActiveResponse,
} from '../modules/community/src/community-lobby-group.ts';
import { createCommunityLobbyGroupD1Store } from '../apps/api/src/community-lobby-group-d1-store.ts';
import { createCommunityLobbyGroupHttpAdapter } from '../apps/api/src/community-lobby-group-http-adapter.ts';
import { createCommunityLobbyD1Store } from '../apps/api/src/community-lobby-d1-store.ts';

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

function createLobbyDb() {
  const sqlite = new DatabaseSync(':memory:');
  for (const file of [
    '../migrations/0005_community_identity_reads.sql',
    '../migrations/0010_community_lobby_play_intents.sql',
    '../migrations/0011_community_nickname_periods.sql',
    '../migrations/0017_community_lobby_invitations.sql',
    '../migrations/0019_community_remediation_guards.sql',
  ]) {
    sqlite.exec(fs.readFileSync(new URL(file, import.meta.url), 'utf8'));
  }
  sqlite.exec(`
    INSERT INTO community_roster_members (person_ref, revision, identity_status, membership_status, role_status, role_value)
    VALUES
      ('person:alpha', 'rev-1', 'confirmed', 'active', 'confirmed', 'Member'),
      ('person:bravo', 'rev-1', 'confirmed', 'active', 'confirmed', 'Warden'),
      ('person:guest', 'rev-1', 'confirmed', 'active', 'confirmed', 'Guest');
    INSERT INTO community_nickname_periods (
      nickname_period_id, person_ref, nickname, status, source_kind, start_status, effective_from,
      effective_from_evidence_ref, end_status, effective_until, end_evidence_ref, evidence_ref,
      identity_link_evidence_ref, confirmed_by, confirmed_at
    ) VALUES
      ('np-a', 'person:alpha', 'MAD_Alpha', 'confirmed', 'roster-entry', 'unknown', NULL, NULL, 'open', NULL, NULL, 'ev-a', 'link-a', 'admin', '2026-12-01T00:00:00Z'),
      ('np-b', 'person:bravo', 'MAD_Bravo', 'confirmed', 'roster-entry', 'unknown', NULL, NULL, 'open', NULL, NULL, 'ev-b', 'link-b', 'admin', '2026-12-01T00:00:00Z'),
      ('np-g', 'person:guest', 'Visitor', 'confirmed', 'roster-entry', 'unknown', NULL, NULL, 'open', NULL, NULL, 'ev-g', 'link-g', 'admin', '2026-12-01T00:00:00Z');
  `);
  return { sqlite, db: sqliteD1(sqlite) };
}

test('F20 MAD Lobby active members projection reuses canonical play intents without leaking person_ref and manages invitations', async () => {
  const { db } = createLobbyDb();
  let now = 1_765_000_000_000;
  const intentStore = createCommunityLobbyD1Store(db);
  const groupStore = createCommunityLobbyGroupD1Store(db);

  await intentStore.wantToPlay('person:alpha', now, async () => true);
  await intentStore.wantToPlay('person:bravo', now + 1000, async () => true);

  const allowed = new Set(['person:alpha', 'person:bravo']);
  const app = new CommunityLobbyGroupApplication({
    async authorizeMember(ctx) {
      return allowed.has(ctx.principalId)
        ? { allowed: true, accessRevision: `rev-${ctx.principalId}` }
        : { allowed: false };
    },
  }, groupStore, () => now);

  const http = createCommunityLobbyGroupHttpAdapter(app, async req => {
    const id = req.headers.get('x-test-principal');
    return id ? { principalId: id, sessionId: `sess-${id}` } : null;
  });

  // Guest denied
  const guestRes = await http.request('/community-life/lobby/active', { headers: { 'x-test-principal': 'person:guest' } });
  assert.equal(guestRes.status, 403);

  // Alpha sees both active players with opaque memberRefs
  const activeRes = await http.request('/community-life/lobby/active', { headers: { 'x-test-principal': 'person:alpha' } });
  assert.equal(activeRes.status, 200);
  const activeBody = await activeRes.json();
  assert.equal(isCommunityLobbyActiveResponse(activeBody), true);
  assert.equal(activeBody.activeMembers.length, 2);
  assert.equal(activeBody.activeMembers.every(m => m.memberRef.startsWith('lobby-member-') && !m.memberRef.includes('person:')), true);

  const selfEntry = activeBody.activeMembers.find(m => m.isSelf);
  const bravoEntry = activeBody.activeMembers.find(m => !m.isSelf);
  assert.ok(selfEntry && bravoEntry);

  // Cannot invite self
  const selfInvite = await http.request('/community-life/lobby/invitations', {
    method: 'POST',
    headers: { 'x-test-principal': 'person:alpha', 'Content-Type': 'application/json', 'Idempotency-Key': 'inv-self-001' },
    body: JSON.stringify({ targetMemberRef: selfEntry.memberRef }),
  });
  assert.equal(selfInvite.status, 400);

  // Alpha invites Bravo (idempotent)
  const invite1 = await http.request('/community-life/lobby/invitations', {
    method: 'POST',
    headers: { 'x-test-principal': 'person:alpha', 'Content-Type': 'application/json', 'Idempotency-Key': 'inv-bravo-001' },
    body: JSON.stringify({ targetMemberRef: bravoEntry.memberRef, note: 'Premier 5x5' }),
  });
  assert.equal(invite1.status, 201);
  const invBody1 = await invite1.json();
  assert.equal(invBody1.invitation.status, 'pending');
  assert.equal(invBody1.invitation.direction, 'outgoing');

  const invite2 = await http.request('/community-life/lobby/invitations', {
    method: 'POST',
    headers: { 'x-test-principal': 'person:alpha', 'Content-Type': 'application/json', 'Idempotency-Key': 'inv-bravo-001' },
    body: JSON.stringify({ targetMemberRef: bravoEntry.memberRef, note: 'Premier 5x5' }),
  });
  assert.equal((await invite2.json()).invitation.id, invBody1.invitation.id);

  // Sender cannot accept own outgoing invitation
  const senderAccept = await http.request(`/community-life/lobby/invitations/${invBody1.invitation.id}/respond`, {
    method: 'POST',
    headers: { 'x-test-principal': 'person:alpha', 'Content-Type': 'application/json' },
    body: JSON.stringify({ expectedRevision: 1, action: 'accept' }),
  });
  assert.equal(senderAccept.status, 403);

  // Bravo accepts invitation
  const acceptRes = await http.request(`/community-life/lobby/invitations/${invBody1.invitation.id}/respond`, {
    method: 'POST',
    headers: { 'x-test-principal': 'person:bravo', 'Content-Type': 'application/json' },
    body: JSON.stringify({ expectedRevision: 1, action: 'accept' }),
  });
  assert.equal(acceptRes.status, 200);
  const accepted = await acceptRes.json();
  assert.equal(accepted.invitation.status, 'accepted');
  assert.equal(accepted.invitation.revision, 2);

  // Stale revision conflict
  const stale = await http.request(`/community-life/lobby/invitations/${invBody1.invitation.id}/respond`, {
    method: 'POST',
    headers: { 'x-test-principal': 'person:bravo', 'Content-Type': 'application/json' },
    body: JSON.stringify({ expectedRevision: 1, action: 'decline' }),
  });
  assert.equal(stale.status, 409);
});
