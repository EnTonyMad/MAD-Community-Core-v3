import { createIdentityAdminHttpFixture } from '../../tools/identity-admin/local-http-fixture.mjs';
import { openSyntheticIdentityState } from '../../tools/identity-admin/local-state-store.mjs';

const store = openSyntheticIdentityState(process.argv[2]);
const fixture = await createIdentityAdminHttpFixture({ optIn: true, stateStore: store });
process.on('message', message => {
  if (message === 'audit') process.send(fixture.composition.readAudit());
});
process.send(fixture.baseUrl);
