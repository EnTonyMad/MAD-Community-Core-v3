import {
  positionedCollectorIngestion,
  runPositionedCollectorComposition,
  type CollectorSource,
  type SourceRun,
} from '../../../../modules/integrations/src/collector.ts';
import type { ImportCommitInput, SourceAdmission } from '../../../../modules/matches/src/persistence/historical-import-repository.ts';
import { HistoricalImportRepository } from '../../../../modules/matches/src/persistence/historical-import-repository.ts';
import { D1HistoricalImportPositionReader } from '../../../../modules/matches/src/persistence/d1-historical-import-position-reader.ts';
import {
  D1HistoricalImportTransactionBoundary,
  type KdaCorrectionBatchResult,
  type KdaCorrectionInput,
} from '../../../../modules/matches/src/persistence/d1-historical-import-transaction.ts';

/** Trusted, operator-side source admission. No public Worker route supplies this port. */
export interface HistoricalArchiveAdmissionPort {
  readAdmission(sourceId: string): Promise<SourceAdmission | null>;
}

export const KDA_CORRECTION_TARGET = Object.freeze({
  bindingName: 'DB',
  databaseName: 'mad-30-data-isolated',
  databaseId: '50d2ebda-2d58-4552-96c6-2dd7442fca1d',
  isolated: true,
} as const);

export type KdaCorrectionEnvelope = Readonly<{
  sourceId: string;
  target: typeof KDA_CORRECTION_TARGET;
  corrections: readonly KdaCorrectionInput[];
  digest: `sha256:${string}`;
}>;

export type KdaCorrectionEnvelopePayload = Omit<KdaCorrectionEnvelope, 'digest'>;

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value).sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export async function digestKdaCorrectionEnvelope(payload: KdaCorrectionEnvelopePayload): Promise<`sha256:${string}`> {
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256',
    new TextEncoder().encode(stableJson(payload))));
  return `sha256:${Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * Production composition for the existing importer and position reader. The source adapter
 * supplies normalized inputs; admission is re-read from the trusted operator boundary and
 * replaces any admission claim carried by a source row. This module does not expose a route,
 * parse legacy schemas, or infer canonical identities.
 */
export function createD1HistoricalArchiveRunner(
  database: D1Database,
  admissions: HistoricalArchiveAdmissionPort,
  allocateId: () => string = () => globalThis.crypto.randomUUID(),
): {
  run(sources: readonly CollectorSource<ImportCommitInput>[]): Promise<SourceRun[]>;
  runKdaCorrection(
    envelope: KdaCorrectionEnvelope,
    mode: 'dry-run' | 'apply',
    approvedDigest?: string,
  ): Promise<KdaCorrectionBatchResult>;
} {
  const boundary = new D1HistoricalImportTransactionBoundary(database);
  const repository = new HistoricalImportRepository(boundary, allocateId);
  const positions = new D1HistoricalImportPositionReader(database);
  const guardedRepository = {
    async ingest(input: ImportCommitInput) {
      const admission = await admissions.readAdmission(input.identity.sourceId);
      if (!admission || admission.sourceId !== input.identity.sourceId) {
        throw new Error('historical source admission unavailable');
      }
      return repository.ingest({ ...input, admission });
    },
  };
  const allowed = async (sourceId: string) => {
    const admission = await admissions.readAdmission(sourceId);
    return !!admission && admission.sourceId === sourceId && admission.allowed
      && admission.retentionClass === 'permitted-match-archive'
      && admission.archiveRights === 'confirmed';
  };
  return {
    async runKdaCorrection(envelope, mode, approvedDigest) {
      if ((mode !== 'dry-run' && mode !== 'apply')
        || envelope.target.bindingName !== KDA_CORRECTION_TARGET.bindingName
        || envelope.target.databaseName !== KDA_CORRECTION_TARGET.databaseName
        || envelope.target.databaseId !== KDA_CORRECTION_TARGET.databaseId || !envelope.target.isolated
        || !/^sha256:[a-f0-9]{64}$/.test(envelope.digest)
        || await digestKdaCorrectionEnvelope({ sourceId: envelope.sourceId, target: envelope.target,
          corrections: envelope.corrections }) !== envelope.digest) {
        throw new Error('canonical KDA correction envelope is invalid');
      }
      if ((mode === 'apply' && approvedDigest !== envelope.digest)
        || (mode === 'dry-run' && approvedDigest !== undefined)) {
        throw new Error('canonical KDA correction approval digest mismatch');
      }
      const corrections = envelope.corrections;
      if (corrections.length !== 4 || new Set(corrections.map(row => row.sourceId)).size !== 1) {
        throw new Error('canonical KDA correction source scope is invalid');
      }
      const sourceId = corrections[0]?.sourceId;
      if (!sourceId || envelope.sourceId !== sourceId || corrections.some(row => row.sourceId !== envelope.sourceId)) {
        throw new Error('canonical KDA correction source is unavailable');
      }
      const admission = await admissions.readAdmission(envelope.sourceId);
      if (!admission || admission.sourceId !== sourceId || !admission.allowed
        || admission.retentionClass !== 'permitted-match-archive' || admission.archiveRights !== 'confirmed') {
        throw new Error('canonical KDA correction admission unavailable');
      }
      return boundary.correctKdaBatch(corrections, mode);
    },
    run(sources) {
      return runPositionedCollectorComposition(
        sources, positionedCollectorIngestion, guardedRepository, positions, allowed,
      );
    },
  };
}
