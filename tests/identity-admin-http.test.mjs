import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createSyntheticIdentityAdminLocalHttpAdapter } from '../tools/identity-admin/local-http-adapter.mjs';
import { SYNTHETIC_IDENTITY_HTTP_FIELDS as fields } from '../tools/identity-admin/local-http-contract.mjs';
import { SYNTHETIC_IDENTITY_HTTP_PATHS as paths } from '../tools/identity-admin/local-http-contract.mjs';
import { createIdentityAdminHttpFixture } from '../tools/identity-admin/local-http-fixture.mjs';

function noStore(response) {
  assert.match(response.headers.get('cache-control') ?? '', /no-store/);
}

async function signIn(baseUrl, fixtureId, extraHeaders = {}) {
  const response = await fetch(`${baseUrl}${paths.session}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...extraHeaders },
    body: JSON.stringify({ fixtureId }),
  });
  return { response, cookie: response.headers.get('set-cookie')?.split(';', 1)[0] };
}

test('synthetic HTTP adapter and fixture require opt-in and loopback; no Preview or public Worker wiring', async () => {
  assert.throws(() => createSyntheticIdentityAdminLocalHttpAdapter({}, { enabled: false }), /explicit opt-in/);
  await assert.rejects(createIdentityAdminHttpFixture({ optIn: false }), /explicit opt-in/);
  await assert.rejects(createIdentityAdminHttpFixture({ optIn: true, host: '0.0.0.0' }), /loopback/);
  const worker = await readFile(new URL('../apps/api/src/index.ts', import.meta.url), 'utf8');
  const previewConfig = await readFile(new URL('../apps/web/vite.config.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(worker, /identity-admin\/local-http-adapter/);
  assert.doesNotMatch(previewConfig, /identity-admin\/local-http-adapter/);
});

test('HTTP sign-in accepts only fixed server fixtures; headers and body cannot grant roles', async () => {
  const fixture = await createIdentityAdminHttpFixture({ optIn: true });
  try {
    const forgedBody = await fetch(`${fixture.baseUrl}${paths.session}`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-role': 'President' },
      body: JSON.stringify({ fixtureId: 'warden', role: 'President', grants: ['memberRemove'] }),
    });
    noStore(forgedBody);
    assert.equal(forgedBody.status, 400);

    const warden = await signIn(fixture.baseUrl, 'warden', { 'x-role': 'President', 'x-grants': 'memberRemove' });
    noStore(warden.response);
    assert.equal(warden.response.status, 200);
    assert.deepEqual(Object.keys(await warden.response.json()).sort(), [...fields.signInResponse].sort());
    const forgedOperation = await fetch(`${fixture.baseUrl}${paths.operations}`, {
      method: 'POST',
      headers: { cookie: warden.cookie, 'content-type': 'application/json', 'x-role': 'President', 'x-grants': 'memberRemove' },
      body: JSON.stringify({ operation: 'memberRemove' }),
    });
    noStore(forgedOperation);
    assert.equal(forgedOperation.status, 403);
    assert.deepEqual(await forgedOperation.json(), { error: 'forbidden' });
    assert.equal(fixture.composition.readAudit().length, 0);

    const unknownFixture = await fetch(`${fixture.baseUrl}${paths.session}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fixtureId: 'made-up-president' }),
    });
    noStore(unknownFixture);
    assert.equal(unknownFixture.status, 400);
  } finally { await fixture.close(); }
});

test('President HTTP member removal revokes the member session before the next protected request and audit is immutable', async () => {
  const fixture = await createIdentityAdminHttpFixture({ optIn: true });
  try {
    const president = await signIn(fixture.baseUrl, 'president');
    const member = await signIn(fixture.baseUrl, 'removal-target-member');
    assert.equal(president.response.status, 200);
    assert.equal(member.response.status, 200);
    noStore(president.response);
    noStore(member.response);

    const before = await fetch(`${fixture.baseUrl}${paths.roster}`, { headers: { cookie: member.cookie } });
    noStore(before);
    assert.equal(before.status, 200);
    const beforeBody = await before.json();
    assert.equal(beforeBody.items.some(item => item.nickname === 'Synthetic Removal Target'), true);

    const removal = await fetch(`${fixture.baseUrl}${paths.operations}`, {
      method: 'POST',
      headers: { cookie: president.cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ operation: 'memberRemove' }),
    });
    noStore(removal);
    assert.equal(removal.status, 200);
    const removalBody = await removal.json();
    assert.deepEqual(removalBody, { status: 'committed', operation: 'memberRemove' });
    assert.deepEqual(Object.keys(removalBody).sort(), [...fields.operationResponse].sort());

    const after = await fetch(`${fixture.baseUrl}${paths.roster}`, { headers: { cookie: member.cookie } });
    noStore(after);
    assert.equal(after.status, 401);
    assert.deepEqual(await after.json(), { error: 'unauthorized' });
    const sessionAfter = await fetch(`${fixture.baseUrl}${paths.session}`, { headers: { cookie: member.cookie } });
    noStore(sessionAfter);
    assert.equal(sessionAfter.status, 401);

    const audit = fixture.composition.readAudit();
    assert.equal(audit.length, 1);
    assert.equal(audit[0].action, 'memberRemove');
    assert.equal(audit[0].evidenceKind, 'leadership-vote-confirmed');
    assert.equal(Object.isFrozen(audit) && Object.isFrozen(audit[0]), true);
    assert.throws(() => { audit[0].action = 'siteAdminAppoint'; }, TypeError);
    assert.deepEqual(fixture.composition.readAudit(), audit);
    assert.equal((await fetch(`${fixture.baseUrl}${paths.operations}`, {
      method: 'POST', headers: { cookie: president.cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ operation: 'memberRemove' }),
    })).status, 200);
    assert.equal(fixture.composition.readAudit().length, 1);
    fixture.composition.revokePrincipal('president');
    const revokedReplay = await fetch(`${fixture.baseUrl}${paths.operations}`, {
      method: 'POST', headers: { cookie: president.cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ operation: 'memberRemove' }),
    });
    noStore(revokedReplay);
    assert.equal(revokedReplay.status, 401);
    assert.equal(fixture.composition.readAudit().length, 1);
  } finally { await fixture.close(); }
});

test('HTTP organizational role operation uses approved command grants and does not accept a client-selected target', async () => {
  const fixture = await createIdentityAdminHttpFixture({ optIn: true });
  try {
    const vicePresident = await signIn(fixture.baseUrl, 'vice-president');
    const appointed = await fetch(`${fixture.baseUrl}${paths.operations}`, {
      method: 'POST', headers: { cookie: vicePresident.cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ operation: 'candidateAppoint' }),
    });
    noStore(appointed);
    assert.equal(appointed.status, 200);

    const president = await signIn(fixture.baseUrl, 'president');
    const clientTarget = await fetch(`${fixture.baseUrl}${paths.operations}`, {
      method: 'POST', headers: { cookie: president.cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ operation: 'candidateAppoint', targetRef: 'target:site-admin' }),
    });
    noStore(clientTarget);
    assert.equal(clientTarget.status, 400);
    assert.equal(fixture.composition.readAudit().length, 1);
  } finally { await fixture.close(); }
});

test('memberRemove readiness is a minimal server-side projection and fails closed for denied or revoked sessions', async () => {
  const fixture = await createIdentityAdminHttpFixture({ optIn: true });
  try {
    const president = await signIn(fixture.baseUrl, 'president');
    const roster = await fetch(`${fixture.baseUrl}${paths.roster}`, { headers: { cookie: president.cookie } });
    noStore(roster);
    assert.equal(roster.status, 200);
    assert.equal((await roster.json()).items.some(item => item.nickname === 'Synthetic Removal Target'), true);

    const readiness = await fetch(`${fixture.baseUrl}${paths.memberRemoveReadiness}`, { headers: { cookie: president.cookie } });
    noStore(readiness);
    assert.equal(readiness.status, 200);
    assert.deepEqual(await readiness.json(), {
      operation: 'memberRemove', applicable: true, procedureConfirmed: true,
    });
    assert.equal(fixture.composition.readAudit().length, 0);

    const member = await signIn(fixture.baseUrl, 'member');
    const denied = await fetch(`${fixture.baseUrl}${paths.memberRemoveReadiness}`, { headers: { cookie: member.cookie } });
    noStore(denied);
    assert.equal(denied.status, 403);
    assert.deepEqual(await denied.json(), { error: 'restricted' });
    assert.equal(denied.headers.get('set-cookie'), null, 'operation denial does not clear a still-valid member session');
    const memberSession = await fetch(`${fixture.baseUrl}${paths.session}`, { headers: { cookie: member.cookie } });
    noStore(memberSession);
    assert.equal(memberSession.status, 200);

    const removal = await fetch(`${fixture.baseUrl}${paths.operations}`, {
      method: 'POST', headers: { cookie: president.cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ operation: 'memberRemove' }),
    });
    noStore(removal);
    assert.equal(removal.status, 200);
    const noLongerApplicable = await fetch(`${fixture.baseUrl}${paths.memberRemoveReadiness}`, { headers: { cookie: president.cookie } });
    noStore(noLongerApplicable);
    assert.equal(noLongerApplicable.status, 403);
    assert.equal(noLongerApplicable.headers.get('set-cookie'), null, 'a no-longer-applicable admin action does not invalidate another authorized read session');
    const presidentSession = await fetch(`${fixture.baseUrl}${paths.session}`, { headers: { cookie: president.cookie } });
    noStore(presidentSession);
    assert.equal(presidentSession.status, 200);
    const remainingRoster = await fetch(`${fixture.baseUrl}${paths.roster}`, { headers: { cookie: president.cookie } });
    noStore(remainingRoster);
    assert.equal(remainingRoster.status, 200);
    assert.equal((await remainingRoster.json()).items.some(item => item.nickname === 'Synthetic Removal Target'), false);
    assert.equal(fixture.composition.readAudit().length, 1);

    fixture.composition.revokePrincipal('president');
    const revoked = await fetch(`${fixture.baseUrl}${paths.memberRemoveReadiness}`, { headers: { cookie: president.cookie } });
    noStore(revoked);
    assert.equal(revoked.status, 403);
    assert.deepEqual(await revoked.json(), { error: 'restricted' });
  } finally { await fixture.close(); }
});

test('memberAdmit retry returns the committed command only while the actor remains authorized', async () => {
  const fixture = await createIdentityAdminHttpFixture({ optIn: true });
  try {
    const president = await signIn(fixture.baseUrl, 'president');
    const admit = () => fetch(`${fixture.baseUrl}${paths.operations}`, {
      method: 'POST', headers: { cookie: president.cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ operation: 'memberAdmit' }),
    });
    const first = await admit();
    noStore(first);
    assert.equal(first.status, 200);
    assert.deepEqual(await first.json(), { status: 'committed', operation: 'memberAdmit' });
    const committedAudit = fixture.composition.readAudit();
    assert.equal(committedAudit.length, 1);
    assert.equal(committedAudit[0].action, 'memberAdmit');

    const retry = await admit();
    noStore(retry);
    assert.equal(retry.status, 200);
    assert.deepEqual(await retry.json(), { status: 'committed', operation: 'memberAdmit' });
    const roster = await fetch(`${fixture.baseUrl}${paths.roster}`, { headers: { cookie: president.cookie } });
    noStore(roster);
    assert.equal(roster.status, 200);
    assert.equal((await roster.json()).items.filter(item => item.nickname === 'Synthetic Admission Target').length, 1);
    assert.deepEqual(fixture.composition.readAudit(), committedAudit);

    fixture.composition.revokePrincipal('president');
    const revokedRetry = await admit();
    noStore(revokedRetry);
    assert.equal(revokedRetry.status, 401);
    assert.deepEqual(await revokedRetry.json(), { error: 'unauthorized' });
    assert.deepEqual(fixture.composition.readAudit(), committedAudit);
  } finally { await fixture.close(); }
});

test('candidateAppoint retry reuses its receipt without adding a candidate roster projection', async () => {
  const fixture = await createIdentityAdminHttpFixture({ optIn: true });
  try {
    const vicePresident = await signIn(fixture.baseUrl, 'vice-president');
    const appoint = () => fetch(`${fixture.baseUrl}${paths.operations}`, {
      method: 'POST', headers: { cookie: vicePresident.cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ operation: 'candidateAppoint' }),
    });
    const first = await appoint();
    noStore(first);
    assert.equal(first.status, 200);
    assert.deepEqual(await first.json(), { status: 'committed', operation: 'candidateAppoint' });
    const committedAudit = fixture.composition.readAudit();
    assert.equal(committedAudit.length, 1);
    assert.equal(committedAudit[0].action, 'candidateAppoint');

    const retry = await appoint();
    noStore(retry);
    assert.equal(retry.status, 200);
    assert.deepEqual(await retry.json(), { status: 'committed', operation: 'candidateAppoint' });
    const roster = await fetch(`${fixture.baseUrl}${paths.roster}`, { headers: { cookie: vicePresident.cookie } });
    noStore(roster);
    assert.equal(roster.status, 200);
    assert.equal((await roster.json()).items.some(item => item.nickname === 'Synthetic Candidate Target'), false);
    assert.deepEqual(fixture.composition.readAudit(), committedAudit);
  } finally { await fixture.close(); }
});

test('siteAdminAppoint retry reuses its receipt and a revoked actor cannot replay', async () => {
  const fixture = await createIdentityAdminHttpFixture({ optIn: true });
  try {
    const president = await signIn(fixture.baseUrl, 'president');
    const appoint = () => fetch(`${fixture.baseUrl}${paths.operations}`, {
      method: 'POST', headers: { cookie: president.cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ operation: 'siteAdminAppoint' }),
    });
    const first = await appoint();
    noStore(first);
    assert.equal(first.status, 200);
    assert.deepEqual(await first.json(), { status: 'committed', operation: 'siteAdminAppoint' });
    const committedAudit = fixture.composition.readAudit();
    assert.equal(committedAudit.length, 1);
    assert.equal(committedAudit[0].action, 'siteAdminAppoint');
    assert.equal(committedAudit[0].evidenceKind, 'site-admin-recipient-confirmed');

    const retry = await appoint();
    noStore(retry);
    assert.equal(retry.status, 200);
    assert.deepEqual(await retry.json(), { status: 'committed', operation: 'siteAdminAppoint' });
    assert.deepEqual(fixture.composition.readAudit(), committedAudit);

    fixture.composition.revokePrincipal('president');
    const revokedRetry = await appoint();
    noStore(revokedRetry);
    assert.equal(revokedRetry.status, 401);
    assert.deepEqual(await revokedRetry.json(), { error: 'unauthorized' });
    assert.deepEqual(fixture.composition.readAudit(), committedAudit);
  } finally { await fixture.close(); }
});

test('protected local routes fail closed without a valid session and return no-store errors', async () => {
  const fixture = await createIdentityAdminHttpFixture({ optIn: true });
  try {
    for (const [url, init] of [
      [`${fixture.baseUrl}${paths.roster}`, {}],
      [`${fixture.baseUrl}${paths.operations}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ operation: 'memberAdmit' }) }],
    ]) {
      const response = await fetch(url, init);
      noStore(response);
      assert.equal(response.status, 401);
      const body = await response.json();
      assert.deepEqual(Object.keys(body), ['error']);
    }
  } finally { await fixture.close(); }
});

test('local synthetic session and operation route methods are constrained', async () => {
  const fixture = await createIdentityAdminHttpFixture({ optIn: true });
  try {
    for (const [url, method, allow] of [
      [`${fixture.baseUrl}${paths.roster}`, 'POST', 'GET'],
      [`${fixture.baseUrl}${paths.operations}`, 'GET', 'POST'],
    ]) {
      const response = await fetch(url, { method });
      noStore(response);
      assert.equal(response.status, 405);
      assert.equal(response.headers.get('allow'), allow);
    }
  } finally { await fixture.close(); }
});

test('local synthetic sessions expire server-side even when a client keeps the cookie', async () => {
  let now = 1000;
  const fixture = await createIdentityAdminHttpFixture({ optIn: true, now: () => now });
  try {
    const president = await signIn(fixture.baseUrl, 'president');
    assert.equal(president.response.status, 200);
    const active = await fetch(`${fixture.baseUrl}${paths.session}`, { headers: { cookie: president.cookie } });
    assert.equal(active.status, 200);
    now += 10 * 60 * 1000 + 1;
    const expired = await fetch(`${fixture.baseUrl}${paths.session}`, { headers: { cookie: president.cookie } });
    noStore(expired);
    assert.equal(expired.status, 401);
  } finally { await fixture.close(); }
});
