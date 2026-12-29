import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFile } from 'node:fs/promises';
import { NicknameConfirmationApplication } from '../modules/community/src/nickname-confirmation.ts';
import { currentNickname, currentRosterNickname } from '../modules/community/src/nickname-history.ts';
import { D1NicknameHistoryStore } from '../modules/community/src/persistence/d1-nickname-history.ts';
import { D1SteamRosterDirectory } from '../modules/community/src/persistence/d1-steam-readers.ts';
import { RosterReadApplication } from '../modules/community/src/roster-application.ts';

const PERSON = 'person:synthetic-nickname-01';
const OTHER = 'person:synthetic-nickname-02';
const ACTOR = 'person:synthetic-dad-01';
const START = '2026-12-17T09:01:00.000Z';

function d1(db) {
  return {
    prepare(sql) {
      let params = [];
      const statement = {
        bind(...values) { params = values; return statement; },
        async first() { return db.prepare(sql).get(...params) ?? null; },
        async all() { return { success: true, results: db.prepare(sql).all(...params) }; },
        async run() {
          const result = db.prepare(sql).run(...params);
          return { success: true, meta: { changes: Number(result.changes) } };
        },
        execute() {
          const result = db.prepare(sql).run(...params);
          return { success: true, meta: { changes: Number(result.changes) } };
        },
      };
      return statement;
    },
    async batch(statements) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const results = statements.map(statement => statement.execute());
        db.exec('COMMIT');
        return results;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

async function setup() {
  const raw = new DatabaseSync(':memory:');
  for (const name of ['0002_matches_d1_core.sql', '0004_identity_sessions.sql', '0005_community_identity_reads.sql', '0011_community_nickname_periods.sql']) {
    raw.exec(await readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8'));
  }
  const db = d1(raw);
  for (const person of [PERSON, OTHER]) {
    raw.prepare(`INSERT INTO community_roster_members (
      person_ref, revision, identity_status, membership_status, role_status, role_value
    ) VALUES (?, 'roster-r1', 'confirmed', 'active', 'confirmed', 'Member')`).run(person);
  }
  raw.prepare('INSERT INTO match_canonical_records(match_id, revision, date_sort_key, record_json) VALUES (?, ?, ?, ?)')
    .run('match:synthetic-immutable', 'match-r1', 1, JSON.stringify({ result: 'win', participantSnapshot: 'HistoricalNick' }));
  return { raw, db };
}

function accessFor(role = 'MAD DAD', state = { allowed: true, revision: 'access-r1' }) {
  return {
    async authorizeNicknameConfirmation(context, target) {
      assert.ok(context.actorId && context.sessionId);
      assert.ok(target);
      return state.allowed ? { allowed: true, accessRevision: state.revision, role } : { allowed: false, accessRevision: state.revision };
    },
  };
}

function verifierFor() {
  return {
    async verify(command) {
      return {
        status: 'verified', targetPersonRef: command.targetPersonRef, nickname: command.nickname,
        evidenceRef: command.evidenceRef, identityLinkEvidenceRef: 'private:identity-link-proof',
        basis: 'human-confirmed-change',
      };
    },
  };
}

function references() {
  return {
    async profileReferenceFor() { return 'opaque-profile-ref'; },
    async resolveProfileReference(ref) { return ref === 'opaque-profile-ref' ? PERSON : null; },
  };
}

test('owner confirmation stores version history, permits equal nicknames for different people, and changes only current roster projection', async () => {
  const { raw, db } = await setup();
  try {
    let now = Date.parse(START);
    let id = 0;
    const store = new D1NicknameHistoryStore(db);
    const app = new NicknameConfirmationApplication(accessFor(), verifierFor(), store, () => now, () => `nickname-period-${++id}`);
    const context = { actorId: ACTOR, sessionId: 'session:synthetic' };
    const confirm = (targetPersonRef, nickname, evidenceRef) => app.confirm(context, { targetPersonRef, nickname, evidenceRef });

    assert.deepEqual(await confirm(PERSON, '  Echo  ', 'private:evidence-one'), { status: 'confirmed' });
    assert.equal((await store.readPersonPeriods(PERSON))[0].effectiveFrom, START, 'the default start is the confirmation instant');
    now += 60_000;
    assert.deepEqual(await confirm(PERSON, 'Nova', 'private:evidence-two'), { status: 'confirmed' });
    assert.deepEqual(await confirm(OTHER, 'Nova', 'private:evidence-three'), { status: 'confirmed' }, 'equal nicknames do not merge distinct people');

    const directory = new D1SteamRosterDirectory(db, references(), () => now);
    const listAccess = {
      async authorizeRoster() { return { allowed: true, accessRevision: 'read-r1', fields: ['memberProfile', 'currentMadNickname'] }; },
      async authorizeProfile() { return { allowed: true, accessRevision: 'read-r1', fields: ['memberProfile', 'profileNickname'] }; },
    };
    const reads = new RosterReadApplication(listAccess, directory, { async profile() { return { status: 'not-found' }; } });
    const listed = await reads.list({ principalId: PERSON, sessionId: 'read-session' });
    assert.equal(listed.status, 'ok');
    assert.equal(listed.value.items[0].nickname, 'Nova');
    assert.equal(JSON.stringify(listed).includes('private:evidence'), false);
    assert.equal(JSON.stringify(listed).includes(ACTOR), false);
    assert.equal(JSON.stringify(listed).includes(PERSON), false);

    const periods = await store.readPersonPeriods(PERSON);
    assert.equal(periods.length, 2);
    assert.equal(periods[0].nickname, 'Echo');
    assert.equal(periods[0].endStatus, 'closed');
    assert.equal(periods[0].effectiveUntil, new Date(now).toISOString());
    assert.equal(periods[1].nickname, 'Nova');
    assert.equal(periods[1].endStatus, 'open');
    assert.equal((await store.readPersonPeriods(OTHER))[0].nickname, 'Nova');
    assert.equal(raw.prepare('SELECT record_json FROM match_canonical_records WHERE match_id = ?').get('match:synthetic-immutable').record_json,
      JSON.stringify({ result: 'win', participantSnapshot: 'HistoricalNick' }), 'nickname confirmation does not rewrite immutable match snapshots');
  } finally { raw.close(); }
});

test('missing and disputed nickname bounds resolve unknown and block a misleading current display', async () => {
  const base = {
    personRef: PERSON, nickname: 'Unresolved', status: 'confirmed', sourceKind: 'human-confirmed-change',
    effectiveFrom: START, effectiveFromEvidenceRef: 'proof:start', endStatus: 'unknown', effectiveUntil: null,
    evidenceRef: 'proof:name', identityLinkEvidenceRef: 'proof:identity', confirmedBy: ACTOR, confirmedAt: START,
  };
  assert.deepEqual(currentNickname([{ ...base, periodId: 'period:unknown-end' }], PERSON, START), { status: 'unknown', reason: 'uncertain' });
  assert.deepEqual(currentNickname([{ ...base, periodId: 'period:unknown-start', effectiveFrom: null }], PERSON, START), { status: 'unknown', reason: 'uncertain' });
  assert.deepEqual(currentNickname([
    { ...base, periodId: 'period:confirmed', endStatus: 'open' },
    { ...base, periodId: 'period:disputed', status: 'disputed', sourceKind: 'external-observation', endStatus: 'open', evidenceRef: null, confirmedBy: null, confirmedAt: null },
  ], PERSON, START), { status: 'unknown', reason: 'uncertain' });
  const confirmedOpen = { ...base, periodId: 'period:open', endStatus: 'open' };
  assert.deepEqual(currentNickname([confirmedOpen], PERSON, '2026-12-17T09:00:59.999Z'), { status: 'unknown', reason: 'none' });
  assert.deepEqual(currentNickname([confirmedOpen], PERSON, START), { status: 'confirmed', nickname: 'Unresolved', periodId: 'period:open' });
  const closed = { ...base, periodId: 'period:closed', endStatus: 'closed', effectiveUntil: '2026-12-17T09:02:00.000Z' };
  assert.equal(currentNickname([closed], PERSON, '2026-12-17T09:01:59.999Z').status, 'confirmed');
  assert.deepEqual(currentNickname([closed], PERSON, '2026-12-17T09:02:00.000Z'), { status: 'unknown', reason: 'none' });

  const { raw, db } = await setup();
  try {
    const store = new D1NicknameHistoryStore(db);
    const state = { allowed: true, revision: 'access-r1' };
    const app = new NicknameConfirmationApplication(accessFor('MAD DAD', state), verifierFor(), store, () => Date.parse(START), () => 'new-period');
    raw.prepare(`INSERT INTO community_nickname_periods (
      nickname_period_id, person_ref, nickname, status, source_kind, start_status, effective_from,
      effective_from_evidence_ref, end_status, effective_until, end_evidence_ref, evidence_ref,
      identity_link_evidence_ref, confirmed_by, confirmed_at
    ) VALUES (?, ?, ?, 'confirmed', 'human-confirmed-change', 'unknown', NULL, NULL, 'unknown', NULL, NULL, ?, ?, ?, ?)`)
      .run('period:uncertain', PERSON, 'Unknown', 'proof:name', 'proof:identity', ACTOR, START);
    assert.equal((await store.readPersonPeriods(PERSON))[0].effectiveFrom, null);
    assert.deepEqual(await app.confirm({ actorId: ACTOR, sessionId: 'session:synthetic' }, {
      targetPersonRef: PERSON, nickname: 'Next', evidenceRef: 'proof:next',
    }), { status: 'conflict' });
    assert.equal(raw.prepare('SELECT COUNT(*) AS count FROM community_nickname_periods WHERE person_ref = ?').get(PERSON).count, 1);
  } finally { raw.close(); }
});

test('confirmed open roster entry without a historical start supplies only the current authorized roster name', async () => {
  const { raw, db } = await setup();
  try {
    raw.prepare(`INSERT INTO community_nickname_periods (
      nickname_period_id, person_ref, nickname, status, source_kind, start_status, effective_from,
      effective_from_evidence_ref, end_status, effective_until, end_evidence_ref, evidence_ref,
      identity_link_evidence_ref, confirmed_by, confirmed_at
    ) VALUES (?, ?, ?, 'confirmed', 'roster-entry', 'unknown', NULL, NULL, 'open', NULL, NULL, ?, ?, ?, ?)`)
      .run('period:roster', PERSON, 'Confirmed Roster Nick', 'proof:name', 'proof:link', ACTOR, START);
    const periods = await new D1NicknameHistoryStore(db).readPersonPeriods(PERSON);
    const period = periods[0];
    assert.equal(period.effectiveFrom, null);
    assert.deepEqual(currentNickname(periods, PERSON, START), { status: 'unknown', reason: 'uncertain' });
    assert.equal(currentRosterNickname(periods, PERSON, START).nickname, 'Confirmed Roster Nick');
    assert.equal(currentRosterNickname(periods, PERSON, '2026-12-17T09:00:59.999Z').status, 'unknown');
    for (const invalid of [
      { ...period, status: 'disputed' }, { ...period, endStatus: 'closed', effectiveUntil: START },
      { ...period, sourceKind: 'external-observation' }, { ...period, sourceKind: 'human-confirmed-change' },
      { ...period, identityLinkEvidenceRef: null }, { ...period, evidenceRef: null }, { ...period, confirmedBy: null },
    ]) assert.equal(currentRosterNickname([invalid], PERSON, START).status, 'unknown');
    assert.equal(currentRosterNickname([period, { ...period, periodId: 'period:duplicate' }], PERSON, START).reason, 'conflict');
    const directory = new D1SteamRosterDirectory(db, references(), () => Date.parse(START));
    const access = {
      async authorizeRoster() { return { allowed: true, accessRevision: 'read-r1', fields: ['memberProfile', 'currentMadNickname'] }; },
      async authorizeProfile() { return { allowed: true, accessRevision: 'read-r1', fields: ['memberProfile', 'profileNickname'] }; },
    };
    const reads = new RosterReadApplication(access, directory, { async profile() { return { status: 'not-found' }; } });
    const listed = await reads.list({ principalId: PERSON, sessionId: 'read-session' });
    assert.equal(listed.status, 'ok');
    assert.equal(listed.value.items.find(item => item.nickname === 'Confirmed Roster Nick')?.nickname, 'Confirmed Roster Nick');
    const profile = await reads.profile({ principalId: PERSON, sessionId: 'read-session' }, 'opaque-profile-ref', { period: 'all' });
    assert.equal(profile.status, 'found');
    assert.equal(profile.value.nickname, 'Confirmed Roster Nick');
    assert.equal(raw.prepare('SELECT effective_from FROM community_nickname_periods').get().effective_from, null);
    const denied = new RosterReadApplication({
      ...access, async authorizeRoster() { return { allowed: false, accessRevision: 'denied' }; },
    }, directory, { async profile() { return { status: 'not-found' }; } });
    assert.deepEqual(await denied.list({ principalId: PERSON, sessionId: 'revoked-session' }), { status: 'restricted' });
  } finally { raw.close(); }
});

test('only MAD DAD or President may confirm, and a mid-command revoke prevents commit and output', async () => {
  const { raw, db } = await setup();
  try {
    const context = { actorId: ACTOR, sessionId: 'session:synthetic' };
    const command = { targetPersonRef: PERSON, nickname: 'Denied', evidenceRef: 'private:proof' };
    const store = new D1NicknameHistoryStore(db);
    const nonApprover = new NicknameConfirmationApplication(accessFor('Vice-President'), verifierFor(), store, () => Date.parse(START), () => 'denied-period');
    assert.deepEqual(await nonApprover.confirm(context, command), { status: 'restricted' });

    const state = { allowed: true, revision: 'access-r1' };
    const revokeDuringCommit = {
      async readPersonPeriods(personRef) { return store.readPersonPeriods(personRef); },
      async commitConfirmedPeriod(input) {
        state.allowed = false;
        return store.commitConfirmedPeriod(input);
      },
    };
    const revoked = new NicknameConfirmationApplication(accessFor('President', state), verifierFor(), revokeDuringCommit, () => Date.parse(START), () => 'revoked-period');
    assert.deepEqual(await revoked.confirm(context, command), { status: 'restricted' });
    assert.equal(raw.prepare('SELECT COUNT(*) AS count FROM community_nickname_periods').get().count, 0, 'the storage commit callback denies once authorization changes');
  } finally { raw.close(); }
});

test('roster read rechecks authorization after resolving nickname and never falls back to match-observed names', async () => {
  const { raw, db } = await setup();
  try {
    const directory = new D1SteamRosterDirectory(db, references(), () => Date.parse(START));
    const state = { allowed: true };
    const access = {
      async authorizeRoster() {
        return state.allowed ? { allowed: true, accessRevision: 'read-r1', fields: ['memberProfile', 'currentMadNickname'] } : { allowed: false, accessRevision: 'read-r2' };
      },
      async authorizeProfile() {
        return state.allowed ? { allowed: true, accessRevision: 'read-r1', fields: ['memberProfile', 'profileNickname'] } : { allowed: false, accessRevision: 'read-r2' };
      },
    };
    const profileReads = new RosterReadApplication(access, directory, { async profile() {
      return { status: 'found', fields: { nickname: 'HistoricalSnapshotNickname' } };
    } });
    const profile = await profileReads.profile({ principalId: PERSON, sessionId: 'read-session' }, 'opaque-profile-ref', { period: 'all' });
    assert.equal(profile.status, 'found');
    if (profile.status === 'found') assert.equal(profile.value.nickname, null, 'historical match observations cannot fill an unknown current nickname');

    const revokedDirectory = {
      async listMembers() {
        const snapshot = await directory.listMembers();
        state.allowed = false;
        return snapshot;
      },
      getMember: directory.getMember.bind(directory),
      profileReferenceFor: directory.profileReferenceFor.bind(directory),
      resolveProfileReference: directory.resolveProfileReference.bind(directory),
    };
    state.allowed = true;
    const revokedRead = new RosterReadApplication(access, revokedDirectory, { async profile() { return { status: 'not-found' }; } });
    assert.deepEqual(await revokedRead.list({ principalId: PERSON, sessionId: 'read-session' }), { status: 'restricted' });
  } finally { raw.close(); }
});
