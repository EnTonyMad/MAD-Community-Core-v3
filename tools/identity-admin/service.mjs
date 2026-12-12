import { identityAdminCommandDigest } from './owner.mjs';

const SUPPORTED = new Set(['memberAdmit', 'memberRemove', 'candidateAppoint', 'siteAdminAppoint']);

/** Application use case. Principal context is supplied separately by trusted server composition. */
export function createIdentityAdminService({ access, owner }) {
  if (!access?.authorizeAdminCommand || !owner?.revisions || !owner?.resolveTarget || !owner?.commitAdminCommand) {
    throw new Error('identity-admin Access and owner commit ports are required');
  }

  return Object.freeze({
    async execute(serverPrincipal, command) {
      if (!command || typeof command.operation !== 'string' || !SUPPORTED.has(command.operation)) return { status: 'denied', code: 'DENY_UNKNOWN_OPERATION' };
      if (typeof command.commandId !== 'string' || !command.commandId
        || typeof command.targetRef !== 'string' || !command.targetRef
        || typeof command.expectedCommunityRevision !== 'string' || typeof command.expectedAccessRevision !== 'string'
        || typeof command.expectedTargetRevision !== 'string' || typeof command.confirmationRef !== 'string') {
        return { status: 'denied', code: 'DENY_INVALID_COMMAND' };
      }

      let authorization;
      try { authorization = await access.authorizeAdminCommand(serverPrincipal, command.operation); }
      catch { return { status: 'denied', code: 'DENY_ACCESS_UNAVAILABLE' }; }
      if (!authorization?.allowed || !authorization.actorRef) return { status: 'denied', code: authorization?.code ?? 'DENY_ROLE' };

      const digest = identityAdminCommandDigest(command);
      const replay = owner.lookupCommand(command.commandId, authorization.actorRef, digest);
      if (replay) return replay;

      let revision, target;
      try {
        [revision, target] = await Promise.all([owner.revisions(), owner.resolveTarget(command.targetRef)]);
      } catch { return { status: 'denied', code: 'DENY_OWNER_UNAVAILABLE' }; }
      if (revision.communityRevision !== command.expectedCommunityRevision || revision.accessRevision !== command.expectedAccessRevision) {
        return { status: 'conflict', code: 'REVISION_CHANGED' };
      }
      if (!target || target.identityStatus !== 'confirmed' || target.personId === authorization.actorRef) return { status: 'denied', code: 'DENY_TARGET' };
      if (target.revision !== command.expectedTargetRevision) return { status: 'conflict', code: 'TARGET_REVISION_CHANGED' };

      const evidenceInput = {
        actorRef: authorization.actorRef,
        operation: command.operation,
        targetRef: target.personId,
        communityRevision: revision.communityRevision,
        accessRevision: revision.accessRevision,
        evidenceRef: command.decisionEvidenceRef,
      };
      let evidence, confirmation;
      try {
        [evidence, confirmation] = await Promise.all([
          owner.verifyDecisionEvidence(evidenceInput),
          owner.verifyStepUp({ ...evidenceInput, confirmationRef: command.confirmationRef }),
        ]);
      } catch { return { status: 'denied', code: 'DENY_EVIDENCE_UNAVAILABLE' }; }
      if (!evidence?.valid) return { status: 'denied', code: 'DENY_DECISION_EVIDENCE' };
      if (!confirmation?.valid) return { status: 'denied', code: 'DENY_CONFIRMATION' };

      // Rights and the shared owner revisions are re-read after every asynchronous check.
      let currentAuthorization, currentRevision, currentTarget;
      try {
        [currentAuthorization, currentRevision, currentTarget] = await Promise.all([
          access.authorizeAdminCommand(serverPrincipal, command.operation), owner.revisions(), owner.resolveTarget(command.targetRef),
        ]);
      } catch { return { status: 'denied', code: 'DENY_REVALIDATION_UNAVAILABLE' }; }
      if (!currentAuthorization?.allowed || currentAuthorization.actorRef !== authorization.actorRef) return { status: 'denied', code: 'DENY_REVOKED' };
      if (currentRevision.communityRevision !== revision.communityRevision || currentRevision.accessRevision !== revision.accessRevision) return { status: 'conflict', code: 'REVISION_CHANGED' };
      if (!currentTarget || currentTarget.personId !== target.personId || currentTarget.revision !== target.revision || currentTarget.identityStatus !== 'confirmed') return { status: 'conflict', code: 'TARGET_CHANGED' };

      return owner.commitAdminCommand({
        operation: command.operation,
        commandId: command.commandId,
        digest,
        actorRef: authorization.actorRef,
        targetRef: command.targetRef,
        expectedCommunityRevision: revision.communityRevision,
        expectedAccessRevision: revision.accessRevision,
        expectedTargetRevision: target.revision,
        decisionEvidenceRef: command.decisionEvidenceRef ?? null,
        confirmationRef: command.confirmationRef,
      });
    },
  });
}
