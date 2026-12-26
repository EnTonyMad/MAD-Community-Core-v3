import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { HistoricalImportRepository, preflightHistoricalImport } from '../modules/matches/src/persistence/historical-import-repository.ts';
import { compareCanonicalMatchRecency, canonicalMatchRecencyKey, MatchReadApplication } from '../modules/matches/src/application.ts';
import { aggregateMatchStatistics, assessMatch } from '../modules/matches/src/domain.ts';
import { D1HistoricalImportTransactionBoundary } from '../modules/matches/src/persistence/d1-historical-import-transaction.ts';
import { D1MatchReadRepository } from '../modules/matches/src/persistence/d1-match-read-repository.ts';
import { D1StatisticsRebuildOutboxConsumer } from '../modules/matches/src/persistence/d1-match-statistics-contributions.ts';
import { extractCanonicalColumns } from '../tools/d1-apply-0023-and-backfill-projections.mjs';
import { createMatchReadHttpAdapter } from '../apps/api/src/matches-read-adapter.ts';
import { importInput } from './support/persistence/historical-import-fixtures.mjs';

const fixture = (matchId, matchDate, personId = 'person-d1-synthetic') => ({
  matchId,
  revision: `revision-${matchId}`,
  playedAt: matchDate.status === 'confirmed' && matchDate.precision === 'date-time'
    ? { status: 'confirmed', value: { instant: matchDate.instant, precision: 'date-time' }, evidenceRef: 'evidence-d1-synthetic-time' }
    : { status: 'unknown' },
  matchDate,
  format: { status: 'confirmed', value: 'CS2', evidenceRef: 'evidence-d1-synthetic-format' },
  outcome: 'unknown',
  completeness: 'incomplete',
  statisticalScope: 'eligible',
  statistics: 'unknown',
  teams: { status: 'unknown' },
  participants: [{ personId, identityStatus: 'confirmed', teamId: 'team-d1-synthetic', teamAssignment: 'confirmed', membershipAtMatch: 'confirmed' }],
  sourceAssociations: [],
});

async function openD1(path) {
  const miniflare = new Miniflare(convertV4MiniflareOptions({
    workers: [{
      name: 'mad-d1-contract-test',
      modules: true,
      script: 'export default { fetch() { return new Response("synthetic-d1-test"); } };',
      d1Databases: { MATCHES_DB: 'mad-matches-d1-synthetic-id' },
    }],
    resourcePersistencePath: path,
  }));
  return { miniflare, database: await miniflare.getD1Database('MATCHES_DB') };
}

async function applyMigration(database, source) {
  const statements = source.trim().split(/;(?=\s*(?:CREATE|INSERT)\b)/i).map(statement => statement.trim()).filter(Boolean);
  for (const statement of statements) await database.prepare(statement).run();
}

test('Worker list filters canonical D1 rows before paging and isolates cursors by filter', async t => {
  const path = await mkdtemp(join(tmpdir(), 'mad-d1-filter-contract-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  let miniflare;
  t.after(async () => { await miniflare?.dispose(); });
  const databaseFiles = ['0001_foundation_event_receipts.sql', '0002_matches_d1_core.sql', '0003_matches_read_view_revision.sql', '0009_match_read_cursor_boundary.sql', '0021_match_read_cursor_filter_scope.sql'];
  const opened = await openD1(path);
  miniflare = opened.miniflare;
  const database = opened.database;
  for (const file of databaseFiles) await applyMigration(database, await readFile(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  const rows = [
    ['filter-a', 'Synthetic Mirage', 'win', '2026-04-04T00:00:00Z'],
    ['filter-b', 'Dust II', 'loss', '2026-04-03T00:00:00Z'],
    ['filter-c', 'Synthetic Inferno', 'unknown', '2026-04-02T00:00:00Z'],
    ['filter-d', 'Synthetic Nuke', 'draw', '2026-04-01T00:00:00Z'],
    ['filter-e', 'Synthetic Ancient', 'unknown', '2026-03-31T00:00:00Z'],
  ].map(([id, mapName, outcome, instant]) => ({
    ...fixture(`match-${id}`, { status: 'confirmed', precision: 'date-time', instant }),
    map: { status: 'confirmed', value: mapName, evidenceRef: 'fixture-map' }, outcome,
  }));
  rows.push({
    ...fixture('match-filter-day', { status: 'confirmed', precision: 'day', day: '2026-04-02', evidenceRef: 'fixture-day' }),
    map: { status: 'confirmed', value: 'Synthetic Day', evidenceRef: 'fixture-map' }, outcome: 'unknown',
  });
  rows.push({
    ...fixture('match-filter-month', { status: 'confirmed', precision: 'month', month: '2026-04', evidenceRef: 'fixture-month' }),
    map: { status: 'confirmed', value: 'Synthetic Month', evidenceRef: 'fixture-map' }, outcome: 'unknown',
  });
  await database.batch(rows.flatMap(record => [
    database.prepare('INSERT INTO match_canonical_revisions(match_id, revision, expected_revision, record_json, evidence_ref) VALUES(?, ?, NULL, ?, ?)')
      .bind(record.matchId, record.revision, JSON.stringify(record), 'fixture-revision'),
    database.prepare('INSERT INTO match_canonical_records(match_id, revision, date_sort_key, record_json) VALUES(?, ?, ?, ?)')
      .bind(record.matchId, record.revision, canonicalMatchRecencyKey(record), JSON.stringify(record)),
    ...record.participants.map(participant => database.prepare('INSERT INTO match_participations(match_id, person_id) VALUES(?, ?)').bind(record.matchId, participant.personId)),
  ]));
  const repository = new D1MatchReadRepository(database);
  const reads = new MatchReadApplication({
    async authorizeList() { return { allowed: true, accessRevision: 'd1-access-r1', fields: ['map', 'result', 'matchDate'] }; },
    async authorizeCard() { return { allowed: true, accessRevision: 'd1-access-r1', fields: ['map', 'result', 'matchDate'] }; },
    async authorizeProfile() { return { allowed: false, accessRevision: 'd1-access-r1' }; },
  }, repository);
  const router = createMatchReadHttpAdapter(reads, async () => ({ principalId: 'fixture-member', sessionId: 'fixture-session' }));
  const filtered = [];
  const ranged = 'from=2026-04-02&to=2026-04-03&map=synthetic&outcome=unknown';
  let response = await router.request(`https://worker.invalid/matches?limit=1&${ranged}`);
  while (true) {
    assert.equal(response.status, 200);
    const body = await response.json();
    filtered.push(...body.items);
    if (!body.nextCursor) break;
    response = await router.request(`https://worker.invalid/matches?limit=1&${ranged}&cursor=${encodeURIComponent(body.nextCursor)}`);
  }
  assert.deepEqual(filtered.map(row => row.map.name), ['Synthetic Inferno', 'Synthetic Day'], 'combined filters find a qualifying later row, keep a wholly contained coarse day, and continue without duplicates');
  assert.equal(filtered.some(row => row.map.name === 'Synthetic Month'), false, 'a coarse month overlapping but not wholly contained in the range is not a match');
  assert.ok(filtered.every(row => row.result === 'unknown'));
  assert.equal(new Set(filtered.map(row => row.cardRef)).size, 2);
  const first = await router.request('https://worker.invalid/matches?limit=1&map=synthetic');
  const firstBody = await first.json();
  assert.ok(firstBody.nextCursor);
  const crossFilter = await router.request(`https://worker.invalid/matches?limit=1&map=synthetic&outcome=loss&cursor=${encodeURIComponent(firstBody.nextCursor)}`);
  assert.equal(crossFilter.status, 409, 'a continuation cursor cannot be replayed against another filter');
  const crossRange = await router.request(`https://worker.invalid/matches?limit=1&map=synthetic&cursor=${encodeURIComponent(firstBody.nextCursor)}&from=2026-04-02&to=2026-04-03`);
  assert.equal(crossRange.status, 409, 'a continuation cursor cannot be replayed against another date range');
  const denied = createMatchReadHttpAdapter(new MatchReadApplication({
    async authorizeList() { return { allowed: true, accessRevision: 'd1-access-r1', fields: ['result'] }; },
  }, repository), async () => ({ principalId: 'fixture-member', sessionId: 'fixture-session' }));
  const hiddenFilter = await denied.request('https://worker.invalid/matches?limit=1&map=does-not-exist');
  assert.equal(hiddenFilter.status, 403, 'filtering on a hidden field is denied independently of data matches');
  const hiddenDate = createMatchReadHttpAdapter(new MatchReadApplication({
    async authorizeList() { return { allowed: true, accessRevision: 'd1-access-r1', fields: ['result', 'map'] }; },
  }, repository), async () => ({ principalId: 'fixture-member', sessionId: 'fixture-session' }));
  const hiddenDateFilter = await hiddenDate.request('https://worker.invalid/matches?limit=1&from=2026-04-02&to=2026-04-03');
  assert.equal(hiddenDateFilter.status, 403, 'date range filtering is denied when matchDate is hidden');
});

test('D1 indexed canonical pages and profile reads share the comparator across a local process restart', async t => {
  const path = await mkdtemp(join(tmpdir(), 'mad-d1-read-contract-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  let miniflare;
  t.after(async () => { await miniflare?.dispose(); });
  const foundation = await readFile(new URL('../migrations/0001_foundation_event_receipts.sql', import.meta.url), 'utf8');
  const matches = await readFile(new URL('../migrations/0002_matches_d1_core.sql', import.meta.url), 'utf8');
  const readRevision = await readFile(new URL('../migrations/0003_matches_read_view_revision.sql', import.meta.url), 'utf8');
  const cursorBoundaryIndex = await readFile(new URL('../migrations/0009_match_read_cursor_boundary.sql', import.meta.url), 'utf8');
  const cursorFilterScope = await readFile(new URL('../migrations/0021_match_read_cursor_filter_scope.sql', import.meta.url), 'utf8');
  const records = [
    fixture('match-d1-z-exact', { status: 'confirmed', precision: 'date-time', instant: '2026-03-29T00:30:00Z', evidenceRef: 'evidence-exact' }),
    fixture('match-d1-tie-A', { status: 'confirmed', precision: 'date-time', instant: '2026-03-29T00:30:00Z', evidenceRef: 'evidence-exact-tie-A' }),
    fixture('match-d1-tie-a', { status: 'confirmed', precision: 'date-time', instant: '2026-03-29T00:30:00Z', evidenceRef: 'evidence-exact-tie-a' }),
    fixture('match-d1-tie-\uE000', { status: 'confirmed', precision: 'date-time', instant: '2026-03-29T00:30:00Z', evidenceRef: 'evidence-exact-tie-bmp' }),
    fixture('match-d1-tie-\u{10000}', { status: 'confirmed', precision: 'date-time', instant: '2026-03-29T00:30:00Z', evidenceRef: 'evidence-exact-tie-astral' }),
    fixture('match-d1-tie-z', { status: 'confirmed', precision: 'date-time', instant: '2026-03-29T00:30:00Z', evidenceRef: 'evidence-exact-tie-z' }),
    fixture('match-d1-a-coarse', { status: 'confirmed', precision: 'month', month: '2026-03', evidenceRef: 'evidence-month' }),
    fixture('match-d1-newest', { status: 'confirmed', precision: 'date-time', instant: '2026-04-01T00:00:00Z', evidenceRef: 'evidence-newest' }),
    fixture('match-d1-unknown', { status: 'unknown' }),
  ];
  let opened = await openD1(path);
  miniflare = opened.miniflare;
  let database = opened.database;
  await applyMigration(database, foundation);
  await applyMigration(database, matches);
  await applyMigration(database, readRevision);
  await applyMigration(database, cursorBoundaryIndex);
  await applyMigration(database, cursorFilterScope);
  const boundaryArgs = ['canonical-match-list-v1', 1, 100, 'match-d1-boundary', 1];
  const boundaryPlan = await database.prepare(`EXPLAIN QUERY PLAN
    SELECT cursor.cursor_id FROM match_read_cursors AS cursor
    JOIN match_read_state AS state ON state.view_id = cursor.view_id
    WHERE cursor.view_id = ? AND cursor.view_revision = ? AND cursor.last_date_sort_key IS ?
      AND cursor.last_match_id = ? AND state.revision = ? LIMIT 1`)
    .bind(...boundaryArgs).all();
  const boundaryPlanDetails = boundaryPlan.results.map(row => row.detail).join(' | ');
  assert.match(boundaryPlanDetails, /match_read_cursors_by_boundary.*last_date_sort_key=\?.*last_match_id=\?/,
    'the exact-boundary lookup uses all boundary columns of the module-owned index');
  const deduplicatingInsertPlan = await database.prepare(`EXPLAIN QUERY PLAN
    INSERT INTO match_read_cursors(cursor_id, view_id, view_revision, last_date_sort_key, last_match_id)
    SELECT ?, ?, ?, ?, ?
    WHERE EXISTS (SELECT 1 FROM match_read_state WHERE view_id = ? AND revision = ?)
      AND NOT EXISTS (SELECT 1 FROM match_read_cursors WHERE view_id = ? AND view_revision = ?
        AND last_date_sort_key IS ? AND last_match_id = ?)`)
    .bind('probe-plan-cursor', 'canonical-match-list-v1', 1, 100, 'match-d1-boundary',
      'canonical-match-list-v1', 1, 'canonical-match-list-v1', 1, 100, 'match-d1-boundary').all();
  const insertPlanDetails = deduplicatingInsertPlan.results.map(row => row.detail).join(' | ');
  assert.match(insertPlanDetails, /match_read_cursors_by_boundary.*last_date_sort_key=\?.*last_match_id=\?/,
    'the atomic deduplicating insert also probes the exact boundary index');
  const statements = records.flatMap(record => [
    database.prepare('INSERT INTO match_canonical_revisions(match_id, revision, expected_revision, record_json, evidence_ref) VALUES(?, ?, NULL, ?, ?)')
      .bind(record.matchId, record.revision, JSON.stringify(record), 'evidence-d1-synthetic-revision'),
    database.prepare('INSERT INTO match_canonical_records(match_id, revision, date_sort_key, record_json) VALUES(?, ?, ?, ?)')
      .bind(record.matchId, record.revision, canonicalMatchRecencyKey(record), JSON.stringify(record)),
    ...record.participants.filter(participant => participant.personId).map(participant => database.prepare('INSERT INTO match_participations(match_id, person_id) VALUES(?, ?)').bind(record.matchId, participant.personId)),
  ]);
  await database.batch(statements);
  const cursorOperations = { reads: 0, insertAttempts: 0, durableWrites: 0 };
  const measuredDatabase = {
    prepare(sql) {
      const statement = database.prepare(sql);
      return {
        bind(...values) {
          const bound = statement.bind(...values);
          return {
            all(...args) {
              if (/\bmatch_read_cursors\b/.test(sql)) cursorOperations.reads++;
              return bound.all(...args);
            },
            first(...args) {
              if (/\bmatch_read_cursors\b/.test(sql)) cursorOperations.reads++;
              return bound.first(...args);
            },
            async run(...args) {
              if (/INSERT\s+INTO\s+match_read_cursors/i.test(sql)) cursorOperations.insertAttempts++;
              const result = await bound.run(...args);
              if (/INSERT\s+INTO\s+match_read_cursors/i.test(sql)) cursorOperations.durableWrites += result.meta.changes;
              return result;
            },
          };
        },
      };
    },
  };
  const repository = new D1MatchReadRepository(measuredDatabase);
  const reference = await repository.referenceFor('match-d1-newest');
  const first = await repository.list({ view: 'canonical-match-list-v1', limit: 2, cursor: null });
  assert.equal(first.status, 'ok');
  if (first.status !== 'ok') return;
  assert.ok(first.nextCursor);
  const cursorRowsBeforeReplay = await database.prepare('SELECT COUNT(*) AS count FROM match_read_cursors').first();
  const operationsBeforeReplay = { ...cursorOperations };
  const replayedFirst = await repository.list({ view: 'canonical-match-list-v1', limit: 2, cursor: null });
  const cursorRowsAfterReplay = await database.prepare('SELECT COUNT(*) AS count FROM match_read_cursors').first();
  assert.equal(replayedFirst.status, 'ok');
  if (replayedFirst.status !== 'ok') return;
  assert.equal(replayedFirst.nextCursor, first.nextCursor, 'replaying an exact boundary reuses the same opaque cursor');
  assert.equal(cursorRowsAfterReplay.count, cursorRowsBeforeReplay.count, 'the replay creates no durable cursor row');
  assert.deepEqual({
    reads: cursorOperations.reads - operationsBeforeReplay.reads,
    insertAttempts: cursorOperations.insertAttempts - operationsBeforeReplay.insertAttempts,
    durableWrites: cursorOperations.durableWrites - operationsBeforeReplay.durableWrites,
  }, { reads: 2, insertAttempts: 1, durableWrites: 0 }, 'the repeated page performs the boundary read and no durable write');
  const cursorRowsBeforeConcurrentPage = cursorRowsAfterReplay.count;
  const concurrentPages = await Promise.all([
    repository.list({ view: 'canonical-match-list-v1', limit: 3, cursor: null }),
    repository.list({ view: 'canonical-match-list-v1', limit: 3, cursor: null }),
  ]);
  assert.ok(concurrentPages.every(page => page.status === 'ok'));
  if (concurrentPages[0].status !== 'ok' || concurrentPages[1].status !== 'ok') return;
  assert.equal(concurrentPages[0].nextCursor, concurrentPages[1].nextCursor, 'concurrent identical boundaries converge on the same opaque cursor');
  const cursorRowsAfterConcurrentPage = await database.prepare('SELECT COUNT(*) AS count FROM match_read_cursors').first();
  assert.equal(cursorRowsAfterConcurrentPage.count, cursorRowsBeforeConcurrentPage + 1, 'concurrent replay creates only one durable cursor row');

  await miniflare.dispose();
  opened = await openD1(path);
  miniflare = opened.miniflare;
  database = opened.database;
  const restored = new D1MatchReadRepository(database);
  const second = await restored.list({ view: 'canonical-match-list-v1', limit: 2, cursor: first.nextCursor });
  assert.equal(second.status, 'ok');
  if (second.status !== 'ok') return;
  assert.ok(second.nextCursor);
  const pages = [first, second];
  while (pages.at(-1).nextCursor) {
    const page = await restored.list({ view: 'canonical-match-list-v1', limit: 2, cursor: pages.at(-1).nextCursor });
    assert.equal(page.status, 'ok');
    if (page.status !== 'ok') return;
    pages.push(page);
  }
  const actualIds = pages.flatMap(page => page.items).map(record => record.matchId);
  const expectedIds = [...records].sort(compareCanonicalMatchRecency).map(record => record.matchId);
  assert.deepEqual(expectedIds, [
    'match-d1-newest', 'match-d1-tie-A', 'match-d1-tie-a', 'match-d1-tie-z',
    'match-d1-tie-\uE000', 'match-d1-tie-\u{10000}', 'match-d1-z-exact', 'match-d1-a-coarse', 'match-d1-unknown',
  ], 'confirmed recency descends, equal and unknown dates use UTF-8 BINARY ID order');
  assert.deepEqual(pages.slice(0, 2).flatMap(page => page.items).map(record => record.matchId), expectedIds.slice(0, 4), 'the first two keyset pages agree with UTF-8 BINARY order across mixed-case and Unicode ties');
  assert.deepEqual(actualIds, expectedIds);
  assert.equal(new Set(actualIds).size, records.length, 'keyset pages have no duplicate or skipped canonical match');
  assert.equal(pages.at(-1).items.at(-1).matchDate.status, 'unknown', 'unknown date remains unknown and sorts last');

  const profileRows = await restored.recordsForPerson('person-d1-synthetic');
  const archiveSnapshot = await restored.readCanonicalSnapshot();
  const archiveRows = archiveSnapshot.items;
  assert.deepEqual(profileRows.map(record => record.matchId), archiveRows.map(record => record.matchId));
  assert.equal(await restored.readCanonicalViewRevision(), archiveSnapshot.viewRevision);
  assert.deepEqual(await restored.resolveReference(reference), 'match-d1-newest', 'opaque reference survives adapter process restart');

  const updatedRecord = { ...records.find(record => record.matchId === 'match-d1-newest'), revision: 'revision-match-d1-newest-v2' };
  updatedRecord.participants = [...updatedRecord.participants, {
    personId: 'person-d1-added-synthetic', identityStatus: 'confirmed', teamId: 'team-d1-synthetic',
    teamAssignment: 'confirmed', membershipAtMatch: 'confirmed',
  }];
  await database.batch([
    database.prepare('UPDATE match_canonical_records SET revision = ?, record_json = ? WHERE match_id = ?')
      .bind(updatedRecord.revision, JSON.stringify(updatedRecord), updatedRecord.matchId),
    database.prepare('INSERT INTO match_participations(match_id, person_id) VALUES(?, ?)')
      .bind(updatedRecord.matchId, 'person-d1-added-synthetic'),
  ]);
  assert.notEqual(await restored.readCanonicalViewRevision(), archiveSnapshot.viewRevision, 'participation read-view changes advance the canonical view token');
  const changedSnapshot = await restored.readCanonicalSnapshot();
  assert.equal(changedSnapshot.items.find(record => record.matchId === updatedRecord.matchId).revision, updatedRecord.revision);
  assert.equal(changedSnapshot.viewRevision, await restored.readCanonicalViewRevision());
  assert.deepEqual(await restored.list({ view: 'canonical-match-list-v1', limit: 2, cursor: first.nextCursor }), { status: 'stale-cursor' });
  await miniflare.dispose();
  miniflare = undefined;
});

test('D1 list reuses one authorized profile reference per unique confirmed member within the response', async t => {
  const path = await mkdtemp(join(tmpdir(), 'mad-d1-list-profile-reference-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  let miniflare;
  t.after(async () => { await miniflare?.dispose(); });
  const opened = await openD1(path);
  miniflare = opened.miniflare;
  const { database } = opened;
  for (const name of ['0001_foundation_event_receipts.sql', '0002_matches_d1_core.sql', '0003_matches_read_view_revision.sql', '0009_match_read_cursor_boundary.sql', '0021_match_read_cursor_filter_scope.sql']) {
    await applyMigration(database, await readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8'));
  }
  const sharedPersonId = 'person-d1-repeated-synthetic';
  const records = ['match-d1-shared-a', 'match-d1-shared-b'].map((matchId, index) => {
    const value = fixture(matchId, {
      status: 'confirmed', precision: 'date-time', instant: `2026-03-${index + 28}T00:30:00Z`, evidenceRef: `evidence-${matchId}`,
    }, sharedPersonId);
    value.participants = [
      ...value.participants,
      { personId: 'person-d1-unconfirmed-synthetic', identityStatus: 'unknown', teamId: null, teamAssignment: 'unknown', membershipAtMatch: 'unknown' },
      { personId: 'person-d1-unknown-membership-synthetic', identityStatus: 'confirmed', teamId: null, teamAssignment: 'unknown', membershipAtMatch: 'unknown' },
    ];
    return value;
  });
  await database.batch(records.flatMap(record => [
    database.prepare('INSERT INTO match_canonical_revisions(match_id, revision, expected_revision, record_json, evidence_ref) VALUES(?, ?, NULL, ?, ?)')
      .bind(record.matchId, record.revision, JSON.stringify(record), `evidence-${record.matchId}`),
    database.prepare('INSERT INTO match_canonical_records(match_id, revision, date_sort_key, record_json) VALUES(?, ?, ?, ?)')
      .bind(record.matchId, record.revision, canonicalMatchRecencyKey(record), JSON.stringify(record)),
  ]));

  let opaqueReferenceQueries = 0;
  const countedDatabase = {
    prepare(sql) {
      if (/\bmatch_opaque_references\b/.test(sql)) opaqueReferenceQueries++;
      return database.prepare(sql);
    },
    batch(statements) { return database.batch(statements); },
  };
  const repository = new D1MatchReadRepository(countedDatabase);
  await repository.profileReferenceFor(sharedPersonId);
  await repository.profileReferenceFor(sharedPersonId);
  assert.equal(opaqueReferenceQueries, 4, 'before response-local reuse, a duplicate existing profile ref costs one extra D1 SELECT');
  await database.prepare("DELETE FROM match_opaque_references WHERE reference_kind = 'profile' AND entity_id = ?").bind(sharedPersonId).run();

  const context = { principalId: 'd1-list-reference-synthetic-principal', sessionId: 'd1-list-reference-synthetic-session' };
  const grant = ['memberProfile', 'result', 'completeness'];
  const access = {
    async authorizeList() { return { allowed: true, accessRevision: 'd1-list-reference-access-r1', fields: grant }; },
    async authorizeCard() { return { allowed: true, accessRevision: 'd1-list-reference-access-r1', fields: grant }; },
  };
  opaqueReferenceQueries = 0;
  const listed = await new MatchReadApplication(access, repository).list(context, { limit: 10 });
  assert.equal(listed.status, 'ok');
  assert.equal(opaqueReferenceQueries, 9, 'the two card refs take six D1 statements and the shared member profile ref takes three once');
  if (listed.status !== 'ok') return;
  assert.equal(listed.items.length, 2);
  const profileRefs = listed.items.map(item => item.fields.participants?.[0]?.profileRef);
  assert.ok(profileRefs[0]);
  assert.equal(profileRefs[1], profileRefs[0], 'the same opaque profile reference is projected for both records');
  assert.equal(listed.items[0].fields.result, 'unknown');
  assert.equal(listed.items[1].fields.completeness, 'incomplete');
  for (const item of listed.items) {
    assert.equal(Object.hasOwn(item.fields.participants?.[1] ?? {}, 'profileRef'), false, 'unconfirmed identity receives no profile link');
    assert.equal(Object.hasOwn(item.fields.participants?.[2] ?? {}, 'profileRef'), false, 'unknown membership receives no profile link');
  }
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_opaque_references WHERE reference_kind = ?')
    .bind('profile').first()).count, 1, 'only the one confirmed, permitted unique person acquired a persisted opaque reference');

  opaqueReferenceQueries = 0;
  const noMemberProfileGrant = {
    async authorizeList() { return { allowed: true, accessRevision: 'd1-list-reference-access-r2', fields: ['result', 'completeness'] }; },
    async authorizeCard() { return { allowed: true, accessRevision: 'd1-list-reference-access-r2', fields: ['result', 'completeness'] }; },
  };
  const withoutProfileLinks = await new MatchReadApplication(noMemberProfileGrant, repository).list(context, { limit: 10 });
  assert.equal(withoutProfileLinks.status, 'ok');
  assert.equal(opaqueReferenceQueries, 2, 'without memberProfile grant only the two lookups for existing card refs run');
  if (withoutProfileLinks.status === 'ok') {
    assert.equal(withoutProfileLinks.items[0].fields.result, 'unknown', 'ordinary allowed fields remain projected');
    assert.equal(Object.hasOwn(withoutProfileLinks.items[0].fields, 'participants'), false, 'member profile participants remain omitted without the grant');
  }
});

test('D1 archive summary verifies one full snapshot with the canonical token and fails closed on view or Access change', async t => {
  const path = await mkdtemp(join(tmpdir(), 'mad-d1-archive-summary-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  let miniflare;
  t.after(async () => { await miniflare?.dispose(); });
  const opened = await openD1(path);
  miniflare = opened.miniflare;
  const { database } = opened;
  for (const name of ['0001_foundation_event_receipts.sql', '0002_matches_d1_core.sql', '0003_matches_read_view_revision.sql']) {
    await applyMigration(database, await readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8'));
  }
  const records = Array.from({ length: 64 }, (_, index) => fixture(`match-d1-summary-${String(index).padStart(2, '0')}`, {
    status: 'confirmed', precision: 'date-time', instant: '2026-03-29T00:30:00Z', evidenceRef: `evidence-summary-${index}`,
  }));
  const record = records[0];
  await database.batch(records.flatMap(value => [
    database.prepare('INSERT INTO match_canonical_revisions(match_id, revision, expected_revision, record_json, evidence_ref) VALUES(?, ?, NULL, ?, ?)')
      .bind(value.matchId, value.revision, JSON.stringify(value), `evidence-${value.matchId}`),
    database.prepare('INSERT INTO match_canonical_records(match_id, revision, date_sort_key, record_json) VALUES(?, ?, ?, ?)')
      .bind(value.matchId, value.revision, canonicalMatchRecencyKey(value), JSON.stringify(value)),
  ]));
  const fields = ['result', 'completeness', 'playerStatistics', 'matchDate', 'currentMadNickname'];
  const context = { principalId: 'd1-summary-synthetic-principal', sessionId: 'd1-summary-synthetic-session' };
  const repository = new D1MatchReadRepository(database);
  let snapshots = 0;
  let revisions = 0;
  const readSnapshot = repository.readCanonicalSnapshot.bind(repository);
  const readViewRevision = repository.readCanonicalViewRevision.bind(repository);
  repository.readCanonicalSnapshot = async () => { snapshots++; return readSnapshot(); };
  repository.readCanonicalViewRevision = async () => { revisions++; return readViewRevision(); };
  let inFlightCardChecks = 0;
  let maximumConcurrentCardChecks = 0;
  const orderedCardChecks = [];
  const makeAccess = (getRevision = () => 'd1-summary-access-r1') => ({
    async authorizeList() { return { allowed: true, accessRevision: getRevision(), fields }; },
    async authorizeCard(_context, matchId) {
      inFlightCardChecks++;
      maximumConcurrentCardChecks = Math.max(maximumConcurrentCardChecks, inFlightCardChecks);
      orderedCardChecks.push(matchId);
      try {
        await new Promise(resolve => setTimeout(resolve, 1));
        return { allowed: true, accessRevision: getRevision(), fields };
      } finally { inFlightCardChecks--; }
    },
  });

  const stable = await new MatchReadApplication(makeAccess(), repository).archiveSummary(context, { period: 'all' });
  assert.equal(stable.status, 'ok');
  if (stable.status !== 'ok') return;
  assert.deepEqual(stable.value, {
    period: 'all', dateUncertainMatches: 0, eligibleMatches: records.length, knownOutcomeMatches: 0,
    unknownOutcomeMatches: records.length, confirmedOutcomes: { wins: 0, draws: 0, losses: 0 }, winPercent: null,
    metrics: { kd: 'unknown', adr: 'unknown', headshotPercent: 'unknown', rating: 'unknown' }, coverage: 'unknown',
    maximumKills: { status: 'unknown' }, chemistry: [],
  }, 'the bounded Access passes preserve the current unknown-preserving collective summary');
  assert.equal(orderedCardChecks.length, records.length * 2, 'both independent per-card Access stages visit every canonical record');
  const expectedOrder = [...records].sort(compareCanonicalMatchRecency).map(value => value.matchId);
  assert.deepEqual(orderedCardChecks.slice(0, records.length), expectedOrder, 'initial Access checks preserve canonical order');
  assert.deepEqual(orderedCardChecks.slice(records.length), expectedOrder, 'final Access checks preserve canonical order');
  assert.equal(maximumConcurrentCardChecks, 16, 'each archive summary Access stage is capped at 16 concurrent card checks');
  assert.equal(snapshots, 1, 'stable D1 response materializes one full canonical snapshot');
  assert.equal(revisions, 1, 'stable D1 response performs one lightweight view-revision read');

  snapshots = 0;
  revisions = 0;
  repository.readCanonicalViewRevision = async () => {
    revisions++;
    const changed = { ...record, revision: 'revision-match-d1-summary-synthetic-v2' };
    await database.prepare('UPDATE match_canonical_records SET revision = ?, record_json = ? WHERE match_id = ?')
      .bind(changed.revision, JSON.stringify(changed), record.matchId).run();
    return readViewRevision();
  };
  const changedView = await new MatchReadApplication(makeAccess(), repository).archiveSummary(context, { period: 'all' });
  assert.deepEqual(changedView, { status: 'restricted' }, 'a D1 trigger-advanced token change rejects the summary');
  assert.equal(snapshots, 1);
  assert.equal(revisions, 1);

  snapshots = 0;
  revisions = 0;
  repository.readCanonicalViewRevision = async () => { revisions++; return readViewRevision(); };
  let accessRevision = 'd1-summary-access-r1';
  const changingAccess = new MatchReadApplication(makeAccess(() => accessRevision), repository);
  const originalRevisionRead = repository.readCanonicalViewRevision;
  repository.readCanonicalViewRevision = async () => {
    const token = await originalRevisionRead();
    accessRevision = 'd1-summary-access-r2';
    return token;
  };
  const changedAccess = await changingAccess.archiveSummary(context, { period: 'all' });
  assert.deepEqual(changedAccess, { status: 'restricted' }, 'a changed final card grant rejects the summary');
  assert.equal(snapshots, 1);
  assert.equal(revisions, 1);
});

test('D1 atomically stores terminal import receipts and source positions, replays after restart, and rolls back a failed batch', async t => {
  const path = await mkdtemp(join(tmpdir(), 'mad-d1-import-contract-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  let miniflare;
  t.after(async () => { await miniflare?.dispose(); });
  const migrationNames = [
    '0001_foundation_event_receipts.sql',
    '0002_matches_d1_core.sql',
    '0003_matches_read_view_revision.sql',
    '0004_identity_sessions.sql',
    '0009_match_read_cursor_boundary.sql',
    '0016_community_admin_controls.sql',
    '0017_community_lobby_invitations.sql',
    '0019_community_remediation_guards.sql',
    '0020_community_ag05_security_remediation.sql',
    '0021_match_read_cursor_filter_scope.sql',
  ];
  let opened = await openD1(path);
  miniflare = opened.miniflare;
  let database = opened.database;
  for (const name of migrationNames) {
    await applyMigration(database, await readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8'));
  }

  let nextId = 0;
  const createRepository = () => new HistoricalImportRepository(
    new D1HistoricalImportTransactionBoundary(database),
    () => `d1-synthetic-receipt-${++nextId}`,
  );
  let repository = createRepository();
  const denied = importInput({
    admission: { ...importInput().admission, allowed: false },
    sourcePosition: { sourceId: 'source-synthetic-a', sequence: 1 },
  });
  const first = await repository.ingest(denied);
  assert.equal(first.status, 'rejected');
  if (first.status !== 'rejected') return;
  assert.equal(first.reason, 'source-not-admitted');
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_import_receipts').first()).count, 1);
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_source_positions').first()).count, 1);
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_canonical_records').first()).count, 0);
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_outbox').first()).count, 0);

  await miniflare.dispose();
  opened = await openD1(path);
  miniflare = opened.miniflare;
  database = opened.database;
  repository = createRepository();
  const replay = await repository.ingest({ ...denied, sourcePosition: { sourceId: 'source-synthetic-a', sequence: 2 } });
  assert.equal(replay.status, 'replay');
  if (replay.status === 'replay') assert.equal(replay.prior.status, 'rejected');
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_import_receipts').first()).count, 1);
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_source_positions').first()).count, 2);

  const conflictingDigest = importInput({
    identity: { ...denied.identity, payloadDigest: 'sha256:changed-same-source-version' },
    observed: { ...denied.observed },
    admission: denied.admission,
    archiveDigest: 'sha256:changed-same-source-version',
    sourcePosition: { sourceId: 'source-synthetic-a', sequence: 3 },
  });
  const conflict = await repository.ingest(conflictingDigest);
  assert.equal(conflict.status, 'receipt-conflict');
  if (conflict.status === 'receipt-conflict') {
    assert.equal(conflict.acceptedDigest, 'sha256:bytes-a');
    assert.equal(conflict.incomingDigest, 'sha256:changed-same-source-version');
  }
  assert.equal((await database.prepare('SELECT payload_digest FROM match_import_receipts').first()).payload_digest, 'sha256:bytes-a', 'conflicting delivery does not replace the accepted digest');
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_source_positions').first()).count, 3);

  const otherRecord = importInput({
    identity: { ...denied.identity, sourceRecordId: 'another-record', payloadDigest: 'sha256:another-record' },
    observed: { ...denied.observed, source: { sourceId: denied.identity.sourceId, sourceRecordId: 'another-record' } },
    admission: denied.admission,
    sourcePosition: { sourceId: 'source-synthetic-a', sequence: 1 },
  });
  await assert.rejects(repository.ingest(otherRecord), /source position already has a different receipt/);
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_import_receipts').first()).count, 1, 'position conflict leaves no new receipt');

  await database.prepare(`CREATE TRIGGER reject_synthetic_position BEFORE INSERT ON match_source_positions
    WHEN NEW.sequence = 4 BEGIN SELECT RAISE(ABORT, 'synthetic D1 batch rollback'); END`).run();
  const retryAfterRollback = importInput({
    identity: { ...denied.identity, sourceRecordId: 'rollback-record', payloadDigest: 'sha256:rollback-record' },
    observed: { ...denied.observed, source: { sourceId: denied.identity.sourceId, sourceRecordId: 'rollback-record' } },
    admission: denied.admission,
    sourcePosition: { sourceId: 'source-synthetic-a', sequence: 4 },
  });
  await assert.rejects(repository.ingest(retryAfterRollback), /synthetic D1 batch rollback/);
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_import_receipts').first()).count, 1, 'failed second statement rolled back the receipt insert');
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_source_positions').first()).count, 3);
  await database.prepare('DROP TRIGGER reject_synthetic_position').run();
  const retried = await repository.ingest(retryAfterRollback);
  assert.equal(retried.status, 'rejected');
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_import_receipts').first()).count, 2);
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_source_positions').first()).count, 4);

  const canonicalImport = importInput({
    identity: { ...denied.identity, sourceRecordId: 'canonical-blocked', payloadDigest: 'sha256:canonical-blocked' },
    observed: { ...denied.observed, source: { sourceId: denied.identity.sourceId, sourceRecordId: 'canonical-blocked' }, outcome: { status: 'unknown' } },
    admission: { ...denied.admission, allowed: true },
    sourcePosition: { sourceId: 'source-synthetic-a', sequence: 5 },
  });
  await assert.rejects(new D1HistoricalImportTransactionBoundary(database).run(transaction => transaction.commitImport({
    ...canonicalImport, receiptId: 'direct-unprojected-receipt', observationId: 'direct-unprojected-observation', processingKey: 'direct-unprojected-key',
  })), /lacks canonicalReadRecord/, 'the persistence boundary still fails closed when Application supplies no projection');
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_import_receipts').first()).count, 2);
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_source_positions').first()).count, 4);

  const projectedCanonicalRecord = preflightHistoricalImport(canonicalImport).canonicalReadRecord;
  const invalidCanonicalRecords = [
    { record: { ...projectedCanonicalRecord, matchId: 'other-canonical-match' }, message: /must match the approved match association and revision/ },
    { record: { ...projectedCanonicalRecord, revision: 'other-canonical-revision' }, message: /must match the approved match association and revision/ },
    { record: { ...projectedCanonicalRecord, sourceAssociations: projectedCanonicalRecord.sourceAssociations.map(source => ({ ...source, payloadDigest: 'sha256:wrong-source-digest' })) }, message: /exact imported source association/ },
  ];
  for (const [index, invalid] of invalidCanonicalRecords.entries()) {
    await assert.rejects(new D1HistoricalImportTransactionBoundary(database).run(transaction => transaction.commitImport({
      ...canonicalImport, canonicalReadRecord: invalid.record, receiptId: `direct-invalid-projection-${index}`, observationId: `direct-invalid-observation-${index}`, processingKey: `direct-invalid-key-${index}`,
    })), invalid.message, `the D1 persistence boundary rejects invalid canonical match/revision/source case ${index + 1}`);
    assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_import_receipts').first()).count, 2, 'invalid canonical input stages no receipt');
    assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_source_positions').first()).count, 4, 'invalid canonical input does not advance the source position');
  }

  const noConfirmedFacts = importInput({
    identity: { ...canonicalImport.identity, sourceId: 'source-synthetic-empty', sourceRecordId: 'empty-record', payloadDigest: 'sha256:empty-fields' },
    admission: { ...canonicalImport.admission, sourceId: 'source-synthetic-empty' },
    observed: {
      source: { sourceId: 'source-synthetic-empty', sourceRecordId: 'empty-record' },
      map: { status: 'unknown' }, playedAt: { status: 'unknown' }, outcome: { status: 'unknown' },
      participants: [{ personId: null, identity: 'unknown' }],
    },
    association: { status: 'accepted', canonicalMatchId: 'match-no-confirmed-facts', expectedRevision: null, evidenceRef: 'evidence:synthetic-reviewed-link' },
    sourcePosition: { sourceId: 'source-synthetic-empty', sequence: 1 },
  });
  const emptyDisposition = await repository.ingest(noConfirmedFacts);
  assert.equal(emptyDisposition.status, 'quarantined');
  if (emptyDisposition.status === 'quarantined') assert.equal(emptyDisposition.reason, 'insufficient-match-evidence');
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_canonical_records WHERE match_id = ?').bind('match-no-confirmed-facts').first()).count, 0);
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_import_receipts WHERE source_record_id = ? AND disposition = ?').bind('empty-record', 'quarantined').first()).count, 1, 'quarantine receipt is committed with its source position');
  assert.equal((await database.prepare('SELECT disposition FROM match_source_positions WHERE source_id = ? AND sequence = 1').bind('source-synthetic-empty').first()).disposition, 'quarantined', 'position advances only with durable quarantine disposition');

  const imported = await repository.ingest(canonicalImport);
  assert.equal(imported.status, 'incomplete', 'unknown scope and partial facts are preserved without blocking canonical storage');
  assert.equal((await database.prepare('SELECT revision FROM match_canonical_records WHERE match_id = ?').bind('match-stable-opaque-1').first()).revision, 'match-revision-1');
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_canonical_revisions WHERE match_id = ?').bind('match-stable-opaque-1').first()).count, 1);
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_participations WHERE match_id = ?').bind('match-stable-opaque-1').first()).count, 2, 'unknown identity and nickname do not create profile participation links');
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_source_associations WHERE match_id = ?').bind('match-stable-opaque-1').first()).count, 1);
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_outbox WHERE task_key = ?').bind('statistics-rebuild:match-stable-opaque-1:match-revision-1').first()).count, 1);
  await miniflare.dispose();
  opened = await openD1(path);
  miniflare = opened.miniflare;
  database = opened.database;
  repository = createRepository();
  let d1Read = new D1MatchReadRepository(database);
  const canonicalSnapshot = await d1Read.readCanonicalSnapshot();
  const canonicalStored = canonicalSnapshot.items.find(item => item.matchId === 'match-stable-opaque-1');
  assert.equal(canonicalStored.playedAt.status, 'unknown');
  assert.equal(canonicalStored.statisticalScope, 'unknown');
  assert.equal(canonicalStored.format.status, 'unknown');
  assert.equal(canonicalStored.teams.status, 'unknown');
  assert.equal(canonicalStored.outcome, 'unknown', 'unknown result remains unknown');
  assert.equal(canonicalStored.completeness, 'incomplete');
  assert.equal(canonicalStored.statistics, 'unknown', 'unclassified matches do not enter statistical totals');
  assert.equal(canonicalStored.participants[2].personId, null);
  assert.equal(canonicalStored.participants[2].statistics, undefined, 'unknown statistics remain absent rather than zero-filled');
  assert.deepEqual((await d1Read.recordsForPerson('person-mad-a')).map(item => item.matchId), ['match-stable-opaque-1']);
  assert.deepEqual(await d1Read.recordsForPerson('SameNick'), [], 'nickname equality does not imply identity');

  const readFields = ['result', 'completeness', 'map', 'matchDate', 'matchFormat', 'teamDisplayNames', 'composition', 'playerStatistics', 'historicalPlayerNickname'];
  const readApplication = new MatchReadApplication({
    async authorizeList() { return { allowed: true, accessRevision: 'd1-synthetic-access-r1', fields: readFields }; },
    async authorizeCard() { return { allowed: true, accessRevision: 'd1-synthetic-access-r1', fields: readFields }; },
  }, d1Read);
  const publicPage = await readApplication.list({ principalId: 'synthetic-principal', sessionId: 'synthetic-session' }, { limit: 10 });
  assert.equal(publicPage.status, 'ok');
  if (publicPage.status === 'ok') {
    assert.equal(publicPage.items.length, 1);
    assert.deepEqual(publicPage.items[0].fields.map, { status: 'confirmed', name: 'de_mirage' });
    assert.deepEqual(publicPage.items[0].fields.matchDate, { status: 'confirmed', precision: 'day', day: '2023-04-12' });
    assert.equal(publicPage.items[0].fields.result, 'unknown');
    assert.equal(publicPage.items[0].fields.completeness, 'incomplete');
    assert.deepEqual(publicPage.items[0].fields.composition, { status: 'unknown' });
    assert.deepEqual(publicPage.items[0].fields.teams, { status: 'unknown' });
    assert.equal(Object.hasOwn(publicPage.items[0].fields, 'matchFormat'), false);
  }

  const replayedCanonical = await repository.ingest({ ...canonicalImport, sourcePosition: { sourceId: 'source-synthetic-a', sequence: 6 } });
  assert.equal(replayedCanonical.status, 'replay');
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_canonical_revisions WHERE match_id = ?').bind('match-stable-opaque-1').first()).count, 1, 'replay adds no canonical revision');
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_outbox WHERE match_id = ?').bind('match-stable-opaque-1').first()).count, 1, 'replay does not double enqueue rebuild');

  const sourceConflict = importInput({
    ...canonicalImport,
    identity: { ...canonicalImport.identity, payloadDigest: 'sha256:conflicting-same-version' },
    archiveDigest: 'sha256:conflicting-same-version',
    sourcePosition: { sourceId: 'source-synthetic-a', sequence: 7 },
  });
  const sourceDigestConflict = await repository.ingest(sourceConflict);
  assert.equal(sourceDigestConflict.status, 'receipt-conflict');
  assert.equal((await database.prepare('SELECT revision FROM match_canonical_records WHERE match_id = ?').bind('match-stable-opaque-1').first()).revision, 'match-revision-1', 'conflicting source digest does not change canonical revision');
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_outbox WHERE match_id = ?').bind('match-stable-opaque-1').first()).count, 1);

  const correction = importInput({
    identity: { ...canonicalImport.identity, sourceRecordVersion: 'upstream-revision-8', payloadDigest: 'sha256:bytes-b' },
    observed: { ...canonicalImport.observed },
    admission: canonicalImport.admission,
    association: { ...canonicalImport.association, expectedRevision: 'match-revision-1' },
    canonicalRevision: 'match-revision-2', archiveDigest: 'sha256:bytes-b',
    sourcePosition: { sourceId: 'source-synthetic-a', sequence: 8 },
  });
  const previousRecord = await d1Read.getById('match-stable-opaque-1');
  const correctionRecord = {
    ...previousRecord,
    revision: correction.canonicalRevision,
    sourceAssociations: previousRecord.sourceAssociations.map(source => ({ ...source,
      sourceRecordVersion: correction.identity.sourceRecordVersion, payloadDigest: correction.identity.payloadDigest })),
  };
  const viewBeforeRollback = await d1Read.readCanonicalViewRevision();
  await database.prepare(`CREATE TRIGGER reject_synthetic_correction BEFORE INSERT ON match_outbox
    WHEN NEW.revision = 'match-revision-2' BEGIN SELECT RAISE(ABORT, 'synthetic D1 canonical batch rollback'); END`).run();
  await assert.rejects(repository.ingest({ ...correction, canonicalReadRecord: correctionRecord }), /synthetic D1 canonical batch rollback/);
  assert.equal((await database.prepare('SELECT revision FROM match_canonical_records WHERE match_id = ?').bind('match-stable-opaque-1').first()).revision, 'match-revision-1', 'outbox failure rolls back the canonical head');
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_canonical_revisions WHERE revision = ?').bind('match-revision-2').first()).count, 0, 'outbox failure rolls back immutable revision');
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_import_receipts WHERE source_record_version = ?').bind('upstream-revision-8').first()).count, 0, 'failed correction is not acknowledged');
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_source_positions WHERE source_id = ? AND sequence = 8').bind('source-synthetic-a').first()).count, 0, 'failed correction does not consume its source position');
  assert.equal((await database.prepare('SELECT payload_digest FROM match_source_associations WHERE source_id = ? AND source_record_id = ?')
    .bind('source-synthetic-a', 'canonical-blocked').first()).payload_digest, 'sha256:canonical-blocked', 'failed correction rolls back provenance updates');
  assert.equal(await d1Read.readCanonicalViewRevision(), viewBeforeRollback, 'failed correction does not advance the canonical read token');
  await database.prepare('DROP TRIGGER reject_synthetic_correction').run();
  const corrected = await repository.ingest({ ...correction, canonicalReadRecord: correctionRecord });
  assert.equal(corrected.status, 'incomplete');
  assert.equal((await database.prepare('SELECT revision FROM match_canonical_records WHERE match_id = ?').bind('match-stable-opaque-1').first()).revision, 'match-revision-2');
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_canonical_revisions WHERE match_id = ?').bind('match-stable-opaque-1').first()).count, 2);
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_outbox WHERE match_id = ?').bind('match-stable-opaque-1').first()).count, 2, 'confirmed correction enqueues one rebuild for the new canonical revision');
  assert.equal((await database.prepare('SELECT payload_digest FROM match_source_associations WHERE source_id = ? AND source_record_id = ?')
    .bind('source-synthetic-a', 'canonical-blocked').first()).payload_digest, 'sha256:bytes-b');

  const staleCorrection = importInput({
    identity: { ...correction.identity, sourceRecordVersion: 'upstream-revision-9', payloadDigest: 'sha256:bytes-c' },
    observed: correction.observed,
    admission: correction.admission,
    association: { ...correction.association, expectedRevision: 'match-revision-1' },
    canonicalRevision: 'match-revision-3', archiveDigest: 'sha256:bytes-c',
    sourcePosition: { sourceId: 'source-synthetic-a', sequence: 9 },
  });
  const correctedRecord = await d1Read.getById('match-stable-opaque-1');
  const staleResult = await repository.ingest({ ...staleCorrection, canonicalReadRecord: {
    ...correctedRecord,
    revision: staleCorrection.canonicalRevision,
    sourceAssociations: correctedRecord.sourceAssociations.map(source => ({ ...source,
      sourceRecordVersion: staleCorrection.identity.sourceRecordVersion, payloadDigest: staleCorrection.identity.payloadDigest })),
  } });
  assert.equal(staleResult.status, 'quarantined');
  if (staleResult.status === 'quarantined') assert.equal(staleResult.reason, 'revision-conflict');
  assert.equal((await database.prepare('SELECT revision FROM match_canonical_records WHERE match_id = ?').bind('match-stable-opaque-1').first()).revision, 'match-revision-2', 'stale correction leaves current canonical head unchanged');
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_outbox WHERE match_id = ?').bind('match-stable-opaque-1').first()).count, 2, 'stale correction does not enqueue statistics rebuild');

  const richImport = importInput({
    identity: { ...canonicalImport.identity, sourceId: 'source-synthetic-rich', sourceRecordId: 'rich-record', sourceRecordVersion: 'rich-v1', payloadDigest: 'sha256:rich-v1' },
    admission: { ...canonicalImport.admission, sourceId: 'source-synthetic-rich' },
    observed: {
      source: { sourceId: 'source-synthetic-rich', sourceRecordId: 'rich-record' },
      map: { status: 'confirmed', value: 'de_mirage', evidenceRef: 'evidence:rich-map' },
      playedAt: { status: 'confirmed', value: { value: '2023-04-12', precision: 'day' }, evidenceRef: 'evidence:rich-date' },
      outcome: { status: 'confirmed', value: 'win', evidenceRef: 'evidence:rich-result' },
      participants: [
        { personId: 'person-rich-a', identity: 'confirmed', identityEvidenceRef: 'evidence:rich-id-a', teamId: 'team-rich-mad', teamEvidenceRef: 'evidence:rich-team-a', membershipAtMatch: 'confirmed', membershipEvidenceRef: 'evidence:rich-member-a', statistics: { kills: 20, deaths: 10, assists: 4 } },
        { personId: 'person-rich-b', identity: 'confirmed', identityEvidenceRef: 'evidence:rich-id-b', teamId: 'team-rich-mad', teamEvidenceRef: 'evidence:rich-team-b', membershipAtMatch: 'confirmed', membershipEvidenceRef: 'evidence:rich-member-b', statistics: { kills: 16, deaths: 12, assists: 6 } },
      ],
    },
    association: { status: 'accepted', canonicalMatchId: 'match-rich-d1', expectedRevision: null, evidenceRef: 'evidence:rich-link' },
    canonicalRevision: 'rich-r1', archiveDigest: 'sha256:rich-v1', sourcePosition: { sourceId: 'source-synthetic-rich', sequence: 1 },
    canonicalReadRecord: {
      matchId: 'match-rich-d1', revision: 'rich-r1', statisticalScope: 'eligible', playedAt: { status: 'unknown' },
      matchDate: { status: 'confirmed', precision: 'day', day: '2023-04-12', evidenceRef: 'evidence:rich-date' },
      format: { status: 'confirmed', value: 'CS2', evidenceRef: 'evidence:rich-format' },
      map: { status: 'confirmed', value: 'de_mirage', evidenceRef: 'evidence:rich-map' },
      outcome: 'win', completeness: 'complete', statistics: 'eligible',
      teams: { status: 'confirmed', value: [{ teamId: 'team-rich-mad', rosterSize: 5 }, { teamId: 'team-rich-opponent', rosterSize: 5 }], evidenceRef: 'evidence:rich-teams' },
      participants: [
        { personId: 'person-rich-a', identityStatus: 'confirmed', teamId: 'team-rich-mad', teamAssignment: 'confirmed', membershipAtMatch: 'confirmed', statistics: { kills: 20, deaths: 10, assists: 4 } },
        { personId: 'person-rich-b', identityStatus: 'confirmed', teamId: 'team-rich-mad', teamAssignment: 'confirmed', membershipAtMatch: 'confirmed', statistics: { kills: 16, deaths: 12, assists: 6 } },
      ],
      sourceAssociations: [{ sourceId: 'source-synthetic-rich', sourceRecordId: 'rich-record', sourceRecordVersion: 'rich-v1', payloadDigest: 'sha256:rich-v1' }],
    },
  });
  assert.equal((await repository.ingest(richImport)).status, 'accepted');
  const incompleteFallback = importInput({
    identity: { ...richImport.identity, sourceRecordVersion: 'rich-v2', payloadDigest: 'sha256:rich-v2' },
    admission: richImport.admission,
    observed: {
      source: { sourceId: 'source-synthetic-rich', sourceRecordId: 'rich-record' },
      map: { status: 'confirmed', value: 'de_mirage', evidenceRef: 'evidence:rich-map' },
      playedAt: { status: 'unknown' }, outcome: { status: 'unknown' },
      participants: [{ personId: 'person-rich-a', identity: 'confirmed' }, { personId: 'person-rich-b', identity: 'confirmed' }],
    },
    association: { ...richImport.association, expectedRevision: 'rich-r1' },
    canonicalRevision: 'rich-r2', archiveDigest: 'sha256:rich-v2', sourcePosition: { sourceId: 'source-synthetic-rich', sequence: 2 },
  });
  const fallbackResult = await repository.ingest(incompleteFallback);
  assert.equal(fallbackResult.status, 'quarantined', 'conservative fallback must not downgrade a richer canonical read record');
  if (fallbackResult.status === 'quarantined') assert.equal(fallbackResult.reason, 'insufficient-match-evidence');
  const richCurrent = await d1Read.getById('match-rich-d1');
  assert.equal(richCurrent.revision, 'rich-r1');
  assert.equal(richCurrent.format.status, 'confirmed');
  assert.equal(richCurrent.teams.status, 'confirmed');
  assert.equal(richCurrent.outcome, 'win');
  assert.equal(richCurrent.statistics, 'eligible');
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_canonical_revisions WHERE match_id = ?').bind('match-rich-d1').first()).count, 1);
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_outbox WHERE match_id = ?').bind('match-rich-d1').first()).count, 1, 'fallback quarantine creates no second statistics task');
  assert.equal((await database.prepare('SELECT payload_digest FROM match_source_associations WHERE source_id = ? AND source_record_id = ?').bind('source-synthetic-rich', 'rich-record').first()).payload_digest, 'sha256:rich-v1');
  assert.equal((await database.prepare('SELECT disposition FROM match_source_positions WHERE source_id = ? AND sequence = ?').bind('source-synthetic-rich', 2).first()).disposition, 'quarantined');

  await miniflare.dispose();
  opened = await openD1(path);
  miniflare = opened.miniflare;
  database = opened.database;
  repository = createRepository();
  d1Read = new D1MatchReadRepository(database);
  const fallbackReplay = await repository.ingest({ ...incompleteFallback, sourcePosition: { sourceId: 'source-synthetic-rich', sequence: 3 } });
  assert.equal(fallbackReplay.status, 'replay');
  assert.equal((await database.prepare('SELECT revision FROM match_canonical_records WHERE match_id = ?').bind('match-rich-d1').first()).revision, 'rich-r1');
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_outbox WHERE match_id = ?').bind('match-rich-d1').first()).count, 1, 'replay after restart does not create another statistics task');
  await miniflare.dispose();
  miniflare = undefined;
});

function statisticsImport({ matchId, revision, sourceVersion, digest, sequence, completeness = 'complete', outcome = 'win', unknownTeams = false, concession = false, kills = 20 }) {
  const sourceId = `source-statistics-${matchId}`;
  const sourceRecordId = matchId;
  const participants = Array.from({ length: 10 }, (_, index) => {
    const isMad = index < 5;
    const personId = `person-${matchId}-${isMad ? 'mad' : 'opponent'}-${(index % 5) + 1}`;
    return {
      personId,
      identity: 'confirmed',
      identityEvidenceRef: `evidence:identity:${personId}`,
      teamId: isMad ? 'team-synthetic-mad' : 'team-synthetic-opponent',
      teamEvidenceRef: `evidence:team:${personId}`,
      membershipAtMatch: isMad ? 'confirmed' : 'not_member',
      membershipEvidenceRef: `evidence:membership:${personId}`,
      statistics: isMad ? { kills: kills + index, deaths: 10 + index, assists: 3 + index } : { kills: 15 + index },
    };
  });
  const assessment = assessMatch({
    format: { status: 'confirmed', value: 'CS2', evidenceRef: 'evidence:format:synthetic' },
    teams: unknownTeams ? { status: 'unknown' } : {
      status: 'confirmed',
      value: [{ teamId: 'team-synthetic-mad', rosterSize: 5 }, { teamId: 'team-synthetic-opponent', rosterSize: 5 }],
      evidenceRef: 'evidence:teams:synthetic',
    },
    participants: participants.map(person => ({
      personId: person.personId, identityStatus: person.identity,
      identityEvidenceRef: person.identityEvidenceRef,
      teamId: person.teamId, teamAssignment: 'confirmed', teamEvidenceRef: person.teamEvidenceRef,
      membershipAtMatch: person.membershipAtMatch, membershipEvidenceRef: person.membershipEvidenceRef,
    })),
    outcome, completeness, concession,
  });
  const identity = { sourceId, sourceRecordId, sourceRecordVersion: sourceVersion, reliableVersion: true, payloadDigest: digest };
  const readRecord = {
    matchId, revision, statisticalScope: assessment.statisticalScope,
    playedAt: { status: 'unknown' }, matchDate: { status: 'unknown' },
    format: { status: 'confirmed', value: 'CS2', evidenceRef: 'evidence:format:synthetic' },
    teams: unknownTeams ? { status: 'unknown' } : {
      status: 'confirmed', value: [{ teamId: 'team-synthetic-mad', rosterSize: 5 }, { teamId: 'team-synthetic-opponent', rosterSize: 5 }],
      evidenceRef: 'evidence:teams:synthetic',
    },
    outcome: assessment.outcome, completeness: assessment.completeness, statistics: assessment.statistics,
    ...(concession ? { concession: { status: 'confirmed', teamId: 'team-synthetic-mad' } } : {}),
    participants: participants.map(person => ({
      personId: person.personId, identityStatus: 'confirmed', teamId: person.teamId,
      teamAssignment: 'confirmed', membershipAtMatch: person.membershipAtMatch,
      statistics: person.statistics,
    })),
    sourceAssociations: [{ sourceId, sourceRecordId, sourceRecordVersion: sourceVersion, payloadDigest: digest }],
  };
  return importInput({
    identity,
    admission: { sourceId, descriptorRevision: 'statistics-source-synthetic-r1', allowed: true, archiveRights: 'unknown', purpose: 'synthetic-statistics-test', retentionClass: 'other-source' },
    observed: {
      source: { sourceId, sourceRecordId },
      map: { status: 'confirmed', value: 'de_mirage', evidenceRef: 'evidence:map:synthetic' },
      playedAt: { status: 'confirmed', value: { value: '2023-04-12', precision: 'day' }, evidenceRef: 'evidence:date:synthetic' },
      outcome: outcome === 'unknown' ? { status: 'unknown' } : { status: 'confirmed', value: outcome, evidenceRef: 'evidence:outcome:synthetic' },
      participants,
    },
    association: { status: 'accepted', canonicalMatchId: matchId, expectedRevision: sequence === 1 ? null : 'stats-r1', evidenceRef: 'evidence:match-link:synthetic' },
    canonicalRevision: revision, canonicalReadRecord: readRecord,
    archiveReference: null, archiveDigest: null,
    sourcePosition: { sourceId, sequence },
  });
}

test('D1 canonical writer keeps 0023 scope columns aligned on insert and revision update, and supports pre-0023 schema', async t => {
  const path = await mkdtemp(join(tmpdir(), 'mad-d1-scope-projection-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  let miniflare;
  t.after(async () => { await miniflare?.dispose(); });
  const opened = await openD1(path);
  miniflare = opened.miniflare;
  const { database } = opened;
  const migrationNames = [
    '0001_foundation_event_receipts.sql', '0002_matches_d1_core.sql', '0003_matches_read_view_revision.sql',
    '0004_identity_sessions.sql', '0005_community_identity_reads.sql', '0007_community_calendar_creations.sql',
    '0008_matches_statistics_contributions.sql', '0016_community_admin_controls.sql', '0017_community_lobby_invitations.sql',
    '0019_community_remediation_guards.sql', '0020_community_ag05_security_remediation.sql',
  ];
  for (const name of migrationNames) await applyMigration(database, await readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8'));

  let nextReceipt = 0;
  const createRepository = () => new HistoricalImportRepository(
    new D1HistoricalImportTransactionBoundary(database),
    () => `scope-projection-receipt-${++nextReceipt}`,
  );
  const repository = createRepository();
  const pre0023 = statisticsImport({
    matchId: 'match-scope-pre-0023', revision: 'pre-r1', sourceVersion: 'pre-v1', digest: 'sha256:pre-v1', sequence: 1,
  });
  assert.equal((await repository.ingest(pre0023)).status, 'accepted', 'writer keeps its supported pre-0023 schema path');
  const oldColumns = await database.prepare('PRAGMA table_info(match_canonical_records)').all();
  assert.equal(oldColumns.results.some(column => column.name === 'statistical_scope' || column.name === 'historical_eligibility'), false);

  await applyMigration(database, await readFile(new URL('../migrations/0023_match_projection_typed_columns.sql', import.meta.url), 'utf8'));
  const currentColumns = await database.prepare('PRAGMA table_info(match_canonical_records)').all();
  assert.equal(currentColumns.results.some(column => column.name === 'statistical_scope'), true);
  assert.equal(currentColumns.results.some(column => column.name === 'historical_eligibility'), true);

  const makeScopeImport = ({ revision, sourceVersion, digest, sequence, expectedRevision, statisticalScope, historicalEligibility }) => {
    const input = statisticsImport({
      matchId: 'match-scope-transition', revision, sourceVersion, digest, sequence,
      outcome: statisticalScope === 'unknown' ? 'unknown' : 'win', unknownTeams: statisticalScope === 'unknown',
    });
    input.association = { ...input.association, expectedRevision };
    input.canonicalReadRecord = {
      ...input.canonicalReadRecord,
      revision,
      statisticalScope,
      historicalEligibility,
      ...(statisticalScope === 'excluded' ? { statistics: 'excluded' } : {}),
    };
    return input;
  };
  const transitions = [
    { revision: 'scope-r1', sourceVersion: 'scope-v1', digest: 'sha256:scope-v1', sequence: 1, expectedRevision: null, statisticalScope: 'unknown', historicalEligibility: 'unknown' },
    { revision: 'scope-r2', sourceVersion: 'scope-v2', digest: 'sha256:scope-v2', sequence: 2, expectedRevision: 'scope-r1', statisticalScope: 'eligible', historicalEligibility: 'eligible' },
    { revision: 'scope-r3', sourceVersion: 'scope-v3', digest: 'sha256:scope-v3', sequence: 3, expectedRevision: 'scope-r2', statisticalScope: 'excluded', historicalEligibility: 'excluded' },
  ];
  for (const transition of transitions) {
    const input = makeScopeImport(transition);
    const result = await repository.ingest(input);
    assert.ok(result.status === 'accepted' || result.status === 'incomplete');
    const stored = await database.prepare(`SELECT statistical_scope, historical_eligibility, record_json
      FROM match_canonical_records WHERE match_id = ?`).bind('match-scope-transition').first();
    assert.equal(stored.statistical_scope, transition.statisticalScope);
    assert.equal(stored.historical_eligibility, transition.historicalEligibility);
    const canonical = JSON.parse(stored.record_json);
    assert.equal(canonical.statisticalScope, transition.statisticalScope);
    assert.equal(canonical.historicalEligibility, transition.historicalEligibility);
    const backfillProjection = extractCanonicalColumns(canonical, null);
    assert.equal(backfillProjection.statistical_scope, transition.statisticalScope);
    assert.equal(backfillProjection.historical_eligibility, transition.historicalEligibility);
  }
});

test('D1 statistics outbox publishes current classified contributions once and resumes after restart', async t => {
  const path = await mkdtemp(join(tmpdir(), 'mad-d1-statistics-outbox-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  let miniflare;
  t.after(async () => { await miniflare?.dispose(); });
  const migrationNames = [
    '0001_foundation_event_receipts.sql', '0002_matches_d1_core.sql',
    '0003_matches_read_view_revision.sql', '0004_identity_sessions.sql',
    '0005_community_identity_reads.sql', '0007_community_calendar_creations.sql',
    '0008_matches_statistics_contributions.sql',
    '0016_community_admin_controls.sql', '0017_community_lobby_invitations.sql',
    '0019_community_remediation_guards.sql', '0020_community_ag05_security_remediation.sql',
    '0023_match_projection_typed_columns.sql',
  ];
  let opened = await openD1(path);
  miniflare = opened.miniflare;
  let database = opened.database;
  for (const name of migrationNames) await applyMigration(database, await readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8'));
  let nextId = 0;
  const createImporter = () => new HistoricalImportRepository(new D1HistoricalImportTransactionBoundary(database), () => `statistics-receipt-${++nextId}`);
  let importer = createImporter();
  let consumer = new D1StatisticsRebuildOutboxConsumer(database);

  const accepted = statisticsImport({ matchId: 'match-statistics-synthetic', revision: 'stats-r1', sourceVersion: 'stats-source-v1', digest: 'sha256:stats-v1', sequence: 1 });
  assert.deepEqual({ status: (await importer.ingest(accepted)).status, scope: accepted.canonicalReadRecord.statisticalScope, classification: accepted.canonicalReadRecord.statistics },
    { status: 'accepted', scope: 'eligible', classification: 'eligible' }, 'canonical assessment is the existing domain producer');
  assert.deepEqual(JSON.parse((await database.prepare('SELECT payload_json FROM match_outbox WHERE task_key = ?')
    .bind('statistics-rebuild:match-statistics-synthetic:stats-r1').first()).payload_json),
  { matchId: 'match-statistics-synthetic', revision: 'stats-r1' }, 'consumer validates the existing outbox envelope');
  assert.deepEqual(await consumer.drain(), {
    outcomes: [{ taskKey: 'statistics-rebuild:match-statistics-synthetic:stats-r1', status: 'delivered' }], nextCursor: null,
  });
  const first = await consumer.forPerson('person-match-statistics-synthetic-mad-1');
  assert.equal(first.length, 1);
  assert.deepEqual({ revision: first[0].revision, outcome: first[0].outcome, eligible: first[0].eligible, kills: first[0].statistics.kills },
    { revision: 'stats-r1', outcome: 'win', eligible: true, kills: 20 });
  assert.equal((await consumer.forPerson('person-match-statistics-synthetic-opponent-1')).length, 0, 'non-members do not receive player contributions');
  assert.deepEqual({ matches: aggregateMatchStatistics(first).matches, wins: aggregateMatchStatistics(first).wins, kills: aggregateMatchStatistics(first).kills },
    { matches: 1, wins: 1, kills: 20 });

  assert.equal((await importer.ingest(accepted)).status, 'replay');
  assert.deepEqual(await consumer.drain(), { outcomes: [], nextCursor: null }, 'replay creates no second outbox generation');
  assert.equal((await consumer.forPerson('person-match-statistics-synthetic-mad-1')).length, 1);

  await miniflare.dispose();
  opened = await openD1(path);
  miniflare = opened.miniflare;
  database = opened.database;
  importer = createImporter();
  consumer = new D1StatisticsRebuildOutboxConsumer(database);
  assert.equal((await consumer.forPerson('person-match-statistics-synthetic-mad-1'))[0].revision, 'stats-r1', 'committed contribution survives adapter restart');

  const correction = statisticsImport({ matchId: 'match-statistics-synthetic', revision: 'stats-r2', sourceVersion: 'stats-source-v2', digest: 'sha256:stats-v2', sequence: 2, kills: 25 });
  assert.equal(correction.association.expectedRevision, 'stats-r1');
  assert.equal((await importer.ingest(correction)).status, 'accepted');
  assert.deepEqual(await consumer.drain(), {
    outcomes: [{ taskKey: 'statistics-rebuild:match-statistics-synthetic:stats-r2', status: 'delivered' }], nextCursor: null,
  });
  const current = await consumer.forPerson('person-match-statistics-synthetic-mad-1');
  assert.equal(current.length, 1, 'replacement does not double-count the prior canonical revision');
  assert.deepEqual({ revision: current[0].revision, matches: aggregateMatchStatistics(current).matches, kills: aggregateMatchStatistics(current).kills },
    { revision: 'stats-r2', matches: 1, kills: 25 });
  assert.equal((await database.prepare('SELECT COUNT(*) AS count FROM match_statistics_contributions WHERE match_id = ? AND revision = ?')
    .bind('match-statistics-synthetic', 'stats-r1').first()).count, 0, 'the previous revision contribution set was replaced');

  const unknown = statisticsImport({ matchId: 'match-a-unknown-synthetic', revision: 'unknown-r1', sourceVersion: 'unknown-v1', digest: 'sha256:unknown-v1', sequence: 1, outcome: 'unknown', unknownTeams: true });
  const eligibleAfterUnknown = statisticsImport({ matchId: 'match-b-eligible-synthetic', revision: 'eligible-r1', sourceVersion: 'eligible-v1', digest: 'sha256:eligible-v1', sequence: 1 });
  const incomplete = statisticsImport({ matchId: 'match-c-incomplete-synthetic', revision: 'incomplete-r1', sourceVersion: 'incomplete-v1', digest: 'sha256:incomplete-v1', sequence: 1, completeness: 'incomplete' });
  const surrendered = statisticsImport({ matchId: 'match-d-surrender-synthetic', revision: 'surrender-r1', sourceVersion: 'surrender-v1', digest: 'sha256:surrender-v1', sequence: 1, outcome: 'loss', concession: true });
  assert.deepEqual([ (await importer.ingest(unknown)).status, (await importer.ingest(eligibleAfterUnknown)).status, (await importer.ingest(incomplete)).status, (await importer.ingest(surrendered)).status ], ['incomplete', 'accepted', 'accepted', 'accepted']);

  const firstPage = await consumer.drain(1);
  assert.deepEqual(firstPage, {
    outcomes: [{ taskKey: 'statistics-rebuild:match-a-unknown-synthetic:unknown-r1', status: 'delivered' }],
    nextCursor: 'statistics-rebuild:match-a-unknown-synthetic:unknown-r1',
  }, 'confirmed individual stats on unknown-scope matches are projected without strict eligibility');
  const unknownRow = await database.prepare(
    'SELECT strict_eligible, historical_eligible, outcome FROM (SELECT strict_eligible, historical_eligible, result AS outcome FROM match_statistics_contributions WHERE match_id = ?)',
  ).bind('match-a-unknown-synthetic').first();
  assert.deepEqual(unknownRow, { strict_eligible: 0, historical_eligible: 0, outcome: 'unknown' });
  const eligiblePage = await consumer.drain(1);
  assert.deepEqual(eligiblePage, {
    outcomes: [{ taskKey: 'statistics-rebuild:match-b-eligible-synthetic:eligible-r1', status: 'delivered' }],
    nextCursor: 'statistics-rebuild:match-b-eligible-synthetic:eligible-r1',
  }, 'a subsequent bounded call advances to the next task');
  const eligibleRow = await database.prepare(
    'SELECT strict_eligible, historical_eligible, kills FROM match_statistics_contributions WHERE match_id = ?',
  ).bind('match-b-eligible-synthetic').first();
  assert.equal(eligibleRow.strict_eligible, 1);
  assert.equal(eligibleRow.historical_eligible, 1);
  assert.ok(typeof eligibleRow.kills === 'number');

  // Simulate a worker restart between pages. The caller resumes from the returned keyset cursor;
  // no database claim/state is added, and the remaining bounded pages continue.
  await miniflare.dispose();
  opened = await openD1(path);
  miniflare = opened.miniflare;
  database = opened.database;
  importer = createImporter();
  consumer = new D1StatisticsRebuildOutboxConsumer(database);
  let page = await consumer.drain(1, eligiblePage.nextCursor);
  assert.equal(page.outcomes[0].status, 'delivered');
  assert.equal(page.outcomes[0].taskKey, 'statistics-rebuild:match-c-incomplete-synthetic:incomplete-r1');
  page = await consumer.drain(1, page.nextCursor);
  assert.equal(page.outcomes[0].status, 'delivered');
  assert.equal(page.outcomes[0].taskKey, 'statistics-rebuild:match-d-surrender-synthetic:surrender-r1');
  assert.deepEqual(await consumer.drain(1, page.nextCursor), { outcomes: [], nextCursor: null }, 'end-of-sweep resets the next bounded pass');
  assert.equal((await database.prepare('SELECT strict_eligible FROM match_statistics_contributions WHERE match_id = ?')
    .bind('match-c-incomplete-synthetic').first()).strict_eligible, 0);
  assert.equal((await database.prepare('SELECT state FROM match_outbox WHERE task_key = ?').bind(firstPage.nextCursor).first()).state, 'delivered');

  const restored = await consumer.forPerson('person-match-statistics-synthetic-mad-1');
  assert.equal(restored.length, 1);
  assert.deepEqual({ revision: restored[0].revision, matches: aggregateMatchStatistics(restored).matches, kills: aggregateMatchStatistics(restored).kills },
    { revision: 'stats-r2', matches: 1, kills: 25 }, 'restored current-revision projection remains single-counted');
  assert.equal((await importer.ingest(correction)).status, 'replay');
  assert.deepEqual(await consumer.drain(), {
    outcomes: [],
    nextCursor: null,
  }, 'restart/replay does not re-enqueue or double-publish delivered tasks');
  assert.equal((await consumer.forPerson('person-match-statistics-synthetic-mad-1')).length, 1);
  await miniflare.dispose();
  miniflare = undefined;
});
