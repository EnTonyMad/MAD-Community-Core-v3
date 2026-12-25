export const UNIFIED_EXPECTED = Object.freeze({
  first: { status: 'accepted', revision: 'match-r1', result: 'win', statistics: 'eligible', contributionRows: 2, playerAKills: 18, playerBAssists: null, payloadDigest: 'sha256:synthetic-content-r1', sourceRecordKey: '["source-approved-synthetic","historic-record-1"]' },
  replay: { status: 'replay', canonicalRevision: 'match-r1', contributionRows: 2 },
  correction: { status: 'accepted', revision: 'match-r2', playerAKills: 21, contributionRows: 2, priorRevisionContributionRows: 0, changedContributionCount: 1 },
  conflict: { status: 'receipt-conflict', revision: 'match-r1', playerAKills: 18, sourceAssociations: 1 },
  unknown: { historyResult: 'unknown', statisticMatches: 0, kills: null, winPercent: { status: 'unknown' } },
});

export function unifiedInput({ recordId = 'historic-record-1', version = 'upstream-r1', digest = 'sha256:synthetic-content-r1', revision = 'match-r1', expectedRevision = null, matchId = 'match-stable-opaque-unified', outcome = { status: 'confirmed', value: 'win', evidenceRef: 'evidence:result-r1' }, kills = 18, associationEvidence = 'evidence:confirmed-association', sourcePosition } = {}) {
  return {
    identity: { sourceId: 'source-approved-synthetic', sourceRecordId: recordId, sourceRecordVersion: version, reliableVersion: true, payloadDigest: digest },
    versions: { formatVersion: 'fixture-format-v1', schemaVersion: 'fixture-schema-v1', parserVersion: 'fixture-parser-v1', normalizerVersion: 'fixture-normalizer-v1', semanticInputsVersion: 'fixture-community-r1' },
    admission: { sourceId: 'source-approved-synthetic', descriptorRevision: 'source-descriptor-r1', allowed: true, archiveRights: 'confirmed', purpose: 'synthetic-history-contract', retentionClass: 'permitted-match-archive' },
    observed: {
      source: { sourceId: 'source-approved-synthetic', sourceRecordId: recordId },
      map: { status: 'confirmed', value: 'de_mirage', evidenceRef: 'evidence:map' },
      playedAt: { status: 'confirmed', value: { value: '2023-04-12T18:00:00Z', precision: 'instant' }, evidenceRef: 'evidence:time' },
      outcome,
      participants: [
        { resolutionKey: 'player-a', nicknameEvidence: 'Raven', statistics: { kills, deaths: 12, assists: 4, damage: 1720, roundsPlayed: 24, headshotKills: 8 } },
        { resolutionKey: 'player-b', nicknameEvidence: 'Moss', statistics: { deaths: 8, roundsPlayed: 24 } },
        { resolutionKey: 'mad-unknown-c', nicknameEvidence: 'Unresolved C' },
        { resolutionKey: 'mad-unknown-d', nicknameEvidence: 'Unresolved D' },
        { resolutionKey: 'mad-unknown-e', nicknameEvidence: 'Unresolved E' },
        ...Array.from({ length: 5 }, (_, index) => ({ resolutionKey: `opponent-${index + 1}`, nicknameEvidence: index === 4 ? 'SameNick' : `Opponent ${index + 1}` })),
      ],
    },
    association: { status: 'accepted', canonicalMatchId: matchId, expectedRevision, evidenceRef: associationEvidence },
    linkEvidence: { kind: 'reviewed-match-evidence', evidenceRef: associationEvidence, decision: 'confirmed' },
    canonicalRevision: revision,
    archiveReference: `archive:${recordId}:${version}`,
    archiveDigest: digest,
    ...(sourcePosition ? { sourcePosition } : {}),
  };
}
