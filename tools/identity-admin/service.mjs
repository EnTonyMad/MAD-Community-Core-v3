import { decide } from './policy.mjs';

const protectedOperations = new Set(['memberAdmit', 'memberRemove', 'candidateAppoint', 'candidateRemove', 'guestRemove', 'siteAdminAppoint', 'siteAdminRemove']);

export function syntheticComposition({ repository, confirmations, governance, audit }) {
  if (!repository || !confirmations || !governance) throw new Error('all ports are required');
  return Object.freeze({
    // Actor identity is resolved only by this server-side composition, never from the command payload.
    run: async (principalKey, command) => {
      const actor = await repository.resolveSyntheticPrincipal(principalKey);
      const permission = decide(actor, command?.operation);
      if (!permission.allowed) return { status: 'denied', code: permission.code };
      if (!protectedOperations.has(command.operation) || !command.targetRef || !command.commandId || !command.expectedRosterRevision || !command.expectedAccessRevision) return { status: 'denied', code: 'DENY_INVALID_COMMAND' };
      const [rosterRevision, accessRevision, target] = await Promise.all([
        repository.rosterRevision(), repository.accessRevision(), repository.resolveTarget(command.targetRef),
      ]);
      if (rosterRevision !== command.expectedRosterRevision || accessRevision !== command.expectedAccessRevision) return { status: 'conflict', code: 'REVISION_CHANGED' };
      if (!target || target.identityStatus !== 'confirmed' || target.personRef === actor.personRef) return { status: 'denied', code: 'DENY_TARGET' };
      const decision = await governance.check(command.operation, target, command.governanceEvidenceRef);
      if (!decision.allowed) return { status: 'denied', code: 'DENY_GOVERNANCE_EVIDENCE' };
      const confirmation = await confirmations.consume({ actorRef: actor.personRef, operation: command.operation, targetRef: target.personRef, commandId: command.commandId, evidenceRef: command.confirmationEvidenceRef });
      if (!confirmation) return { status: 'denied', code: 'DENY_CONFIRMATION' };

      // Re-resolve principal and revisions after async governance/step-up checks.
      const currentActor = await repository.resolveSyntheticPrincipal(principalKey);
      if (!decide(currentActor, command.operation).allowed) return { status: 'denied', code: 'DENY_REVOKED' };
      if (await repository.rosterRevision() !== rosterRevision || await repository.accessRevision() !== accessRevision) return { status: 'conflict', code: 'REVISION_CHANGED' };
      const currentTarget = await repository.resolveTarget(command.targetRef);
      if (!currentTarget || currentTarget.personRef !== target.personRef || currentTarget.identityStatus !== 'confirmed') return { status: 'conflict', code: 'TARGET_CHANGED' };
      const auditRecord = Object.freeze({ actorRef: actor.personRef, action: command.operation, targetRef: target.personRef, commandId: command.commandId, beforeRosterRevision: rosterRevision, governanceEvidenceRef: decision.evidenceRef, confirmationRef: confirmation.evidenceRef });
      // The repository port groups these local synthetic effects. Its in-memory implementation is not durable or a proof of DB atomicity.
      const result = await repository.apply(command.operation, currentTarget, command.commandId, rosterRevision, accessRevision, auditRecord);
      if (!result.committed) return { status: 'conflict', code: 'STATE_CHANGED' };
      return { status: 'committed', result: { operation: command.operation, rosterRevision: result.rosterRevision, accessRevision: result.accessRevision } };
    },
  });
}
