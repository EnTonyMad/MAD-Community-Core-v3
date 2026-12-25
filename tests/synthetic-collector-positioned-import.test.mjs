import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { positionedCollectorIngestion, runCollector } from '../modules/integrations/src/collector.ts';
import { SqlitePersistenceTestAdapter } from './support/persistence/sqlite-reference-adapter.mjs';
import { unifiedInput } from './support/persistence/unified-import-fixtures.mjs';
import { contributionsForCanonical, UnifiedImportScenario } from './support/persistence/unified-import-scenario.mjs';

test('Collector resumes from B contiguous dispositions after a lost commit acknowledgement and fills gaps once', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'mad-positioned-collector-'));
  const database = join(directory, 'synthetic.sqlite');
  t.after(() => rmSync(directory, { recursive: true, force: true }));

  const makeRecord = sequence => ({
    cursor: String(sequence),
    input: unifiedInput({
      recordId: `synthetic-record-${sequence}`,
      version: 'synthetic-r1',
      digest: `sha256:synthetic-${sequence}`,
      matchId: `synthetic-match-${sequence}`,
      revision: `synthetic-revision-${sequence}`,
    }),
  });
  const records = [1, 2, 3].map(makeRecord);
  let allocatedId = 0;
  const source = visible => ({
    id: 'source-approved-synthetic',
    readAfter: async cursor => visible.filter(record => Number(record.cursor) > Number(cursor ?? 0)),
  });
  const open = () => {
    const adapter = new SqlitePersistenceTestAdapter(database);
    const scenario = new UnifiedImportScenario({ importTransactions: adapter, allocateId: () => `collector-id-${++allocatedId}` });
    return { adapter, scenario };
  };

  let { adapter, scenario } = open();
  let loseAcknowledgement = true;
  const connect = () => positionedCollectorIngestion({
    readContiguousPosition: async sourceId => adapter.sourcePosition(sourceId),
    ingest: async input => {
      if (input.sourcePosition.sequence === 3 && loseAcknowledgement) {
        loseAcknowledgement = false;
        adapter.failAfterCommitOnce();
      }
      const before = adapter.manifest();
      const result = await scenario.ingest(input);
      if (result.status === 'replay') {
        assert.deepEqual(adapter.manifest(), before, 'replay must not create statistics or outbox effects');
      }
      return result;
    },
  }, async () => true);

  assert.deepEqual((await runCollector([source([records[0], records[2]])], connect())).map(run => run.status), ['pending']);
  assert.equal(adapter.sourcePosition('source-approved-synthetic'), 1, 'sequence 3 cannot advance across the missing sequence 2');
  assert.equal(adapter.manifest().canonical, 2);
  assert.equal(adapter.outboxState().length, 2);
  await adapter.drainOutbox('synthetic-collector-statistics', contributionsForCanonical);
  const contributionsAfterUnknownCommit = adapter.manifest().contributions;
  assert.ok(contributionsAfterUnknownCommit > 0);
  adapter.close();

  ({ adapter, scenario } = open());
  assert.deepEqual((await runCollector([source(records)], connect())).map(run => run.status), ['complete']);
  assert.equal(adapter.sourcePosition('source-approved-synthetic'), 3, 'restart advances only after the gap is filled and prior sequence 3 is replayed');
  assert.equal(adapter.manifest().canonical, 3);
  await adapter.drainOutbox('synthetic-collector-statistics', contributionsForCanonical);
  assert.equal(adapter.outboxState().length, 3);
  assert.equal(new Set(adapter.outboxState().map(task => task.task_key)).size, 3);
  assert.ok(adapter.manifest().contributions > contributionsAfterUnknownCommit, 'sequence 2 is imported once');
  for (const sequence of [1, 2, 3]) assert.equal(adapter.allContributions(`synthetic-match-${sequence}`).length, 10);

  const completed = adapter.manifest();
  const outbox = adapter.outboxState();
  assert.deepEqual((await runCollector([source(records)], connect())).map(run => run.status), ['complete']);
  assert.deepEqual(adapter.manifest(), completed, 'a further restart has no duplicate canonical or statistics effects');
  assert.deepEqual(adapter.outboxState(), outbox);
  adapter.close();
});
