import { decide } from './policy.mjs';

const copy = (value) => structuredClone(value);
const freezeRecord = (record) => Object.freeze({ ...record });
const REQUIRED_EVIDENCE = Object.freeze({
  memberAdmit: 'membership-admission-confirmed',
  memberRemove: 'leadership-vote-confirmed',
  siteAdminAppoint: 'site-admin-recipient-confirmed',
});
export function identityAdminCommandDigest(input) {
  // The synthetic HTTP command has no caller-editable payload beyond this action and target.
  // Reissued step-up proofs and fresh read revisions must not turn a retry into a new action.
  return JSON.stringify([input.operation, input.targetRef]);
}
const INTERNAL_ROLES = new Set(['MAD DAD', 'President', 'Vice-President', 'Main Warden', 'Warden', 'Game Warden', 'Ancient', 'Legend', 'Member']);

function record(personId, nickname, role, membershipStatus, extra = {}) {
  return {
    personId, revision: 'person-r1', identityStatus: 'confirmed', membershipStatus,
    nickname: { status: 'confirmed', value: nickname }, role: { status: 'confirmed', value: role },
    ...extra,
  };
}

/** Synthetic owner for the Access → Community roster → Audit contract slice. */
export function createSyntheticIdentityAdminOwner({ onEvidenceVerification = async () => {}, stateStore } = {}) {
  const principals = new Map([
    ['president', { principalId: 'principal:synthetic-president', sessionId: 'session:synthetic-president', personId: 'person:synthetic-president', organizationalRole: 'President', identityStatus: 'confirmed', membershipStatus: 'active' }],
    ['mad-dad', { principalId: 'principal:synthetic-mad-dad', sessionId: 'session:synthetic-mad-dad', personId: 'person:synthetic-mad-dad', organizationalRole: 'MAD DAD', identityStatus: 'confirmed', membershipStatus: 'active' }],
    ['vice-president', { principalId: 'principal:synthetic-vp', sessionId: 'session:synthetic-vp', personId: 'person:synthetic-vp', organizationalRole: 'Vice-President', identityStatus: 'confirmed', membershipStatus: 'active' }],
    ['main-warden', { principalId: 'principal:synthetic-main-warden', sessionId: 'session:synthetic-main-warden', personId: 'person:synthetic-main-warden', organizationalRole: 'Main Warden', identityStatus: 'confirmed', membershipStatus: 'active' }],
    ['warden', { principalId: 'principal:synthetic-warden', sessionId: 'session:synthetic-warden', personId: 'person:synthetic-warden', organizationalRole: 'Warden', identityStatus: 'confirmed', membershipStatus: 'active' }],
    ['member', { principalId: 'principal:synthetic-member', sessionId: 'session:synthetic-member', personId: 'person:synthetic-member', organizationalRole: 'Member', identityStatus: 'confirmed', membershipStatus: 'active' }],
    ['guest', { principalId: 'principal:synthetic-guest', sessionId: 'session:synthetic-guest', personId: 'person:synthetic-guest', organizationalRole: 'Guest', identityStatus: 'confirmed', membershipStatus: 'active' }],
    ['removal-target-member', { principalId: 'principal:synthetic-removal-target', sessionId: 'session:synthetic-removal-target', personId: 'person:synthetic-remove-target', organizationalRole: 'Member', identityStatus: 'confirmed', membershipStatus: 'active' }],
  ]);
  let people = new Map([
    ['person:synthetic-president', record('person:synthetic-president', 'Synthetic President', 'President', 'active')],
    ['person:synthetic-mad-dad', record('person:synthetic-mad-dad', 'Synthetic MAD DAD', 'MAD DAD', 'active')],
    ['person:synthetic-vp', record('person:synthetic-vp', 'Synthetic Vice-President', 'Vice-President', 'active', { siteAdminEligible: true, siteAdministrator: false })],
    ['person:synthetic-main-warden', record('person:synthetic-main-warden', 'Synthetic Main Warden', 'Main Warden', 'active')],
    ['person:synthetic-warden', record('person:synthetic-warden', 'Synthetic Warden', 'Warden', 'active')],
    ['person:synthetic-member', record('person:synthetic-member', 'Synthetic Member', 'Member', 'active')],
    ['person:synthetic-admit-target', record('person:synthetic-admit-target', 'Synthetic Admission Target', 'Candidate', 'former')],
    ['person:synthetic-remove-target', record('person:synthetic-remove-target', 'Synthetic Removal Target', 'Member', 'active')],
    ['person:synthetic-candidate-target', record('person:synthetic-candidate-target', 'Synthetic Candidate Target', 'Guest', 'former')],
  ]);
  const targetIds = new Map([
    ['target:admit', 'person:synthetic-admit-target'],
    ['target:remove', 'person:synthetic-remove-target'],
    ['target:candidate', 'person:synthetic-candidate-target'],
    ['target:site-admin', 'person:synthetic-vp'],
  ]);
  let communityRevision = 1;
  let accessRevision = 1;
  let tokenSequence = 0;
  let profileSequence = 0;
  const profileRefs = new Map();
  const profilePeople = new Map();
  const decisionEvidence = new Map();
  const stepUpEvidence = new Map();
  let consumedEvidence = new Set();
  let auditEvents = [];
  let commandReceipts = new Map();

  // The test store publishes the entire owner commit under a single generation.
  const restored = stateStore?.loadOrInitialize({
    people: [...people], communityRevision, accessRevision, auditEvents, commandReceipts: [],
  });
  let generation = restored?.generation;
  if (restored) {
    const state = restored.state;
    people = new Map(state.people);
    ({ communityRevision, accessRevision, auditEvents } = state);
    commandReceipts = new Map(state.commandReceipts);
  }

  function publish(nextPeople, nextCommunityRevision, nextAccessRevision, nextAuditEvents, nextReceipts) {
    if (stateStore) {
      const nextGeneration = stateStore.commit(generation, {
        people: [...nextPeople], communityRevision: nextCommunityRevision,
        accessRevision: nextAccessRevision, auditEvents: nextAuditEvents, commandReceipts: [...nextReceipts],
      });
      if (nextGeneration === null) return false;
      generation = nextGeneration;
    }
    people = nextPeople;
    communityRevision = nextCommunityRevision;
    accessRevision = nextAccessRevision;
    auditEvents = nextAuditEvents;
    commandReceipts = nextReceipts;
    return true;
  }

  const currentRevisions = () => Object.freeze({ communityRevision: `community-r${communityRevision}`, accessRevision: `access-r${accessRevision}` });
  const contextPrincipal = (context) => {
    if (!context || typeof context.principalId !== 'string' || typeof context.sessionId !== 'string') return null;
    for (const principal of principals.values()) {
      if (principal.principalId === context.principalId && principal.sessionId === context.sessionId) return principal;
    }
    return null;
  };
  const activeActor = (context) => {
    if (stateStore && !stateStore.isCurrent(generation)) return null;
    const principal = contextPrincipal(context);
    const person = principal ? people.get(principal.personId) : null;
    if (!principal || !person || person.identityStatus !== 'confirmed' || person.membershipStatus !== 'active') return null;
    return {
      ...principal,
      identityStatus: person.identityStatus,
      membershipStatus: person.membershipStatus,
      organizationalRole: person.role.status === 'confirmed' ? person.role.value : undefined,
    };
  };
  const evidenceTuple = ({ actorRef, operation, targetRef, communityRevision: c, accessRevision: a }) => `${actorRef}|${operation}|${targetRef}|${c}|${a}`;
  const evidenceKindFor = (operation) => REQUIRED_EVIDENCE[operation] ?? null;

  const access = Object.freeze({
    async authorizeAdminCommand(context, operation) {
      const actor = activeActor(context);
      const decision = decide(actor, operation);
      return decision.allowed
        ? { allowed: true, actorRef: actor.personId, accessRevision: currentRevisions().accessRevision }
        : { allowed: false, code: decision.code, accessRevision: currentRevisions().accessRevision };
    },
    async authorizeRoster(context) {
      const actor = activeActor(context);
      if (!actor || !INTERNAL_ROLES.has(actor.organizationalRole)) return { allowed: false, accessRevision: currentRevisions().accessRevision };
      return { allowed: true, accessRevision: currentRevisions().accessRevision, fields: ['memberProfile', 'currentMadNickname', 'organizationRole'] };
    },
    async authorizeProfile(context, personId) {
      const actor = activeActor(context);
      const target = people.get(personId);
      if (!actor || !INTERNAL_ROLES.has(actor.organizationalRole) || !target || target.identityStatus !== 'confirmed' || target.membershipStatus !== 'active') {
        return { allowed: false, accessRevision: currentRevisions().accessRevision };
      }
      return { allowed: true, accessRevision: currentRevisions().accessRevision, fields: ['memberProfile', 'currentMadNickname', 'organizationRole'] };
    },
  });

  const directory = Object.freeze({
    async listMembers() { return { revision: currentRevisions().communityRevision, items: [...people.values()].map(copy) }; },
    async getMember(personId) { const item = people.get(personId); return item ? copy(item) : null; },
    async profileReferenceFor(personId) {
      if (!profileRefs.has(personId)) {
        const ref = `opaque-synthetic-profile-${++profileSequence}`;
        profileRefs.set(personId, ref); profilePeople.set(ref, personId);
      }
      return profileRefs.get(personId);
    },
    async resolveProfileReference(reference) { return profilePeople.get(reference) ?? null; },
  });

  function issueEvidence(principalKey, operation, targetRef) {
    const principal = activeActor(owner.principalContext(principalKey));
    const targetId = targetIds.get(targetRef);
    const target = targetId ? people.get(targetId) : null;
    if (!principal || !target || !decide(principal, operation).allowed) throw new Error('synthetic evidence issuance denied');
    const kind = evidenceKindFor(operation);
    if (!kind) throw new Error('this operation has no additional organizational procedure evidence');
    if (operation === 'siteAdminAppoint' && target.siteAdminEligible !== true) throw new Error('synthetic recipient eligibility is not confirmed');
    const revisions = currentRevisions();
    const key = evidenceTuple({ actorRef: principal.personId, operation, targetRef: target.personId, ...revisions });
    const ref = `synthetic-decision-evidence-${++tokenSequence}`;
    decisionEvidence.set(ref, { key, kind, used: false });
    return ref;
  }

  async function memberRemovalReadiness(context) {
    if (!activeActor(context)) return null;
    const authorization = await access.authorizeAdminCommand(context, 'memberRemove');
    const actor = activeActor(context);
    if (!authorization.allowed || !actor || authorization.accessRevision !== currentRevisions().accessRevision) return null;
    const targetRef = 'target:remove';
    const targetId = targetIds.get(targetRef);
    const target = targetId ? people.get(targetId) : null;
    const applicable = Boolean(target
      && target.identityStatus === 'confirmed'
      && target.role.status === 'confirmed'
      && target.role.value === 'Member'
      && target.membershipStatus === 'active'
      && target.personId !== actor.personId);
    if (!applicable) return null;
    const revisions = currentRevisions();
    const key = evidenceTuple({ actorRef: actor.personId, operation: 'memberRemove', targetRef: target.personId, ...revisions });
    const procedureConfirmed = [...decisionEvidence].some(([ref, evidence]) => (
      !consumedEvidence.has(ref)
      && evidence.kind === REQUIRED_EVIDENCE.memberRemove
      && evidence.key === key
    ));
    return procedureConfirmed ? Object.freeze({ applicable: true, procedureConfirmed: true }) : null;
  }

  function issueStepUp(principalKey, operation, targetRef) {
    const principal = activeActor(owner.principalContext(principalKey));
    const targetId = targetIds.get(targetRef);
    const target = targetId ? people.get(targetId) : null;
    if (!principal || !target || !decide(principal, operation).allowed) throw new Error('synthetic confirmation issuance denied');
    const revisions = currentRevisions();
    const key = evidenceTuple({ actorRef: principal.personId, operation, targetRef: target.personId, ...revisions });
    const ref = `synthetic-step-up-${++tokenSequence}`;
    stepUpEvidence.set(ref, { key, used: false });
    return ref;
  }

  async function verifyDecisionEvidence(input) {
    await onEvidenceVerification(input);
    const requiredKind = evidenceKindFor(input.operation);
    if (!requiredKind) return input.evidenceRef === undefined || input.evidenceRef === null ? { valid: true, kind: null } : { valid: false };
    const evidence = decisionEvidence.get(input.evidenceRef);
    const key = evidenceTuple(input);
    return evidence && !consumedEvidence.has(input.evidenceRef) && evidence.kind === requiredKind && evidence.key === key
      ? { valid: true, kind: evidence.kind, evidenceRef: input.evidenceRef }
      : { valid: false };
  }

  async function verifyStepUp(input) {
    const proof = stepUpEvidence.get(input.confirmationRef);
    const key = evidenceTuple(input);
    return proof && !consumedEvidence.has(input.confirmationRef) && proof.key === key
      ? { valid: true, evidenceRef: input.confirmationRef }
      : { valid: false };
  }

  function lookupCommand(commandId, actorRef, digest) {
    const receipt = commandReceipts.get(commandId);
    if (!receipt) return null;
    if (receipt.actorRef !== actorRef || receipt.digest !== digest) return { status: 'conflict', code: 'IDEMPOTENCY_KEY_REUSED' };
    return { status: 'committed', result: receipt.result, replay: true };
  }

  function commitAdminCommand(input) {
    const prior = lookupCommand(input.commandId, input.actorRef, input.digest);
    if (prior) return prior;
    const current = currentRevisions();
    if (current.communityRevision !== input.expectedCommunityRevision || current.accessRevision !== input.expectedAccessRevision) return { status: 'conflict', code: 'REVISION_CHANGED' };
    const actorRecord = [...principals.values()].find((item) => item.personId === input.actorRef);
    const actorPerson = actorRecord ? people.get(actorRecord.personId) : null;
    const actor = actorRecord && actorPerson ? {
      ...actorRecord,
      identityStatus: actorPerson.identityStatus,
      membershipStatus: actorPerson.membershipStatus,
      organizationalRole: actorPerson.role.status === 'confirmed' ? actorPerson.role.value : undefined,
    } : null;
    const actorDecision = decide(actor, input.operation);
    if (!actorDecision.allowed) return { status: 'denied', code: 'DENY_REVOKED' };
    const targetId = targetIds.get(input.targetRef);
    const target = targetId ? people.get(targetId) : null;
    if (!target || target.identityStatus !== 'confirmed' || target.personId === actor.personId) return { status: 'denied', code: 'DENY_TARGET' };
    if (target.revision !== input.expectedTargetRevision) return { status: 'conflict', code: 'TARGET_REVISION_CHANGED' };
    const key = evidenceTuple({ actorRef: actor.personId, operation: input.operation, targetRef: target.personId, ...current });
    const requiredKind = evidenceKindFor(input.operation);
    const decision = input.decisionEvidenceRef ? decisionEvidence.get(input.decisionEvidenceRef) : null;
    if (requiredKind && (!decision || consumedEvidence.has(input.decisionEvidenceRef) || decision.kind !== requiredKind || decision.key !== key)) return { status: 'denied', code: 'DENY_DECISION_EVIDENCE' };
    if (!requiredKind && input.decisionEvidenceRef) return { status: 'denied', code: 'DENY_UNEXPECTED_EVIDENCE' };
    const confirmation = stepUpEvidence.get(input.confirmationRef);
    if (!confirmation || consumedEvidence.has(input.confirmationRef) || confirmation.key !== key) return { status: 'denied', code: 'DENY_CONFIRMATION' };

    const nextTarget = copy(target);
    let communityChanged = false;
    let accessChanged = false;
    if (input.operation === 'memberAdmit') {
      if (nextTarget.role.status !== 'confirmed' || nextTarget.role.value !== 'Candidate' || nextTarget.membershipStatus === 'active') return { status: 'conflict', code: 'TARGET_STATE_CHANGED' };
      nextTarget.role = { status: 'confirmed', value: 'Member' };
      nextTarget.membershipStatus = 'active';
      communityChanged = true; accessChanged = true;
    } else if (input.operation === 'memberRemove') {
      if (nextTarget.role.status !== 'confirmed' || nextTarget.role.value !== 'Member' || nextTarget.membershipStatus !== 'active') return { status: 'conflict', code: 'TARGET_STATE_CHANGED' };
      nextTarget.membershipStatus = 'former';
      communityChanged = true; accessChanged = true;
    } else if (input.operation === 'candidateAppoint') {
      if (nextTarget.role.status !== 'confirmed' || nextTarget.role.value !== 'Guest') return { status: 'conflict', code: 'TARGET_STATE_CHANGED' };
      nextTarget.role = { status: 'confirmed', value: 'Candidate' };
      communityChanged = true; accessChanged = true;
    } else if (input.operation === 'siteAdminAppoint') {
      if (!nextTarget.siteAdminEligible || nextTarget.membershipStatus !== 'active' || nextTarget.siteAdministrator) return { status: 'denied', code: 'DENY_RECIPIENT' };
      nextTarget.siteAdministrator = true;
      accessChanged = true;
    } else {
      return { status: 'denied', code: 'DENY_UNSUPPORTED_OPERATION' };
    }

    nextTarget.revision = `person-r${Number(nextTarget.revision.slice('person-r'.length)) + 1}`;
    const nextCommunityRevision = communityRevision + Number(communityChanged);
    const nextAccessRevision = accessRevision + Number(accessChanged);
    const after = Object.freeze({ communityRevision: `community-r${nextCommunityRevision}`, accessRevision: `access-r${nextAccessRevision}` });
    const nextPeople = new Map(people);
    nextPeople.set(targetId, nextTarget);
    const nextConsumedEvidence = new Set(consumedEvidence);
    nextConsumedEvidence.add(input.confirmationRef);
    if (decision) nextConsumedEvidence.add(input.decisionEvidenceRef);
    const auditEvent = Object.freeze({
      eventId: `synthetic-audit-${auditEvents.length + 1}`,
      actorRef: actor.personId,
      action: input.operation,
      targetRef: nextTarget.personId,
      commandId: input.commandId,
      evidenceKind: decision?.kind ?? null,
      decision: 'committed',
      beforeCommunityRevision: current.communityRevision,
      afterCommunityRevision: after.communityRevision,
      beforeAccessRevision: current.accessRevision,
      afterAccessRevision: after.accessRevision,
    });
    const result = Object.freeze({ operation: input.operation, communityRevision: after.communityRevision, accessRevision: after.accessRevision });
    const nextAuditEvents = [...auditEvents, auditEvent];
    const nextCommandReceipts = new Map(commandReceipts);
    nextCommandReceipts.set(input.commandId, { actorRef: actor.personId, digest: input.digest, result });
    try {
      if (!publish(nextPeople, nextCommunityRevision, nextAccessRevision, nextAuditEvents, nextCommandReceipts)) {
        return { status: 'conflict', code: 'REVISION_CHANGED' };
      }
    } catch {
      return { status: 'denied', code: 'DENY_OWNER_UNAVAILABLE' };
    }
    consumedEvidence = nextConsumedEvidence;
    return { status: 'committed', result, replay: false };
  }

  function revokePrincipal(principalKey) {
    const principal = principals.get(principalKey);
    const person = principal ? people.get(principal.personId) : null;
    if (!person || person.membershipStatus !== 'active') return false;
    const nextPerson = { ...person, membershipStatus: 'former', revision: `person-r${Number(person.revision.slice('person-r'.length)) + 1}` };
    const nextPeople = new Map(people);
    nextPeople.set(person.personId, nextPerson);
    // Test-only fault injection is kept out of persisted administrative state.
    if (stateStore) throw new Error('use an audited command with the persistent fixture');
    return publish(nextPeople, communityRevision + 1, accessRevision + 1, auditEvents, commandReceipts);
  }

  function readAudit() { return Object.freeze(auditEvents.map((event) => freezeRecord(event))); }
  function readPerson(targetRef) {
    const id = targetIds.get(targetRef);
    const item = id ? people.get(id) : null;
    return item ? copy(item) : null;
  }

  const owner = Object.freeze({
    access,
    directory,
    activeActor,
    revisions: currentRevisions,
    principalContext(principalKey) {
      const p = principals.get(principalKey);
      return p ? Object.freeze({ principalId: p.principalId, sessionId: p.sessionId }) : null;
    },
    resolveTarget: readPerson,
    verifyDecisionEvidence,
    verifyStepUp,
    lookupCommand,
    commitAdminCommand,
    readAudit,
    revokePrincipal,
    issueEvidence,
    memberRemovalReadiness,
    issueStepUp,
    internalPerson(targetRef) { return readPerson(targetRef); },
  });
  return owner;
}
