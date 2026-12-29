import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createCommunityLobbyD1Store } from '../apps/api/src/community-lobby-d1-store.ts';
import { createCommunityLobbyGroupHttpAdapter } from '../apps/api/src/community-lobby-group-http-adapter.ts';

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
    batch: async statements => statements.map(st => /^\s*SELECT\b/i.test(st._sql)
      ? { success: true, results: sqlite.prepare(st._sql).all(...st._params) }
      : { success: true, meta: { changes: Number(sqlite.prepare(st._sql).run(...st._params).changes) } }),
  };
}

function createIntentStore() {
  const sqlite = new DatabaseSync(':memory:');
  for (const file of [
    '../migrations/0005_community_identity_reads.sql',
    '../migrations/0010_community_lobby_play_intents.sql',
    '../migrations/0017_community_lobby_invitations.sql',
    '../migrations/0019_community_remediation_guards.sql',
  ]) sqlite.exec(fs.readFileSync(new URL(file, import.meta.url), 'utf8'));
  sqlite.exec(`INSERT INTO community_roster_members (person_ref, revision, identity_status, membership_status, role_status, role_value)
    VALUES ('person:alpha', 'rev-1', 'confirmed', 'active', 'confirmed', 'Member')`);
  return { sqlite, store: createCommunityLobbyD1Store(sqliteD1(sqlite)) };
}

test('own-intent SQL writes require an open recovery gate and active internal membership atomically', async () => {
  const { sqlite, store } = createIntentStore();
  const allowed = async () => true;
  sqlite.prepare("UPDATE community_recovery_gate SET state = 'locked_pending_reconciliation' WHERE gate_id = 'primary'").run();
  assert.equal(await store.wantToPlay('person:alpha', 1000, allowed), null);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM community_lobby_play_intents').get().count, 0);

  sqlite.prepare("UPDATE community_recovery_gate SET state = 'open' WHERE gate_id = 'primary'").run();
  sqlite.prepare("UPDATE community_roster_members SET membership_status = 'former' WHERE person_ref = 'person:alpha'").run();
  assert.equal(await store.wantToPlay('person:alpha', 2000, allowed), null);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM community_lobby_play_intents').get().count, 0);

  sqlite.prepare("UPDATE community_roster_members SET membership_status = 'active' WHERE person_ref = 'person:alpha'").run();
  assert.equal((await store.wantToPlay('person:alpha', 3000, allowed))?.status, 'active');
  sqlite.prepare("INSERT INTO community_roster_members (person_ref, revision, identity_status, membership_status, role_status, role_value) VALUES ('person:revoked', 'rev-1', 'conflicted', 'active', 'confirmed', 'Member')").run();
  assert.equal(await store.wantToPlay('person:revoked', 4000, allowed), null);
  assert.equal((await store.readOwnIntent('person:alpha', 4000)).status, 'active');
  assert.equal(sqlite.prepare('SELECT withdrawn_at FROM community_lobby_play_intents WHERE person_ref = ?').get('person:alpha').withdrawn_at, null);
});

test('Lobby Group HTTP responses include the full security header set', async () => {
  const app = {
    async readActive() { return { status: 'ready', activeMembers: [], invitations: [] }; },
    async invite() { return { status: 'invalid', reason: 'invalid_note' }; },
    async respond() { return { status: 'unavailable' }; },
  };
  const http = createCommunityLobbyGroupHttpAdapter(app, async request =>
    request.headers.get('x-test-principal') ? { principalId: 'p', sessionId: 's' } : null);
  const expected = {
    'cache-control': 'private, no-store, no-cache, max-age=0, must-revalidate',
    vary: 'authorization, cookie',
    'x-content-type-options': 'nosniff',
  };
  const responses = [
    await http.request('/community-life/lobby/active'),
    await http.request('/community-life/lobby/active', { headers: { 'x-test-principal': 'yes' } }),
    await http.request('/community-life/lobby/invitations', { method: 'POST', headers: { 'x-test-principal': 'yes', 'Content-Type': 'application/json' }, body: '{}' }),
  ];
  for (const response of responses) for (const [name, value] of Object.entries(expected)) assert.equal(response.headers.get(name), value);
});

test('LobbyGroupPanel sends capped optional invitation notes and renders them in RU, UK, and EN', () => {
  const source = fs.readFileSync(new URL('../apps/web/src/community-life/lobby-group-panel.tsx', import.meta.url), 'utf8');
  assert.match(source, /maxLength=\{160\}/);
  assert.match(source, /JSON\.stringify\(\{ targetMemberRef, note: inviteNote\.trim\(\) \|\| null \}\)/);
  assert.match(source, /\{inv\.note && <p className="community-life__note">/);
  for (const label of ['Заметка к приглашению', 'Примітка до запрошення', 'Invitation note (optional)', 'Заметка', 'Примітка', "'Note'"]) {
    assert.ok(source.includes(label), `expected localized note copy: ${label}`);
  }
});

test('LobbyGroupPanel disables invite actions until a fresh read after limited responses', () => {
  const source = fs.readFileSync(new URL('../apps/web/src/community-life/lobby-group-panel.tsx', import.meta.url), 'utf8');
  assert.match(source, /const canMutate = readState === 'ready' && Date\.now\(\) >= retryDeadlineRef\.current/);
  assert.match(source, /if \(pendingRef\.current \|\| !canMutate \|\| !ownIntentActive \|\| document\.visibilityState !== 'visible'\) return/);
  assert.match(source, /if \(pendingRef\.current \|\| !canMutate \|\| document\.visibilityState !== 'visible'\) return/);
  assert.equal([...source.matchAll(/disabled=\{busy \|\| !canMutate\}/g)].length, 4);
  assert.match(source, /if \(remaining > 0\) \{\s*setMembers\(null\); setInvitations\(\[\]\);\s*setReadState\('limited'\)/);
  assert.equal([...source.matchAll(/retryAfter = res\.headers\.get\('Retry-After'\); setMembers\(null\); setInvitations\(\[\]\); setReadState\('limited'\)/g)].length, 2);
  assert.match(source, /setMembers\(body\.activeMembers\); setInvitations\(body\.invitations\); setReadState\('ready'\)/);
});
