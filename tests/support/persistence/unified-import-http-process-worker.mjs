import { createUnifiedImportHttpFixture } from './unified-import-http-fixture.mjs';
import { SqlitePersistenceTestAdapter } from './sqlite-reference-adapter.mjs';
import { contributionsForCanonical } from './unified-import-scenario.mjs';

const [databasePath, mode] = process.argv.slice(2);
if (!databasePath || !['seed', 'correct-pending', 'recover-replay'].includes(mode)) {
  throw new Error('Usage: unified-import-http-process-worker.mjs <temporary-sqlite-file> <seed|correct-pending|recover-replay>');
}

const persistenceAdapter = new SqlitePersistenceTestAdapter(databasePath);
const fixture = await createUnifiedImportHttpFixture({
  importCase: mode === 'seed' ? 'replay' : 'correction',
  persistenceAdapter,
  correctionOnRestore: mode === 'correct-pending',
  replayOnRestore: mode === 'recover-replay',
  deferOutbox: mode === 'correct-pending',
});
const url = await fixture.start();
const snapshot = await persistenceAdapter.snapshot();
const status = {
  mode,
  url,
  importTrace: fixture.importResultTrace,
  outboxTrace: fixture.outboxTrace,
  manifest: persistenceAdapter.manifest(),
  outbox: persistenceAdapter.outboxState(),
  contributions: persistenceAdapter.allContributions('match-stable-opaque-unified'),
  receipts: snapshot.receipts,
};
process.stdout.write(`${JSON.stringify(status)}\n`);

const close = async () => {
  await fixture.close();
  persistenceAdapter.close();
};
process.once('SIGTERM', () => { void close().finally(() => process.exit(0)); });
process.once('SIGINT', () => { void close().finally(() => process.exit(0)); });
