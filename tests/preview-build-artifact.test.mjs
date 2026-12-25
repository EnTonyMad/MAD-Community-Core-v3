import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const script = new URL('../tools/preview-build-artifact.mjs', import.meta.url);
const identity = ['12345', 'a'.repeat(40), '2026-12-21T19:07:00Z'];

function run(mode, root, values = identity) {
  return spawnSync(process.execPath, [script.pathname, mode, root, ...values], { encoding: 'utf8' });
}

test('Preview build artifact is sealed and rechecked against same-run SHA, date and file inventory', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'mad-preview-artifact-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'dist'));
  await writeFile(path.join(root, 'dist', 'index.html'), '<html>synthetic</html>');
  await writeFile(path.join(root, 'dist', 'app.js'), 'synthetic asset');

  const sealed = run('seal', root);
  assert.equal(sealed.status, 0, sealed.stderr);
  assert.equal(run('verify', root).status, 0);
  assert.notEqual(run('verify', root, ['12346', ...identity.slice(1)]).status, 0, 'a different workflow run must fail closed');
  assert.notEqual(run('verify', root, [identity[0], 'b'.repeat(40), identity[2]]).status, 0, 'a different source SHA must fail closed');
  await writeFile(path.join(root, 'dist', 'app.js'), 'changed asset');
  assert.notEqual(run('verify', root).status, 0, 'a changed public asset must fail integrity verification');
});
