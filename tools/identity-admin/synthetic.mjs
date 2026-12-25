import { RosterReadApplication } from '../../modules/community/src/roster-application.ts';
import { createIdentityAdminService } from './service.mjs';
import { createSyntheticIdentityAdminOwner } from './owner.mjs';

/** Explicitly test-only server composition. It has no HTTP, login, or client role input. */
export function createSyntheticIdentityAdmin({ onEvidenceVerification, stateStore, composeRosterReads } = {}) {
  const owner = createSyntheticIdentityAdminOwner({ onEvidenceVerification, stateStore });
  const commands = createIdentityAdminService({ access: owner.access, owner });
  const rosterReads = composeRosterReads?.(owner.access, owner.directory) ?? new RosterReadApplication(owner.access, owner.directory, {
    async profile() { return { status: 'not-found' }; },
  });

  // This fixed, server-owned synthetic fixture represents current procedure evidence.
  // It is bound to the actor, operation, target, and revisions by the owner.
  owner.issueEvidence('president', 'memberRemove', 'target:remove');

  return Object.freeze({
    rosterReads,
    currentActor: owner.activeActor,
    asServerPrincipal(principalKey) {
      const context = owner.principalContext(principalKey);
      if (!context) throw new Error('unknown synthetic server principal');
      return Object.freeze({ execute: (command) => commands.execute(context, command), context });
    },
    async prepare(principalKey, operation, targetRef, commandId) {
      const context = owner.principalContext(principalKey);
      if (!context) throw new Error('unknown synthetic server principal');
      const target = await owner.resolveTarget(targetRef);
      if (!target) throw new Error('unknown synthetic target');
      const revisions = await owner.revisions();
      const identity = commandId ?? `synthetic-command-${crypto.randomUUID()}`;
      const decisionEvidenceRef = ['memberAdmit', 'memberRemove', 'siteAdminAppoint'].includes(operation)
        ? owner.issueEvidence(principalKey, operation, targetRef)
        : undefined;
      const confirmationRef = owner.issueStepUp(principalKey, operation, targetRef);
      return Object.freeze({
        context,
        command: Object.freeze({
          operation, commandId: identity, targetRef,
          expectedCommunityRevision: revisions.communityRevision,
          expectedAccessRevision: revisions.accessRevision,
          expectedTargetRevision: target.revision,
          ...(decisionEvidenceRef ? { decisionEvidenceRef } : {}),
          confirmationRef,
        }),
      });
    },
    readAudit: owner.readAudit,
    readTarget: owner.internalPerson,
    memberRemovalReadiness: owner.memberRemovalReadiness,
    revisions: owner.revisions,
    revokePrincipal: owner.revokePrincipal,
  });
}

// Stable default used by the standalone demonstration. Tests create fresh isolated instances.
export const demo = createSyntheticIdentityAdmin();
