import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const workerPath = fileURLToPath(new URL('./support/persistence/unified-import-http-process-worker.mjs', import.meta.url));
const expected = Object.freeze({
  seed: { revision: 'match-r1', result: 'win', kills: 18, matches: 1, contributionRevision: 'match-r1', contributionRows: 10 },
  pending: { revision: 'match-r2', result: 'win', kills: null, matches: 0, contributionRevision: 'match-r1', contributionRows: 10 },
  recovered: { revision: 'match-r2', result: 'win', kills: 21, matches: 1, contributionRevision: 'match-r2', contributionRows: 10 },
});

async function startProcess(databasePath, mode) {
  const child = spawn(process.execPath, [workerPath, databasePath, mode], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const ready = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`worker ${mode} did not become ready: ${stderr}`)), 10_000);
    const readLine = () => {
      const newline = stdout.indexOf('\n');
      if (newline < 0) return;
      clearTimeout(timer);
      child.stdout.off('data', readLine);
      try { resolve(JSON.parse(stdout.slice(0, newline))); } catch (error) { reject(error); }
    };
    child.stdout.on('data', readLine);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', code => {
      if (code !== null) { clearTimeout(timer); reject(new Error(`worker ${mode} exited ${code} before readiness: ${stderr}`)); }
    });
  });
  return {
    child,
    ready,
    async stop(signal = 'SIGKILL') {
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.kill(signal);
      await new Promise(resolve => child.once('exit', resolve));
    },
    get stderr() { return stderr; },
  };
}

async function readCycle(url) {
  const listResponse = await fetch(new URL('/api/matches?limit=10', url));
  assert.equal(listResponse.status, 200);
  const list = await listResponse.json();
  assert.equal(list.items.length, 1);
  const cardResponse = await fetch(new URL(`/api/matches/${encodeURIComponent(list.items[0].cardRef)}`, url));
  assert.equal(cardResponse.status, 200);
  const card = await cardResponse.json();
  const player = card.participants.find(row => row.profileRef);
  assert.ok(player?.profileRef);
  const profileResponse = await fetch(new URL(`/api/matches/profiles/${encodeURIComponent(player.profileRef)}?period=all`, url));
  assert.equal(profileResponse.status, 200);
  const profile = await profileResponse.json();
  return { list: list.items[0], card, profile };
}

function assertReadState(read, state) {
  assert.equal(read.list.revision, state.revision);
  assert.equal(read.list.result, state.result);
  assert.equal(read.card.revision, state.revision);
  assert.equal(read.profile.statistics?.kills ?? null, state.kills);
  assert.equal(read.profile.statistics?.matches ?? 0, state.matches);
  assert.deepEqual(read.profile.history?.map(row => row.result), [state.result]);
}

test('separate OS processes recover the transactional import→outbox→contribution→HTTP read cycle', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mad-persistence-composition-'));
  const databasePath = path.join(directory, 'synthetic-only.sqlite');
  const processes = new Set();
  t.after(async () => {
    await Promise.all([...processes].map(worker => worker.stop('SIGKILL')));
    await rm(directory, { recursive: true, force: true });
  });

  const seed = await startProcess(databasePath, 'seed');
  processes.add(seed);
  assert.deepEqual(seed.ready.importTrace, ['accepted', 'replay']);
  assert.deepEqual(seed.ready.outboxTrace.map(row => row.outcome), ['delivered']);
  assert.equal(seed.ready.manifest.receipts, 1);
  assert.equal(seed.ready.manifest.canonical, 1);
  assert.equal(seed.ready.manifest.contributions, expected.seed.contributionRows);
  assert.ok(seed.ready.contributions.every(row => row.revision === expected.seed.contributionRevision));
  assertReadState(await readCycle(seed.ready.url), expected.seed);

  // SIGKILL ensures the next stage observes persisted state after a real process exit.
  await seed.stop('SIGKILL');
  const corrected = await startProcess(databasePath, 'correct-pending');
  processes.add(corrected);
  assert.deepEqual(corrected.ready.importTrace, ['restored', 'accepted']);
  assert.deepEqual(corrected.ready.outboxTrace, []);
  assert.equal(corrected.ready.manifest.receipts, 2);
  assert.deepEqual(corrected.ready.outbox.map(row => row.state), ['delivered', 'pending']);
  assert.equal(corrected.ready.manifest.contributions, expected.pending.contributionRows);
  assert.ok(corrected.ready.contributions.every(row => row.revision === expected.pending.contributionRevision));
  assertReadState(await readCycle(corrected.ready.url), expected.pending);

  await corrected.stop('SIGKILL');
  const recovered = await startProcess(databasePath, 'recover-replay');
  processes.add(recovered);
  assert.deepEqual(recovered.ready.importTrace, ['restored', 'replay']);
  assert.deepEqual(recovered.ready.outboxTrace.map(row => row.outcome), ['delivered']);
  assert.equal(recovered.ready.manifest.receipts, 2, 'replaying the committed revision creates no additional receipt');
  assert.equal(recovered.ready.manifest.canonical, 1);
  assert.equal(recovered.ready.manifest.contributions, expected.recovered.contributionRows, 'replacement keeps one contribution generation, not two');
  assert.ok(recovered.ready.contributions.every(row => row.revision === expected.recovered.contributionRevision));
  assert.deepEqual(recovered.ready.outbox.map(row => row.state), ['delivered', 'delivered']);
  assertReadState(await readCycle(recovered.ready.url), expected.recovered);

  const visible = JSON.stringify(await readCycle(recovered.ready.url));
  for (const internal of ['match-stable-opaque-unified', 'person-a', 'source-approved-synthetic', 'payloadDigest', 'sha256:', 'evidence:']) {
    assert.equal(visible.includes(internal), false, `HTTP read projection leaked ${internal}`);
  }
  await recovered.stop('SIGKILL');
});
