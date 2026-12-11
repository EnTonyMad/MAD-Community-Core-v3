// Synthetic-only authorization rules. No HTTP/client input is an authority.
export const ROLE_GRANTS = Object.freeze(Object.fromEntries(Object.entries({
  memberAdmit: ['President'],
  memberRemove: ['President'],
  candidateAppoint: ['President', 'Vice-President', 'Main Warden', 'Warden'],
  candidateRemove: ['MAD DAD', 'President', 'Vice-President', 'Main Warden', 'Warden'],
  guestRemove: ['MAD DAD', 'President', 'Vice-President', 'Main Warden', 'Warden'],
  siteAdminAppoint: ['MAD DAD', 'President', 'Vice-President'],
  siteAdminRemove: ['MAD DAD', 'President'],
}).map(([operation, roles]) => [operation, Object.freeze(roles)])));

const operations = new Set(Object.keys(ROLE_GRANTS));

export function decide(actor, operation) {
  if (!actor || actor.identityStatus !== 'confirmed' || actor.membershipStatus !== 'active') return { allowed: false, code: 'DENY_ACTOR_NOT_CONFIRMED_ACTIVE' };
  if (!operations.has(operation)) return { allowed: false, code: 'DENY_UNKNOWN_OPERATION' };
  if (!ROLE_GRANTS[operation].includes(actor.organizationalRole)) return { allowed: false, code: 'DENY_ROLE' };
  return { allowed: true, code: 'ALLOW' };
}
