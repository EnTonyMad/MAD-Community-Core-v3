import { createSyntheticMatchesHttpHarness } from '../matches-http-harness.mjs';
import { contributionsForCanonical, UnifiedImportScenario } from './unified-import-scenario.mjs';
import { SqlitePersistenceTestAdapter } from './sqlite-reference-adapter.mjs';
import { unifiedInput } from './unified-import-fixtures.mjs';

const IMPORT_CASES = new Set(['replay', 'correction', 'conflict', 'unknown']);
const STATISTICS_OUTBOX_HANDLER = 'synthetic-http-demo-statistics-v1';

/** Test-only composition: raw synthetic input → persistence boundary → outbox → read-only HTTP. */
export async function createUnifiedImportHttpFixture({ importCase = 'replay', sqlitePath, persistenceAdapter, correctionOnRestore = false, replayOnRestore = false, deferOutbox = false } = {}) {
  if (!IMPORT_CASES.has(importCase)) throw new TypeError('Unsupported synthetic import case');
  if (sqlitePath && persistenceAdapter) throw new TypeError('Pass either sqlitePath or persistenceAdapter, not both');
  const persistence = persistenceAdapter ?? (sqlitePath ? new SqlitePersistenceTestAdapter(sqlitePath) : null);
  const ownsPersistence = !persistenceAdapter && Boolean(persistence);
  let nextId = persistence?.manifest().receipts ?? 0;
  const imported = new UnifiedImportScenario({
    allocateId: () => `bridge-id-${++nextId}`,
    ...(persistence ? {
      importTransactions: persistence,
      statisticsTransactions: persistence,
      autoProjectStatistics: false,
    } : {}),
  });
  const resultTrace = [];
  const existing = persistence ? await persistence.snapshot() : { canonical: new Map() };
  if (existing.canonical.size > 0) {
    resultTrace.push('restored');
    if (correctionOnRestore) {
      resultTrace.push((await imported.ingest(unifiedInput({
        version: 'upstream-r2', digest: 'sha256:synthetic-content-r2', revision: 'match-r2',
        expectedRevision: 'match-r1', kills: 21, associationEvidence: 'evidence:confirmed-correction',
      }))).status);
    } else if (replayOnRestore) {
      const replayInput = importCase === 'correction' ? unifiedInput({
        version: 'upstream-r2', digest: 'sha256:synthetic-content-r2', revision: 'match-r2',
        expectedRevision: 'match-r1', kills: 21, associationEvidence: 'evidence:confirmed-correction',
      }) : unifiedInput();
      resultTrace.push((await imported.ingest(replayInput)).status);
    }
  } else {
    const firstInput = importCase === 'unknown'
      ? unifiedInput({ revision: 'match-unknown-r1', outcome: { status: 'unknown' } })
      : unifiedInput();
    resultTrace.push((await imported.ingest(firstInput)).status);

    if (importCase === 'replay') {
      resultTrace.push((await imported.ingest(unifiedInput())).status);
    } else if (importCase === 'correction') {
      resultTrace.push((await imported.ingest(unifiedInput({
        version: 'upstream-r2', digest: 'sha256:synthetic-content-r2', revision: 'match-r2',
        expectedRevision: 'match-r1', kills: 21, associationEvidence: 'evidence:confirmed-correction',
      }))).status);
    } else if (importCase === 'conflict') {
      resultTrace.push((await imported.ingest(unifiedInput({ digest: 'sha256:changed-same-upstream-version' }))).status);
    }
  }

  let outboxTrace = [];
  if (persistence && !deferOutbox) {
    outboxTrace = await persistence.drainOutbox(STATISTICS_OUTBOX_HANDLER, contributionsForCanonical);
  }
  if (persistence) await imported.reloadReadPort();
  const harness = createSyntheticMatchesHttpHarness({
    scenario: 'archive',
    matchRepository: imported.readRepository,
    rosterMembers: [
      { personId: 'person-a', revision: 'roster-r1', identityStatus: 'confirmed', membershipStatus: 'active', nickname: { status: 'confirmed', value: 'Raven' }, role: { status: 'confirmed', value: 'Member' } },
      { personId: 'person-b', revision: 'roster-r1', identityStatus: 'confirmed', membershipStatus: 'active', nickname: { status: 'confirmed', value: 'Moss' }, role: { status: 'confirmed', value: 'Member' } },
    ],
  });
  const closeHarness = harness.close.bind(harness);
  return Object.assign(harness, {
    importCase,
    importResultTrace: Object.freeze([...resultTrace]),
    outboxTrace: Object.freeze([...outboxTrace]),
    persistence,
    async close() {
      try { await closeHarness(); } finally { if (ownsPersistence) persistence?.close(); }
    },
  });
}
