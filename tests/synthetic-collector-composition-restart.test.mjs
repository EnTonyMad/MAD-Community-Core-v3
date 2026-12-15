import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createUnifiedApplicationComposition } from '../apps/api/src/application-composition.ts';
import { MatchReadApplication } from '../modules/matches/src/application.ts';
import { positionedCollectorIngestion, runCollector } from '../modules/integrations/src/collector.ts';
import { SqlitePersistenceTestAdapter } from './support/persistence/sqlite-reference-adapter.mjs';
import { unifiedInput } from './support/persistence/unified-import-fixtures.mjs';
import { contributionsForCanonical, UnifiedImportScenario } from './support/persistence/unified-import-scenario.mjs';

const sourceId = 'source-approved-synthetic';
const principalId = 'synthetic-authorized-principal';
const token = 'synthetic-current-session';
const handlerId = 'synthetic-composition-statistics-v1';
const readFields = ['result', 'completeness', 'matchDate', 'map', 'memberProfile', 'matchHistory', 'profileStatistics'];

function open(database) {
  const persistence = new SqlitePersistenceTestAdapter(database);
  let nextId = persistence.manifest().receipts;
  const imports = new UnifiedImportScenario({
    allocateId: () => `composition-collector-${++nextId}`,
    importTransactions: persistence,
    statisticsTransactions: persistence,
    autoProjectStatistics: false,
  });
  const authorize = async context => context.principalId === principalId
    ? { allowed: true, accessRevision: 'synthetic-access-r1', fields: readFields }
    : { allowed: false, accessRevision: 'synthetic-access-r1' };
  const matches = new MatchReadApplication({
    authorizeList: authorize,
    authorizeCard: async (context, _matchId) => authorize(context),
  }, imports.readRepository);
  const resolvePrincipal = async request => request.headers.get('authorization') === `Bearer ${token}`
    ? { principalId, sessionId: 'synthetic-session-r1' }
    : null;
  const application = createUnifiedApplicationComposition({
    reads: { matches: { application: matches, resolvePrincipal } },
  });
  return { persistence, imports, application };
}

function source() {
  return {
    id: sourceId,
    async readAfter(cursor) {
      return cursor === null
        ? [{ cursor: '1', input: unifiedInput() }]
        : [];
    },
  };
}

function connect(runtime, authorized) {
  return positionedCollectorIngestion({
    readContiguousPosition: async id => runtime.persistence.sourcePosition(id),
    ingest: input => runtime.imports.ingest(input),
  }, async id => id === sourceId && authorized);
}

async function readApi(application, authorization = true) {
  return application.fetch(new Request('http://127.0.0.1/api/matches?limit=10', {
    headers: authorization ? { authorization: `Bearer ${token}` } : {},
  }));
}

async function readCycle(application) {
  const listResponse = await readApi(application);
  assert.equal(listResponse.status, 200);
  const list = await listResponse.json();
  assert.equal(list.items.length, 1);
  const cardResponse = await application.fetch(new Request(`http://127.0.0.1/api/matches/${encodeURIComponent(list.items[0].cardRef)}`, {
    headers: { authorization: `Bearer ${token}` },
  }));
  assert.equal(cardResponse.status, 200);
  const card = await cardResponse.json();
  const profileRef = card.participants.find(row => row.profileRef)?.profileRef;
  assert.ok(profileRef);
  const profileResponse = await application.fetch(new Request(`http://127.0.0.1/api/matches/profiles/${encodeURIComponent(profileRef)}?period=all`, {
    headers: { authorization: `Bearer ${token}` },
  }));
  assert.equal(profileResponse.status, 200);
  const profile = await profileResponse.json();
  return { list: list.items[0], card, profile };
}

test('positioned Collector uses current authorization and B continuity, then protected reads recover after database restart', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mad-collector-composition-'));
  const database = path.join(directory, 'synthetic.sqlite');
  t.after(() => rm(directory, { recursive: true, force: true }));

  let runtime = open(database);
  assert.equal((await readApi(runtime.application, false)).status, 403);
  assert.deepEqual((await runCollector([source()], connect(runtime, false))).map(result => result.status), ['blocked']);
  assert.equal(runtime.persistence.manifest().receipts, 0, 'missing authorization leaves durable import untouched');
  assert.equal((await readApi(runtime.application)).status, 200);
  assert.deepEqual((await (await readApi(runtime.application)).json()).items, []);

  assert.deepEqual((await runCollector([source()], connect(runtime, true))).map(result => result.status), ['complete']);
  await runtime.persistence.drainOutbox(handlerId, contributionsForCanonical);
  await runtime.imports.reloadReadPort();
  assert.equal(runtime.persistence.sourcePosition(sourceId), 1);
  const first = await readCycle(runtime.application);
  assert.equal(first.profile.statistics.kills, 18);
  assert.equal(first.profile.statistics.matches, 1);
  const committed = runtime.persistence.manifest();
  const outbox = runtime.persistence.outboxState();
  assert.equal(committed.receipts, 1);
  assert.equal(committed.canonical, 1);
  assert.equal(committed.contributions, 10);
  assert.equal(outbox.length, 1);
  runtime.persistence.close();

  runtime = open(database);
  await runtime.persistence.drainOutbox(handlerId, contributionsForCanonical);
  await runtime.imports.reloadReadPort();
  assert.equal(runtime.persistence.sourcePosition(sourceId), 1, 'restart reads the durable contiguous position');
  assert.deepEqual((await runCollector([source()], connect(runtime, true))).map(result => result.status), ['complete']);
  assert.deepEqual(runtime.persistence.manifest(), committed);
  assert.deepEqual(runtime.persistence.outboxState(), outbox);
  const recovered = await readCycle(runtime.application);
  assert.equal(recovered.profile.statistics.kills, 18);
  assert.equal(recovered.profile.statistics.matches, 1);
  assert.equal((await readApi(runtime.application, false)).status, 403, 'read remains protected after restart');
  runtime.persistence.close();
});
