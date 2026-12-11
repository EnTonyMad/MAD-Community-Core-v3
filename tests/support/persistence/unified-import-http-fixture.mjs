import { createSyntheticMatchesHttpHarness } from '../matches-http-harness.mjs';
import { UnifiedImportScenario } from './unified-import-scenario.mjs';
import { unifiedInput } from './unified-import-fixtures.mjs';

const IMPORT_CASES = new Set(['replay', 'correction', 'conflict', 'unknown']);

/** Test-only composition: every case executes the mutable importer before exposing read-only HTTP. */
export async function createUnifiedImportHttpFixture({ importCase = 'replay' } = {}) {
  if (!IMPORT_CASES.has(importCase)) throw new TypeError('Unsupported synthetic import case');
  const imported = new UnifiedImportScenario();
  const resultTrace = [];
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

  return Object.assign(createSyntheticMatchesHttpHarness({
    scenario: 'archive',
    matchRepository: imported.readRepository,
    rosterMembers: [
      { personId: 'person-a', revision: 'roster-r1', identityStatus: 'confirmed', membershipStatus: 'active', nickname: { status: 'confirmed', value: 'Raven' }, role: { status: 'confirmed', value: 'Member' } },
      { personId: 'person-b', revision: 'roster-r1', identityStatus: 'confirmed', membershipStatus: 'active', nickname: { status: 'confirmed', value: 'Moss' }, role: { status: 'confirmed', value: 'Member' } },
    ],
  }), {
    importCase,
    importResultTrace: Object.freeze([...resultTrace]),
  });
}
