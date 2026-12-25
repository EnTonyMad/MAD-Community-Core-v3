import { createSyntheticIdentityAdmin } from './identity-admin/synthetic.mjs';

const app = createSyntheticIdentityAdmin();
const president = app.asServerPrincipal('president');
const admission = await app.prepare('president', 'memberAdmit', 'target:admit');
const committed = await president.execute({ ...admission.command, organizationalRole: 'MAD DAD' });
const roster = await app.rosterReads.list(president.context);
const deniedCommand = await app.prepare('president', 'siteAdminAppoint', 'target:site-admin');
const denied = await app.asServerPrincipal('warden').execute(deniedCommand.command);
console.log(JSON.stringify({
  committed,
  admittedVisibleInRoster: roster.status === 'ok' && roster.value.items.some((row) => row.nickname === 'Synthetic Admission Target'),
  denied,
  audit: app.readAudit(),
}, null, 2));
