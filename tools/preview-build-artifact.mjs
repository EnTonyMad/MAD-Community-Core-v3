import { createHash } from 'node:crypto';
import { readdir, readFile, lstat, writeFile } from 'node:fs/promises';
import path from 'node:path';

const manifestName = 'mad-preview-build-manifest.json';

async function filesUnder(root, relative = '') {
  const output = [];
  for (const entry of await readdir(path.join(root, relative), { withFileTypes: true })) {
    const child = path.posix.join(relative.split(path.sep).join('/'), entry.name);
    const fullPath = path.join(root, child);
    const info = await lstat(fullPath);
    if (info.isSymbolicLink()) throw new Error('Preview artifact cannot contain symbolic links.');
    if (info.isDirectory()) output.push(...await filesUnder(root, child));
    else if (info.isFile()) output.push(child.split(path.sep).join('/'));
    else throw new Error('Preview artifact contains an unsupported filesystem entry.');
  }
  return output.sort();
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

async function seal(root, { runId, buildSha, buildDate }) {
  if (!/^\d+$/.test(runId) || !/^[0-9a-f]{40}$/i.test(buildSha)
    || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(buildDate)) {
    throw new Error('Preview artifact identity is invalid.');
  }
  const files = [];
  for (const name of (await filesUnder(root)).filter(name => name !== manifestName)) {
    files.push({ path: name, sha256: sha256(await readFile(path.join(root, name))) });
  }
  if (!files.some(file => file.path === 'dist/index.html')) throw new Error('Preview artifact is missing dist/index.html.');
  const manifest = { schema: 1, runId, buildSha: buildSha.toLowerCase(), buildDate, files };
  await writeFile(path.join(root, manifestName), `${JSON.stringify(manifest)}\n`, { flag: 'wx' });
  return manifest;
}

async function verify(root, expected) {
  const manifest = JSON.parse(await readFile(path.join(root, manifestName), 'utf8'));
  if (manifest.schema !== 1 || manifest.runId !== expected.runId
    || manifest.buildSha !== expected.buildSha.toLowerCase() || manifest.buildDate !== expected.buildDate
    || !Array.isArray(manifest.files) || manifest.files.length === 0) {
    throw new Error('Preview artifact does not match the exact workflow run and build identity.');
  }
  const listed = new Set();
  for (const file of manifest.files) {
    if (!file || typeof file.path !== 'string' || !/^[0-9a-f]{64}$/.test(file.sha256)
      || file.path.startsWith('/') || file.path.split('/').some(part => !part || part === '.' || part === '..')
      || listed.has(file.path)) throw new Error('Preview artifact manifest is invalid.');
    listed.add(file.path);
    const actual = await readFile(path.join(root, file.path));
    if (sha256(actual) !== file.sha256) throw new Error('Preview artifact file integrity check failed.');
  }
  const actualFiles = (await filesUnder(root)).filter(name => name !== manifestName);
  if (actualFiles.length !== listed.size || actualFiles.some(name => !listed.has(name)) || !listed.has('dist/index.html')) {
    throw new Error('Preview artifact file inventory does not match its manifest.');
  }
  return manifest;
}

const [mode, root, runId, buildSha, buildDate] = process.argv.slice(2);
try {
  if (mode === 'seal') await seal(root, { runId, buildSha, buildDate });
  else if (mode === 'verify') await verify(root, { runId, buildSha, buildDate });
  else throw new Error('Use seal or verify.');
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
