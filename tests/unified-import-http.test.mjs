import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { startConnectedMatchesDemo } from '../tools/demo-connected-matches.mjs';
import { createUnifiedImportHttpFixture } from './support/persistence/unified-import-http-fixture.mjs';
import { SqlitePersistenceTestAdapter } from './support/persistence/sqlite-reference-adapter.mjs';

const cases = [
  { name: 'replay', trace: ['accepted', 'replay'], result: 'win', revision: 'match-r1', kills: 18 },
  { name: 'correction', trace: ['accepted', 'accepted'], result: 'win', revision: 'match-r2', kills: 21 },
  { name: 'conflict', trace: ['accepted', 'receipt-conflict'], result: 'win', revision: 'match-r1', kills: 18 },
  { name: 'unknown', trace: ['incomplete'], result: 'unknown', revision: 'match-unknown-r1', kills: null },
];

for (const expected of cases) {
  test(`loopback import case ${expected.name} projects its imported canonical record to archive and profile`, async () => {
    const demo = await startConnectedMatchesDemo({
      port: 0,
      fixtureFactory: createUnifiedImportHttpFixture,
      fixtureOptions: { importCase: expected.name },
    });
    try {
      assert.deepEqual(demo.fixture.importResultTrace, expected.trace, 'the raw fixture importer ran for this demo instance');

      const listResponse = await fetch(new URL('/api/matches?limit=10', demo.url));
      assert.equal(listResponse.status, 200);
      assert.match(listResponse.headers.get('cache-control') ?? '', /no-store/);
      const list = await listResponse.json();
      assert.equal(list.items.length, 1);
      assert.equal(list.items[0].result, expected.result);
      assert.equal(list.items[0].revision, expected.revision);
      assert.deepEqual(list.items[0].map, { status: 'confirmed', name: 'de_mirage' });
      assert.equal(typeof list.items[0].cardRef, 'string');

      const cardResponse = await fetch(new URL(`/api/matches/${encodeURIComponent(list.items[0].cardRef)}`, demo.url));
      assert.equal(cardResponse.status, 200);
      assert.match(cardResponse.headers.get('cache-control') ?? '', /no-store/);
      const card = await cardResponse.json();
      assert.equal(card.revision, expected.revision);
      assert.deepEqual(card.score, { status: 'unknown' });
      const participant = card.participants.find(row => row.profileRef);
      assert.ok(participant, 'the authorized imported member links to an opaque profile reference');

      const matchProfileResponse = await fetch(new URL(`/api/matches/profiles/${encodeURIComponent(participant.profileRef)}?period=all`, demo.url));
      assert.equal(matchProfileResponse.status, 200);
      assert.match(matchProfileResponse.headers.get('cache-control') ?? '', /no-store/);
      const matchProfile = await matchProfileResponse.json();
      assert.equal(matchProfile.statistics?.kills, expected.kills);
      assert.equal(matchProfile.statistics?.matches, expected.name === 'unknown' ? 0 : 1);
      assert.deepEqual(matchProfile.history?.map(row => row.result), [expected.result]);

      const rosterResponse = await fetch(new URL('/api/roster', demo.url));
      assert.equal(rosterResponse.status, 200);
      assert.match(rosterResponse.headers.get('cache-control') ?? '', /no-store/);
      const roster = await rosterResponse.json();
      const rosterMember = roster.items.find(row => row.profileRef);
      assert.ok(rosterMember);
      const rosterProfileResponse = await fetch(new URL(`/api/roster/profiles/${encodeURIComponent(rosterMember.profileRef)}?period=all`, demo.url));
      assert.equal(rosterProfileResponse.status, 200);
      assert.match(rosterProfileResponse.headers.get('cache-control') ?? '', /no-store/);
      const rosterProfile = await rosterProfileResponse.json();
      assert.equal(rosterProfile.statistics?.kills, expected.kills);

      const projected = JSON.stringify([list, card, matchProfile, roster, rosterProfile]);
      for (const internal of ['match-stable-opaque-unified', 'person-a', 'source-approved-synthetic', 'payloadDigest', 'sha256:', 'evidence:', 'diagnostic', 'personId', 'canonicalMatchId']) {
        assert.equal(projected.includes(internal), false, `HTTP projection leaked ${internal}`);
      }
    } finally {
      await demo.close();
    }
  });
}

test('synthetic SQLite HTTP composition survives restart and verified backup/restore with current projection', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mad39-synthetic-http-'));
  const sqlitePath = path.join(directory, 'synthetic.sqlite');
  const backupPath = path.join(directory, 'backup.sqlite');
  const backupCopyPath = path.join(directory, 'backup-copy.sqlite');
  let demo;
  try {
    demo = await startConnectedMatchesDemo({
      port: 0,
      fixtureFactory: createUnifiedImportHttpFixture,
      fixtureOptions: { importCase: 'correction', sqlitePath },
    });
    assert.deepEqual(demo.fixture.importResultTrace, ['accepted', 'accepted']);
    assert.deepEqual(demo.fixture.outboxTrace.map(row => row.outcome), ['superseded', 'delivered']);
    let response = await fetch(new URL('/api/matches?limit=10', demo.url));
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control') ?? '', /no-store/);
    let list = await response.json();
    assert.equal(list.items.length, 1);
    assert.equal(list.items[0].revision, 'match-r2');
    const matchRef = list.items[0].cardRef;
    response = await fetch(new URL(`/api/matches/${encodeURIComponent(matchRef)}`, demo.url));
    const card = await response.json();
    const profileRef = card.participants.find(row => row.profileRef).profileRef;
    response = await fetch(new URL(`/api/matches/profiles/${encodeURIComponent(profileRef)}?period=all`, demo.url));
    const beforeRestart = await response.json();
    assert.equal(beforeRestart.statistics.kills, 21);
    assert.equal(JSON.stringify(demo.fixture.persistence.manifest().revisions), JSON.stringify([{ match_id: 'match-stable-opaque-unified', revision: 'match-r2' }]));
    assert.equal(demo.fixture.persistence.manifest().contributions, 10);
    const backup = demo.fixture.persistence.backupTo(backupPath);
    assert.equal(SqlitePersistenceTestAdapter.verifyBackup(backupPath, backup).status, 'verified');
    assert.equal(demo.fixture.persistence.outboxState().filter(row => row.state === 'delivered').length, 1);
    await demo.close();
    demo = undefined;

    // Restore to a separate file, then re-compose and serve the persisted canonical row through HTTP.
    const { copyFile } = await import('node:fs/promises');
    await copyFile(backupPath, backupCopyPath);
    demo = await startConnectedMatchesDemo({
      port: 0,
      fixtureFactory: createUnifiedImportHttpFixture,
      fixtureOptions: { importCase: 'correction', sqlitePath: backupCopyPath },
    });
    assert.deepEqual(demo.fixture.importResultTrace, ['restored']);
    response = await fetch(new URL('/api/matches?limit=10', demo.url));
    assert.equal(response.status, 200);
    list = await response.json();
    assert.equal(list.items.length, 1);
    assert.equal(list.items[0].revision, 'match-r2');
    response = await fetch(new URL(`/api/matches/${encodeURIComponent(matchRef)}`, demo.url));
    assert.equal(response.status, 200);
    const restoredCard = await response.json();
    const restoredProfileRef = restoredCard.participants.find(row => row.profileRef).profileRef;
    response = await fetch(new URL(`/api/matches/profiles/${encodeURIComponent(restoredProfileRef)}?period=all`, demo.url));
    assert.equal(response.status, 200);
    const afterRestore = await response.json();
    assert.equal(afterRestore.statistics.kills, 21);
    assert.equal(restoredCard.revision, 'match-r2');
    const protectedJson = JSON.stringify([list, restoredCard, afterRestore]);
    for (const forbidden of ['person-a', 'canonicalMatchId', 'payloadDigest', 'evidence:', 'sha256:']) assert.equal(protectedJson.includes(forbidden), false);
  } finally {
    await demo?.close();
    await rm(directory, { recursive: true, force: true });
  }
});
