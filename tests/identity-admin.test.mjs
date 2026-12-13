import test from 'node:test';
import assert from 'node:assert/strict';
import { createSyntheticIdentityAdmin } from '../tools/identity-admin/synthetic.mjs';
import { decide, ORGANIZATIONAL_ROLE_GRANTS, TECHNICAL_ROLE_GRANTS } from '../tools/identity-admin/policy.mjs';

async function prepared(composition, actor, action, target) {
  return composition.prepare(actor, action, target);
}

test('actor matrix separates technical access from named organizational actions', () => {
  assert.deepEqual(ORGANIZATIONAL_ROLE_GRANTS.memberAdmit, ['President']);
  assert.deepEqual(ORGANIZATIONAL_ROLE_GRANTS.memberRemove, ['President']);
  assert.deepEqual(ORGANIZATIONAL_ROLE_GRANTS.candidateAppoint, ['President', 'Vice-President', 'Main Warden', 'Warden']);
  assert.deepEqual(TECHNICAL_ROLE_GRANTS.siteAdminAppoint, ['MAD DAD', 'President', 'Vice-President']);
  assert.deepEqual(ORGANIZATIONAL_ROLE_GRANTS.candidateRemove, ['MAD DAD', 'President', 'Vice-President', 'Main Warden', 'Warden']);
  assert.deepEqual(ORGANIZATIONAL_ROLE_GRANTS.guestRemove, ['MAD DAD', 'President', 'Vice-President', 'Main Warden', 'Warden']);
  for (const organizationalRole of TECHNICAL_ROLE_GRANTS.siteAdminAppoint) {
    assert.equal(decide({ identityStatus: 'confirmed', membershipStatus: 'active', organizationalRole }, 'siteAdminAppoint').allowed, true);
  }
  assert.equal(decide({ identityStatus: 'confirmed', membershipStatus: 'active', organizationalRole: 'MAD DAD' }, 'memberAdmit').allowed, false);
  assert.equal(decide({ identityStatus: 'confirmed', membershipStatus: 'active', organizationalRole: 'MAD DAD' }, 'candidateAppoint').allowed, false);
  assert.equal(decide({ identityStatus: 'confirmed', membershipStatus: 'active', organizationalRole: 'Vice-President' }, 'memberRemove').allowed, false);
  assert.equal(decide({ identityStatus: 'confirmed', membershipStatus: 'active', organizationalRole: 'Warden' }, 'siteAdminAppoint').allowed, false);
  assert.equal(decide({ identityStatus: 'confirmed', membershipStatus: 'active', organizationalRole: 'President' }, 'siteAdminRemove').code, 'DENY_UNKNOWN_OPERATION');
  assert.equal(decide({ identityStatus: 'unconfirmed', membershipStatus: 'active', organizationalRole: 'President' }, 'memberAdmit').allowed, false);
});

test('server principal and current roster read grants ignore client supplied role fields', async () => {
  const app = createSyntheticIdentityAdmin();
  const guest = app.asServerPrincipal('guest');
  const president = await prepared(app, 'president', 'candidateAppoint', 'target:candidate');
  const denied = await guest.execute({ ...president.command, role: 'President', organizationalRole: 'President', actorRef: 'person:synthetic-president' });
  assert.equal(denied.code, 'DENY_ACTOR_NOT_CONFIRMED_ACTIVE');
  assert.equal((await app.rosterReads.list({ ...guest.context, organizationalRole: 'President' })).status, 'restricted');
  assert.equal(app.readAudit().length, 0);
});

test('President admission requires bound confirmed decision evidence, no invented vote, and appears in the same roster read', async () => {
  const app = createSyntheticIdentityAdmin();
  const president = app.asServerPrincipal('president');
  const before = await app.rosterReads.list(president.context);
  assert.equal(before.status, 'ok');
  assert.equal(before.value.items.some((item) => item.nickname === 'Synthetic Admission Target'), false);

  const preparedCommand = await prepared(app, 'president', 'memberAdmit', 'target:admit');
  assert.equal(preparedCommand.command.decisionEvidenceRef.startsWith('synthetic-decision-evidence-'), true);
  assert.equal(preparedCommand.command.confirmationRef.startsWith('synthetic-step-up-'), true);
  const result = await president.execute({ ...preparedCommand.command, role: 'MAD DAD', actorRef: 'client-spoof' });
  assert.equal(result.status, 'committed');
  assert.equal(result.result.communityRevision, 'community-r2');
  assert.equal(result.result.accessRevision, 'access-r2');

  const after = await app.rosterReads.list(president.context);
  assert.equal(after.status, 'ok');
  const admitted = after.value.items.find((item) => item.nickname === 'Synthetic Admission Target');
  assert.equal(admitted?.role, 'Member');
  assert.deepEqual(Object.keys(admitted).sort(), ['nickname', 'profileRef', 'role']);
  const audit = app.readAudit();
  assert.equal(audit.length, 1);
  assert.equal(audit[0].action, 'memberAdmit');
  assert.equal(audit[0].evidenceKind, 'membership-admission-confirmed');
  assert.equal(audit[0].beforeCommunityRevision, 'community-r1');
  assert.equal(audit[0].afterCommunityRevision, result.result.communityRevision);
  assert.equal(audit[0].beforeAccessRevision, 'access-r1');
  assert.equal(audit[0].afterAccessRevision, result.result.accessRevision);
  assert.equal(Object.isFrozen(audit) && Object.isFrozen(audit[0]), true);
  assert.equal('role' in audit[0], false);
});

test('Member removal accepts only President with action-bound confirmed leadership-vote evidence', async () => {
  const app = createSyntheticIdentityAdmin();
  const president = app.asServerPrincipal('president');
  const targetPrincipal = app.asServerPrincipal('removal-target-member');
  assert.equal((await app.rosterReads.list(targetPrincipal.context)).status, 'ok');
  const admission = await prepared(app, 'president', 'memberRemove', 'target:remove');
  const denied = await president.execute({ ...admission.command, decisionEvidenceRef: 'synthetic-but-unbound' });
  assert.deepEqual(denied, { status: 'denied', code: 'DENY_DECISION_EVIDENCE' });
  assert.equal(app.readAudit().length, 0);
  assert.equal((await app.readTarget('target:remove')).membershipStatus, 'active');

  const confirmed = await prepared(app, 'president', 'memberRemove', 'target:remove');
  const result = await president.execute(confirmed.command);
  assert.equal(result.status, 'committed');
  assert.equal(result.result.communityRevision, 'community-r2');
  assert.equal(result.result.accessRevision, 'access-r2');
  assert.equal((await app.readTarget('target:remove')).membershipStatus, 'former');
  assert.equal(app.readAudit().length, 1);
  assert.equal(app.readAudit()[0].evidenceKind, 'leadership-vote-confirmed');
  const roster = await app.rosterReads.list(president.context);
  assert.equal(roster.status, 'ok');
  assert.equal(roster.value.items.some((item) => item.nickname === 'Synthetic Removal Target'), false);
  assert.equal((await app.rosterReads.list(targetPrincipal.context)).status, 'restricted');
});

test('Candidate appointment follows only the listed organizational roles and adds no vote procedure', async () => {
  for (const role of ['President', 'Vice-President', 'Main Warden', 'Warden']) {
    const fixture = createSyntheticIdentityAdmin();
    const principalKey = ({ President: 'president', 'Vice-President': 'vice-president', 'Main Warden': 'main-warden', Warden: 'warden' })[role];
    const context = fixture.asServerPrincipal(principalKey);
    const input = await prepared(fixture, principalKey, 'candidateAppoint', 'target:candidate');
    assert.equal(input.command.decisionEvidenceRef, undefined);
    assert.equal((await context.execute(input.command)).status, 'committed');
    assert.equal((await fixture.readTarget('target:candidate')).role.value, 'Candidate');
    assert.equal(fixture.readAudit().length, 1);
  }
  const deniedFixture = createSyntheticIdentityAdmin();
  const deniedCommand = await prepared(deniedFixture, 'president', 'candidateAppoint', 'target:candidate');
  const denied = await deniedFixture.asServerPrincipal('mad-dad').execute(deniedCommand.command);
  assert.equal(denied.code, 'DENY_ROLE');
  assert.equal(deniedFixture.readAudit().length, 0);
});

test('explicit technical grant is action-bound and the disputed revoke stays unavailable', async () => {
  const app = createSyntheticIdentityAdmin();
  const preparedCommand = await prepared(app, 'mad-dad', 'siteAdminAppoint', 'target:site-admin');
  const result = await app.asServerPrincipal('mad-dad').execute(preparedCommand.command);
  assert.equal(result.status, 'committed');
  assert.equal((await app.readTarget('target:site-admin')).siteAdministrator, true);
  assert.equal(app.readAudit().length, 1);

  const before = await app.readTarget('target:site-admin');
  const denied = await app.asServerPrincipal('president').execute({ ...preparedCommand.command, operation: 'siteAdminRemove', commandId: 'synthetic-unavailable-revoke' });
  assert.equal(denied.code, 'DENY_UNKNOWN_OPERATION');
  assert.deepEqual(await app.readTarget('target:site-admin'), before);
  assert.equal(app.readAudit().length, 1);
});

test('revocation during asynchronous evidence verification fails closed without a partial roster or audit write', async () => {
  let app;
  let revoked = false;
  app = createSyntheticIdentityAdmin({ onEvidenceVerification: async () => {
    if (!revoked) { revoked = true; app.revokePrincipal('president'); }
  } });
  const president = app.asServerPrincipal('president');
  const input = await prepared(app, 'president', 'memberAdmit', 'target:admit');
  const result = await president.execute(input.command);
  assert.equal(result.code, 'DENY_REVOKED');
  assert.equal((await app.readTarget('target:admit')).membershipStatus, 'former');
  assert.equal(app.readAudit().length, 0);
  assert.equal((await app.rosterReads.list(president.context)).status, 'restricted');
});

test('stale revisions, command-key conflicts, and refusals cannot create partial audit or roster effects', async () => {
  const app = createSyntheticIdentityAdmin();
  const president = app.asServerPrincipal('president');
  const input = await prepared(app, 'president', 'memberAdmit', 'target:admit');
  const stale = await president.execute({ ...input.command, expectedAccessRevision: 'access-r0' });
  assert.equal(stale.code, 'REVISION_CHANGED');
  assert.equal(app.readAudit().length, 0);
  assert.equal((await app.readTarget('target:admit')).membershipStatus, 'former');

  const committed = await president.execute(input.command);
  const replay = await president.execute(input.command);
  assert.equal(committed.status, 'committed');
  assert.equal(replay.status, 'committed');
  assert.equal(replay.replay, true);
  assert.equal(app.readAudit().length, 1);
  const reused = await president.execute({ ...input.command, targetRef: 'target:remove' });
  assert.equal(reused.code, 'IDEMPOTENCY_KEY_REUSED');
  assert.equal(app.readAudit().length, 1);
  assert.equal((await app.readTarget('target:remove')).membershipStatus, 'active');
});
