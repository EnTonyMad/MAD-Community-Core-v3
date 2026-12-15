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
  /** Full approved read record from canonicalization; D1 canonical commit fails closed when absent. */
  canonicalReadRecord?: CanonicalMatchReadRecord;
  /** An explicit accepted association supplied by the existing match resolution decision. */
  association: { status: 'accepted'; canonicalMatchId: string; expectedRevision: string | null; evidenceRef: string } | { status: 'quarantine'; reason: 'insufficient-match-evidence' | 'source-association-conflict' };
  canonicalRevision: string;
  archiveReference: string | null;
  archiveDigest: string | null;
  /** Collector-owned ordered position, absent for manual and non-stream imports. */
  sourcePosition?: { sourceId: string; sequence: number };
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
  return true;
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
      if (input.association.status === 'quarantine') {
        return transaction.recordDisposition({ identity: input.identity, receiptId, processingKey: processKey, result: { status: 'quarantined', receiptId, processingKey: processKey, reason: input.association.reason }, sourcePosition: input.sourcePosition });
      }
      return transaction.commitImport({ ...input, receiptId, observationId: this.allocateId(), processingKey: processKey });
    });
  }
}
