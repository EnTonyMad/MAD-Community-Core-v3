import test from 'node:test';
import assert from 'node:assert/strict';
import { InMemoryMatchReadRepository } from '../modules/matches/src/testing/in-memory-match-read-repository.ts';
import {
  SYNTHETIC_MATCH_VIEW_REVISION,
  SYNTHETIC_OTHER_PERSON_ID,
  SYNTHETIC_PERSON_ID,
  syntheticMatch,
  syntheticMatchReadRecords,
} from './support/persistence/match-read-repository-fixtures.mjs';

const LIST_VIEW = 'canonical-match-list-v1';

test('list pages preserve each canonical revision and the same fixed view revision', async () => {
  const repository = new InMemoryMatchReadRepository(syntheticMatchReadRecords(), SYNTHETIC_MATCH_VIEW_REVISION);

  const first = await repository.list({ view: LIST_VIEW, limit: 2, cursor: null });
  assert.equal(first.status, 'ok');
  assert.deepEqual(first.items.map(({ matchId, revision }) => [matchId, revision]), [
    ['match-synthetic-001', 'match-revision-a'],
    ['match-synthetic-002', 'match-revision-b'],
  ]);
  assert.equal(first.viewRevision, SYNTHETIC_MATCH_VIEW_REVISION);
  assert.equal(typeof first.nextCursor, 'string');

  const second = await repository.list({ view: LIST_VIEW, limit: 2, cursor: first.nextCursor });
  assert.equal(second.status, 'ok');
  assert.deepEqual(second.items.map(({ matchId, revision }) => [matchId, revision]), [
    ['match-synthetic-003', 'match-revision-c'],
  ]);
  assert.equal(second.viewRevision, first.viewRevision);
  assert.equal(second.nextCursor, null);

  for (const item of [...first.items, ...second.items]) {
    const byId = await repository.getById(item.matchId);
    assert.equal(byId?.revision, item.revision, `getById must agree with list for ${item.matchId}`);
  }
  assert.equal(await repository.getById('match-synthetic-absent'), null);
});

test('a cursor is private to its fixed view and explicitly stale after the view revision changes', async () => {
  const repository = new InMemoryMatchReadRepository(syntheticMatchReadRecords(), SYNTHETIC_MATCH_VIEW_REVISION);
  const first = await repository.list({ view: LIST_VIEW, limit: 1, cursor: null });
  assert.equal(first.status, 'ok');
  assert.ok(first.nextCursor);

  assert.deepEqual(await repository.list({ view: 'another-view', limit: 1, cursor: first.nextCursor }), { status: 'invalid-cursor' });
  assert.deepEqual(await repository.list({ view: LIST_VIEW, limit: 1, cursor: 'unknown-synthetic-cursor' }), { status: 'invalid-cursor' });

  repository.replaceSnapshot([
    syntheticMatch('match-synthetic-001', 'match-revision-a2', '2026-03-01'),
    syntheticMatch('match-synthetic-002', 'match-revision-b2', '2026-03-02'),
  ], 'fixture-match-view-r2');
  assert.deepEqual(await repository.list({ view: LIST_VIEW, limit: 1, cursor: first.nextCursor }), { status: 'stale-cursor' });

  const restarted = await repository.list({ view: LIST_VIEW, limit: 1, cursor: null });
  assert.equal(restarted.status, 'ok');
  assert.equal(restarted.viewRevision, 'fixture-match-view-r2');
  assert.equal(restarted.items[0].revision, 'match-revision-a2');
});

test('match and profile references round-trip without exposing canonical IDs as the reference', async () => {
  const repository = new InMemoryMatchReadRepository(syntheticMatchReadRecords(), SYNTHETIC_MATCH_VIEW_REVISION);
  const matchId = 'match-synthetic-001';
  const personId = SYNTHETIC_PERSON_ID;

  const matchReference = await repository.referenceFor(matchId);
  const profileReference = await repository.profileReferenceFor(personId);
  assert.notEqual(matchReference, matchId);
  assert.notEqual(profileReference, personId);
  assert.equal(await repository.resolveReference(matchReference), matchId);
  assert.equal(await repository.resolveProfileReference(profileReference), personId);
  assert.equal(await repository.resolveReference('unknown-synthetic-reference'), null);
  assert.equal(await repository.resolveProfileReference('unknown-synthetic-profile-reference'), null);
});

test('profile history lookup returns only records containing the exact requested person ID', async () => {
  const repository = new InMemoryMatchReadRepository(syntheticMatchReadRecords(), SYNTHETIC_MATCH_VIEW_REVISION);
  const profileReference = await repository.profileReferenceFor(SYNTHETIC_PERSON_ID);
  const resolvedPersonId = await repository.resolveProfileReference(profileReference);
  assert.equal(resolvedPersonId, SYNTHETIC_PERSON_ID);

  const history = await repository.recordsForPerson(resolvedPersonId);
  assert.deepEqual(new Set(history.map(({ matchId }) => matchId)), new Set([
    'match-synthetic-001',
    'match-synthetic-003',
  ]));
  assert.deepEqual(new Map(history.map(({ matchId, revision }) => [matchId, revision])), new Map([
    ['match-synthetic-001', 'match-revision-a'],
    ['match-synthetic-003', 'match-revision-c'],
  ]));
  assert.ok(history.every(record => record.participants.some(participant => participant.personId === SYNTHETIC_PERSON_ID)));
  assert.deepEqual(new Set((await repository.recordsForPerson(SYNTHETIC_OTHER_PERSON_ID)).map(({ matchId }) => matchId)), new Set([
    'match-synthetic-001',
    'match-synthetic-002',
  ]));
  assert.equal((await repository.recordsForPerson('person-synthetic-0001-absent')).length, 0);
});
