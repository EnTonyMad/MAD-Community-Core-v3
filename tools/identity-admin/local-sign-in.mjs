/** Stub fixtures model verified transport results, independent of current MAD grants. */
export function createStubIdentityTransport() {
  const assertions = new Map([
    ['steam:stub-president', 'steam:synthetic-president'],
    ['steam:stub-removal-target', 'steam:synthetic-removal-target'],
    ['steam:stub-unlinked', 'steam:synthetic-unlinked'],
    ['alternative:stub-warden', 'alternative:synthetic-warden'],
  ]);
  return Object.freeze({
    async verify({ provider, assertion }) {
      return assertions.get(`${provider}:${assertion}`) ?? null;
    },
  });
}

const confirmedBindings = new Map([
  ['steam:synthetic-president', 'president'],
  ['steam:synthetic-removal-target', 'removal-target-member'],
  ['alternative:synthetic-warden', 'warden'],
]);

export function createSyntheticSignIn(transport) {
  return Object.freeze({
    async resolve({ provider, assertion }) {
      if (!['steam', 'alternative'].includes(provider) || typeof assertion !== 'string') return null;
      const subject = await transport.verify({ provider, assertion });
      if (typeof subject !== 'string' || !subject.startsWith(`${provider}:`)) return null;
      return confirmedBindings.get(subject) ?? null;
    },
  });
}
