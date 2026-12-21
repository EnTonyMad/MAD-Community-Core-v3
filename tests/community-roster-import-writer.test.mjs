import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createUnifiedApplicationRouter } from '../apps/api/src/application-router.ts';
import { D1RosterImportWriter } from '../modules/community/src/persistence/d1-roster-import-writer.ts';
import { convertRosterOwnerUpdate } from '../modules/community/src/persistence/roster-owner-update-converter.ts';
import { planRosterBootstrap } from '../modules/community/src/persistence/roster-bootstrap-planner.ts';
import { executeRosterBootstrapPlan } from '../modules/community/src/persistence/roster-bootstrap-executor.ts';
import { D1RosterBootstrapTargetObserver } from '../modules/community/src/persistence/d1-roster-bootstrap-observer.ts';
import { createGitHubActionsApprovalApi, createGitHubRosterBootstrapAuthorizationPort } from '../modules/community/src/persistence/github-roster-bootstrap-authorization.ts';
import { D1SteamRosterDirectory, createD1SteamCommunityReaders } from '../modules/community/src/persistence/d1-steam-readers.ts';
import { RosterReadApplication } from '../modules/community/src/roster-application.ts';

function d1Adapter(db) {
  const make = (sql, values = []) => ({
    bind: (...next) => make(sql, next),
    async first() { return db.prepare(sql).get(...values) ?? null; },
    async all() { return { success: true, results: db.prepare(sql).all(...values) }; },
    async run() {
      if (/^\s*SELECT\b/i.test(sql)) return { success: true, results: db.prepare(sql).all(...values), meta: { changes: 0 } };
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
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}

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
      confirmedAt: stamp, accountLinkRef: `steam-link:${hash(`s-${key}`).slice(0, 32)}`,
    } } : {}),
    ...(mapping ? { mapping: {
      sourceRecordId, personRef: `person:${hash(key).slice(0, 32)}`, evidenceRef: `evidence-${key}-mapping`,
      receiptRef: `receipt:${hash(`r-${key}`).slice(0, 32)}`, nicknamePeriodRef: `nickname-period:${hash(`n-${key}`).slice(0, 32)}`, confirmedBy: 'synthetic-owner-approval',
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
        return { allowed: true, scope: 'current-roster-write', sourceRef: request.sourceRef,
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

    const rejoin = candidate({ key: 'active-rejoin' });
    rejoin.periods = [
      { periodRef: 'period-rejoin-first', start: { status: 'confirmed', value: '2020-01-01', precision: 'day', evidenceRef: 'evidence-rejoin-first-start' },
        end: { status: 'confirmed', value: '2021-01-01', precision: 'day', evidenceRef: 'evidence-rejoin-first-end' }, evidenceRef: 'evidence-rejoin-first', confirmedBy: 'synthetic-owner-approval', confirmedAt: stamp },
      { periodRef: 'period-rejoin-current', start: { status: 'confirmed', value: '2023-01-01', precision: 'day', evidenceRef: 'evidence-rejoin-current-start' },
        end: { status: 'open', evidenceRef: 'evidence-rejoin-current-end' }, evidenceRef: 'evidence-rejoin-current', confirmedBy: 'synthetic-owner-approval', confirmedAt: stamp },
    ];
    const rejoinPlan = await writer.run({ sourceRef: 'fixture-source', sourceSnapshotRef: 'fixture-snapshot-revision', recordedAt: stamp,
      candidates: [rejoin], suppressions: [] });
    assert.equal(rejoinPlan.eligible, 1, 'a confirmed rejoin with a final open active period is eligible');

    const first = await writer.run(input, { mode: 'write', target });
    assert.deepEqual(first, { mode: 'write', result: 'written', eligible: 3, held: 0, suppressed: 1, written: 3 });
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM community_roster_members').get().count, 3);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM community_external_account_links').get().count, 1);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM community_membership_periods').get().count, 3);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM community_roster_import_receipts').get().count, 3);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM community_roster_import_suppressions').get().count, 1);
    assert.equal(sqlite.prepare(`SELECT start_status || '/' || end_status AS state FROM community_membership_periods WHERE person_ref = ?`).get(input.candidates[1].mapping.personRef).state, 'unknown/open');
    assert.equal(sqlite.prepare(`SELECT start_status || '/' || end_status AS state FROM community_membership_periods WHERE person_ref = ?`).get(input.candidates[2].mapping.personRef).state, 'unknown/unknown');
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
    assert.equal(sqlite.prepare('SELECT role_value FROM community_roster_members WHERE person_ref = ?').get(input.candidates[0].mapping.personRef).role_value, 'Member');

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

    const changedSuppression = structuredClone(input);
    changedSuppression.suppressions[0].recordedAt = '2026-12-20T10:01:00.000Z';
    const suppressionConflict = await writer.run(changedSuppression, { mode: 'write', target });
    assert.equal(suppressionConflict.result, 'conflict', 'a changed suppression receipt is not reported as success');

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
    assert.deepEqual(await membership.currentMembership(input.candidates[2].mapping.personRef), { status: 'inactive' });

    assert.throws(() => sqlite.prepare('UPDATE community_membership_periods SET end_status = ? WHERE person_ref = ?').run('closed', input.candidates[2].mapping.personRef), /append-only/);

    const preexisting = candidate({ key: 'preexisting-canonical' });
    const preexistingInput = { sourceRef: 'fixture-source', sourceSnapshotRef: 'fixture-snapshot-revision', recordedAt: stamp,
      candidates: [preexisting], suppressions: [] };
    const preexistingDigest = hash(canonical({ sourceRef: preexistingInput.sourceRef,
      sourceSnapshotRef: preexistingInput.sourceSnapshotRef, candidate: preexisting }));
    sqlite.prepare(`INSERT INTO community_roster_members (person_ref, revision, identity_status, membership_status, role_status, role_value)
      VALUES (?, ?, 'confirmed', 'active', 'confirmed', 'Member')`).run(preexisting.mapping.personRef, `roster-import:${preexistingDigest}`);
    const receiptOnly = await writer.run(preexistingInput, { mode: 'write', target });
    assert.equal(receiptOnly.written, 1, 'written counts receipt inserts even when canonical identity already exists');
  } finally {
    sqlite.close();
  }
});

test('owner update converter preserves unknown dates, requires explicit canonical mappings, and dry-runs against a pinned source', async () => {
  const owner = {
    decision_date: '2026-12-19',
    source: { repository: 'synthetic-owner-doc', commit: 'a'.repeat(40), path: 'private/owner.json', as_of: '2026-12-19' },
    active_members: [
      { id: 'legacy-a', canonical_nick: 'Fixture A', role: 'Member', steam_id: '76561199999999901', join_date: '2018-01-01' },
      { id: 'legacy-b', canonical_nick: 'Fixture B', role: 'Warden', steam_id: null, join_date: '2019-02-02' },
      { id: 'legacy-deleted', canonical_nick: 'Fixture D', role: 'Member', steam_id: null, join_date: '2017-03-03' },
      { id: 'owner-only', canonical_nick: 'Fixture owner-only', role: 'Member', steam_id: null, join_date: 'not-a-confirmed-date' },
    ],
    inactive_members: [
      { id: 'legacy-c', canonical_nick: 'Fixture C', role: 'Member', steam_id: '76561199999999903', join_date: '2016-04-04' },
    ],
    deletion_instruction: { legacy_member_id_sha256: hash('legacy-deleted') },
  };
  const source = { format: 'synthetic-pinned-source-v1', tables: { mad_roster: [
    { member_id: 'legacy-a', nickname: 'Fixture A', steam_id64: '76561199999999901' },
    { member_id: 'legacy-b', nickname: 'Fixture B', steam_id64: null },
    { member_id: 'legacy-c', nickname: 'Fixture C', steam_id64: '76561199999999903' },
    { member_id: 'legacy-deleted', nickname: 'Fixture D', steam_id64: null },
  ] } };
  const mapping = ['legacy-a', 'legacy-b', 'legacy-c'].map((id, index) => ({
    ownerRecordId: id, sourceRecordId: id, sourceKind: 'pinned-source', personRef: `person:fixture-owner-${id}`,
    evidenceRef: `synthetic-map-evidence-${id}`, confirmedBy: 'synthetic-owner-approval',
    receiptRef: `receipt-owner-${id}`, nicknamePeriodRef: `nickname-owner-${id}`,
    membershipPeriodRef: `membership-owner-${id}`,
    ...(index !== 1 ? { steamAccountLinkRef: `steam-owner-${id}` } : {}),
  }));
  mapping.push({ ownerRecordId: 'owner-only', sourceRecordId: 'owner-only', sourceKind: 'owner-update',
    personRef: 'person:fixture-owner-only', evidenceRef: 'synthetic-owner-person-mapping',
    confirmedBy: 'synthetic-owner-approval', receiptRef: 'receipt-owner-only',
    nicknamePeriodRef: 'nickname-owner-only', membershipPeriodRef: 'membership-owner-only' });
  const converted = await convertRosterOwnerUpdate(owner, source, {
    repository: 'EnTonyMad/MAD-Community-Core', commit: 'b'.repeat(40), path: 'snapshots/pinned/snapshot.json', sha256: 'd'.repeat(64),
  }, mapping, stamp, { fileRef: 'library-file:fixture-owner', sha256: 'c'.repeat(64) });
  assert.equal(converted.ownerRows, 5);
  assert.equal(converted.sourceMatched, 4);
  assert.equal(converted.missingSourceMatch, 1, 'owner-only entry is distinguishable from a pinned-source match');
  assert.equal(converted.missingCanonicalMapping, 1, 'only the suppressed owner row lacks a mapping');
  assert.equal(converted.input.candidates[0].periods[0].start.status, 'confirmed', 'explicit valid owner join date is preserved');
  assert.equal(converted.input.candidates[0].periods[0].start.precision, 'day');
  assert.equal(converted.input.candidates[3].periods[0].start.status, 'unknown', 'invalid/unknown owner date is not inferred');
  assert.equal(converted.input.candidates[3].mapping.personRef, 'person:fixture-owner-only', 'confirmed owner-only mapping needs no fabricated pinned row');
  assert.match(converted.input.candidates[0].sourceRecordRef, /^library-file:fixture-owner#sha256=c{64}#\//, 'candidate provenance points to the actual owner document, not the stale source pointer');
  assert.match(converted.input.sourceSnapshotRef, /snapshots\/pinned\/snapshot\.json$/, 'pinned snapshot provenance remains separate');
  assert.equal(converted.input.candidates[1].periods[0].end.status, 'open', 'current active membership is separately represented');
  assert.equal(converted.input.candidates[4].periods[0].end.status, 'unknown', 'former membership is not made current');
  const dryRun = await new D1RosterImportWriter({ prepare() { throw new Error('must stay no-I/O'); } }).run(converted.input);
  assert.deepEqual(dryRun, { mode: 'dry-run', result: 'planned', eligible: 4, held: 0, suppressed: 1, written: 0 });
});

test('owner converter distinguishes contradictory ID/Steam evidence from an absent source match', async () => {
  const owner = {
    decision_date: '2026-12-19',
    source: { repository: 'synthetic-owner-doc', commit: 'a'.repeat(40), path: 'private/owner.json', as_of: '2026-12-19' },
    active_members: [{ id: 'legacy-a', canonical_nick: 'Same nickname', role: 'Member', steam_id: '76561199999999903' }],
    inactive_members: [], deletion_instruction: {},
  };
  const source = { format: 'synthetic-pinned-source-v1', tables: { mad_roster: [
    { member_id: 'legacy-a', nickname: 'Same nickname', steam_id64: '76561199999999901' },
    { member_id: 'legacy-c', nickname: 'Same nickname', steam_id64: '76561199999999903' },
  ] } };
  const converted = await convertRosterOwnerUpdate(owner, source, {
    repository: 'EnTonyMad/MAD-Community-Core', commit: 'b'.repeat(40), path: 'snapshots/pinned/snapshot.json', sha256: 'd'.repeat(64),
  }, [{ ownerRecordId: 'legacy-a', sourceRecordId: 'legacy-a', sourceKind: 'pinned-source',
    personRef: 'person:fixture-conflict', evidenceRef: 'synthetic-map-evidence', confirmedBy: 'synthetic-owner-approval',
    receiptRef: 'receipt-conflict', nicknamePeriodRef: 'nickname-conflict', membershipPeriodRef: 'membership-conflict',
    steamAccountLinkRef: 'steam-conflict' }], stamp, { fileRef: 'library-file:fixture-owner', sha256: 'c'.repeat(64) });
  assert.equal(converted.input.candidates[0].identityStatus, 'conflicted', 'ID/Steam contradiction is not treated as no-match or merged by nickname');
  assert.equal(converted.input.candidates[0].mapping, undefined);
  assert.equal(converted.missingSourceMatch, 0, 'contradiction has its own held classification');
  const dryRun = await new D1RosterImportWriter({ prepare() { throw new Error('must stay no-I/O'); } }).run(converted.input);
  assert.equal(dryRun.held, 1);
  assert.equal(dryRun.eligible, 0);
  const steamOnly = await convertRosterOwnerUpdate({ ...owner,
    active_members: [{ id: 'owner-record-different', canonical_nick: 'Same nickname', role: 'Member', steam_id: '76561199999999903' }],
  }, source, { repository: 'EnTonyMad/MAD-Community-Core', commit: 'b'.repeat(40), path: 'snapshots/pinned/snapshot.json', sha256: 'd'.repeat(64) },
  [], stamp, { fileRef: 'library-file:fixture-owner', sha256: 'c'.repeat(64) });
  assert.equal(steamOnly.input.candidates[0].identityStatus, 'unknown', 'unique Steam match is only a source-link proposal without explicit person mapping');
  assert.equal(steamOnly.input.candidates[0].sourceRecordId, 'legacy-c');
  assert.equal(steamOnly.input.candidates[0].mapping, undefined);
  assert.equal(steamOnly.missingSourceMatch, 0, 'a unique Steam source link is distinct from an absent source match');
  const proposal = await planRosterBootstrap(steamOnly.input, steamOnly.ownerDocumentRef, steamOnly.sourceSnapshotDigest, {
    newOpaqueId: () => 'e'.repeat(32),
  });
  assert.equal(proposal.entries[0].action, 'first-allocation');
  assert.match(proposal.entries[0].steamAccountLinkRef, /^steam-link:[a-f0-9]{32}$/,
    'unconfirmed owner Steam evidence receives a proposed opaque link ref without becoming a confirmed steam mapping');
});

test('private bootstrap plan reuses opaque IDs, suppresses first, and holds conflicts without confirmation', async () => {
  const input = inputFixture();
  const conflicted = candidate({ key: 'conflicted', steam: '76561199999999950', mapping: false });
  conflicted.identityStatus = 'conflicted';
  input.candidates.push(conflicted);
  input.candidates.push(candidate({ key: 'source-collision', mapping: false }));
  input.candidates.push(candidate({ key: 'source-collision', mapping: false }));
  let generated = 0;
  const initial = await planRosterBootstrap(input, 'library-file:fixture-owner#sha256=cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc', 'dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd', {
    newOpaqueId: () => `${String(++generated).padStart(32, '0')}`,
  });
  const replay = await planRosterBootstrap(input, 'library-file:fixture-owner#sha256=cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc', 'dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd', {
    previousPlan: initial,
    newOpaqueId: () => { throw new Error('reuse must not allocate new IDs'); },
  });
  assert.deepEqual(replay.entries, initial.entries, 'reusing the private plan retains every allocated reference');
  assert.equal(initial.state, 'proposed-unconfirmed');
  assert.deepEqual(initial.requiredChecks, ['fresh-target-identity-observation', 'current-roster-write-scoped-grant']);
  assert.equal(initial.entries.find(entry => entry.sourceRecordId === 'legacy-fixture-suppressed').action, 'suppressed');
  const suppressed = initial.entries.find(entry => entry.action === 'suppressed');
  assert.equal(suppressed.personRef, undefined, 'suppressed source receives no identity allocation');
  assert.equal(initial.entries.find(entry => entry.sourceRecordId === 'legacy-fixture-conflicted').reason, 'identity-conflict');
  assert.equal(initial.entries.filter(entry => entry.sourceRecordId === 'legacy-fixture-source-collision')
    .every(entry => entry.reason === 'duplicate-source'), true);
  assert.equal(initial.entries.filter(entry => entry.state === 'proposed-unconfirmed')
    .every(entry => entry.personRef && entry.receiptRef && entry.membershipPeriodRef && entry.nicknamePeriodRef), true);
  assert.equal(initial.entries.find(entry => entry.sourceRecordId === 'legacy-fixture-active-no-steam').steamAccountLinkRef, undefined,
    'owner-only/no-Steam identity receives no Steam link reference');

  const existing = await planRosterBootstrap(inputFixture(), 'library-file:fixture-owner#sha256=cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc', 'dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd', {
    newOpaqueId: (() => { let id = 0; return () => `${String(++id).padStart(32, '0')}`; })(),
    existingIdentities: [{ sourceRecordId: 'legacy-fixture-active-steam', personRef: `person:${'f'.repeat(32)}`,
      steamSubject: '76561199999999901' }],
  });
  const linked = existing.entries.find(entry => entry.sourceRecordId === 'legacy-fixture-active-steam');
  assert.equal(linked.action, 'link-existing');
  assert.equal(linked.personRef, `person:${'f'.repeat(32)}`);
  assert.equal(linked.state, 'proposed-unconfirmed', 'existing identity evidence is still only a proposal without scoped approval');

  const conflict = await planRosterBootstrap(inputFixture(), 'library-file:fixture-owner#sha256=cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc', 'dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd', {
    newOpaqueId: () => 'a'.repeat(32),
    existingIdentities: [
      { sourceRecordId: 'legacy-fixture-active-steam', personRef: 'person:existing-a' },
      { sourceRecordId: 'other-source', personRef: 'person:existing-b', steamSubject: '76561199999999901' },
    ],
  });
  assert.equal(conflict.entries.find(entry => entry.sourceRecordId === 'legacy-fixture-active-steam').reason, 'target-conflict');

  const prior = await planRosterBootstrap(inputFixture(), 'library-file:fixture-owner#sha256=cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc', 'dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd', {
    newOpaqueId: (() => { let id = 0; return () => `${String(++id).padStart(32, '0')}`; })(),
  });
  const reservedPersonRef = prior.entries.find(entry => entry.sourceRecordId === 'legacy-fixture-active-steam').personRef;
  const occupied = await planRosterBootstrap(inputFixture(), 'library-file:fixture-owner#sha256=cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc', 'dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd', {
    previousPlan: prior,
    existingIdentities: [{ sourceRecordId: 'different-record', personRef: reservedPersonRef }],
  });
  assert.equal(occupied.entries.find(entry => entry.sourceRecordId === 'legacy-fixture-active-steam').reason,
    'existing-person-ref-collision', 'an allocated personRef already owned by another target identity is held');
});

test('bootstrap execution is bound to the approved target, requires a short scoped grant, and refuses replay', async () => {
  const sqlite = new DatabaseSync(':memory:');
  try {
    for (const name of ['0005_community_identity_reads.sql', '0011_community_nickname_periods.sql', '0022_community_membership_periods_and_roster_import.sql']) {
      sqlite.exec(await readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8'));
    }
    const db = d1Adapter(sqlite);
    const source = inputFixture();
    const ownerDocumentRef = `library-file:synthetic-owner#sha256=${'c'.repeat(64)}`;
    const sourceSnapshotDigest = 'd'.repeat(64);
    let id = 0;
    const plan = await planRosterBootstrap(source, ownerDocumentRef, sourceSnapshotDigest, {
      newOpaqueId: () => `${String(++id).padStart(32, '0')}`,
    });
    const target = { bindingName: 'DB', databaseName: 'mad-30-data-isolated', databaseId: '50d2ebda-2d58-4552-96c6-2dd7442fca1d', isolated: true };
    const now = new Date().toISOString();
    let observation = { observedAt: now, accessRevision: 'access-rev-1', complete: true,
      recoveryGateEvidenceRef: 'synthetic-recovery-gate', identities: [] };
    const targetObservation = { async observe(observedTarget) { assert.deepEqual(observedTarget, target); return observation; } };
    let calls = 0;
    const authorization = { async authorize(request) {
      calls++;
      return { allowed: true, scope: 'current-roster-write', sourceRef: request.sourceRef,
        databaseName: request.target.databaseName, databaseId: request.target.databaseId,
        accessRevision: observation.accessRevision, expiresAt: new Date(Date.parse(now) + 60_000).toISOString(), actorRef: 'synthetic-approver',
        bootstrapContext: request.bootstrapContext };
    } };
    const args = { db, source, plan, ownerDocumentRef, sourceSnapshotDigest, target, targetObservation, authorization, now };
    assert.deepEqual(await executeRosterBootstrapPlan(args), { result: 'dry-run', eligible: 3, held: 0, suppressed: 1, written: 0 });
    assert.equal(calls, 0, 'the default operator mode is no-write and does not ask for a write grant');
    assert.equal((await executeRosterBootstrapPlan({ ...args, mode: 'write', authorization: { async authorize() { return { allowed: false }; } } })).result, 'denied');
    const expiredGrant = await executeRosterBootstrapPlan({ ...args, mode: 'write', authorization: { async authorize(request) {
      return { allowed: true, scope: 'current-roster-write', sourceRef: request.sourceRef,
        databaseName: target.databaseName, databaseId: target.databaseId, accessRevision: observation.accessRevision,
        expiresAt: '2000-01-01T00:00:00.000Z', actorRef: 'synthetic-approver', bootstrapContext: request.bootstrapContext };
    } } });
    assert.equal(expiredGrant.result, 'denied', 'an expired grant is rejected at the write boundary');
    const overlongGrant = await executeRosterBootstrapPlan({ ...args, mode: 'write', authorization: { async authorize(request) {
      return { allowed: true, scope: 'current-roster-write', sourceRef: request.sourceRef,
        databaseName: target.databaseName, databaseId: target.databaseId, accessRevision: observation.accessRevision,
        expiresAt: new Date(Date.parse(now) + 5 * 60_000 + 1).toISOString(), actorRef: 'synthetic-approver', bootstrapContext: request.bootstrapContext };
    } } });
    assert.equal(overlongGrant.result, 'denied', 'a grant longer than five minutes is rejected');
    const wrongTarget = await executeRosterBootstrapPlan({ ...args, target: { ...target, databaseId: 'another-d1' }, mode: 'write' });
    assert.equal(wrongTarget.result, 'stale', 'a different D1 identity is rejected before authorization');
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM community_roster_members').get().count, 0);
    observation = { ...observation, observedAt: '2026-12-20T09:00:00.000Z' };
    assert.equal((await executeRosterBootstrapPlan(args)).result, 'stale');
    observation = { ...observation, observedAt: now, identities: [] };
    assert.equal((await executeRosterBootstrapPlan({ ...args, sourceSnapshotDigest: 'e'.repeat(64) })).result, 'stale');
    assert.equal((await executeRosterBootstrapPlan({ ...args, plan: { ...plan, planDigest: '0'.repeat(64) } })).result, 'stale');
    observation = { ...observation, identities: [{ sourceRecordId: 'legacy-fixture-active-steam', personRef: `person:${'f'.repeat(32)}`, steamSubject: '76561199999999901' }] };
    assert.equal((await executeRosterBootstrapPlan(args)).result, 'conflict', 'a newly observed foreign source/Steam target blocks the stale allocation');
    observation = { ...observation, identities: [] };
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM community_roster_members').get().count, 0);
    const lateFailureDb = { prepare: db.prepare, async batch(statements) {
      return db.batch([...statements.slice(0, -1), db.prepare('INSERT INTO missing_bootstrap_table (value) VALUES (1)')]);
    } };
    const lateFailure = await executeRosterBootstrapPlan({ ...args, db: lateFailureDb, mode: 'write' });
    assert.equal(lateFailure.result, 'denied', 'a late batch error does not report a successful bootstrap');
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM community_roster_members').get().count, 0,
      'the transactional batch rolls back earlier member inserts after a late error');
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM community_roster_import_receipts').get().count, 0,
      'the late failure leaves no bootstrap receipt');
    const first = await executeRosterBootstrapPlan({ ...args, mode: 'write' });
    assert.deepEqual(first, { result: 'written', eligible: 3, held: 0, suppressed: 1, written: 3 });
    const activeSteam = plan.entries.find(entry => entry.sourceRecordId === 'legacy-fixture-active-steam');
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM community_external_account_links WHERE person_ref = ? AND account_link_id = ?')
      .get(activeSteam.personRef, activeSteam.steamAccountLinkRef).count, 1, 'the planned Steam link uses the same canonical personRef');
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM community_membership_periods WHERE person_ref = ?')
      .get(activeSteam.personRef).count, 1, 'membership history uses that same canonical personRef');
    assert.equal((await createD1SteamCommunityReaders(db).memberships.currentMembership(activeSteam.personRef)).status, 'active',
      'the existing D1 API reader sees the executed canonical membership');
    const replayObservation = { ...observation, identities: source.candidates.filter(candidate => candidate.sourceRecordId !== 'legacy-fixture-suppressed')
      .flatMap(candidate => { const entry = plan.entries.find(item => item.sourceRecordRef === candidate.sourceRecordRef); return [{
        sourceRecordId: candidate.sourceRecordId, personRef: entry.personRef,
        ...(candidate.steam ? { steamSubject: candidate.steam.subject } : {}),
      }, { sourceRecordId: '', personRef: entry.personRef, receiptRef: entry.receiptRef }]; }) };
    observation = replayObservation;
    const replay = await executeRosterBootstrapPlan({ ...args, mode: 'write' });
    assert.deepEqual(replay, { result: 'replay', eligible: 0, held: 0, suppressed: 0, written: 0 });
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM community_roster_members').get().count, 3);
    assert.equal(calls, 2, 'a replay is refused before obtaining another write grant');
    const { now: _fixedNow, ...runtimeArgs } = args;
    const movingObserver = { async observe() {
      await new Promise(resolve => setTimeout(resolve, 15));
      return { observedAt: new Date().toISOString(), accessRevision: 'runtime-revision', complete: true,
        recoveryGateEvidenceRef: 'runtime-recovery', identities: [] };
    } };
    const movingTime = await executeRosterBootstrapPlan({ ...runtimeArgs, targetObservation: movingObserver });
    assert.equal(movingTime.result, 'dry-run', 'a fresh observation timestamp obtained after async reads is not compared to a pre-read clock');
  } finally { sqlite.close(); }
});

test('private D1 observer distinguishes verified empty, complete identities, and unavailable or foreign targets', async () => {
  const sqlite = new DatabaseSync(':memory:');
  try {
    for (const name of ['0005_community_identity_reads.sql', '0011_community_nickname_periods.sql', '0022_community_membership_periods_and_roster_import.sql']) {
      sqlite.exec(await readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8'));
    }
    const db = d1Adapter(sqlite);
    const target = { bindingName: 'DB', databaseName: 'mad-30-data-isolated', databaseId: 'synthetic-observer-d1', isolated: true };
    let foreignId = false;
    const gate = { async verify({ target: requested }) { return { allowed: true,
      databaseName: requested.databaseName, databaseId: foreignId ? 'another-d1' : requested.databaseId,
      accessRevision: 'synthetic-read-revision', expiresAt: '2030-01-01T00:00:00.000Z',
      recoveryGateEvidenceRef: 'synthetic-recovery-checkpoint' }; } };
    const observer = new D1RosterBootstrapTargetObserver(db, gate, () => stamp);
    const empty = await observer.observe(target);
    assert.equal(empty.complete, true);
    assert.equal(empty.identities.length, 0, 'only verified, fully read empty D1 yields an empty identity set');
    assert.ok(empty.recoveryGateEvidenceRef);

    const source = inputFixture();
    const writer = new D1RosterImportWriter(db, { async authorize(request) { return { allowed: true,
      scope: 'current-roster-write', sourceRef: request.sourceRef, databaseName: target.databaseName,
      databaseId: target.databaseId, accessRevision: 'synthetic-write-revision', expiresAt: '2030-01-01T00:00:00.000Z' }; } });
    await writer.run(source, { mode: 'write', target });
    const observed = await observer.observe(target);
    const activeSteam = source.candidates[0];
    assert.ok(observed.identities.some(identity => identity.sourceRecordRef === activeSteam.sourceRecordRef));
    assert.ok(observed.identities.some(identity => identity.steamSubject === activeSteam.steam.subject));
    assert.ok(observed.identities.some(identity => identity.receiptRef === source.candidates[0].mapping.receiptRef));
    assert.equal(new Set(observed.identities.map(identity => identity.personRef)).size, 3);

    foreignId = true;
    await assert.rejects(() => observer.observe(target), /Target observation unauthorized/);
    foreignId = false;
    await assert.rejects(() => observer.observe({ ...target, databaseName: 'production' }), /Target observation unavailable/);
    const incomplete = new D1RosterBootstrapTargetObserver({ prepare: db.prepare, async batch() { return []; } }, gate, () => stamp);
    await assert.rejects(() => incomplete.observe(target), /Target observation incomplete/);
    const failedBatch = new D1RosterBootstrapTargetObserver({ prepare: db.prepare,
      async batch() { return Array.from({ length: 7 }, () => ({ success: false, results: [] })); } }, gate, () => stamp);
    await assert.rejects(() => failedBatch.observe(target), /Target observation incomplete/);
  } finally { sqlite.close(); }
});

test('bootstrap batch rolls back every row when a receipt is skipped by a late suppression', async () => {
  const sqlite = new DatabaseSync(':memory:');
  try {
    for (const name of ['0005_community_identity_reads.sql', '0011_community_nickname_periods.sql', '0022_community_membership_periods_and_roster_import.sql']) {
      sqlite.exec(await readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8'));
    }
    const db = d1Adapter(sqlite);
    const source = inputFixture();
    source.candidates[0].suppressionSourceIds = [source.candidates[0].sourceRecordId];
    const ownerDocumentRef = `library-file:synthetic-owner#sha256=${'c'.repeat(64)}`;
    const sourceSnapshotDigest = 'd'.repeat(64);
    let id = 0;
    const plan = await planRosterBootstrap(source, ownerDocumentRef, sourceSnapshotDigest, {
      newOpaqueId: () => `${String(++id).padStart(32, '0')}`,
    });
    const target = { bindingName: 'DB', databaseName: 'mad-30-data-isolated', databaseId: '50d2ebda-2d58-4552-96c6-2dd7442fca1d', isolated: true };
    const now = new Date().toISOString();
    const observation = { observedAt: now, accessRevision: 'synthetic-revision', complete: true,
      recoveryGateEvidenceRef: 'synthetic-recovery', identities: [] };
    const targetObservation = { async observe() { return observation; } };
    const authorization = { async authorize(request) { return { allowed: true, scope: 'current-roster-write',
      sourceRef: request.sourceRef, databaseName: target.databaseName, databaseId: target.databaseId,
      accessRevision: observation.accessRevision, expiresAt: new Date(Date.parse(now) + 60_000).toISOString(),
      actorRef: 'synthetic-approver', bootstrapContext: request.bootstrapContext }; } };
    const racingDb = { prepare: db.prepare, async batch(statements) {
      const first = source.candidates[0];
      db.prepare(`INSERT INTO community_roster_import_suppressions
        (suppression_ref, digest_kind, subject_digest, source_ref, evidence_ref, recorded_by, recorded_at)
        VALUES (?, 'legacy-source-id', ?, ?, ?, 'synthetic-race', ?)`)
        .bind('synthetic-late-suppression', hash(first.sourceRecordId), source.sourceRef, 'synthetic-race-evidence', now).run();
      return db.batch(statements);
    } };
    const result = await executeRosterBootstrapPlan({ db: racingDb, source, plan, ownerDocumentRef,
      sourceSnapshotDigest, target, targetObservation, authorization, mode: 'write', now });
    assert.notEqual(result.result, 'written', 'the incomplete receipt set is rejected within the D1 batch');
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM community_roster_members').get().count, 0,
      'all earlier member writes roll back with the missing receipt');
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM community_roster_import_receipts').get().count, 0,
      'no partial receipt set is committed');
  } finally { sqlite.close(); }
});

test('GitHub bootstrap authorization requires API owner approval and a separately consumed exact private grant', async () => {
  const now = Date.parse('2026-12-21T21:00:00.000Z');
  const runId = 50900000001;
  const sha = 'a'.repeat(40);
  const ref = 'feat/mad-unified-application-a';
  const workflowPath = '.github/workflows/roster-bootstrap-operator.yml';
  const environmentName = 'mad-30-preview';
  const target = { bindingName: 'DB', databaseName: 'mad-30-data-isolated', databaseId: '50d2ebda-2d58-4552-96c6-2dd7442fca1d', isolated: true };
  const context = { planDigest: 'b'.repeat(64), ownerDocumentDigest: 'c'.repeat(64),
    sourceSnapshotDigest: 'd'.repeat(64), targetObservationDigest: 'e'.repeat(64) };
  const request = { target, sourceRef: 'synthetic-source', candidateCount: 2, accessRevision: 'synthetic-access-revision', bootstrapContext: context };
  let run = { id: runId, event: 'workflow_dispatch', status: 'in_progress', head_branch: ref, head_sha: sha,
    path: `${workflowPath}@refs/heads/${ref}`, head_repository: { full_name: 'EnTonyMad/MAD-Community-Core-v3' },
    actor: { id: 171423972 } };
  let approvals = [{ state: 'approved', user: { id: 171423972 }, environments: [{ name: environmentName,
    reviewers: [{ type: 'User', reviewer: { id: 171423972 }, state: 'approved' }] }] }];
  let consumed = false;
  let policyEnabled = true;
  const policy = { grantId: 'synthetic-single-use', scope: 'current-roster-write', runId, ref, sha, workflowPath, environmentName,
    sourceRef: request.sourceRef, candidateCount: request.candidateCount, target, accessRevision: request.accessRevision,
    bootstrapContext: context, expiresAt: new Date(now + 60_000).toISOString() };
  const grants = { async find(input) {
    assert.deepEqual(input, { ...request, runId, ref, sha, environmentName });
    return policyEnabled ? policy : null;
  }, async consume(grantId) { assert.equal(grantId, policy.grantId); if (consumed) return false; consumed = true; return true; } };
  let githubApiCalls = 0;
  const github = { async getRun(id) { githubApiCalls++; assert.equal(id, runId); return run; },
    async getApprovals(id) { githubApiCalls++; assert.equal(id, runId); return approvals; } };
  const config = { runId, ref, sha, workflowPath, environmentName, grants, github, now: () => now };
  const authorized = await createGitHubRosterBootstrapAuthorizationPort(config).authorize(request);
  assert.equal(authorized.allowed, true);
  if (authorized.allowed) {
    assert.equal(authorized.scope, 'current-roster-write');
    assert.equal(authorized.actorRef, 'github-user:171423972');
    assert.equal(authorized.databaseId, target.databaseId);
    assert.equal(authorized.accessRevision, request.accessRevision);
  }
  assert.equal(githubApiCalls, 2, 'run identity and reviewer decision are fetched independently from GitHub');
  const replay = await createGitHubRosterBootstrapAuthorizationPort(config).authorize(request);
  assert.equal(replay.allowed, false, 'a consumed trusted grant cannot be issued twice');

  consumed = false;
  run = { ...run, actor: { id: 171423972 } };
  approvals = [];
  assert.equal((await createGitHubRosterBootstrapAuthorizationPort(config).authorize(request)).allowed, false,
    'the owner being the run actor without an approval is denied');
  approvals = [{ state: 'approved', user: { id: 123 }, environments: [{ name: environmentName,
    reviewers: [{ reviewer: { id: 171423972 }, state: 'approved' }] }] }];
  assert.equal((await createGitHubRosterBootstrapAuthorizationPort(config).authorize(request)).allowed, false,
    'approval by a different immutable account ID is denied');
  approvals = [{ state: 'approved', user: { id: 171423972 }, environments: [{ name: 'other-environment', reviewers: [] }] }];
  assert.equal((await createGitHubRosterBootstrapAuthorizationPort(config).authorize(request)).allowed, false,
    'approval for a different environment is denied');
  approvals = [{ state: 'approved', user: { id: 171423972 }, environments: [{ name: environmentName,
    state: 'approved', reviewers: [{ reviewer: { id: 171423972 }, state: 'approved' }] }] }];
  run = { ...run, event: 'pull_request' };
  assert.equal((await createGitHubRosterBootstrapAuthorizationPort(config).authorize(request)).allowed, false,
    'PR-triggered runs cannot authorize roster writes');
  run = { ...run, event: 'workflow_dispatch', head_sha: 'f'.repeat(40) };
  assert.equal((await createGitHubRosterBootstrapAuthorizationPort(config).authorize(request)).allowed, false,
    'a different run SHA is denied');
  run = { ...run, head_sha: sha };
  policyEnabled = false;
  assert.equal((await createGitHubRosterBootstrapAuthorizationPort(config).authorize(request)).allowed, false,
    'the GitHub approval alone cannot synthesize the private digest-bound grant');
  policyEnabled = true;
  policy.expiresAt = new Date(now - 1).toISOString();
  assert.equal((await createGitHubRosterBootstrapAuthorizationPort(config).authorize(request)).allowed, false,
    'an expired private grant is denied even with an owner approval');
  policy.expiresAt = new Date(now + 60_000).toISOString();
  policy.scope = 'other-scope';
  assert.equal((await createGitHubRosterBootstrapAuthorizationPort(config).authorize(request)).allowed, false,
    'a private grant with a different scope is denied');
  policy.scope = 'current-roster-write';

  const urls = [];
  const api = createGitHubActionsApprovalApi('synthetic-token', async (url, init) => {
    urls.push(String(url));
    assert.equal(init.method, 'GET');
    assert.equal(init.cache, 'no-store');
    assert.equal(init.headers.authorization, 'Bearer synthetic-token');
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  });
  await api.getRun(runId);
  await api.getApprovals(runId);
  assert.deepEqual(urls, [
    `https://api.github.com/repos/EnTonyMad/MAD-Community-Core-v3/actions/runs/${runId}`,
    `https://api.github.com/repos/EnTonyMad/MAD-Community-Core-v3/actions/runs/${runId}/approvals`,
  ]);
});

test('suppression aliases block owner-source IDs even when the canonical pinned source ID differs', async () => {
  const item = candidate({ key: 'owner-alias' });
  item.suppressionSourceIds = ['owner-record-alias'];
  const input = { sourceRef: 'fixture-source', sourceSnapshotRef: 'fixture-snapshot', recordedAt: stamp,
    candidates: [item], suppressions: [{ suppressionRef: 'suppression-owner-alias', digestKind: 'legacy-source-id',
      subjectDigest: hash('owner-record-alias'), sourceRef: 'fixture-source', evidenceRef: 'fixture-owner-evidence',
      recordedBy: 'fixture-approver', recordedAt: stamp }] };
  const dryRun = await new D1RosterImportWriter({ prepare() { throw new Error('must stay no-I/O'); } }).run(input);
  assert.deepEqual(dryRun, { mode: 'dry-run', result: 'planned', eligible: 0, held: 0, suppressed: 1, written: 0 });
  const planned = await planRosterBootstrap(input, 'library-file:fixture-owner#sha256=cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc', 'dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd', { newOpaqueId: () => 'c'.repeat(32) });
  assert.equal(planned.entries[0].action, 'suppressed');
  assert.equal(planned.entries[0].personRef, undefined);
  const steamOnly = candidate({ key: 'owner-steam-alias', mapping: false });
  steamOnly.suppressionSteamSubjects = ['76561199999999977'];
  const steamInput = { sourceRef: 'fixture-source', sourceSnapshotRef: 'fixture-snapshot', recordedAt: stamp,
    candidates: [steamOnly], suppressions: [{ suppressionRef: 'suppression-owner-steam', digestKind: 'steam-id64',
      subjectDigest: hash('76561199999999977'), sourceRef: 'fixture-source', evidenceRef: 'fixture-owner-evidence',
      recordedBy: 'fixture-approver', recordedAt: stamp }] };
  assert.equal((await new D1RosterImportWriter({ prepare() { throw new Error('must stay no-I/O'); } }).run(steamInput)).suppressed, 1,
    'Steam suppression is applied before an unconfirmed account link exists');
  assert.equal((await planRosterBootstrap(steamInput, 'library-file:fixture-owner#sha256=cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc', 'dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd', { newOpaqueId: () => 'b'.repeat(32) })).entries[0].action,
    'suppressed');
});
