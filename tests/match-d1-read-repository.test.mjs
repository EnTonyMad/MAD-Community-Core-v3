import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { compareCanonicalMatchRecency, canonicalMatchRecencyKey } from '../modules/matches/src/application.ts';
import { D1MatchReadRepository } from '../modules/matches/src/persistence/d1-match-read-repository.ts';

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

test('D1 indexed canonical pages and profile reads share the comparator across a local process restart', async t => {
  const path = await mkdtemp(join(tmpdir(), 'mad-d1-read-contract-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  let miniflare;
  t.after(async () => { await miniflare?.dispose(); });
  const foundation = await readFile(new URL('../migrations/0001_foundation_event_receipts.sql', import.meta.url), 'utf8');
  const matches = await readFile(new URL('../migrations/0002_matches_d1_core.sql', import.meta.url), 'utf8');
  const readRevision = await readFile(new URL('../migrations/0003_matches_read_view_revision.sql', import.meta.url), 'utf8');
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
  const statements = records.flatMap(record => [
    database.prepare('INSERT INTO match_canonical_revisions(match_id, revision, expected_revision, record_json, evidence_ref) VALUES(?, ?, NULL, ?, ?)')
      .bind(record.matchId, record.revision, JSON.stringify(record), 'evidence-d1-synthetic-revision'),
    database.prepare('INSERT INTO match_canonical_records(match_id, revision, date_sort_key, record_json) VALUES(?, ?, ?, ?)')
      .bind(record.matchId, record.revision, canonicalMatchRecencyKey(record), JSON.stringify(record)),
    ...record.participants.filter(participant => participant.personId).map(participant => database.prepare('INSERT INTO match_participations(match_id, person_id) VALUES(?, ?)').bind(record.matchId, participant.personId)),
  ]);
  await database.batch(statements);
  const repository = new D1MatchReadRepository(database);
  const reference = await repository.referenceFor('match-d1-newest');
  const first = await repository.list({ view: 'canonical-match-list-v1', limit: 2, cursor: null });
  assert.equal(first.status, 'ok');
  if (first.status !== 'ok') return;
  assert.ok(first.nextCursor);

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
