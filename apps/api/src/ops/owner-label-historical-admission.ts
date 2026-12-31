import type { HistoricalArchiveAdmissionPort } from './d1-historical-archive-runner.ts';
import type { SourceAdmission } from '../../../../modules/matches/src/persistence/historical-import-repository.ts';
import { matchesApprovedHistoricalAggregates, type TargetDerivedCrosswalk } from './legacy-target-crosswalk.ts';

export const PINNED_HISTORICAL_SOURCE = Object.freeze({
  repository: 'EnTonyMad/MAD-Community-Core',
  commit: '11fa8732999ce740c31ab9695f6e232713368242',
  path: 'snapshots/dev-d1/20261130T035922Z-46350353773/snapshot.json',
  blob: '9ca1b3f9a77a372cdb177a51ed4ce51be77ae3a5',
  sha256: '282763eb15429e99c5f8ffd5639515580b1ebe1c20c426dda54023f7dd7a512e',
  sourceId: 'EnTonyMad/MAD-Community-Core@11fa8732999ce740c31ab9695f6e232713368242/snapshots/dev-d1/20261130T035922Z-46350353773/snapshot.json',
});

export const PINNED_ARCHIVE_TARGET = Object.freeze({
  bindingName: 'DB',
  databaseName: 'mad-30-data-isolated',
  databaseId: '50d2ebda-2d58-4552-96c6-2dd7442fca1d',
  isolated: true,
});

export type OwnerLabelEvent = Readonly<{
  action: string;
  mode?: string;
  label?: { name?: string };
  sender?: { id?: number; login?: string };
  repository?: { id?: number; full_name?: string };
  pull_request?: {
    number?: number; state?: string; draft?: boolean;
    base?: { ref?: string; repo?: { id?: number; full_name?: string } };
    head?: { sha?: string; ref?: string; repo?: { id?: number; full_name?: string } };
  };
}>;

export function isApprovedOwnerHistoricalLabelEvent(event: OwnerLabelEvent): boolean {
  const pr = event.pull_request;
  return event.action === 'labeled' && event.label?.name === 'mad-historical-import-once'
    && event.sender?.id === 171423972 && event.sender.login === 'EnTonyMad'
    && event.repository?.id === 1484819914 && event.repository.full_name === 'EnTonyMad/MAD-Community-Core-v3'
    && pr?.number === 44 && pr.state === 'open' && pr.draft === true
    && pr.base?.ref === 'feat/mad-03-3-connected-matches'
    && pr.base.repo?.id === 1484819914 && pr.base.repo.full_name === 'EnTonyMad/MAD-Community-Core-v3'
    && pr.head?.ref === 'feat/mad-unified-application-a'
    && pr.head.repo?.id === 1484819914 && pr.head.repo.full_name === 'EnTonyMad/MAD-Community-Core-v3'
    && typeof pr.head.sha === 'string' && /^[a-f0-9]{40}$/.test(pr.head.sha);
}

/** Separate PR #113 admission. It never changes or relaxes the legacy PR #44 check above. */
export function isApprovedOwnerHistoricalRecoveryEvent(event: OwnerLabelEvent): boolean {
  const pr = event.pull_request;
  return event.mode === 'historical-identity-recovery' && event.action === 'labeled'
    && event.label?.name === 'mad-historical-import-once'
    && event.sender?.id === 171423972 && event.sender.login === 'EnTonyMad'
    && event.repository?.id === 1484819914 && event.repository.full_name === 'EnTonyMad/MAD-Community-Core-v3'
    && pr?.number === 113 && pr.state === 'open' && pr.draft === true
    && pr.base?.ref === 'main' && pr.base.repo?.id === 1484819914
    && pr.base.repo.full_name === 'EnTonyMad/MAD-Community-Core-v3'
    && pr.head?.ref === 'fix/home-explicit-scope-and-private-refresh'
    && pr.head.repo?.id === 1484819914 && pr.head.repo.full_name === 'EnTonyMad/MAD-Community-Core-v3'
    && typeof pr.head.sha === 'string' && /^[a-f0-9]{40}$/.test(pr.head.sha);
}

export type HistoricalArchivePreflight = Readonly<{
  sourceSha256: string;
  sourceGitBlob: string;
  successfulCi: Readonly<{ headSha: string; conclusion: 'success' | 'failure' | 'pending' }>;
  target: typeof PINNED_ARCHIVE_TARGET;
  recoveryGateState: 'open' | 'locked_pending_reconciliation' | 'unknown';
  suppressionRecordCount: number;
  crosswalk: TargetDerivedCrosswalk;
  /** Present only after the private recovery scope was verified in the owner-only preflight. */
  recoveryScopeDigest?: string;
  recoveryRecords?: readonly Readonly<{
    sourceRecordId: string;
    payloadDigest: string;
    priorQuarantinedPayloadDigest: string;
    canonicalMatchId: string;
  }>[];
}>;

/**
 * Creates an in-memory admission only from a validated owner label event and fresh,
 * read-only target/source preflight. Keep this in the private operator invocation; never
 * expose it as a Worker route or accept admission fields from workflow inputs.
 */
export function createOwnerLabelHistoricalAdmissionPort(
  event: OwnerLabelEvent,
  readPreflight: () => Promise<HistoricalArchivePreflight>,
): HistoricalArchiveAdmissionPort {
  const legacyEventAllowed = isApprovedOwnerHistoricalLabelEvent(event);
  const recoveryEventAllowed = isApprovedOwnerHistoricalRecoveryEvent(event);
  const invocationExpiresAt = Date.now() + 30 * 60 * 1000;
  let cachedAdmission: Promise<SourceAdmission | null> | undefined;
  let cachedPreflight: Promise<HistoricalArchivePreflight | null> | undefined;
  const readPreflightOnce = () => {
    cachedPreflight ??= (async () => { try { return await readPreflight(); } catch { return null; } })();
    return cachedPreflight;
  };
  const readValidatedAdmission = async (sourceId: string): Promise<SourceAdmission | null> => {
    if (Date.now() >= invocationExpiresAt || sourceId !== PINNED_HISTORICAL_SOURCE.sourceId) return null;
    const preflight = await readPreflightOnce();
    if (!preflight || preflight.sourceSha256 !== PINNED_HISTORICAL_SOURCE.sha256
      || preflight.sourceGitBlob !== PINNED_HISTORICAL_SOURCE.blob
      || preflight.successfulCi.headSha !== event.pull_request?.head?.sha
      || preflight.successfulCi.conclusion !== 'success'
      || preflight.target.bindingName !== PINNED_ARCHIVE_TARGET.bindingName
      || preflight.target.databaseName !== PINNED_ARCHIVE_TARGET.databaseName
      || preflight.target.databaseId !== PINNED_ARCHIVE_TARGET.databaseId || !preflight.target.isolated
      || preflight.recoveryGateState !== 'open' || preflight.suppressionRecordCount !== 6
      || preflight.crosswalk.crosswalk.suppression.length !== 6
      || !matchesApprovedHistoricalAggregates(preflight.crosswalk.counts)) return null;
    return Object.freeze({
      sourceId: PINNED_HISTORICAL_SOURCE.sourceId,
      descriptorRevision: `sha256:${PINNED_HISTORICAL_SOURCE.sha256}`,
      allowed: true,
      archiveRights: 'confirmed',
      purpose: 'owner-labeled one-shot MAD 2.2 historical archive transfer',
      retentionClass: 'permitted-match-archive',
    });
  };
  return Object.freeze({
    async readAdmission(sourceId: string): Promise<SourceAdmission | null> {
      if (!legacyEventAllowed || Date.now() >= invocationExpiresAt || sourceId !== PINNED_HISTORICAL_SOURCE.sourceId) return null;
      cachedAdmission ??= (async () => {
        return readValidatedAdmission(sourceId);
      })();
      return cachedAdmission;
    },
    async readRecoveryAdmission(candidate: {
      sourceId: string; scopeDigest: string; sourceRecordId: string; payloadDigest: string;
      priorQuarantinedPayloadDigest: string; canonicalMatchId: string;
    }): Promise<SourceAdmission | null> {
      if (!/^sha256:[a-f0-9]{64}$/.test(candidate.scopeDigest) || !/^sha256:[a-f0-9]{64}$/.test(candidate.payloadDigest)
        || !/^sha256:[a-f0-9]{64}$/.test(candidate.priorQuarantinedPayloadDigest)
        || !candidate.sourceRecordId || !candidate.canonicalMatchId || !recoveryEventAllowed || Date.now() >= invocationExpiresAt
        || candidate.sourceId !== PINNED_HISTORICAL_SOURCE.sourceId) return null;
      const admission = await readValidatedAdmission(candidate.sourceId);
      const preflight = await readPreflightOnce();
      const exactRecordCount = preflight?.recoveryRecords?.filter(row => row.sourceRecordId === candidate.sourceRecordId
        && row.payloadDigest === candidate.payloadDigest
        && row.priorQuarantinedPayloadDigest === candidate.priorQuarantinedPayloadDigest
        && row.canonicalMatchId === candidate.canonicalMatchId).length ?? 0;
      return admission?.allowed && preflight?.recoveryScopeDigest === candidate.scopeDigest
        && exactRecordCount === 1 ? admission : null;
    },
  });
}
