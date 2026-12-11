import test from 'node:test';
import assert from 'node:assert/strict';
import { UnifiedImportScenario } from './support/persistence/unified-import-scenario.mjs';
import { unifiedInput, UNIFIED_EXPECTED } from './support/persistence/unified-import-fixtures.mjs';

function observedSummary(record) {
  return {
    revision: record.revision,
    outcome: record.outcome,
    statistics: record.statistics,
    map: record.map,
    personAKills: record.participants.find(row => row.personId === 'person-a')?.statistics?.kills ?? null,
  };
}

test('one mutable import bridge feeds canonical rows, current contributions and existing profile read port', async () => {
  const scenario = new UnifiedImportScenario();
  const first = await scenario.ingest(unifiedInput());
  assert.equal(first.status, UNIFIED_EXPECTED.first.status);
  const canonical1 = await scenario.readMatch('match-stable-opaque-unified');
  assert.deepEqual({ ...observedSummary(canonical1), payloadDigest: canonical1.sourceAssociations[0].payloadDigest, sourceRecordKey: JSON.stringify([canonical1.sourceAssociations[0].sourceId, canonical1.sourceAssociations[0].sourceRecordId]) }, {
    revision: UNIFIED_EXPECTED.first.revision, outcome: UNIFIED_EXPECTED.first.result, statistics: UNIFIED_EXPECTED.first.statistics,
    map: { status: 'confirmed', value: 'de_mirage', evidenceRef: 'evidence:map' }, personAKills: UNIFIED_EXPECTED.first.playerAKills,
    payloadDigest: UNIFIED_EXPECTED.first.payloadDigest, sourceRecordKey: UNIFIED_EXPECTED.first.sourceRecordKey,
  });
  assert.equal(canonical1.sourceAssociations.length, 1);
  const beforeA = await scenario.contributionsFor('person-a');
  const beforeB = await scenario.contributionsFor('person-b');
  assert.equal(beforeA.length, UNIFIED_EXPECTED.first.contributionRows / 2);
  assert.equal(beforeA[0].revision, canonical1.revision);
  assert.equal(beforeA[0].statistics.kills, 18);
  const profileBefore = await scenario.readProfile('person-a');
  assert.equal(profileBefore.status, 'found');
  if (profileBefore.status === 'found') {
    assert.deepEqual(profileBefore.fields.history?.map(row => row.result), ['win']);
    assert.equal(profileBefore.fields.statistics?.matches, 1);
    assert.equal(profileBefore.fields.statistics?.kills, 18);
  }

  const replay = await scenario.ingest(unifiedInput());
  assert.equal(replay.status, UNIFIED_EXPECTED.replay.status);
  assert.deepEqual(await scenario.readMatch(canonical1.matchId), canonical1, 'replay leaves canonical row byte-for-byte equal');
  assert.equal((await scenario.contributionsFor('person-a')).length, 1);

  const correction = await scenario.ingest(unifiedInput({ version: 'upstream-r2', digest: 'sha256:synthetic-content-r2', revision: 'match-r2', expectedRevision: 'match-r1', kills: 21, associationEvidence: 'evidence:confirmed-correction' }));
  assert.equal(correction.status, UNIFIED_EXPECTED.correction.status);
  const canonical2 = await scenario.readMatch(canonical1.matchId);
  assert.deepEqual(observedSummary(canonical2), { revision: UNIFIED_EXPECTED.correction.revision, outcome: 'win', statistics: 'eligible', map: { status: 'confirmed', value: 'de_mirage', evidenceRef: 'evidence:map' }, personAKills: UNIFIED_EXPECTED.correction.playerAKills });
  assert.equal(canonical2.sourceAssociations.length, 2);
  const afterA = await scenario.contributionsFor('person-a');
  const afterB = await scenario.contributionsFor('person-b');
  assert.equal(afterA.length, UNIFIED_EXPECTED.correction.contributionRows / 2, 'one current contribution remains for person A');
  assert.equal(afterA[0].revision, canonical2.revision);
  assert.equal(afterA[0].statistics.kills, UNIFIED_EXPECTED.correction.playerAKills);
  assert.equal(afterB.length, 1);
  assert.equal(afterB[0].revision, canonical2.revision);
  assert.equal([JSON.stringify(beforeA[0].statistics) !== JSON.stringify(afterA[0].statistics), JSON.stringify(beforeB[0].statistics) !== JSON.stringify(afterB[0].statistics)].filter(Boolean).length, UNIFIED_EXPECTED.correction.changedContributionCount);
  const storedAfterCorrection = await scenario.snapshot();
  assert.equal(storedAfterCorrection.canonical.size, 1, 'one current canonical row exists for the match');
  assert.deepEqual(storedAfterCorrection.canonical.get(canonical1.matchId).revisionEvidence, [
    { revision: 'match-r1', evidenceRef: 'evidence:confirmed-association' },
    { revision: 'match-r2', evidenceRef: 'evidence:confirmed-correction' },
  ]);
  const profileB = await scenario.readProfile('person-b');
  assert.equal(profileB.status, 'found');
  if (profileB.status === 'found') assert.equal(profileB.fields.statistics?.kills, null, 'missing kills remain unknown, not zero');
  const profileAfter = await scenario.readProfile('person-a');
  assert.equal(profileAfter.status, 'found');
  if (profileAfter.status === 'found') assert.equal(profileAfter.fields.statistics?.kills, 21);

  const staleCorrection = await scenario.ingest(unifiedInput({ version: 'upstream-r3', digest: 'sha256:synthetic-content-r3', revision: 'match-r3', expectedRevision: 'match-r1', kills: 99, associationEvidence: 'evidence:confirmed-correction' }));
  assert.equal(staleCorrection.status, 'quarantined');
  if (staleCorrection.status === 'quarantined') assert.equal(staleCorrection.reason, 'revision-conflict');
  assert.deepEqual(observedSummary(await scenario.readMatch(canonical1.matchId)), observedSummary(canonical2));
  assert.equal((await scenario.contributionsFor('person-a'))[0].revision, UNIFIED_EXPECTED.correction.revision);
});

test('receipt digest conflict and nickname-only identity conflict do not alter canonical rows', async () => {
  const scenario = new UnifiedImportScenario();
  await scenario.ingest(unifiedInput());
  const accepted = await scenario.readMatch('match-stable-opaque-unified');
  const digestConflict = await scenario.ingest(unifiedInput({ digest: 'sha256:changed-same-upstream-version' }));
  assert.equal(digestConflict.status, UNIFIED_EXPECTED.conflict.status);
  assert.deepEqual(await scenario.readMatch(accepted.matchId), accepted);
  assert.equal(accepted.sourceAssociations.length, UNIFIED_EXPECTED.conflict.sourceAssociations);

  const nicknameInput = unifiedInput({ recordId: 'nickname-candidate', version: 'source-r1', digest: 'sha256:nickname-only' });
  nicknameInput.association = { status: 'accepted', canonicalMatchId: 'match-nickname-candidate', expectedRevision: null, evidenceRef: 'evidence:similarity-only' };
  nicknameInput.linkEvidence = { kind: 'similarity-only', features: ['nickname'] };
  nicknameInput.observed.participants = nicknameInput.observed.participants.map(person => person.resolutionKey === 'player-a' ? { ...person, resolutionKey: undefined, nicknameEvidence: 'SameNick' } : person);
  const conflict = await scenario.ingest(nicknameInput);
  assert.equal(conflict.status, 'quarantined');
  assert.equal(conflict.reason, 'insufficient-match-evidence');
  assert.deepEqual(await scenario.readMatch(accepted.matchId), accepted);
  assert.equal((await scenario.contributionsFor('person-a')).length, 1);
});

test('unknown match result remains unknown in canonical history and does not become a zero win or statistic', async () => {
  const scenario = new UnifiedImportScenario();
  const input = unifiedInput({ recordId: 'unknown-result-record', version: 'v1', digest: 'sha256:unknown-result', revision: 'unknown-match-r1', outcome: { status: 'unknown' } });
  input.association = { status: 'accepted', canonicalMatchId: 'match-unknown-result', expectedRevision: null, evidenceRef: 'evidence:confirmed-association' };
  const result = await scenario.ingest(input);
  assert.equal(result.status, 'incomplete');
  const record = await scenario.readMatch('match-unknown-result');
  assert.equal(record.outcome, UNIFIED_EXPECTED.unknown.historyResult);
  assert.equal(record.participants.find(row => row.personId === 'person-a').statistics.kills, 18);
  const profile = await scenario.readProfile('person-a');
  assert.equal(profile.status, 'found');
  if (profile.status === 'found') {
    assert.deepEqual(profile.fields.history?.map(row => row.result), ['unknown']);
    assert.equal(profile.fields.statistics?.matches, UNIFIED_EXPECTED.unknown.statisticMatches);
    assert.equal(profile.fields.statistics?.kills, UNIFIED_EXPECTED.unknown.kills);
    assert.deepEqual(profile.fields.statistics?.winPercent, UNIFIED_EXPECTED.unknown.winPercent);
  }
  const contribution = await scenario.contributionsFor('person-a');
  assert.equal(contribution.length, 1);
  assert.equal(contribution[0].outcome, 'unknown');
  assert.equal(contribution[0].eligible, false);
});
