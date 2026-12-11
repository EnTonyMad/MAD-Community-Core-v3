import { syntheticComposition } from './service.mjs';
import { decide } from './policy.mjs';

const actors = new Map([
  ['president', { personRef: 'person:synthetic-president', identityStatus: 'confirmed', membershipStatus: 'active', organizationalRole: 'President' }],
  ['warden', { personRef: 'person:synthetic-warden', identityStatus: 'confirmed', membershipStatus: 'active', organizationalRole: 'Warden' }],
  ['former-president', { personRef: 'person:synthetic-former-president', identityStatus: 'confirmed', membershipStatus: 'revoked', organizationalRole: 'President' }],
]);
const targets = new Map([
  ['target:new-member', { personRef: 'person:synthetic-new-member', identityStatus: 'confirmed', membershipStatus: 'candidate', rosterRole: 'Candidate', siteAdministrator: false }],
  ['target:candidate', { personRef: 'person:synthetic-candidate', identityStatus: 'confirmed', rosterRole: 'Candidate' }],
  ['target:guest', { personRef: 'person:synthetic-guest', identityStatus: 'confirmed', rosterRole: 'Guest', siteAdministrator: false }],
  ['target:vice-president', { personRef: 'person:synthetic-vice-president', identityStatus: 'confirmed', membershipStatus: 'active', organizationalRole: 'Vice-President', siteAdministrator: false }],
]);
let roster = 1, access = 1;
const events = [];
const issuedStepUps = new Map();
const repository = {
  async resolveSyntheticPrincipal(key) { return structuredClone(actors.get(key)); },
  async rosterRevision() { return `r${roster}`; },
  async accessRevision() { return `a${access}`; },
  async resolveTarget(ref) { return structuredClone(targets.get(ref)); },
  async apply(operation, target, _commandId, expectedRoster, expectedAccess, auditRecord) {
    if (`r${roster}` !== expectedRoster || `a${access}` !== expectedAccess) return { committed: false };
    const stored = [...targets.values()].find((entry) => entry.personRef === target.personRef);
    if (!stored) return { committed: false };
    const transitions = {
      memberAdmit: ['Candidate', () => { stored.rosterRole = 'Member'; stored.membershipStatus = 'active'; }],
      memberRemove: ['Member', () => { stored.rosterRole = 'Former Member'; stored.membershipStatus = 'revoked'; }],
      candidateAppoint: ['Guest', () => { stored.rosterRole = 'Candidate'; }],
      candidateRemove: ['Candidate', () => { stored.rosterRole = 'Former Candidate'; }],
      guestRemove: ['Guest', () => { stored.rosterRole = 'Former Guest'; }],
      siteAdminAppoint: [null, () => { stored.siteAdministrator = true; }],
      siteAdminRemove: [null, () => { stored.siteAdministrator = false; }],
    };
    const transition = transitions[operation];
    if (!transition || (transition[0] && stored.rosterRole !== transition[0])) return { committed: false };
    if (operation === 'siteAdminAppoint' && (stored.organizationalRole !== 'Vice-President' || stored.membershipStatus !== 'active')) return { committed: false };
    transition[1]();
    if (operation === 'memberAdmit' || operation === 'memberRemove' || operation.startsWith('siteAdmin')) access++;
    if (!operation.startsWith('siteAdmin')) roster++;
    // Synchronous in-process grouping is only a deterministic fixture, not durable atomicity or tamper resistance.
    events.push(Object.freeze({ ...auditRecord, afterRosterRevision: `r${roster}`, afterAccessRevision: `a${access}` }));
    return { committed: true, rosterRevision: `r${roster}`, accessRevision: `a${access}` };
  },
};
const confirmations = { async consume(input) {
  const key = `${input.actorRef}|${input.operation}|${input.targetRef}|${input.commandId}`;
  if (issuedStepUps.get(key) !== input.evidenceRef) return null;
  issuedStepUps.delete(key);
  return { evidenceRef: input.evidenceRef };
} };
const governance = { async check(operation, target, evidenceRef) {
  if (operation === 'memberRemove' || operation === 'memberAdmit') return evidenceRef === `decision:${operation}` ? { allowed: true, evidenceRef } : { allowed: false };
  if (operation === 'siteAdminAppoint') return target.organizationalRole === 'Vice-President' && target.membershipStatus === 'active' ? { allowed: true, evidenceRef: 'AUTH-05:Vice-President-eligible' } : { allowed: false };
  return { allowed: true, evidenceRef: 'matrix-role-grant' };
} };
export const demo = Object.freeze({
  actors, targets, events, service: syntheticComposition({ repository, confirmations, governance }),
  current: () => ({ rosterRevision: `r${roster}`, accessRevision: `a${access}` }),
  async issueConfirmation(principalKey, operation, targetRef, commandId) {
    const actor = actors.get(principalKey), target = targets.get(targetRef);
    if (!decide(actor, operation).allowed || !target) throw new Error('synthetic server composition denied confirmation issuance');
    const token = `synthetic-stepup-${issuedStepUps.size + 1}`;
    issuedStepUps.set(`${actor.personRef}|${operation}|${target.personRef}|${commandId}`, token);
    return token;
  },
});
