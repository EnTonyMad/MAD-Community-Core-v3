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
  correctKdaBatch(corrections: readonly KdaCorrectionInput[]): Promise<KdaCorrectionBatchResult>;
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
    async correctKdaBatch(corrections) {
      if (corrections.length !== 4 || new Set(corrections.map(row => row.sourceId)).size !== 1) {
        throw new Error('canonical KDA correction source scope is invalid');
      }
      const sourceId = corrections[0]?.sourceId;
      if (!sourceId) throw new Error('canonical KDA correction source is unavailable');
      const admission = await admissions.readAdmission(sourceId);
      if (!admission || admission.sourceId !== sourceId || !admission.allowed
        || admission.retentionClass !== 'permitted-match-archive' || admission.archiveRights !== 'confirmed') {
        throw new Error('canonical KDA correction admission unavailable');
      }
      return boundary.correctKdaBatch(corrections);
    },
    run(sources) {
      return runPositionedCollectorComposition(
        sources, positionedCollectorIngestion, guardedRepository, positions, allowed,
      );
    },
  };
}
