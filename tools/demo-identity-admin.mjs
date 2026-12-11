import { demo } from './identity-admin/synthetic.mjs';

const rev = demo.current();
const firstStepUp = await demo.issueConfirmation('president', 'memberAdmit', 'target:new-member', 'synthetic-command-1');
const result = await demo.service.run('president', {
  operation: 'memberAdmit', targetRef: 'target:new-member', commandId: 'synthetic-command-1',
  expectedRosterRevision: rev.rosterRevision, expectedAccessRevision: rev.accessRevision,
  governanceEvidenceRef: 'decision:memberAdmit', confirmationEvidenceRef: firstStepUp,
  organizationalRole: 'MAD DAD', // ignored: client data never determines authority
});
const denied = await demo.service.run('warden', {
  operation: 'siteAdminAppoint', targetRef: 'target:vice-president', commandId: 'synthetic-command-2',
  expectedRosterRevision: demo.current().rosterRevision, expectedAccessRevision: demo.current().accessRevision,
  confirmationEvidenceRef: 'not-issued',
});
console.log(JSON.stringify({ committed: result, denied, auditEvents: demo.events.length, state: demo.current() }, null, 2));
