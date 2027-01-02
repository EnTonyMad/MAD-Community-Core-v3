import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFile } from 'node:fs/promises';
import { createCloudflareApiWorker, createD1SteamAccessComposition } from '../apps/api/src/index.ts';
import { createD1SteamCommunityReaders } from '../modules/community/src/persistence/d1-steam-readers.ts';
import { createMatchReadHttpAdapter } from '../apps/api/src/matches-read-adapter.ts';
import { MatchReadApplication, canonicalMatchRecencyKey } from '../modules/matches/src/application.ts';

const now = Date.parse('2026-12-15T19:42:00.000Z');
const subject = '76561198000000000';
const person = 'person:perf02-synthetic';

function d1Adapter(db, stats = { canonicalSnapshots: 0, profileReads: 0 }) {
  return {
    async batch(statements) { return Promise.all(statements.map(statement => statement.run())); },
    prepare(query) {
      let values = [];
      const statement = {
        bind(...next) { values = next; return statement; },
        async first() { return db.prepare(query).get(...values) ?? null; },
        async all() {
          if (/FROM state LEFT JOIN match_canonical_records AS match/.test(query)) stats.canonicalSnapshots += 1;
          if (/FROM match_participations AS participation\s+JOIN match_canonical_records AS match/.test(query)) stats.profileReads = (stats.profileReads ?? 0) + 1;
          return { success: true, results: db.prepare(query).all(...values) };
        },
        async run() { const result = db.prepare(query).run(...values); return { success: true, meta: { changes: Number(result.changes) } }; },
      };
      return statement;
    },
  };
}

async function makeD1() {
  const db = new DatabaseSync(':memory:');
  for (const name of [
    '0001_foundation_event_receipts.sql', '0002_matches_d1_core.sql', '0003_matches_read_view_revision.sql',
    '0004_identity_sessions.sql', '0005_community_identity_reads.sql', '0010_community_lobby_play_intents.sql',
    '0011_community_nickname_periods.sql', '0012_community_charter_revisions.sql', '0013_community_media_items.sql',
    '0014_community_assembly_threads.sql', '0015_community_chronicle_entries.sql', '0016_community_admin_controls.sql',
    '0017_community_lobby_invitations.sql', '0018_community_achievements.sql', '0019_community_remediation_guards.sql',
    '0020_community_ag05_security_remediation.sql', '0021_match_read_cursor_filter_scope.sql',
  ]) db.exec(await readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8'));
  db.prepare(`INSERT INTO community_external_account_links (
    account_link_id, provider, subject, person_ref, status, evidence_ref, confirmed_by, valid_from, valid_until
  ) VALUES (?, 'steam', ?, ?, 'confirmed', ?, ?, ?, NULL)`).run(
    'link:perf02-synthetic', subject, person, 'evidence:perf02-synthetic', 'person:synthetic-confirmer', '2026-12-01T00:00:00.000Z',
  );
  db.prepare(`INSERT INTO community_roster_members (person_ref, revision, identity_status, membership_status, role_status, role_value)
    VALUES (?, 'roster-r1', 'confirmed', 'active', 'confirmed', 'Member')`).run(person);
  return db;
}

test('conditional summary skips the canonical snapshot only for a stable session, scope, roster and access guard', async () => {
  const state = { gateOpen: true, accessRevision: 'access-r1', rosterFingerprint: 'roster-r1', viewRevision: 'view-r1' };
  let snapshots = 0;
  const repository = {
    async readCanonicalSnapshot() { snapshots += 1; return { viewRevision: state.viewRevision, items: [] }; },
    async readCanonicalViewRevision() { return state.viewRevision; },
  };
  const access = {
    async authorizeList() { return state.gateOpen ? { allowed: true, accessRevision: state.accessRevision, fields: ['result', 'completeness', 'playerStatistics', 'matchDate'] } : { allowed: false, accessRevision: 'gate-locked' }; },
    async authorizeCard() { throw new Error('empty snapshot has no card reads'); },
  };
  const guard = {
    async snapshot(context, input) {
      if (!state.gateOpen) return null;
      return `\"guard-${JSON.stringify([context.principalId, context.sessionId, state.accessRevision, state.rosterFingerprint, state.viewRevision, input.period, input.scope, input.from ?? null, input.to ?? null])}\"`;
    },
  };
  const app = new MatchReadApplication(access, repository, undefined, guard);
  const router = createMatchReadHttpAdapter(app, async request => ({ principalId: 'principal-synthetic', sessionId: request.headers.get('cookie') === 'session=two' ? 'session-two' : 'session-one' }));
  const get = (query = 'period=all&scope=all', etag, cookie = 'session=one') => router.request(`/matches/summary?${query}`, { headers: { cookie, ...(etag ? { 'if-none-match': etag } : {}) } });

  const first = await get();
  assert.equal(first.status, 200);
  const etag = first.headers.get('etag');
  assert.ok(etag);
  assert.equal(snapshots, 1, 'the initial 200 computes one full canonical snapshot');
  const unchanged = await get('period=all&scope=all', etag);
  assert.equal(unchanged.status, 304);
  assert.equal(snapshots, 1, 'stable guard returns 304 without another full canonical snapshot');

  for (const mutate of [
    () => { state.rosterFingerprint = 'roster-restricted'; },
    () => { state.viewRevision = 'view-r2'; },
    () => { state.accessRevision = 'access-r2'; },
  ]) {
    mutate();
    const changed = await get('period=all&scope=all', etag);
    assert.equal(changed.status, 200, 'a changed guard cannot reuse a prior validator');
    assert.notEqual(changed.headers.get('etag'), etag);
  }
  const changedScope = await get('period=all&scope=strict', etag);
  assert.equal(changedScope.status, 200, 'scope is part of the validator');
  const changedSession = await get('period=all&scope=all', etag, 'session=two');
  assert.equal(changedSession.status, 200, 'trusted session identity is part of the validator');
  const beforeDenied = snapshots;
  state.gateOpen = false;
  const denied = await get('period=all&scope=all', etag);
  assert.equal(denied.status, 403, 'a closed recovery gate fails closed instead of returning 304');
  assert.equal(snapshots, beforeDenied, 'denial does not read the canonical archive');

  state.gateOpen = true;
  const fallback = new MatchReadApplication(access, repository);
  const fallbackRouter = createMatchReadHttpAdapter(fallback, async () => ({ principalId: 'principal-synthetic', sessionId: 'session-one' }));
  const unguarded = await fallbackRouter.request('/matches/summary?period=all&scope=all', { headers: { 'if-none-match': etag } });
  assert.equal(unguarded.status, 200, 'compositions without the trusted guard keep the full-read fallback');
  assert.equal(unguarded.headers.get('etag'), null);
});

test('protected D1 Steam composition fingerprints roster restrictions and rechecks the recovery gate', async () => {
  const db = await makeD1();
  const stats = { canonicalSnapshots: 0 };
  try {
    const database = d1Adapter(db, stats);
    const composition = createD1SteamAccessComposition(database, {
      publicOrigin: 'https://mad.example', startPath: '/auth/steam/start', callbackPath: '/auth/steam/callback',
      successPath: '/', sessionCookieName: '__Host-mad_session', now: () => now,
    });
    const community = createD1SteamCommunityReaders(database);
    const identity = await community.accountLinks.resolveConfirmed({ provider: 'steam', subject, at: now });
    assert.equal(identity.status, 'confirmed');
    if (identity.status !== 'confirmed') throw new Error('synthetic identity was not confirmed');
    const session = await composition.access.binding.sessions.issueSession({
      personRef: person, provider: 'steam', subject, authenticationMethod: 'steam-openid-2.0',
      identityRevision: identity.identityRevision, expectedCommunityRevision: 'roster-r1', notAfter: now + 60_000,
    });
    assert.equal(session.status, 'issued');
    if (session.status !== 'issued') throw new Error('synthetic session was not issued');
    const worker = createCloudflareApiWorker(() => composition.dependencies);
    const request = (etag, token = session.token) => worker.fetch(new Request('https://worker.invalid/api/matches/summary?period=all&scope=all', {
      headers: { cookie: `__Host-mad_session=${token}`, ...(etag ? { 'if-none-match': etag } : {}) },
    }), { DB: database });

    const first = await request(null);
    assert.equal(first.status, 200);
    const initialEtag = first.headers.get('etag');
    assert.match(initialEtag ?? '', /^\"mad-summary-[0-9a-f]{64}\"$/);
    assert.equal(stats.canonicalSnapshots, 1);
    assert.equal((await request(initialEtag)).status, 304);
    assert.equal(stats.canonicalSnapshots, 1, 'the real guarded unchanged request avoids a full canonical snapshot');

    db.prepare(`INSERT INTO community_processing_restrictions (restriction_id, subject_ref, scope, status, reason, recorded_by_ref, recorded_at)
      VALUES ('restriction:synthetic', ?, 'analytics_export', 'active', 'synthetic restriction', 'person:synthetic-operator', ?)`).run(person, now);
    const changedRoster = await request(initialEtag);
    assert.equal(changedRoster.status, 200, 'a current processing restriction changes the real roster fingerprint');
    assert.notEqual(changedRoster.headers.get('etag'), initialEtag);

    const currentEtag = changedRoster.headers.get('etag');
    db.prepare(`UPDATE community_recovery_gate SET state = 'locked_pending_reconciliation' WHERE gate_id = 'primary'`).run();
    const denied = await request(currentEtag);
    assert.equal(denied.status, 403, 'a locked recovery gate cannot return a conditional 304');
    assert.equal(stats.canonicalSnapshots, 2, 'a gate denial does not read the canonical archive');
  } finally { db.close(); }
});

test('protected D1 Steam analytics profile returns 304 only for a stable canonical and target guard', async () => {
  const db = await makeD1();
  const stats = { canonicalSnapshots: 0, profileReads: 0 };
  try {
    const database = d1Adapter(db, stats);
    const composition = createD1SteamAccessComposition(database, {
      publicOrigin: 'https://mad.example', startPath: '/auth/steam/start', callbackPath: '/auth/steam/callback',
      successPath: '/', sessionCookieName: '__Host-mad_session', now: () => now,
    });
    const community = createD1SteamCommunityReaders(database);
    const identity = await community.accountLinks.resolveConfirmed({ provider: 'steam', subject, at: now });
    assert.equal(identity.status, 'confirmed');
    if (identity.status !== 'confirmed') throw new Error('synthetic identity was not confirmed');
    const session = await composition.access.binding.sessions.issueSession({
      personRef: person, provider: 'steam', subject, authenticationMethod: 'steam-openid-2.0',
      identityRevision: identity.identityRevision, expectedCommunityRevision: 'roster-r1', notAfter: now + 60_000,
    });
    assert.equal(session.status, 'issued');
    if (session.status !== 'issued') throw new Error('synthetic session was not issued');

    const matchId = 'canonical-perf03-profile-match';
    const record = {
      matchId, revision: 'profile-match-r1', statisticalScope: 'eligible',
      playedAt: { status: 'confirmed', value: { instant: '2026-12-01T18:30:00.000Z', precision: 'date-time' }, evidenceRef: 'synthetic-played-at' },
      matchDate: { status: 'confirmed', precision: 'date-time', instant: '2026-12-01T18:30:00.000Z', evidenceRef: 'synthetic-match-date' },
      format: { status: 'confirmed', value: 'CS2', evidenceRef: 'synthetic-format' },
      map: { status: 'confirmed', value: 'Synthetic Map', evidenceRef: 'synthetic-map' },
      outcome: 'win', completeness: 'complete', statistics: 'eligible', teams: { status: 'unknown' }, sourceAssociations: [],
      participants: [{
        personId: person, identityStatus: 'confirmed', teamId: 'team-perf03', teamAssignment: 'confirmed', membershipAtMatch: 'confirmed', result: 'win',
        membershipPeriods: [{ startsAt: { status: 'confirmed', precision: 'date-time', instant: '2020-01-01T00:00:00.000Z', evidenceRef: 'synthetic-membership' }, endsAt: null }],
        statistics: { kills: 5, deaths: 2, assists: 1 },
      }],
    };
    db.prepare('INSERT INTO match_opaque_references(reference, reference_kind, entity_id) VALUES(?, \'profile\', ?)')
      .run('opaque-profile-perf03', person);
    await database.batch([
      database.prepare('INSERT INTO match_canonical_revisions(match_id, revision, expected_revision, record_json, evidence_ref) VALUES(?, ?, NULL, ?, ?)')
        .bind(matchId, record.revision, JSON.stringify(record), 'synthetic-revision-evidence'),
      database.prepare('INSERT INTO match_canonical_records(match_id, revision, date_sort_key, record_json) VALUES(?, ?, ?, ?)')
        .bind(matchId, record.revision, canonicalMatchRecencyKey(record), JSON.stringify(record)),
      database.prepare('INSERT INTO match_participations(match_id, person_id) VALUES(?, ?)').bind(matchId, person),
    ]);

    const worker = createCloudflareApiWorker(() => composition.dependencies);
    const request = (etag, analytics = true) => worker.fetch(new Request(`https://worker.invalid/api/roster/profiles/opaque-profile-perf03?period=all&scope=all${analytics ? '&projection=analytics' : ''}`, {
      headers: { cookie: `__Host-mad_session=${session.token}`, ...(etag ? { 'if-none-match': etag } : {}) },
    }), { DB: database });
    const first = await request(null);
    assert.equal(first.status, 200);
    assert.ok((await first.json()).statistics);
    const initialEtag = first.headers.get('etag');
    assert.match(initialEtag ?? '', /^\"mad-profile-[0-9a-f]{64}\"$/);
    assert.equal(stats.profileReads, 1, 'initial analytics read loads the canonical per-person records once');
    assert.equal((await request(initialEtag)).status, 304);
    assert.equal(stats.profileReads, 1, 'stable conditional analytics read avoids the canonical per-person archive query');

    const changedRecord = { ...record, revision: 'profile-match-r2', outcome: 'loss' };
    db.prepare('UPDATE match_canonical_records SET revision = ?, record_json = ? WHERE match_id = ?')
      .run(changedRecord.revision, JSON.stringify(changedRecord), matchId);
    const changedCanonical = await request(initialEtag);
    assert.equal(changedCanonical.status, 200, 'canonical view revision changes force a full profile read');
    const currentEtag = changedCanonical.headers.get('etag');
    assert.notEqual(currentEtag, initialEtag);
    assert.equal(stats.profileReads, 2);

    db.prepare(`INSERT INTO community_processing_restrictions (restriction_id, subject_ref, scope, status, reason, recorded_by_ref, recorded_at)
      VALUES ('restriction:perf03-profile', ?, 'analytics_export', 'active', 'synthetic restriction', 'person:synthetic-operator', ?)`).run(person, now);
    assert.equal((await request(currentEtag)).status, 404, 'a target processing restriction denies instead of returning 304');
    assert.equal(stats.profileReads, 2, 'denied target requests do not read the profile archive');

    db.prepare(`DELETE FROM community_processing_restrictions WHERE restriction_id = 'restriction:perf03-profile'`).run();
    const afterRestore = await request(currentEtag);
    assert.equal(afterRestore.status, 304, 'removing the synthetic restriction restores the exact prior stable guard');
    const restoredEtag = afterRestore.headers.get('etag');
    const ordinary = await request(currentEtag, false);
    assert.equal(ordinary.status, 200, 'ordinary profiles retain the full profile read');
    assert.equal(ordinary.headers.get('etag'), null, 'ordinary profiles never receive an analytics validator');
    assert.equal(stats.profileReads, 3, 'ordinary profile reads still load the per-person canonical records');
    db.prepare(`UPDATE community_recovery_gate SET state = 'locked_pending_reconciliation' WHERE gate_id = 'primary'`).run();
    assert.equal((await request(restoredEtag)).status, 404, 'a revoked trusted access gate cannot return 304');
  } finally { db.close(); }
});
