import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SYNTHETIC_IDENTITY_HTTP_PATHS as paths } from '../tools/identity-admin/local-http-contract.mjs';

async function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const done = once(child, 'exit');
  child.kill('SIGKILL');
  await done;
}

async function start(filename) {
  const child = fork(new URL('./support/identity-admin-process.mjs', import.meta.url), [filename]);
  const [base] = await Promise.race([
    once(child, 'message'),
    once(child, 'exit').then(([code]) => { throw new Error(`identity fixture exited: ${code}`); }),
  ]);
  async function request(path, { body, cookie } = {}) {
    const response = await fetch(base + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        ...(body ? { 'content-type': 'application/json' } : {}),
        ...(cookie ? { cookie } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    assert.match(response.headers.get('cache-control'), /no-store/);
    return { status: response.status, cookie: response.headers.get('set-cookie')?.split(';', 1)[0], body: await response.json() };
  }
  const signIn = (assertion, provider = 'steam') => request(paths.session, { body: { provider, assertion } });
  const audit = async () => {
    const reply = once(child, 'message');
    child.send('audit');
    const [events] = await reply;
    return events;
  };
  return { child, request, signIn, audit };
}

test('identity owner rolls back failed writes and retains removal, revoked access and audit across process death', { timeout: 15000 }, async () => {
  const folder = await mkdtemp(join(tmpdir(), 'mad-identity-'));
  const filename = join(folder, 'owner.sqlite');
  let run;
  try {
    run = await start(filename);
    const president = await run.signIn('stub-president');
    const member = await run.signIn('stub-removal-target');
    const warden = await run.signIn('stub-warden', 'alternative');
    assert.equal(president.status, 200);
    assert.equal(member.status, 200);
    assert.equal(warden.status, 200);
    assert.equal((await run.signIn('stub-unlinked')).status, 403);
    assert.equal((await run.signIn('synthetic-president')).status, 403);
    const remove = cookie => run.request(paths.operations, { cookie, body: { operation: 'memberRemove' } });
    assert.equal((await remove(warden.cookie)).status, 403);
    assert.equal((await run.request(paths.roster, { cookie: member.cookie })).status, 200);

    const inject = new DatabaseSync(filename);
    try {
      inject.exec("CREATE TRIGGER reject_commit BEFORE UPDATE ON synthetic_identity_state BEGIN SELECT RAISE(ABORT, 'fixture failure'); END;");
      assert.equal((await remove(president.cookie)).status, 403);
      assert.deepEqual(await run.audit(), []);
      assert.equal((await run.request(paths.roster, { cookie: member.cookie })).status, 200);
      await stop(run.child);
      inject.exec('DROP TRIGGER reject_commit');
    } finally { inject.close(); }

    run = await start(filename);
    const restoredMember = await run.signIn('stub-removal-target');
    assert.equal(restoredMember.status, 200);
    assert.deepEqual(await run.audit(), []);
    const restoredPresident = await run.signIn('stub-president');
    assert.equal((await remove(restoredPresident.cookie)).status, 200);
    assert.equal((await remove(restoredPresident.cookie)).status, 200);
    assert.equal((await run.request(paths.roster, { cookie: restoredMember.cookie })).status, 401);
    const committedAudit = await run.audit();
    assert.equal(committedAudit.length, 1);
    assert.equal(committedAudit[0].evidenceKind, 'leadership-vote-confirmed');
    assert.equal(committedAudit[0].afterAccessRevision, 'access-r2');
    assert.equal(committedAudit[0].afterCommunityRevision, 'community-r2');
    await stop(run.child);

    run = await start(filename);
    assert.equal((await run.request(paths.roster, { cookie: restoredMember.cookie })).status, 401);
    assert.equal((await run.signIn('stub-removal-target')).status, 403);
    assert.equal((await run.request(paths.session, { body: { fixtureId: 'removal-target-member' } })).status, 403);
    const nextPresident = await run.signIn('stub-president');
    assert.equal((await run.request(paths.operations, { cookie: nextPresident.cookie, body: { operation: 'memberRemove' } })).status, 200);
    const roster = await run.request(paths.roster, { cookie: nextPresident.cookie });
    assert.equal(roster.status, 200);
    assert.equal(roster.body.items.some(item => item.nickname === 'Synthetic Removal Target'), false);
    assert.deepEqual(await run.audit(), committedAudit);
  } finally {
    await stop(run?.child);
    await rm(folder, { recursive: true, force: true });
  }
});

test('memberAdmit retry after isolated restart reuses its committed command receipt', { timeout: 15000 }, async () => {
  const folder = await mkdtemp(join(tmpdir(), 'mad-identity-admit-'));
  const filename = join(folder, 'owner.sqlite');
  let run;
  try {
    run = await start(filename);
    const president = await run.signIn('stub-president');
    assert.equal(president.status, 200);
    const first = await run.request(paths.operations, { cookie: president.cookie, body: { operation: 'memberAdmit' } });
    assert.equal(first.status, 200);
    assert.deepEqual(first.body, { status: 'committed', operation: 'memberAdmit' });
    const committedAudit = await run.audit();
    assert.equal(committedAudit.length, 1);
    assert.equal(committedAudit[0].action, 'memberAdmit');
    await stop(run.child);

    run = await start(filename);
    const restoredPresident = await run.signIn('stub-president');
    assert.equal(restoredPresident.status, 200);
    const retry = await run.request(paths.operations, { cookie: restoredPresident.cookie, body: { operation: 'memberAdmit' } });
    assert.equal(retry.status, 200);
    assert.deepEqual(retry.body, { status: 'committed', operation: 'memberAdmit' });
    const roster = await run.request(paths.roster, { cookie: restoredPresident.cookie });
    assert.equal(roster.status, 200);
    assert.equal(roster.body.items.filter(item => item.nickname === 'Synthetic Admission Target').length, 1);
    assert.deepEqual(await run.audit(), committedAudit);
  } finally {
    await stop(run?.child);
    await rm(folder, { recursive: true, force: true });
  }
});

test('siteAdminAppoint retry after isolated restart reuses its receipt without a second audit', { timeout: 15000 }, async () => {
  const folder = await mkdtemp(join(tmpdir(), 'mad-identity-site-admin-'));
  const filename = join(folder, 'owner.sqlite');
  let run;
  const storedRecipient = () => {
    const db = new DatabaseSync(filename);
    try {
      const { snapshot } = db.prepare('SELECT snapshot FROM synthetic_identity_state WHERE id = 1').get();
      const state = JSON.parse(snapshot);
      return state.people.find(([id]) => id === 'person:synthetic-vp')?.[1];
    } finally { db.close(); }
  };
  try {
    run = await start(filename);
    const president = await run.signIn('stub-president');
    assert.equal(president.status, 200);
    const first = await run.request(paths.operations, { cookie: president.cookie, body: { operation: 'siteAdminAppoint' } });
    assert.equal(first.status, 200);
    assert.deepEqual(first.body, { status: 'committed', operation: 'siteAdminAppoint' });
    const committedAudit = await run.audit();
    assert.equal(committedAudit.length, 1);
    assert.equal(committedAudit[0].evidenceKind, 'site-admin-recipient-confirmed');
    assert.equal(storedRecipient().siteAdministrator, true);
    assert.equal(storedRecipient().role.value, 'Vice-President');
    await stop(run.child);

    run = await start(filename);
    const restoredPresident = await run.signIn('stub-president');
    assert.equal(restoredPresident.status, 200);
    const retry = await run.request(paths.operations, { cookie: restoredPresident.cookie, body: { operation: 'siteAdminAppoint' } });
    assert.equal(retry.status, 200);
    assert.deepEqual(retry.body, { status: 'committed', operation: 'siteAdminAppoint' });
    assert.equal(storedRecipient().siteAdministrator, true);
    assert.equal(storedRecipient().role.value, 'Vice-President');
    assert.deepEqual(await run.audit(), committedAudit);
  } finally {
    await stop(run?.child);
    await rm(folder, { recursive: true, force: true });
  }
});
