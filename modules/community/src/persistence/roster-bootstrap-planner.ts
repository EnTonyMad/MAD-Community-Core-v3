import type { RosterImportInput } from './d1-roster-import-writer.ts';

export type RosterBootstrapTargetIdentity = Readonly<{
  sourceRecordId: string;
  personRef: string;
  steamSubject?: string;
}>;

export type RosterBootstrapPlanEntry = Readonly<{
  sourceRecordRef: string;
  sourceRecordId: string;
  action: 'first-allocation' | 'link-existing' | 'suppressed' | 'hold';
  state: 'proposed-unconfirmed' | 'suppressed' | 'held';
  personRef?: string;
  receiptRef?: string;
  nicknamePeriodRef?: string;
  membershipPeriodRef?: string;
  steamAccountLinkRef?: string;
  reason?: 'identity-conflict' | 'duplicate-source' | 'duplicate-steam' | 'target-conflict' | 'existing-person-ref-collision';
}>;

/**
 * Private, offline proposal only. It never produces a RosterOwnerCanonicalMapping
 * and never grants first-allocation or linking permission. Store the returned JSON
 * privately and pass it back as previousPlan to retain allocated opaque references.
 */
export type RosterBootstrapPlan = Readonly<{
  version: 1;
  planId: string;
  sourceRef: string;
  sourceSnapshotRef: string;
  ownerDocumentRef: string;
  state: 'proposed-unconfirmed';
  requiredChecks: readonly ['fresh-target-identity-observation', 'current-roster-write-scoped-grant'];
  entries: readonly RosterBootstrapPlanEntry[];
}>;

export type RosterBootstrapPlannerOptions = Readonly<{
  existingIdentities?: readonly RosterBootstrapTargetIdentity[];
  previousPlan?: RosterBootstrapPlan;
  newOpaqueId?: () => string;
}>;

async function digest(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const result = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...result].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

function uuid(): string {
  return crypto.randomUUID().replaceAll('-', '');
}

function validPreviousPlan(plan: RosterBootstrapPlan | undefined, input: RosterImportInput, ownerDocumentRef: string): plan is RosterBootstrapPlan {
  return plan?.version === 1 && plan.state === 'proposed-unconfirmed'
    && plan.sourceRef === input.sourceRef && plan.sourceSnapshotRef === input.sourceSnapshotRef
    && plan.ownerDocumentRef === ownerDocumentRef && typeof plan.planId === 'string'
    && Array.isArray(plan.entries);
}

function isSuppressed(input: RosterImportInput, legacyDigests: readonly string[], steamDigests: readonly string[]): boolean {
  return input.suppressions.some(item => (item.digestKind === 'legacy-source-id' && legacyDigests.includes(item.subjectDigest))
    || (item.digestKind === 'steam-id64' && steamDigests.includes(item.subjectDigest)));
}

/** Propose stable opaque first-allocation/link references without confirming a mapping. */
export async function planRosterBootstrap(
  input: RosterImportInput,
  ownerDocumentRef: string,
  options: RosterBootstrapPlannerOptions = {},
): Promise<RosterBootstrapPlan> {
  if (!input.sourceRef.trim() || !input.sourceSnapshotRef.trim() || !ownerDocumentRef.trim()) {
    throw new TypeError('Roster bootstrap requires source and actual owner-document provenance');
  }
  const previous = validPreviousPlan(options.previousPlan, input, ownerDocumentRef) ? options.previousPlan : undefined;
  const priorBySource = new Map(previous?.entries.map(entry => [entry.sourceRecordRef, entry]) ?? []);
  const existing = options.existingIdentities ?? [];
  const makeId = options.newOpaqueId ?? uuid;
  const sourceDigests = await Promise.all(input.candidates.map(candidate => Promise.all(
    [...new Set([candidate.sourceRecordId, ...(candidate.suppressionSourceIds ?? [])])].map(digest))));
  const steamDigests = await Promise.all(input.candidates.map(candidate => Promise.all(
    [...new Set([...(candidate.suppressionSteamSubjects ?? []), ...(candidate.steam ? [candidate.steam.subject] : [])])].map(digest))));
  const sourceCounts = new Map<string, number>();
  const steamCounts = new Map<string, number>();
  const allocatedReferences = new Map<string, string>();
  for (let index = 0; index < input.candidates.length; index++) {
    const candidate = input.candidates[index]!;
    sourceCounts.set(candidate.sourceRecordId, (sourceCounts.get(candidate.sourceRecordId) ?? 0) + 1);
    const subjects = [...new Set([...(candidate.suppressionSteamSubjects ?? []), ...(candidate.steam ? [candidate.steam.subject] : [])])];
    for (const subject of subjects) steamCounts.set(subject, (steamCounts.get(subject) ?? 0) + 1);
  }
  const entries: RosterBootstrapPlanEntry[] = [];
  for (let index = 0; index < input.candidates.length; index++) {
    const candidate = input.candidates[index]!;
    const sourceDigest = sourceDigests[index]!;
    const steamDigest = steamDigests[index]!;
    if (isSuppressed(input, sourceDigest, steamDigest)) {
      entries.push(Object.freeze({ sourceRecordRef: candidate.sourceRecordRef, sourceRecordId: candidate.sourceRecordId,
        action: 'suppressed', state: 'suppressed' }));
      continue;
    }
    if (candidate.identityStatus === 'conflicted') {
      entries.push(Object.freeze({ sourceRecordRef: candidate.sourceRecordRef, sourceRecordId: candidate.sourceRecordId,
        action: 'hold', state: 'held', reason: 'identity-conflict' }));
      continue;
    }
    if ((sourceCounts.get(candidate.sourceRecordId) ?? 0) > 1) {
      entries.push(Object.freeze({ sourceRecordRef: candidate.sourceRecordRef, sourceRecordId: candidate.sourceRecordId,
        action: 'hold', state: 'held', reason: 'duplicate-source' }));
      continue;
    }
    if (candidate.steam && (steamCounts.get(candidate.steam.subject) ?? 0) > 1) {
      entries.push(Object.freeze({ sourceRecordRef: candidate.sourceRecordRef, sourceRecordId: candidate.sourceRecordId,
        action: 'hold', state: 'held', reason: 'duplicate-steam' }));
      continue;
    }
    const sourceMatches = existing.filter(identity => identity.sourceRecordId === candidate.sourceRecordId);
    const steamMatches = candidate.steam ? existing.filter(identity => identity.steamSubject === candidate.steam!.subject) : [];
    const targetPersonRefs = new Set([...sourceMatches, ...steamMatches].map(identity => identity.personRef));
    if (targetPersonRefs.size > 1) {
      entries.push(Object.freeze({ sourceRecordRef: candidate.sourceRecordRef, sourceRecordId: candidate.sourceRecordId,
        action: 'hold', state: 'held', reason: 'target-conflict' }));
      continue;
    }
    const prior = priorBySource.get(candidate.sourceRecordRef);
    if (prior && prior.sourceRecordId !== candidate.sourceRecordId) {
      entries.push(Object.freeze({ sourceRecordRef: candidate.sourceRecordRef, sourceRecordId: candidate.sourceRecordId,
        action: 'hold', state: 'held', reason: 'target-conflict' }));
      continue;
    }
    const existingPersonRef = [...targetPersonRefs][0];
    const proposedPersonRef = existingPersonRef ?? candidate.mapping?.personRef ?? `person:${makeId()}`;
    const allocatedPersonRef = prior?.personRef ?? proposedPersonRef;
    const priorIdCollision = existing.some(identity => identity.personRef === allocatedPersonRef
      && identity.personRef !== existingPersonRef);
    const candidateReferences = [allocatedPersonRef, prior?.receiptRef ?? candidate.mapping?.receiptRef ?? null,
      prior?.nicknamePeriodRef ?? candidate.mapping?.nicknamePeriodRef ?? null,
      prior?.membershipPeriodRef ?? candidate.periods[0]?.periodRef ?? null,
      candidate.steam ? prior?.steamAccountLinkRef ?? candidate.steam.accountLinkRef : null].filter((ref): ref is string => ref !== null);
    const alreadyUsed = candidateReferences.some(reference => {
      const owner = allocatedReferences.get(reference);
      return owner !== undefined && owner !== candidate.sourceRecordRef;
    });
    if (priorIdCollision || alreadyUsed) {
      entries.push(Object.freeze({ sourceRecordRef: candidate.sourceRecordRef, sourceRecordId: candidate.sourceRecordId,
        action: 'hold', state: 'held', reason: 'existing-person-ref-collision' }));
      continue;
    }
    for (const reference of candidateReferences) allocatedReferences.set(reference, candidate.sourceRecordRef);
    const receiptRef = prior?.receiptRef ?? candidate.mapping?.receiptRef ?? `receipt:${makeId()}`;
    const nicknamePeriodRef = prior?.nicknamePeriodRef ?? candidate.mapping?.nicknamePeriodRef ?? `nickname-period:${makeId()}`;
    const membershipPeriodRef = prior?.membershipPeriodRef ?? candidate.periods[0]?.periodRef ?? `membership-period:${makeId()}`;
    const steamAccountLinkRef = candidate.steam ? prior?.steamAccountLinkRef ?? candidate.steam.accountLinkRef ?? `steam-link:${makeId()}` : undefined;
    entries.push(Object.freeze({
      sourceRecordRef: candidate.sourceRecordRef,
      sourceRecordId: candidate.sourceRecordId,
      action: existingPersonRef ? 'link-existing' : 'first-allocation',
      state: 'proposed-unconfirmed',
      personRef: allocatedPersonRef,
      receiptRef,
      nicknamePeriodRef,
      membershipPeriodRef,
      ...(steamAccountLinkRef ? { steamAccountLinkRef } : {}),
    }));
  }
  return Object.freeze({
    version: 1,
    planId: previous?.planId ?? `roster-plan:${makeId()}`,
    sourceRef: input.sourceRef,
    sourceSnapshotRef: input.sourceSnapshotRef,
    ownerDocumentRef,
    state: 'proposed-unconfirmed',
    requiredChecks: Object.freeze(['fresh-target-identity-observation', 'current-roster-write-scoped-grant'] as const),
    entries: Object.freeze(entries),
  });
}
