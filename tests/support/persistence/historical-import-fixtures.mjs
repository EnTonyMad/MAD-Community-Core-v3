export const HISTORICAL_IMPORT_VERSIONS = Object.freeze({ formatVersion: 'synthetic-format-v1', schemaVersion: 'synthetic-schema-v1', parserVersion: 'synthetic-parser-v1', normalizerVersion: 'synthetic-normalizer-v1', semanticInputsVersion: 'synthetic-community-r1' });
export const IMPORT_IDS = (() => { let next = 0; return () => `synthetic-import-${++next}`; })();

export function importInput(overrides = {}) {
  const identity = {
    sourceId: 'source-synthetic-a', sourceRecordId: 'record-fixed-42', sourceRecordVersion: 'upstream-revision-7',
    reliableVersion: true, payloadDigest: 'sha256:bytes-a',
  };
  const observed = {
    source: { sourceId: identity.sourceId, sourceRecordId: identity.sourceRecordId },
    map: { status: 'confirmed', value: 'de_mirage', evidenceRef: 'evidence:map-a' },
    playedAt: { status: 'confirmed', value: { value: '2023-04-12', precision: 'day' }, evidenceRef: 'evidence:date-a' },
    outcome: { status: 'confirmed', value: 'win', evidenceRef: 'evidence:result-a' },
    participants: [
      { personId: 'person-mad-a', identity: 'confirmed' }, { personId: 'person-mad-b', identity: 'confirmed' },
      { personId: null, identity: 'unknown', nicknameEvidence: 'SameNick' },
    ],
  };
  return {
    admission: { sourceId: identity.sourceId, descriptorRevision: 'source-terms-r3', allowed: true, archiveRights: 'confirmed', purpose: 'historical-mad-match', retentionClass: 'permitted-match-archive' },
    identity, versions: HISTORICAL_IMPORT_VERSIONS, observed,
    association: { status: 'accepted', canonicalMatchId: 'match-stable-opaque-1', expectedRevision: null, evidenceRef: 'evidence:reviewed-cross-source-link' },
    canonicalRevision: 'match-revision-1', archiveReference: 'archive:synthetic-opaque-1', archiveDigest: 'sha256:bytes-a',
    ...overrides,
  };
}

export const EXPECTED_FIRST_IMPORT = Object.freeze({ status: 'incomplete', receiptId: 'synthetic-import-1', processingKey: '["synthetic-import-1","sha256:bytes-a","synthetic-format-v1","synthetic-schema-v1","synthetic-parser-v1","synthetic-normalizer-v1","synthetic-community-r1"]', canonicalMatchId: 'match-stable-opaque-1', canonicalRevision: 'match-revision-1' });
