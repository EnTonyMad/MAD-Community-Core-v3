/** Private, test-only HTTP contract. It is not mounted by the public Worker. */
export const SYNTHETIC_IDENTITY_HTTP_PATHS = Object.freeze({
  session: '/__synthetic/identity/session',
  roster: '/__synthetic/identity/roster',
  rosterProfiles: '/__synthetic/identity/roster/profiles',
  operations: '/__synthetic/identity/operations',
  memberRemoveReadiness: '/__synthetic/identity/operations/member-remove/readiness',
});

export const SYNTHETIC_IDENTITY_FIXTURES = Object.freeze([
  'president',
  'mad-dad',
  'vice-president',
  'main-warden',
  'warden',
  'member',
  'removal-target-member',
]);

export const SYNTHETIC_IDENTITY_OPERATIONS = Object.freeze([
  'memberAdmit',
  'memberRemove',
  'candidateAppoint',
  'siteAdminAppoint',
]);

export const SYNTHETIC_IDENTITY_HTTP_FIELDS = Object.freeze({
  providerSignInRequest: Object.freeze(['provider', 'assertion']),
  signInRequest: Object.freeze(['fixtureId']),
  operationRequest: Object.freeze(['operation']),
  signInResponse: Object.freeze(['status', 'fixtureId']),
  operationResponse: Object.freeze(['status', 'operation']),
  memberRemoveReadinessResponse: Object.freeze(['operation', 'applicable', 'procedureConfirmed']),
  errorResponse: Object.freeze(['error']),
});
