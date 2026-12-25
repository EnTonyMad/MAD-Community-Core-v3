import type { RosterOwnerCanonicalMapping } from './roster-owner-update-converter.ts';
import type { RosterImportAuthorizationPort, RosterImportCandidate, RosterImportInput, RosterImportTarget } from './d1-roster-import-writer.ts';
import { D1RosterImportWriter } from './d1-roster-import-writer.ts';
import type { RosterBootstrapPlan, RosterBootstrapTargetIdentity } from './roster-bootstrap-planner.ts';

export type RosterBootstrapTargetObservation = Readonly<{
  observedAt: string;
  accessRevision: string;
  complete: true;
  recoveryGateEvidenceRef: string;
  identities: readonly RosterBootstrapTargetIdentity[];
}>;

export type RosterBootstrapTargetObservationPort = Readonly<{
  observe(target: RosterImportTarget): Promise<RosterBootstrapTargetObservation>;
}>;

const approvedTargetDatabaseId = '50d2ebda-2d58-4552-96c6-2dd7442fca1d';
const maximumGrantLifetimeMs = 5 * 60_000;

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(',')}}`;
  return JSON.stringify(value);
}

async function digest(value: unknown): Promise<string> {
  const result = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical(value)));
  return [...new Uint8Array(result)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

function validInstant(value: string): boolean {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

/**
 * Converts a private proposal to confirmed mappings only after a complete, fresh
 * target observation and a real current-roster-write grant bound to all evidence.
 */
export async function executeRosterBootstrapPlan(input: Readonly<{
  db: Pick<D1Database, 'prepare'> & Partial<Pick<D1Database, 'batch'>>;
  source: RosterImportInput;
  plan: RosterBootstrapPlan;
  ownerDocumentRef: string;
  sourceSnapshotDigest: string;
  target: RosterImportTarget;
  targetObservation: RosterBootstrapTargetObservationPort;
  authorization?: RosterImportAuthorizationPort;
  mode?: 'dry-run' | 'write';
  now?: string;
}>): Promise<Readonly<{ result: 'dry-run' | 'denied' | 'stale' | 'conflict' | 'replay' | 'written'; eligible: number; held: number; suppressed: number; written: number }>> {
  const currentTime = () => input.now ?? new Date().toISOString();
  const { plan, source, target } = input;
  let observation: RosterBootstrapTargetObservation;
  try { observation = await input.targetObservation.observe(target); }
  catch { return { result: 'stale', eligible: 0, held: 0, suppressed: 0, written: 0 }; }
  const now = currentTime();
  if (!validInstant(now) || !validInstant(observation.observedAt) || !observation.accessRevision
    || observation.complete !== true || !observation.recoveryGateEvidenceRef.trim() || !target.isolated
    || target.databaseName !== 'mad-30-data-isolated'
    || target.bindingName !== 'DB' || target.databaseId !== approvedTargetDatabaseId
    || Date.parse(observation.observedAt) > Date.parse(now)
    || Date.parse(now) - Date.parse(observation.observedAt) > 5 * 60_000
    || plan.state !== 'proposed-unconfirmed' || plan.sourceRef !== source.sourceRef
    || plan.sourceSnapshotRef !== source.sourceSnapshotRef || plan.sourceSnapshotDigest !== input.sourceSnapshotDigest
    || plan.ownerDocumentRef !== input.ownerDocumentRef
    || plan.ownerDocumentDigest !== input.ownerDocumentRef.match(/#sha256=([a-f0-9]{64})$/)?.[1]
    || plan.inputDigest !== await digest(source)) return { result: 'stale', eligible: 0, held: 0, suppressed: 0, written: 0 };
  const { planDigest: declaredDigest, ...unsignedPlan } = plan;
  if (declaredDigest !== await digest(unsignedPlan)) return { result: 'stale', eligible: 0, held: 0, suppressed: 0, written: 0 };
  const targetObservationDigest = await digest({ target, observedAt: observation.observedAt,
    accessRevision: observation.accessRevision, complete: observation.complete,
    recoveryGateEvidenceRef: observation.recoveryGateEvidenceRef, identities: observation.identities });
  const bootstrapContext = { planDigest: declaredDigest, ownerDocumentDigest: plan.ownerDocumentDigest,
    sourceSnapshotDigest: plan.sourceSnapshotDigest, targetObservationDigest };
  const candidateBySource = new Map(source.candidates.map(candidate => [candidate.sourceRecordRef, candidate]));
  const writeCandidates: RosterImportCandidate[] = [];
  const targetIdentities = observation.identities;
  for (const entry of plan.entries) {
    if (entry.action === 'suppressed' || entry.action === 'hold') continue;
    const candidate = candidateBySource.get(entry.sourceRecordRef);
    if (!candidate || candidate.sourceRecordId !== entry.sourceRecordId || !entry.personRef || !entry.receiptRef
      || !entry.nicknamePeriodRef || !entry.membershipPeriodRef) return { result: 'stale', eligible: 0, held: 0, suppressed: 0, written: 0 };
    const subject = candidate.steamSourceEvidence?.subject ?? candidate.steam?.subject;
    const sourceMatches = targetIdentities.filter(identity => identity.sourceRecordId === candidate.sourceRecordId
      || identity.sourceRecordRef === candidate.sourceRecordRef);
    const steamMatches = subject ? targetIdentities.filter(identity => identity.steamSubject === subject) : [];
    const matchedRefs = new Set([...sourceMatches, ...steamMatches].map(identity => identity.personRef));
    const occupiedRef = targetIdentities.some(identity => identity.personRef === entry.personRef);
    if (targetIdentities.some(identity => identity.receiptRef === entry.receiptRef)) {
      return { result: 'replay', eligible: 0, held: 0, suppressed: 0, written: 0 };
    }
    if (matchedRefs.size > 1 || (matchedRefs.size === 1 && !matchedRefs.has(entry.personRef))
      || (occupiedRef && !matchedRefs.has(entry.personRef))
      || (entry.action === 'first-allocation' && matchedRefs.size === 0 && occupiedRef)
      || (entry.action === 'link-existing' && matchedRefs.size !== 1)) return { result: 'conflict', eligible: 0, held: 0, suppressed: 0, written: 0 };
    const evidenceRef = candidate.mapping?.evidenceRef ?? candidate.identityEvidenceRef;
    const mapping: RosterOwnerCanonicalMapping = Object.freeze({
      ownerRecordId: candidate.ownerRecordId ?? candidate.sourceRecordId,
      sourceRecordId: candidate.sourceRecordId,
      sourceKind: candidate.sourceKind === 'owner-update' ? 'owner-update' : 'pinned-source',
      personRef: entry.personRef,
      evidenceRef,
      confirmedBy: 'pending-real-scoped-grant',
      receiptRef: entry.receiptRef,
      nicknamePeriodRef: entry.nicknamePeriodRef,
      membershipPeriodRef: entry.membershipPeriodRef,
      ...(subject && entry.steamAccountLinkRef ? { steamAccountLinkRef: entry.steamAccountLinkRef } : {}),
    });
    writeCandidates.push(Object.freeze({
      ...candidate,
      identityStatus: 'confirmed',
      mapping: Object.freeze({ sourceRecordId: mapping.sourceRecordId, personRef: mapping.personRef,
        evidenceRef: mapping.evidenceRef, receiptRef: mapping.receiptRef, nicknamePeriodRef: mapping.nicknamePeriodRef,
        confirmedBy: 'pending-real-scoped-grant' }),
      periods: Object.freeze(candidate.periods.map((period, index) => index === 0
        ? Object.freeze({ ...period, periodRef: mapping.membershipPeriodRef }) : period)),
      ...(subject && entry.steamAccountLinkRef ? { steam: Object.freeze({ subject, evidenceRef: candidate.steamSourceEvidence?.evidenceRef ?? candidate.steam!.evidenceRef,
        confirmedBy: 'pending-real-scoped-grant', confirmedAt: source.recordedAt, accountLinkRef: entry.steamAccountLinkRef }) } : {}),
    }));
  }
  const held = plan.entries.filter(entry => entry.action === 'hold').length;
  const suppressed = plan.entries.filter(entry => entry.action === 'suppressed').length;
  if (input.mode !== 'write') return { result: 'dry-run', eligible: writeCandidates.length, held, suppressed, written: 0 };
  if (!input.authorization) return { result: 'denied', eligible: 0, held, suppressed, written: 0 };
  const grant = await input.authorization.authorize({ target, sourceRef: source.sourceRef,
    candidateCount: writeCandidates.length, accessRevision: observation.accessRevision, bootstrapContext });
  if (!grant.allowed || grant.scope !== 'current-roster-write' || !grant.actorRef?.trim()
    || grant.sourceRef !== source.sourceRef || grant.databaseName !== target.databaseName
    || grant.databaseId !== target.databaseId || grant.accessRevision !== observation.accessRevision
    || grant.bootstrapContext?.planDigest !== declaredDigest
    || grant.bootstrapContext.ownerDocumentDigest !== plan.ownerDocumentDigest
    || grant.bootstrapContext.sourceSnapshotDigest !== plan.sourceSnapshotDigest
    || grant.bootstrapContext.targetObservationDigest !== targetObservationDigest
    || !validInstant(grant.expiresAt) || Date.parse(grant.expiresAt) <= Date.parse(now)
    || Date.parse(grant.expiresAt) - Date.parse(now) > maximumGrantLifetimeMs) return { result: 'denied', eligible: 0, held, suppressed, written: 0 };
  const writeNow = currentTime();
  if (!validInstant(writeNow) || Date.parse(observation.observedAt) > Date.parse(writeNow)
    || Date.parse(writeNow) - Date.parse(observation.observedAt) > 5 * 60_000
    || Date.parse(grant.expiresAt) <= Date.parse(writeNow)
    || Date.parse(grant.expiresAt) - Date.parse(writeNow) > maximumGrantLifetimeMs) {
    return { result: 'stale', eligible: 0, held, suppressed, written: 0 };
  }
  const confirmedCandidates = writeCandidates.map(candidate => Object.freeze({
    ...candidate,
    ...(candidate.mapping ? { mapping: Object.freeze({ ...candidate.mapping, confirmedBy: grant.actorRef! }) } : {}),
    ...(candidate.steam ? { steam: Object.freeze({ ...candidate.steam, confirmedBy: grant.actorRef! }) } : {}),
    periods: Object.freeze(candidate.periods.map(period => Object.freeze({ ...period, confirmedBy: grant.actorRef! }))),
  }));
  const writer = new D1RosterImportWriter(input.db as D1Database, { authorize: async () => grant });
  const result = await writer.run({ ...source, candidates: confirmedCandidates }, { mode: 'write', target, bootstrapContext });
  if (result.result === 'written' && result.written !== writeCandidates.length) {
    return { result: 'replay', eligible: 0, held, suppressed, written: 0 };
  }
  return result.result === 'written' ? { result: 'written', eligible: result.eligible, held, suppressed, written: result.written }
    : result.result === 'conflict' ? { result: 'conflict', eligible: result.eligible, held, suppressed, written: 0 }
      : { result: 'denied', eligible: 0, held, suppressed, written: 0 };
}
