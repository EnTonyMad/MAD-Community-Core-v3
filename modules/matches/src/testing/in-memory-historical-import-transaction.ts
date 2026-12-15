import { sourceRecordKey, type ExistingReceipt, type ProcessingKey, type SourceReceiptIdentity } from '../domain.ts';
import type {
  HistoricalImportTransactionBoundaryPort,
  HistoricalImportTransactionPort,
  ImportCommitInput,
  ImportDisposition,
} from '../persistence/historical-import-repository.ts';

type StoredReceipt = ExistingReceipt & { sourceRecordKey: string; identity: SourceReceiptIdentity; processKeys: Set<string> };
type StoredState = {
  receipts: Map<string, StoredReceipt>;
  results: Map<string, Exclude<ImportDisposition, { status: 'replay' }>>;
  canonical: Map<string, { revision: string; observation: ImportCommitInput['observed']; archiveReference: string | null; archiveDigest: string | null; sourceAssociations: { sourceId: string; sourceRecordId: string; sourceRecordVersion: string | null; payloadDigest: `sha256:${string}` }[]; revisionEvidence: { revision: string; evidenceRef: string }[] }>;
  observations: Map<string, ImportCommitInput['observed']>;
  positions: Map<string, { sourceId: string; sequence: number; sourceRecordKey: string; disposition: string; result: ImportDisposition }>;
};

const copyState = (state: StoredState): StoredState => structuredClone(state);

/** Synthetic transaction reference only; it makes no durability/isolation claim for a real provider. */
export class InMemoryHistoricalImportTransactionBoundary implements HistoricalImportTransactionBoundaryPort {
  private state: StoredState = { receipts: new Map(), results: new Map(), canonical: new Map(), observations: new Map(), positions: new Map() };
  private tail: Promise<void> = Promise.resolve();

  async snapshot(): Promise<{ receipts: readonly ExistingReceipt[]; results: readonly ImportDisposition[]; canonical: ReadonlyMap<string, { revision: string; observation: ImportCommitInput['observed']; archiveReference: string | null; archiveDigest: string | null; sourceAssociations: { sourceId: string; sourceRecordId: string; sourceRecordVersion: string | null; payloadDigest: `sha256:${string}` }[]; revisionEvidence: { revision: string; evidenceRef: string }[] }>; sourcePositions: readonly { sourceId: string; sequence: number; disposition: string }[] }> {
    return {
      receipts: [...this.state.receipts.values()].map(({ key, receiptId, payloadDigest, disposition }) => ({ key, receiptId, payloadDigest, disposition })),
      results: [...this.state.results.values()].map(value => structuredClone(value)),
      canonical: structuredClone(this.state.canonical),
      sourcePositions: [...this.state.positions.values()].map(({ sourceId, sequence, disposition }) => ({ sourceId, sequence, disposition })),
    };
  }

  async run<T>(work: (transaction: HistoricalImportTransactionPort) => Promise<T>): Promise<T> {
    let unlock!: () => void;
    const prior = this.tail;
    this.tail = new Promise<void>(resolve => { unlock = resolve; });
    await prior;
    const draft = copyState(this.state);
    const record = (identity: SourceReceiptIdentity, receiptId: string, processingKey: ProcessingKey, result: Exclude<ImportDisposition, { status: 'replay' }>) => {
      const key = JSON.stringify([identity.sourceId, identity.sourceRecordId, identity.reliableVersion && identity.sourceRecordVersion !== null ? 'version' : 'digest', identity.reliableVersion && identity.sourceRecordVersion !== null ? identity.sourceRecordVersion : identity.payloadDigest]);
      let saved = draft.receipts.get(key);
      if (!saved) {
        saved = { key: key as ExistingReceipt['key'], receiptId: receiptId as ExistingReceipt['receiptId'], payloadDigest: identity.payloadDigest, disposition: result.status, sourceRecordKey: String(sourceRecordKey(identity)), identity: structuredClone(identity), processKeys: new Set() };
        draft.receipts.set(key, saved);
      }
      saved.processKeys.add(String(processingKey));
      draft.results.set(key, structuredClone(result));
      return result;
    };
    const receiptStorageKey = (identity: SourceReceiptIdentity) => JSON.stringify([identity.sourceId, identity.sourceRecordId, identity.reliableVersion && identity.sourceRecordVersion !== null ? 'version' : 'digest', identity.reliableVersion && identity.sourceRecordVersion !== null ? identity.sourceRecordVersion : identity.payloadDigest]);
    const savePosition = (sourcePosition: ImportCommitInput['sourcePosition'], identity: SourceReceiptIdentity, result: ImportDisposition) => {
      if (!sourcePosition) return;
      const slot = JSON.stringify([sourcePosition.sourceId, sourcePosition.sequence]);
      const key = receiptStorageKey(identity);
      const existing = draft.positions.get(slot);
      if (existing && existing.sourceRecordKey !== key) throw new Error('source position already has a different receipt');
      draft.positions.set(slot, { ...sourcePosition, sourceRecordKey: key, disposition: result.status, result: structuredClone(result) });
    };
    const transaction: HistoricalImportTransactionPort = {
      receiptsForRecord: async key => [...draft.receipts.values()].filter(item => item.sourceRecordKey === String(key)).map(({ key: receipt, receiptId, payloadDigest, disposition }) => ({ key: receipt, receiptId, payloadDigest, disposition })),
      previousResult: async key => {
        const stored = draft.receipts.get(key);
        if (!stored || !stored.processKeys.size) return null;
        const result = draft.results.get(key);
        return result ? structuredClone(result) : null;
      },
      recordDisposition: async input => {
        const result = record(input.identity, input.receiptId, input.processingKey, input.result);
        savePosition(input.sourcePosition, input.identity, result);
        return result;
      },
      recordReplayPosition: async input => {
        const key = receiptStorageKey(input.identity);
        const receipt = draft.receipts.get(key);
        if (!receipt || receipt.payloadDigest !== input.identity.payloadDigest || String(receipt.receiptId) !== input.receiptId) throw new Error('replay receipt no longer matches source input');
        savePosition(input.sourcePosition, input.identity, input.result);
        return input.result;
      },
      commitImport: async input => {
        const key = JSON.stringify([input.identity.sourceId, input.identity.sourceRecordId, input.identity.reliableVersion && input.identity.sourceRecordVersion !== null ? 'version' : 'digest', input.identity.reliableVersion && input.identity.sourceRecordVersion !== null ? input.identity.sourceRecordVersion : input.identity.payloadDigest]);
        const prior = draft.receipts.get(key);
        if (prior && prior.payloadDigest !== input.identity.payloadDigest) {
          const result = record(input.identity, prior.receiptId, input.processingKey, { status: 'receipt-conflict', receiptId: prior.receiptId, processingKey: input.processingKey, acceptedDigest: prior.payloadDigest, incomingDigest: input.identity.payloadDigest });
          savePosition(input.sourcePosition, input.identity, result);
          return result;
        }
        if (input.association.status !== 'accepted') throw new Error('Canonical commit requires explicit accepted association');
        const association = input.association;
        const match = draft.canonical.get(association.canonicalMatchId);
        if ((match?.revision ?? null) !== association.expectedRevision) {
          const result = record(input.identity, input.receiptId, input.processingKey, { status: 'quarantined', receiptId: input.receiptId, processingKey: input.processingKey, reason: 'revision-conflict' });
          savePosition(input.sourcePosition, input.identity, result);
          return result;
        }
        const existingAssociation = [...draft.canonical.entries()].find(([canonicalMatchId, item]) =>
          canonicalMatchId !== association.canonicalMatchId
          && item.observation.source.sourceId === input.identity.sourceId
          && item.observation.source.sourceRecordId === input.identity.sourceRecordId);
        if (existingAssociation) {
          const result = record(input.identity, input.receiptId, input.processingKey, { status: 'quarantined', receiptId: input.receiptId, processingKey: input.processingKey, reason: 'source-association-conflict' });
          savePosition(input.sourcePosition, input.identity, result);
          return result;
        }
        const observationId = input.observationId;
        draft.observations.set(observationId, structuredClone(input.observed));
        const canonicalRevision = input.canonicalRevision;
        const sourceAssociation = { sourceId: input.identity.sourceId, sourceRecordId: input.identity.sourceRecordId, sourceRecordVersion: input.identity.sourceRecordVersion, payloadDigest: input.identity.payloadDigest };
        draft.canonical.set(association.canonicalMatchId, {
          revision: canonicalRevision,
          observation: structuredClone(input.observed),
          archiveReference: input.archiveReference,
          archiveDigest: input.archiveDigest,
          sourceAssociations: [...(match?.sourceAssociations ?? []), sourceAssociation],
          revisionEvidence: [...(match?.revisionEvidence ?? []), { revision: canonicalRevision, evidenceRef: association.evidenceRef }],
        });
        const incomplete = input.observed.map.status !== 'confirmed' || input.observed.playedAt.status !== 'confirmed' || input.observed.outcome.status !== 'confirmed' || input.observed.participants.some(participant => participant.identity !== 'confirmed');
        const result = record(input.identity, input.receiptId, input.processingKey, { status: incomplete ? 'incomplete' : 'accepted', observationId, receiptId: input.receiptId, processingKey: input.processingKey, canonicalMatchId: association.canonicalMatchId, canonicalRevision });
        savePosition(input.sourcePosition, input.identity, result);
        return result;
      },
    };
    try {
      const result = await work(transaction);
      this.state = draft;
      return result;
    } finally {
      unlock();
    }
  }
}
