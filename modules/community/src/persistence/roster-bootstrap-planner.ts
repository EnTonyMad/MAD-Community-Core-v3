import type { RosterImportInput } from './d1-roster-import-writer.ts';

export type RosterBootstrapTargetIdentity = Readonly<{
  sourceRecordId?: string;
  sourceRecordRef?: string;
  personRef: string;
  steamSubject?: string;
  receiptRef?: string;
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
  version: 2;
  planId: string;
  sourceRef: string;
  sourceSnapshotRef: string;
  sourceSnapshotDigest: string;
  ownerDocumentRef: string;
  ownerDocumentDigest: string;
  inputDigest: string;
  planDigest: string;
  state: 'proposed-unconfirmed';
  requiredChecks: readonly ['fresh-target-identity-observation', 'current-roster-write-scoped-grant'];
  entries: readonly RosterBootstrapPlanEntry[];
}>;

export type RosterBootstrapPlannerOptions = Readonly<{
  existingIdentities?: readonly RosterBootstrapTargetIdentity[];
  previousPlan?: unknown;
  newOpaqueId?: () => string;
}>;

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(',')}}`;
  return JSON.stringify(value);
}

function validOpaqueRef(prefix: string, value: unknown): value is string {
  return typeof value === 'string' && new RegExp(`^${prefix}:[a-f0-9]{32}$`).test(value);
}

async function digest(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const result = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...result].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

function uuid(): string {
  return crypto.randomUUID().replaceAll('-', '');
}

function validPreviousPlan(plan: unknown, input: RosterImportInput, ownerDocumentRef: string, sourceSnapshotDigest: string): plan is RosterBootstrapPlan {
  if (!plan || typeof plan !== 'object') return false;
  const prior = plan as Record<string, unknown>;
  return (prior.version === 1 || prior.version === 2) && prior.state === 'proposed-unconfirmed'
    && prior.sourceRef === input.sourceRef && prior.sourceSnapshotRef === input.sourceSnapshotRef
    && (!prior.sourceSnapshotDigest || prior.sourceSnapshotDigest === sourceSnapshotDigest)
    && typeof prior.ownerDocumentRef === 'string' && typeof prior.planId === 'string'
    && Array.isArray(prior.entries);
}

function isSuppressed(input: RosterImportInput, legacyDigests: readonly string[], steamDigests: readonly string[]): boolean {
  return input.suppressions.some(item => (item.digestKind === 'legacy-source-id' && legacyDigests.includes(item.subjectDigest))
    || (item.digestKind === 'steam-id64' && steamDigests.includes(item.subjectDigest)));
}

/** Propose stable opaque first-allocation/link references without confirming a mapping. */
export async function planRosterBootstrap(
  input: RosterImportInput,
  ownerDocumentRef: string,
  sourceSnapshotDigest: string,
  options: RosterBootstrapPlannerOptions = {},
): Promise<RosterBootstrapPlan> {
  if (!input.sourceRef.trim() || !input.sourceSnapshotRef.trim() || !ownerDocumentRef.trim()
    || !/^[a-f0-9]{64}$/.test(sourceSnapshotDigest)) {
    throw new TypeError('Roster bootstrap requires source and actual owner-document provenance');
  }
  const ownerDocumentDigest = ownerDocumentRef.match(/#sha256=([a-f0-9]{64})$/)?.[1];
  if (!ownerDocumentDigest) throw new TypeError('Roster bootstrap requires a digested owner document reference');
  const previous = validPreviousPlan(options.previousPlan, input, ownerDocumentRef, sourceSnapshotDigest) ? options.previousPlan : undefined;
  const priorBySource = new Map(previous?.entries.map(entry => [entry.sourceRecordRef, entry]) ?? []);
  const priorBySourceId = new Map(previous?.entries.map(entry => [entry.sourceRecordId, entry]) ?? []);
  const existing = options.existingIdentities ?? [];
  const makeId = options.newOpaqueId ?? uuid;
  const sourceDigests = await Promise.all(input.candidates.map(candidate => Promise.all(
    [...new Set([candidate.sourceRecordId, ...(candidate.suppressionSourceIds ?? [])])].map(digest))));
  const steamDigests = await Promise.all(input.candidates.map(candidate => Promise.all(
    [...new Set([...(candidate.suppressionSteamSubjects ?? []), ...(candidate.steamSourceEvidence ? [candidate.steamSourceEvidence.subject] : []), ...(candidate.steam ? [candidate.steam.subject] : [])])].map(digest))));
  const sourceCounts = new Map<string, number>();
  const steamCounts = new Map<string, number>();
  const allocatedReferences = new Map<string, string>();
  for (let index = 0; index < input.candidates.length; index++) {
    const candidate = input.candidates[index]!;
    sourceCounts.set(candidate.sourceRecordId, (sourceCounts.get(candidate.sourceRecordId) ?? 0) + 1);
    const subjects = [...new Set([...(candidate.steamSourceEvidence ? [candidate.steamSourceEvidence.subject] : []), ...(candidate.steam ? [candidate.steam.subject] : [])])];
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
    const steamSubject = candidate.steamSourceEvidence?.subject ?? candidate.steam?.subject;
    if (steamSubject && (steamCounts.get(steamSubject) ?? 0) > 1) {
      entries.push(Object.freeze({ sourceRecordRef: candidate.sourceRecordRef, sourceRecordId: candidate.sourceRecordId,
        action: 'hold', state: 'held', reason: 'duplicate-steam' }));
      continue;
    }
    const sourceMatches = existing.filter(identity => identity.sourceRecordId === candidate.sourceRecordId
      || identity.sourceRecordRef === candidate.sourceRecordRef);
    const steamMatches = steamSubject ? existing.filter(identity => identity.steamSubject === steamSubject) : [];
    const targetPersonRefs = new Set([...sourceMatches, ...steamMatches].map(identity => identity.personRef));
    if (targetPersonRefs.size > 1) {
      entries.push(Object.freeze({ sourceRecordRef: candidate.sourceRecordRef, sourceRecordId: candidate.sourceRecordId,
        action: 'hold', state: 'held', reason: 'target-conflict' }));
      continue;
    }
    const prior = priorBySource.get(candidate.sourceRecordRef) ?? priorBySourceId.get(candidate.sourceRecordId);
    if (prior && prior.sourceRecordId !== candidate.sourceRecordId) {
      entries.push(Object.freeze({ sourceRecordRef: candidate.sourceRecordRef, sourceRecordId: candidate.sourceRecordId,
        action: 'hold', state: 'held', reason: 'target-conflict' }));
      continue;
    }
    const existingPersonRef = [...targetPersonRefs][0];
    if (existingPersonRef && !validOpaqueRef('person', existingPersonRef)) {
      entries.push(Object.freeze({ sourceRecordRef: candidate.sourceRecordRef, sourceRecordId: candidate.sourceRecordId,
        action: 'hold', state: 'held', reason: 'existing-person-ref-collision' }));
      continue;
    }
    const proposedPersonRef = existingPersonRef ?? (validOpaqueRef('person', candidate.mapping?.personRef) ? candidate.mapping!.personRef : `person:${makeId()}`);
    const allocatedPersonRef = prior?.personRef ?? proposedPersonRef;
    if (prior?.personRef && !validOpaqueRef('person', prior.personRef)) {
      entries.push(Object.freeze({ sourceRecordRef: candidate.sourceRecordRef, sourceRecordId: candidate.sourceRecordId,
        action: 'hold', state: 'held', reason: 'existing-person-ref-collision' }));
      continue;
    }
    const priorIdCollision = existing.some(identity => identity.personRef === allocatedPersonRef
      && identity.personRef !== existingPersonRef);
    const receiptRef = validOpaqueRef('receipt', prior?.receiptRef) ? prior.receiptRef
      : validOpaqueRef('receipt', candidate.mapping?.receiptRef) ? candidate.mapping.receiptRef : `receipt:${makeId()}`;
    const nicknamePeriodRef = validOpaqueRef('nickname-period', prior?.nicknamePeriodRef) ? prior.nicknamePeriodRef
      : validOpaqueRef('nickname-period', candidate.mapping?.nicknamePeriodRef) ? candidate.mapping.nicknamePeriodRef : `nickname-period:${makeId()}`;
    const priorMembershipRef = validOpaqueRef('membership-period', prior?.membershipPeriodRef) ? prior.membershipPeriodRef : undefined;
    const existingMembershipRef = candidate.mapping && validOpaqueRef('membership-period', candidate.periods[0]?.periodRef)
      ? candidate.periods[0].periodRef : undefined;
    const membershipPeriodRef = priorMembershipRef ?? existingMembershipRef ?? `membership-period:${makeId()}`;
    const steamAccountLinkRef = steamSubject
      ? validOpaqueRef('steam-link', prior?.steamAccountLinkRef) ? prior.steamAccountLinkRef
      : validOpaqueRef('steam-link', candidate.steam?.accountLinkRef) ? candidate.steam.accountLinkRef : `steam-link:${makeId()}`
      : undefined;
    const candidateReferences = [allocatedPersonRef, receiptRef, nicknamePeriodRef, membershipPeriodRef, steamAccountLinkRef]
      .filter((ref): ref is string => ref !== undefined);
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
  const base = {
    version: 2,
    planId: previous?.planId ?? `roster-plan:${makeId()}`,
    sourceRef: input.sourceRef,
    sourceSnapshotRef: input.sourceSnapshotRef,
    sourceSnapshotDigest,
    ownerDocumentRef,
    ownerDocumentDigest,
    inputDigest: await digest(canonical(input)),
    state: 'proposed-unconfirmed',
    requiredChecks: Object.freeze(['fresh-target-identity-observation', 'current-roster-write-scoped-grant'] as const),
    entries: Object.freeze(entries),
  } as const;
  const planDigest = await digest(canonical(base));
  return Object.freeze({ ...base, planDigest });
}
