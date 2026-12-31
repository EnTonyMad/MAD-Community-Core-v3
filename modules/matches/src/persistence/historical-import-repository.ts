import {
  assessReceiptDelivery,
  processingKey,
  receiptKey,
  sourceRecordKey,
  type ExistingReceipt,
  type ProcessingKey,
  type ProcessingVersions,
  type ReceiptDisposition,
  type SourceReceiptIdentity,
  type SourceRecordIdentity,
  type StableId,
  type PlayerMatchStatistics,
} from '../domain.ts';
import type { CanonicalMatchReadRecord } from '../application.ts';

export type SourceAdmission = {
  sourceId: string;
  descriptorRevision: string;
  allowed: boolean;
  archiveRights: 'confirmed' | 'unknown' | 'denied';
  purpose: string;
  retentionClass: 'permitted-match-archive' | 'other-source';
};

export type NormalizedField<T> =
  | { status: 'confirmed'; value: T; evidenceRef: string }
  | { status: 'unknown' }
  | { status: 'conflicted'; evidenceRefs: readonly string[] };

export type HistoricalMatchObservation = {
  source: SourceRecordIdentity;
  map: NormalizedField<string>;
  playedAt: NormalizedField<{ value: string; precision: 'instant' | 'day' | 'month' | 'year' }>;
  outcome: NormalizedField<'win' | 'draw' | 'loss'>;
  /** Identity is carried only through a confirmed, reviewed person link. Nicknames are display evidence only. */
  participants: readonly {
    personId: string | null;
    identity: 'confirmed' | 'unknown' | 'conflicted';
    nicknameEvidence?: string;
    teamId?: string | null;
    membershipAtMatch?: 'confirmed' | 'not_member' | 'unknown' | 'conflicted';
    identityEvidenceRef?: string;
    teamEvidenceRef?: string;
    membershipEvidenceRef?: string;
    statistics?: PlayerMatchStatistics;
  }[];
};

export type ImportDisposition =
  | { status: 'accepted' | 'incomplete'; observationId: string; receiptId: string; processingKey: ProcessingKey; canonicalMatchId: string | null; canonicalRevision: string | null }
  | { status: 'quarantined'; receiptId: string; processingKey: ProcessingKey; reason: 'invalid-structure' | 'identity-conflict' | 'insufficient-match-evidence' | 'source-association-conflict' | 'revision-conflict' }
  | { status: 'rejected'; receiptId: string; processingKey: ProcessingKey; reason: 'source-not-admitted' | 'archive-rights-unconfirmed' }
  | { status: 'receipt-conflict'; receiptId: string; processingKey: ProcessingKey; acceptedDigest: string; incomingDigest: string }
  | { status: 'replay'; receiptId: string; processingKey: ProcessingKey; prior: Exclude<ImportDisposition, { status: 'replay' }> };

export type ImportCommitInput = {
  admission: SourceAdmission;
  identity: SourceReceiptIdentity;
  versions: ProcessingVersions;
  observed: HistoricalMatchObservation;
  /** Full approved read record from canonicalization; otherwise only the confirmed import facts are projected. */
  canonicalReadRecord?: CanonicalMatchReadRecord;
  /** An explicit accepted association supplied by the existing match resolution decision. */
  association: { status: 'accepted'; canonicalMatchId: string; expectedRevision: string | null; evidenceRef: string } | { status: 'quarantine'; reason: 'insufficient-match-evidence' | 'source-association-conflict' };
  canonicalRevision: string;
  archiveReference: string | null;
  archiveDigest: string | null;
  /** Collector-owned ordered position, absent for manual and non-stream imports. */
  sourcePosition?: { sourceId: string; sequence: number };
  /** Internal one-shot recovery precondition. Never accepted from an HTTP or source payload. */
  recoveryGuard?: {
    scopeDigest: string;
    priorQuarantinedPayloadDigest: string;
    expectedSuppressionPairs: readonly (readonly [digestKind: 'legacy-source-id' | 'steam-id64', subjectDigest: string])[];
  };
};

export interface HistoricalImportTransactionPort {
  receiptsForRecord(key: ReturnType<typeof sourceRecordKey>): Promise<readonly ExistingReceipt[]>;
  previousResult(key: string): Promise<ImportDisposition | null>;
  /** Store a receipt and terminal non-canonical disposition atomically. */
  recordDisposition(input: { identity: SourceReceiptIdentity; receiptId: string; processingKey: ProcessingKey; result: Exclude<ImportDisposition, { status: 'replay' }>; sourcePosition?: ImportCommitInput['sourcePosition'] }): Promise<ImportDisposition>;
  /** Store a repeat delivery at a new source position without replaying canonical or outbox effects. */
  recordReplayPosition(input: { identity: SourceReceiptIdentity; receiptId: string; processingKey: ProcessingKey; result: Extract<ImportDisposition, { status: 'replay' }>; sourcePosition: NonNullable<ImportCommitInput['sourcePosition']> }): Promise<ImportDisposition>;
  commitImport(input: ImportCommitInput & { receiptId: string; observationId: string; processingKey: ProcessingKey }): Promise<ImportDisposition>;
}

/** Owner-local atomic transaction boundary for receipt, observation, association, canonical revision and replay result. */
export interface HistoricalImportTransactionBoundaryPort {
  run<T>(work: (transaction: HistoricalImportTransactionPort) => Promise<T>): Promise<T>;
}

export interface HistoricalImportRepositoryPort {
  ingest(input: ImportCommitInput): Promise<ImportDisposition>;
}

function validObservation(input: ImportCommitInput): boolean {
  if (!input.identity.sourceId || input.identity.sourceId !== input.admission.sourceId || !input.identity.sourceRecordId || !input.canonicalRevision) return false;
  if (input.observed.source.sourceId !== input.identity.sourceId || input.observed.source.sourceRecordId !== input.identity.sourceRecordId) return false;
  for (const participant of input.observed.participants) {
    if (participant.identity === 'confirmed' && !participant.personId) return false;
    if (participant.identity !== 'confirmed' && participant.personId !== null) return false;
  }
  if (input.archiveReference === null && input.archiveDigest !== null) return false;
  if (input.archiveReference !== null && input.archiveDigest === null) return false;
  if (input.admission.retentionClass === 'permitted-match-archive' && !input.archiveReference) return false;
  if (input.recoveryGuard && (input.sourcePosition
    || !/^sha256:[a-f0-9]{64}$/.test(input.recoveryGuard.scopeDigest)
    || !/^sha256:[a-f0-9]{64}$/.test(input.recoveryGuard.priorQuarantinedPayloadDigest)
    || input.identity.sourceRecordVersion !== `recovery-v1:${input.recoveryGuard.scopeDigest}`
    || input.association.status !== 'accepted' || input.association.expectedRevision !== null
    || new Set(input.recoveryGuard.expectedSuppressionPairs.map(pair => JSON.stringify(pair))).size !== input.recoveryGuard.expectedSuppressionPairs.length
    || input.recoveryGuard.expectedSuppressionPairs.some(pair => !Array.isArray(pair) || pair.length !== 2
      || !['legacy-source-id', 'steam-id64'].includes(pair[0]) || !/^[a-f0-9]{64}$/.test(pair[1])))) return false;
  return true;
}

/**
 * Conservative revision projection from the already validated import facts. Fields not
 * carried by HistoricalMatchObservation stay unknown; this projection cannot establish MAD/CS2
 * statistical eligibility or completeness. A richer canonicalizer may supply the full record.
 */
function projectConservativeCanonicalReadRecord(input: ImportCommitInput & { association: { status: 'accepted'; canonicalMatchId: string; expectedRevision: string | null; evidenceRef: string } }): CanonicalMatchReadRecord | null {
  const observed = input.observed;
  const hasConfirmedMatchFact = (observed.map.status === 'confirmed' && !!observed.map.value.trim() && !!observed.map.evidenceRef.trim())
    || (observed.playedAt.status === 'confirmed' && !!observed.playedAt.value.value.trim() && !!observed.playedAt.evidenceRef.trim())
    || (observed.outcome.status === 'confirmed' && !!observed.outcome.evidenceRef.trim());
  if (!hasConfirmedMatchFact) return null;

  let matchDate: NonNullable<CanonicalMatchReadRecord['matchDate']>;
  if (observed.playedAt.status === 'unknown') matchDate = { status: 'unknown' };
  else if (observed.playedAt.status === 'conflicted') matchDate = { status: 'conflicted' };
  else if (!observed.playedAt.value.value.trim() || !observed.playedAt.evidenceRef.trim()) matchDate = { status: 'unknown' };
  else {
    const fact = observed.playedAt;
    switch (fact.value.precision) {
      case 'instant': matchDate = { status: 'confirmed', precision: 'date-time', instant: fact.value.value, evidenceRef: fact.evidenceRef }; break;
      case 'day': matchDate = { status: 'confirmed', precision: 'day', day: fact.value.value, evidenceRef: fact.evidenceRef }; break;
      case 'month': matchDate = { status: 'confirmed', precision: 'month', month: fact.value.value, evidenceRef: fact.evidenceRef }; break;
      case 'year': matchDate = { status: 'confirmed', precision: 'year', year: Number(fact.value.value), evidenceRef: fact.evidenceRef }; break;
    }
  }
  const playedAt = (() => {
    const fact = observed.playedAt;
    return fact.status === 'confirmed' && fact.value.precision === 'instant'
      ? { status: 'confirmed' as const, value: { instant: fact.value.value, precision: 'date-time' }, evidenceRef: fact.evidenceRef }
      : { status: 'unknown' as const };
  })();
  const map: CanonicalMatchReadRecord['map'] = observed.map.status === 'confirmed' && observed.map.value.trim() && observed.map.evidenceRef.trim()
    ? { status: 'confirmed', value: observed.map.value, evidenceRef: observed.map.evidenceRef }
    : observed.map.status === 'conflicted' ? { status: 'conflicted' } : { status: 'unknown' };
  const outcome: CanonicalMatchReadRecord['outcome'] = observed.outcome.status === 'confirmed' && observed.outcome.evidenceRef.trim()
    ? observed.outcome.value : observed.outcome.status === 'conflicted' ? 'conflicted' : 'unknown';

  return {
    matchId: input.association.canonicalMatchId,
    revision: input.canonicalRevision,
    _conservativeObservationFallback: true,
    statisticalScope: 'unknown',
    playedAt,
    matchDate,
    format: { status: 'unknown' },
    map,
    outcome,
    completeness: 'incomplete',
    statistics: 'unknown',
    teams: { status: 'unknown' },
    concession: { status: 'unknown' },
    participants: observed.participants.map(participant => {
      const hasTeamEvidence = !!participant.teamId && !!participant.teamEvidenceRef?.trim();
      const membershipAtMatch = participant.membershipAtMatch === 'conflicted'
        ? 'conflicted' as const
        : participant.membershipEvidenceRef?.trim() && participant.membershipAtMatch
          ? participant.membershipAtMatch : 'unknown' as const;
      return {
        personId: participant.identity === 'confirmed' ? participant.personId : null,
        identityStatus: participant.identity,
        teamId: hasTeamEvidence ? participant.teamId! : null,
        teamAssignment: hasTeamEvidence ? 'confirmed' as const : 'unknown' as const,
        membershipAtMatch,
        // HistoricalMatchObservation has no nickname evidence reference, so a nickname is not asserted here.
        matchNickname: { status: 'unknown' as const },
        ...(participant.statistics ? { statistics: participant.statistics } : {}),
      };
    }),
    sourceAssociations: [{
      sourceId: input.identity.sourceId,
      sourceRecordId: input.identity.sourceRecordId,
      sourceRecordVersion: input.identity.sourceRecordVersion,
      payloadDigest: input.identity.payloadDigest,
    }],
  };
}

type WithoutReceiptIdentity<T> = T extends unknown ? Omit<T, 'receiptId' | 'processingKey'> : never;
type HistoricalImportPreflightFailure = WithoutReceiptIdentity<
  Extract<ImportDisposition, { status: 'rejected' | 'quarantined' }>
>;

type HistoricalImportPreflight =
  | { disposition: HistoricalImportPreflightFailure; association: ImportCommitInput['association']; canonicalReadRecord: null }
  | { disposition: null; association: Extract<ImportCommitInput['association'], { status: 'accepted' }>; canonicalReadRecord: CanonicalMatchReadRecord };

/**
 * Read-only classification of the existing import input contract. It reuses the same static
 * checks as ingest and exposes the already-approved canonical/statistics fields for an outer
 * preflight. A null disposition is not permission to persist: SourceAdmission carries no
 * separate receive/reprocess/transfer basis, this function has no current suppression or receipt
 * reader, and it does not confirm that expectedRevision is still current.
 */
export function preflightHistoricalImport(input: ImportCommitInput): HistoricalImportPreflight {
  if (!input.admission.allowed) {
    return { disposition: { status: 'rejected', reason: 'source-not-admitted' }, association: input.association, canonicalReadRecord: null };
  }
  if (!validObservation(input)) {
    return { disposition: { status: 'quarantined', reason: 'invalid-structure' }, association: input.association, canonicalReadRecord: null };
  }
  if (input.admission.retentionClass === 'permitted-match-archive' && input.admission.archiveRights !== 'confirmed') {
    return { disposition: { status: 'rejected', reason: 'archive-rights-unconfirmed' }, association: input.association, canonicalReadRecord: null };
  }
  if (input.observed.participants.some(item => item.identity === 'conflicted')) {
    return { disposition: { status: 'quarantined', reason: 'identity-conflict' }, association: input.association, canonicalReadRecord: null };
  }
  if (input.association.status !== 'accepted') {
    return { disposition: { status: 'quarantined', reason: input.association.reason }, association: input.association, canonicalReadRecord: null };
  }
  const canonicalReadRecord = input.canonicalReadRecord ?? projectConservativeCanonicalReadRecord({ ...input, association: input.association });
  if (!canonicalReadRecord) {
    return { disposition: { status: 'quarantined', reason: 'insufficient-match-evidence' }, association: input.association, canonicalReadRecord: null };
  }
  return { disposition: null, association: input.association, canonicalReadRecord };
}

/** Summarizes only static preflight classification; it does not carry rows, identifiers, or write authority. */
export function summarizeHistoricalImportPreflight(results: readonly HistoricalImportPreflight[]) {
  type Reason = HistoricalImportPreflightFailure['reason'];
  const nonAdmissionReasons: Record<Reason, number> = {
    'source-not-admitted': 0,
    'archive-rights-unconfirmed': 0,
    'invalid-structure': 0,
    'identity-conflict': 0,
    'insufficient-match-evidence': 0,
    'source-association-conflict': 0,
    'revision-conflict': 0,
  };
  const statisticalScope = { eligible: 0, excluded: 0, unknown: 0, conflicted: 0, notEvaluated: 0 };
  const statistics = { eligible: 0, excluded: 0, partial: 0, unknown: 0, conflicted: 0, notEvaluated: 0 };
  let staticInputChecksPassed = 0;

  for (const result of results) {
    if (result.disposition) {
      nonAdmissionReasons[result.disposition.reason] += 1;
      statisticalScope.notEvaluated += 1;
      statistics.notEvaluated += 1;
      continue;
    }
    staticInputChecksPassed += 1;
    statisticalScope[result.canonicalReadRecord.statisticalScope] += 1;
    statistics[result.canonicalReadRecord.statistics] += 1;
  }

  return {
    total: results.length,
    staticInputChecksPassed,
    nonAdmissionReasons,
    statisticalEligibility: { statisticalScope, statistics },
    checksNotPerformedByThisHelper: {
      purposeSpecificRights: results.length,
      currentReceiptState: results.length,
      currentSourceAssociation: results.length,
      currentSuppression: results.length,
      currentCanonicalRevision: results.length,
    },
    writes: 0 as const,
  };
}

/** Persists a disposition by source identity and processing version. Digest remains a separate integrity value. */
export class HistoricalImportRepository implements HistoricalImportRepositoryPort {
  private readonly transactions: HistoricalImportTransactionBoundaryPort;
  private readonly allocateId: () => string;

  constructor(transactions: HistoricalImportTransactionBoundaryPort, allocateId: () => string) {
    this.transactions = transactions;
    this.allocateId = allocateId;
  }

  async ingest(input: ImportCommitInput): Promise<ImportDisposition> {
    return this.transactions.run(async transaction => {
      if (input.sourcePosition && (input.sourcePosition.sourceId !== input.identity.sourceId || !Number.isSafeInteger(input.sourcePosition.sequence) || input.sourcePosition.sequence < 1)) {
        throw new TypeError('source position must use the receipt source and a positive safe sequence');
      }
      const recordKey = sourceRecordKey(input.identity);
      const receipt = receiptKey(input.identity);
      const priorReceipts = await transaction.receiptsForRecord(recordKey);
      const assessed: ReceiptDisposition = assessReceiptDelivery(input.identity, priorReceipts);
      if (assessed.status === 'conflict') {
        const processKey = processingKey(assessed.receiptId, input.identity.payloadDigest, input.versions);
        return transaction.recordDisposition({ identity: input.identity, receiptId: assessed.receiptId, processingKey: processKey,
          result: { status: 'receipt-conflict', receiptId: assessed.receiptId, processingKey: processKey, acceptedDigest: assessed.acceptedDigest, incomingDigest: assessed.incomingDigest },
          sourcePosition: input.sourcePosition });
      }
      if (assessed.status === 'repeat') {
        const processKey = processingKey(assessed.receiptId, input.identity.payloadDigest, input.versions);
        const prior = await transaction.previousResult(receipt);
        if (prior) {
          const replay: Extract<ImportDisposition, { status: 'replay' }> = { status: 'replay', receiptId: assessed.receiptId, processingKey: processKey, prior: prior as Exclude<ImportDisposition, { status: 'replay' }> };
          if (input.sourcePosition) return transaction.recordReplayPosition({ identity: input.identity, receiptId: assessed.receiptId, processingKey: processKey, result: replay, sourcePosition: input.sourcePosition });
          return replay;
        }
        return { status: 'quarantined', receiptId: assessed.receiptId, processingKey: processKey, reason: 'invalid-structure' };
      }
      const receiptId = this.allocateId();
      const processKey = processingKey(receiptId as StableId, input.identity.payloadDigest, input.versions);
      if (!input.admission.allowed) {
        return transaction.recordDisposition({ identity: input.identity, receiptId, processingKey: processKey, result: { status: 'rejected', receiptId, processingKey: processKey, reason: 'source-not-admitted' }, sourcePosition: input.sourcePosition });
      }
      if (!validObservation(input)) {
        return transaction.recordDisposition({ identity: input.identity, receiptId, processingKey: processKey, result: { status: 'quarantined', receiptId, processingKey: processKey, reason: 'invalid-structure' }, sourcePosition: input.sourcePosition });
      }
      if (input.admission.retentionClass === 'permitted-match-archive' && input.admission.archiveRights !== 'confirmed') {
        return transaction.recordDisposition({ identity: input.identity, receiptId, processingKey: processKey, result: { status: 'rejected', receiptId, processingKey: processKey, reason: 'archive-rights-unconfirmed' }, sourcePosition: input.sourcePosition });
      }
      if (input.observed.participants.some(item => item.identity === 'conflicted')) {
        return transaction.recordDisposition({ identity: input.identity, receiptId, processingKey: processKey, result: { status: 'quarantined', receiptId, processingKey: processKey, reason: 'identity-conflict' }, sourcePosition: input.sourcePosition });
      }
      const association = input.association;
      if (association.status !== 'accepted') {
        return transaction.recordDisposition({ identity: input.identity, receiptId, processingKey: processKey, result: { status: 'quarantined', receiptId, processingKey: processKey, reason: association.reason }, sourcePosition: input.sourcePosition });
      }
      const acceptedInput = { ...input, association };
      const canonicalReadRecord = input.canonicalReadRecord ?? projectConservativeCanonicalReadRecord(acceptedInput);
      if (!canonicalReadRecord) {
        return transaction.recordDisposition({ identity: input.identity, receiptId, processingKey: processKey,
          result: { status: 'quarantined', receiptId, processingKey: processKey, reason: 'insufficient-match-evidence' }, sourcePosition: input.sourcePosition });
      }
      return transaction.commitImport({ ...acceptedInput, canonicalReadRecord, receiptId, observationId: this.allocateId(), processingKey: processKey });
    });
  }
}
