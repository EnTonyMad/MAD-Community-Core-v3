import { createIdentityAdminHttpFixture } from './identity-admin/local-http-fixture.mjs';
import { SYNTHETIC_IDENTITY_HTTP_PATHS as paths } from './identity-admin/local-http-contract.mjs';

const fixture = await createIdentityAdminHttpFixture({ optIn: true });
try {
  const signIn = async fixtureId => {
    const response = await fetch(`${fixture.baseUrl}${paths.session}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fixtureId }),
    });
    return { response, cookie: response.headers.get('set-cookie')?.split(';', 1)[0] };
  };
  const president = await signIn('president');
  const member = await signIn('removal-target-member');
  const before = await fetch(`${fixture.baseUrl}${paths.roster}`, { headers: { cookie: member.cookie } });
  const removal = await fetch(`${fixture.baseUrl}${paths.operations}`, {
    method: 'POST',
    headers: { cookie: president.cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ operation: 'memberRemove' }),
  });
  const after = await fetch(`${fixture.baseUrl}${paths.roster}`, { headers: { cookie: member.cookie } });
  console.log(JSON.stringify({
    syntheticSignIn: president.response.status,
    memberRosterBefore: before.status,
    memberRemoval: { status: removal.status, body: await removal.json() },
    memberRosterAfterRevocation: after.status,
    auditEvents: fixture.composition.readAudit(),
  }, null, 2));
} finally {
  await fixture.close();
}
