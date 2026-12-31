import {
  positionedCollectorIngestion,
  runPositionedCollectorComposition,
  type CollectorSource,
  type SourceRun,
} from '../../../../modules/integrations/src/collector.ts';
import type { ImportCommitInput, SourceAdmission } from '../../../../modules/matches/src/persistence/historical-import-repository.ts';
import { HistoricalImportRepository } from '../../../../modules/matches/src/persistence/historical-import-repository.ts';
import { D1HistoricalImportPositionReader } from '../../../../modules/matches/src/persistence/d1-historical-import-position-reader.ts';
import { D1HistoricalImportTransactionBoundary } from '../../../../modules/matches/src/persistence/d1-historical-import-transaction.ts';

/** Trusted, operator-side source admission. No public Worker route supplies this port. */
export interface HistoricalArchiveAdmissionPort {
  readAdmission(sourceId: string): Promise<SourceAdmission | null>;
  /** Recovery is unavailable unless the owner-label preflight also binds the exact scope digest. */
  readRecoveryAdmission?(input: {
    sourceId: string;
    scopeDigest: string;
    sourceRecordId: string;
    payloadDigest: string;
    priorQuarantinedPayloadDigest: string;
    canonicalMatchId: string;
  }): Promise<SourceAdmission | null>;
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
  ingestRecovery(inputs: readonly ImportCommitInput[]): Promise<readonly string[]>;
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
    async ingestRecovery(inputs) {
      if (!Array.isArray(inputs) || inputs.length === 0
        || inputs.some(input => !input.recoveryGuard || input.sourcePosition
          || input.identity.sourceId !== inputs[0]?.identity.sourceId
          || input.recoveryGuard.scopeDigest !== inputs[0]?.recoveryGuard?.scopeDigest)
        || new Set(inputs.map(input => JSON.stringify([input.identity.sourceId, input.identity.sourceRecordId]))).size !== inputs.length) {
        throw new TypeError('historical recovery requires a non-empty guarded, unpositioned input set');
      }
      if (typeof admissions.readRecoveryAdmission !== 'function') {
        throw new Error('historical recovery scope admission is unavailable');
      }
      const results: string[] = [];
      for (const input of inputs) {
        const recoveryAdmission = await admissions.readRecoveryAdmission({
          sourceId: input.identity.sourceId, scopeDigest: input.recoveryGuard!.scopeDigest,
          sourceRecordId: input.identity.sourceRecordId, payloadDigest: input.identity.payloadDigest,
          priorQuarantinedPayloadDigest: input.recoveryGuard!.priorQuarantinedPayloadDigest,
          canonicalMatchId: input.association.status === 'accepted' ? input.association.canonicalMatchId : '',
        });
        if (!recoveryAdmission?.allowed || recoveryAdmission.sourceId !== input.identity.sourceId
          || recoveryAdmission.archiveRights !== 'confirmed' || recoveryAdmission.retentionClass !== 'permitted-match-archive') {
          throw new Error('historical recovery scope admission is unavailable');
        }
        const result = await repository.ingest({ ...input, admission: recoveryAdmission });
        if (result.status !== 'accepted' && result.status !== 'incomplete' && result.status !== 'replay') {
          throw new Error('historical recovery input was not committed');
        }
        results.push(result.status);
      }
      return results;
    },
    run(sources) {
      return runPositionedCollectorComposition(
        sources, positionedCollectorIngestion, guardedRepository, positions, allowed,
      );
    },
  };
}
