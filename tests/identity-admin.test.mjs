import test from 'node:test';
import assert from 'node:assert/strict';
import { syntheticComposition } from '../tools/identity-admin/service.mjs';
import { decide } from '../tools/identity-admin/policy.mjs';
import { demo } from '../tools/identity-admin/synthetic.mjs';

function fixture({ actor = { personRef: 'p1', identityStatus: 'confirmed', membershipStatus: 'active', organizationalRole: 'President' }, asyncHook = async () => {} } = {}) {
  let roster = 'r1', access = 'a1';
  let targetRole = 'Candidate';
  const principal = { ...actor };
  const records = [];
  const repository = {
    async resolveSyntheticPrincipal() { await asyncHook(); return structuredClone(principal); },
    async rosterRevision() { return roster; }, async accessRevision() { return access; },
    async resolveTarget() { return { personRef: 'p2', identityStatus: 'confirmed', rosterRole: targetRole }; },
    async apply(operation, _target, _id, expectedRoster, expectedAccess, auditRecord) {
      if (roster !== expectedRoster || access !== expectedAccess) return { committed: false };
      if (operation === 'memberAdmit' && targetRole !== 'Candidate') return { committed: false };
      targetRole = operation === 'memberAdmit' ? 'Member' : 'Candidate'; roster = 'r2'; access = 'a2'; records.push({ ...auditRecord, afterRosterRevision: roster, afterAccessRevision: access });
      return { committed: true, rosterRevision: roster, accessRevision: access };
    },
  };
  const svc = syntheticComposition({ repository,
    confirmations: { async consume(x) { return x.evidenceRef === `${x.actorRef}|${x.operation}|${x.targetRef}|${x.commandId}` ? { evidenceRef: x.evidenceRef } : null; } },
    governance: { async check(operation, _target, evidenceRef) { return operation.startsWith('member') ? (evidenceRef ? { allowed: true, evidenceRef } : { allowed: false }) : { allowed: true, evidenceRef: 'role-matrix' }; } },
  });
  const command = { operation: 'memberAdmit', targetRef: 'target', commandId: 'cmd', expectedRosterRevision: 'r1', expectedAccessRevision: 'a1', governanceEvidenceRef: 'vote-ref', confirmationEvidenceRef: 'p1|memberAdmit|p2|cmd' };
  return { svc, command, principal, records, get targetRole() { return targetRole; }, revoke() { principal.membershipStatus = 'revoked'; access = 'a2'; } };
}

test('deny by default and only explicit matrix grants', () => {
  assert.equal(decide({ identityStatus: 'confirmed', membershipStatus: 'active', organizationalRole: 'Guest' }, 'memberAdmit').allowed, false);
  assert.equal(decide({ identityStatus: 'confirmed', membershipStatus: 'active', organizationalRole: 'Warden' }, 'siteAdminAppoint').allowed, false);
  assert.equal(decide({ identityStatus: 'unconfirmed', membershipStatus: 'active', organizationalRole: 'President' }, 'memberAdmit').allowed, false);
  assert.equal(decide({ identityStatus: 'confirmed', membershipStatus: 'active', organizationalRole: 'President' }, 'unlistedGrant').allowed, false);
});

test('server composed principal ignores client role and commits with confirmation, governance evidence, audit', async () => {
  const f = fixture();
  const actual = await f.svc.run('server-principal', { ...f.command, organizationalRole: 'MAD DAD' });
  assert.deepEqual(actual, { status: 'committed', result: { operation: 'memberAdmit', rosterRevision: 'r2', accessRevision: 'a2' } });
  assert.equal(f.targetRole, 'Member');
  assert.equal(f.records.length, 1);
  assert.equal(f.records[0].actorRef, 'p1');
  assert.equal(f.records[0].targetRef, 'p2');
});

test('missing confirmation or governance decision denies without mutation or audit', async () => {
  const noConfirmation = fixture();
  const r1 = await noConfirmation.svc.run('server-principal', { ...noConfirmation.command, confirmationEvidenceRef: undefined });
  assert.equal(r1.code, 'DENY_CONFIRMATION');
  assert.equal(noConfirmation.targetRole, 'Candidate');
  assert.equal(noConfirmation.records.length, 0);
  const noVote = fixture();
  const r2 = await noVote.svc.run('server-principal', { ...noVote.command, governanceEvidenceRef: undefined });
  assert.equal(r2.code, 'DENY_GOVERNANCE_EVIDENCE');
  assert.equal(noVote.targetRole, 'Candidate');
});

test('revoke during asynchronous checks fails closed before mutation', async () => {
  let calls = 0; let f;
  f = fixture({ asyncHook: async () => { calls++; if (calls === 2) f.revoke(); } });
  const result = await f.svc.run('server-principal', f.command);
  assert.equal(result.code, 'DENY_REVOKED');
  assert.equal(f.targetRole, 'Candidate');
  assert.equal(f.records.length, 0);
});

test('synthetic command entrypoint demonstrates committed and denied command', async () => {
  const beforeAudit = demo.events.length;
  const commandId = 'sa-grant-1';
  const confirmationEvidenceRef = await demo.issueConfirmation('president', 'siteAdminAppoint', 'target:vice-president', commandId);
  const result = await demo.service.run('president', { operation: 'siteAdminAppoint', targetRef: 'target:vice-president', commandId, expectedRosterRevision: demo.current().rosterRevision, expectedAccessRevision: demo.current().accessRevision, confirmationEvidenceRef });
  assert.equal(result.status, 'committed');
  assert.equal(demo.targets.get('target:vice-president').siteAdministrator, true);
  assert.equal(demo.current().accessRevision, 'a2');
  const denied = await demo.service.run('warden', { operation: 'siteAdminAppoint', targetRef: 'target:vice-president', commandId: 'sa-1', expectedRosterRevision: demo.current().rosterRevision, expectedAccessRevision: demo.current().accessRevision, confirmationEvidenceRef: 'unissued' });
  assert.equal(denied.code, 'DENY_ROLE');
  assert.equal(demo.events.length, beforeAudit + 1);
});
