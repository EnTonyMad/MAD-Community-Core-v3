import { createHash } from 'node:crypto';

export const RECOVERY_SCOPE_COMMITMENTS = Object.freeze({
  scope: 'b6587e44af3b06e77709b18b587253972e693a886c7cc40bb3038a51bfe16a8c',
  pairs: '1b44afdfb4bc98e563f22e92bbd4c2729f3dfdda3bf4b7afedf148a4a2d06ddf',
  entries: '34205728c02d2838dd076f79c695b6f43acc36382b11f919dc2ce08ce7dac353',
  held: '31023cbd4cd40842e3e2361597e089472e615f7afde8738acf76f61b1f7b5ee4',
  originalReceipts: '2df53f14feaec84197f231ad00432fc125562f056e214df0f915d2a82694d76f',
  originalSourceIds: '4ed2d384af544d3061d27de01988e86aaa585a6d2503f4801e2ea91dc4395139',
});

const sha256 = value => createHash('sha256').update(value, 'utf8').digest('hex');
const binary = (left, right) => left < right ? -1 : left > right ? 1 : 0;
const sortedPairs = pairs => [...pairs].sort((left, right) => binary(left[0], right[0]));
const sortedEntries = entries => [...entries].sort((left, right) => binary(left.sourceRecordId, right.sourceRecordId));

/** Build only exact, unsuppressed legacy member→Steam pairs; the commitment fixes the owner scope. */
export function deriveRecoveryPairs(participants, existingMemberIds, suppressions, expectedDigest = RECOVERY_SCOPE_COMMITMENTS.pairs) {
  const blocked = new Set(suppressions.map(row => `${row.digestKind}:${row.subjectDigest}`));
  const isSuppressed = (kind, value) => typeof value === 'string' && value.length > 0
    && blocked.has(`${kind}:${sha256(value)}`);
  const groups = new Map();
  for (const row of participants) {
    const memberId = typeof row?.member_id === 'string' ? row.member_id : '';
    const steamId = typeof row?.steam_id64 === 'string' ? row.steam_id64 : '';
    if (!memberId || !steamId || isSuppressed('legacy-source-id', memberId) || isSuppressed('steam-id64', steamId)) continue;
    if (existingMemberIds.has(memberId)) continue;
    const state = groups.get(memberId) ?? { values: new Set(), missing: false };
    state.values.add(steamId);
    groups.set(memberId, state);
  }
  for (const row of participants) {
    const memberId = typeof row?.member_id === 'string' ? row.member_id : '';
    if (!memberId || existingMemberIds.has(memberId) || isSuppressed('legacy-source-id', memberId)) continue;
    const state = groups.get(memberId);
    if (state && (typeof row?.steam_id64 !== 'string' || !row.steam_id64
      || isSuppressed('steam-id64', row.steam_id64))) state.missing = true;
  }
  const pairs = sortedPairs([...groups].filter(([, state]) => state.values.size === 1 && !state.missing)
    .map(([memberId, state]) => [memberId, [...state.values][0]]));
  if (sha256(JSON.stringify(pairs)) !== expectedDigest) throw new Error('historical recovery pair commitment mismatch');
  return Object.freeze(pairs.map(pair => Object.freeze(pair)));
}

export function createRecoveryCommitment({ snapshotSha256, targetId, pairs, entries, held }, expected = RECOVERY_SCOPE_COMMITMENTS) {
  const sortedPairRows = sortedPairs(pairs);
  const sortedEntryRows = sortedEntries(entries);
  const sortedHeldRows = [...held].sort((left, right) => binary(left[0], right[0]));
  const entryTuples = sortedEntryRows.map(row => [row.sourceRecordId, row.canonicalKey,
    row.priorQuarantinedPayloadDigest, row.recoveryPayloadDigest]);
  const scope = sha256(JSON.stringify([snapshotSha256, targetId, sortedPairRows, entryTuples, sortedHeldRows]));
  if (sha256(JSON.stringify(sortedPairRows)) !== expected.pairs
    || sha256(JSON.stringify(entryTuples)) !== expected.entries
    || sha256(JSON.stringify(sortedHeldRows)) !== expected.held
    || scope !== expected.scope) throw new Error('historical recovery scope commitment mismatch');
  return Object.freeze({ scope, pairs: sortedPairRows, entries: sortedEntryRows, held: sortedHeldRows,
    planDigest: sha256(JSON.stringify([scope, entryTuples])) });
}

export function verifyOriginalReceiptCommitments(receipts, expected = RECOVERY_SCOPE_COMMITMENTS) {
  const rows = [...receipts].sort((left, right) => binary(left.sourceRecordId, right.sourceRecordId));
  if (rows.length !== 397 || rows.some(row => typeof row?.sourceRecordId !== 'string' || !row.sourceRecordId
    || typeof row?.payloadDigest !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(row.payloadDigest))
    || new Set(rows.map(row => row.sourceRecordId)).size !== rows.length) return false;
  const receiptRows = rows.map(row => `${row.sourceRecordId}=${row.payloadDigest}`);
  const ids = rows.map(row => row.sourceRecordId);
  return rows.every(row => row.disposition === 'quarantined')
    && sha256(receiptRows.join('|')) === expected.originalReceipts
    && sha256(ids.join('|')) === expected.originalSourceIds;
}

/** Preserve source-confirmed normalized facts without upgrading strict or uncertain scope. */
export function preserveRecoverySourceFacts(input, row, canonicalReadRecord) {
  const historicalEligibility = row.historicalEligibility === 'eligible-historical' ? 'eligible'
    : row.historicalEligibility === 'non-mad-mode' ? 'excluded' : 'unknown';
  return {
    ...input,
    canonicalReadRecord: {
      ...canonicalReadRecord,
      statisticalScope: 'unknown',
      historicalEligibility,
      sourceMode: row.mode ?? null,
      ...(typeof row.mode === 'string' && row.mode.trim() ? { mode: row.mode } : {}),
      sourceScoreSides: row.score ? [...row.score.sides] : null,
      ...(row.score?.sides?.length === 2 && row.score.sides.every(value => Number.isSafeInteger(value) && value >= 0)
        ? { score: { status: 'confirmed',
          sides: row.score.sides.map((score, index) => ({ teamId: `source-side-${index + 1}`, score })),
          evidenceRef: `${input.identity?.sourceId ?? 'pinned-snapshot'}#${row.sourceRecordId ?? 'source-row'}:score` } } : {}),
      ...(row.opposingResults ? { opposingResults: true } : {}),
      participants: canonicalReadRecord.participants.map((participant, index) => ({
        ...participant,
        sourceTeamNumber: row.participants[index]?.teamNumber ?? null,
        sourceResult: row.participants[index]?.result ?? null,
        ...(row.participants[index]?.teamNumber === 1 || row.participants[index]?.teamNumber === 2
          ? { teamNumber: row.participants[index].teamNumber } : {}),
        ...(['win', 'draw', 'loss'].includes(row.participants[index]?.result)
          ? { result: row.participants[index].result } : {}),
      })),
    },
  };
}
