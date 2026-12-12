// Narrow command policy. Technical grants do not imply organizational powers.
const freezeRoles = (entries) => Object.freeze(Object.fromEntries(
  Object.entries(entries).map(([operation, roles]) => [operation, Object.freeze(roles)]),
));

export const ORGANIZATIONAL_ROLE_GRANTS = freezeRoles({
  memberAdmit: ['President'],
  memberRemove: ['President'],
  candidateAppoint: ['President', 'Vice-President', 'Main Warden', 'Warden'],
  candidateRemove: ['MAD DAD', 'President', 'Vice-President', 'Main Warden', 'Warden'],
  guestRemove: ['MAD DAD', 'President', 'Vice-President', 'Main Warden', 'Warden'],
});

export const TECHNICAL_ROLE_GRANTS = freezeRoles({
  siteAdminAppoint: ['MAD DAD', 'President', 'Vice-President'],
});

export const ROLE_GRANTS = Object.freeze({ ...ORGANIZATIONAL_ROLE_GRANTS, ...TECHNICAL_ROLE_GRANTS });
const operations = new Set(Object.keys(ROLE_GRANTS));

export function decide(actor, operation) {
  if (!actor || actor.identityStatus !== 'confirmed' || actor.membershipStatus !== 'active') return { allowed: false, code: 'DENY_ACTOR_NOT_CONFIRMED_ACTIVE' };
  if (!operations.has(operation)) return { allowed: false, code: 'DENY_UNKNOWN_OPERATION' };
  if (!ROLE_GRANTS[operation].includes(actor.organizationalRole)) return { allowed: false, code: 'DENY_ROLE' };
  return { allowed: true, code: 'ALLOW' };
}
