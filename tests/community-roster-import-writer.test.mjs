import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createUnifiedApplicationRouter } from '../apps/api/src/application-router.ts';
import { D1RosterImportWriter } from '../modules/community/src/persistence/d1-roster-import-writer.ts';
import { D1SteamRosterDirectory, createD1SteamCommunityReaders } from '../modules/community/src/persistence/d1-steam-readers.ts';
import { RosterReadApplication } from '../modules/community/src/roster-application.ts';

function d1Adapter(db) {
  const make = (sql, values = []) => ({
    bind: (...next) => make(sql, next),
    async first() { return db.prepare(sql).get(...values) ?? null; },
    async all() { return { success: true, results: db.prepare(sql).all(...values) }; },
    async run() {
      const result = db.prepare(sql).run(...values);
      return { success: true, meta: { changes: Number(result.changes) } };
    },
  });
  return {
    prepare: sql => make(sql),
    async batch(statements) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const results = [];
        for (const statement of statements) results.push(await statement.run());
        db.exec('COMMIT');
        return results;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

const hash = value => createHash('sha256').update(value, 'utf8').digest('hex');
const stamp = '2026-12-20T10:00:00.000Z';

function candidate({ key, role = 'Member', membership = 'active', steam = null, start = null, end = null, mapping = true }) {
  const sourceRecordId = `legacy-fixture-${key}`;
  const periodStart = start === 'unknown'
    ? { status: 'unknown', evidenceRef: `evidence-${key}-start` }
    : { status: 'confirmed', value: start ?? '2024-04-10', precision: 'day', evidenceRef: `evidence-${key}-start` };
  const periodEnd = end === 'unknown'
    ? { status: 'unknown', evidenceRef: `evidence-${key}-end` }
    : membership === 'active'
      ? { status: 'open', evidenceRef: `evidence-${key}-current` }
      : { status: 'confirmed', value: end ?? '2025-08-20', precision: 'day', evidenceRef: `evidence-${key}-end` };
  return {
    sourceRecordRef: `source-record-${key}`,
    sourceRecordId,
    identityStatus: 'confirmed',
    identityEvidenceRef: `evidence-${key}-identity`,
    currentMembership: membership,
    membershipEvidenceRef: `evidence-${key}-membership`,
    role,
    roleEvidenceRef: `evidence-${key}-role`,
    nickname: `Fixture ${key}`,
    nicknameEvidenceRef: `evidence-${key}-nickname`,
    nicknameConfirmedAt: stamp,
    periods: [{
      periodRef: `period-${key}-1`, start: periodStart, end: periodEnd,
      evidenceRef: `evidence-${key}-period`, confirmedBy: 'synthetic-owner-approval', confirmedAt: stamp,
    }],
    ...(steam ? { steam: {
      subject: steam, evidenceRef: `evidence-${key}-steam`, confirmedBy: 'synthetic-owner-approval',
      confirmedAt: stamp, accountLinkRef: `account-link-${key}`,
    } } : {}),
    ...(mapping ? { mapping: {
      sourceRecordId, personRef: `person:fixture-${key}`, evidenceRef: `evidence-${key}-mapping`,
      receiptRef: `receipt-${key}`, nicknamePeriodRef: `nickname-period-${key}`, confirmedBy: 'synthetic-owner-approval',
    } } : {}),
  };
}

function inputFixture() {
  const suppressed = candidate({ key: 'suppressed', steam: '76561199999999990', mapping: false });
  const suppression = {
    suppressionRef: 'suppression-fixture-1', digestKind: 'legacy-source-id',
    subjectDigest: hash(suppressed.sourceRecordId), sourceRef: 'fixture-source-snapshot',
    evidenceRef: 'evidence-fixture-suppression', recordedBy: 'synthetic-owner-approval', recordedAt: stamp,
  };
  return {
    sourceRef: 'fixture-source', sourceSnapshotRef: 'fixture-snapshot-revision', recordedAt: stamp,
    candidates: [
      candidate({ key: 'active-steam', steam: '76561199999999901' }),
      candidate({ key: 'active-no-steam', role: 'Warden', start: 'unknown' }),
      candidate({ key: 'former', membership: 'former', start: 'unknown', end: 'unknown' }),
      suppressed,
    ],
    suppressions: [suppression],
  };
}

test('offline roster writer migrates, suppresses before mapping, appends periods, replays idempotently, conflicts atomically, and reads the existing API', async () => {
  const sqlite = new DatabaseSync(':memory:');
  try {
    for (const name of ['0005_community_identity_reads.sql', '0011_community_nickname_periods.sql', '0022_community_membership_periods_and_roster_import.sql']) {
      sqlite.exec(await readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8'));
    }
    const db = d1Adapter(sqlite);
    const input = inputFixture();
    const target = { bindingName: 'DB', databaseName: 'mad-30-data-isolated', databaseId: 'synthetic-isolated-d1', isolated: true };
    const authorization = {
      async authorize(request) {
        return { allowed: true, scope: 'current-roster-import', sourceRef: request.sourceRef,
          databaseName: request.target.databaseName, databaseId: request.target.databaseId,
          accessRevision: 'synthetic-access-revision', expiresAt: '2030-01-01T00:00:00.000Z' };
      },
    };
    const writer = new D1RosterImportWriter(db, authorization);
    const dryRun = await writer.run(input);
    assert.deepEqual(dryRun, { mode: 'dry-run', result: 'planned', eligible: 3, held: 0, suppressed: 1, written: 0 });
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM community_roster_members').get().count, 0, 'default invocation is no-write');
    const denied = await new D1RosterImportWriter(db).run(input, { mode: 'write', target });
    assert.equal(denied.result, 'unauthorized');
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM community_roster_members').get().count, 0, 'write needs a scoped authorizer');

    const first = await writer.run(input, { mode: 'write', target });
    assert.deepEqual(first, { mode: 'write', result: 'written', eligible: 3, held: 0, suppressed: 1, written: 3 });
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM community_roster_members').get().count, 3);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM community_external_account_links').get().count, 1);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM community_membership_periods').get().count, 3);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM community_roster_import_receipts').get().count, 3);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM community_roster_import_suppressions').get().count, 1);
    assert.equal(sqlite.prepare(`SELECT start_status || '/' || end_status AS state FROM community_membership_periods WHERE person_ref = 'person:fixture-active-no-steam'`).get().state, 'unknown/open');
    assert.equal(sqlite.prepare(`SELECT start_status || '/' || end_status AS state FROM community_membership_periods WHERE person_ref = 'person:fixture-former'`).get().state, 'unknown/unknown');
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS count FROM community_roster_import_receipts WHERE source_record_ref = ?`).get(input.candidates[3].sourceRecordRef).count, 0,
      'a suppressed source is excluded before requiring or applying a canonical mapping');

    const replay = await writer.run(input, { mode: 'write', target });
    assert.equal(replay.result, 'written');
    assert.equal(replay.written, 0, 'same payload replay is idempotent');
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM community_roster_members').get().count, 3);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM community_membership_periods').get().count, 3);

    const changed = structuredClone(input);
    changed.candidates[0].role = 'Warden';
    const conflict = await writer.run(changed, { mode: 'write', target });
    assert.equal(conflict.result, 'conflict', 'same receipt with a changed payload is rejected');
    assert.equal(sqlite.prepare(`SELECT role_value FROM community_roster_members WHERE person_ref = 'person:fixture-active-steam'`).get().role_value, 'Member');

    const rollbackInput = structuredClone(input);
    rollbackInput.candidates = [
      rollbackInput.candidates[0],
      candidate({ key: 'must-rollback' }),
      { ...rollbackInput.candidates[2], role: 'Warden' },
      rollbackInput.candidates[1],
      rollbackInput.candidates[3],
    ];
    const rollback = await writer.run(rollbackInput, { mode: 'write', target });
    assert.equal(rollback.result, 'conflict');
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS count FROM community_roster_members WHERE person_ref = 'person:fixture-must-rollback'`).get().count, 0,
      'a later payload conflict rolls back earlier rows in the same D1 batch');
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM community_roster_members').get().count, 3);

    const refs = new Map();
    const directory = new D1SteamRosterDirectory(db, {
      async profileReferenceFor(personRef) {
        if (!refs.has(personRef)) refs.set(personRef, `opaque-profile-${refs.size + 1}`);
        return refs.get(personRef);
      },
      async resolveProfileReference(profileRef) { return [...refs].find(([, ref]) => ref === profileRef)?.[0] ?? null; },
    }, () => Date.parse(stamp));
    const access = {
      async authorizeRoster() { return { allowed: true, accessRevision: 'synthetic-r1', fields: ['memberProfile', 'currentMadNickname', 'organizationRole'] }; },
      async authorizeProfile() { return { allowed: false, accessRevision: 'synthetic-r1' }; },
    };
    const api = createUnifiedApplicationRouter({ roster: {
      application: new RosterReadApplication(access, directory, { async profile() { return { status: 'not-found' }; } }),
      async resolvePrincipal(request) { return request.headers.get('cookie') === 'synthetic=ok' ? { principalId: 'synthetic-member', sessionId: 'synthetic-session' } : null; },
    } });
    const response = await api.fetch(new Request('https://local.test/api/roster', { headers: { cookie: 'synthetic=ok' } }));
    assert.equal(response.status, 200);
    const roster = await response.json();
    assert.equal(roster.items.length, 2, 'existing roster API exposes active members only');
    assert.ok(roster.items.some(item => item.nickname === 'Fixture active-no-steam' && item.role === 'Warden'));
    assert.ok(roster.items.some(item => item.nickname === 'Fixture active-steam'));
    assert.doesNotMatch(JSON.stringify(roster), /person:fixture|legacy-fixture|765611999999999/);
    const membership = createD1SteamCommunityReaders(db).memberships;
    assert.deepEqual(await membership.currentMembership('person:fixture-former'), { status: 'inactive' });

    assert.throws(() => sqlite.prepare(`UPDATE community_membership_periods SET end_status = 'closed' WHERE person_ref = 'person:fixture-former'`).run(), /append-only/);
  } finally {
    sqlite.close();
  }
});
