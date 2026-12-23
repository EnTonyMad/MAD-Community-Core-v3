import { mkdtemp, rm, writeFile, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OPERATOR_PIN, verifyPinnedSourceBytes } from './historical-archive-owner-guard.mjs';

export function isPinnedSnapshotApiMetadata(body) {
  return body?.path === OPERATOR_PIN.sourcePath
    && body?.sha === OPERATOR_PIN.sourceBlob
    && body?.size === OPERATOR_PIN.sourceSize
    && body?.encoding === 'base64'
    && typeof body?.content === 'string';
}

export async function fetchAndStorePinnedSnapshot(token, outputFile, fetchImpl = fetch) {
  if (typeof token !== 'string' || token.length === 0) throw new Error('source read unavailable');
  if (typeof outputFile !== 'string' || outputFile.length === 0) throw new Error('output unavailable');
  const encodedPath = OPERATOR_PIN.sourcePath.split('/').map(encodeURIComponent).join('/');
  const url = `https://api.github.com/repos/${OPERATOR_PIN.sourceRepository}/contents/${encodedPath}?ref=${OPERATOR_PIN.sourceCommit}`;
  const response = await fetchImpl(url, {
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${token}`,
      'x-github-api-version': '2022-11-28',
    },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error('source read unavailable');
  const body = await response.json();
  if (!isPinnedSnapshotApiMetadata(body)) throw new Error('source pin mismatch');
  const content = body.content.replace(/\s/g, '');
  const bytes = Buffer.from(content, 'base64');
  if (bytes.toString('base64') !== content || !(await verifyPinnedSourceBytes(bytes))) {
    throw new Error('source bytes mismatch');
  }

  const directory = await mkdtemp(join(process.env.RUNNER_TEMP || tmpdir(), 'mad22-pinned-source-'));
  const filePath = join(directory, 'snapshot.json');
  try {
    await appendFile(outputFile, `snapshot_path=${filePath}\n`);
    await writeFile(filePath, bytes, { flag: 'wx', mode: 0o600 });
    return filePath;
  } catch {
    await rm(directory, { recursive: true, force: true });
    throw new Error('source temp write failed');
  }
}

if (process.argv[1] && new URL(import.meta.url).pathname === process.argv[1]) {
  try {
    if (!process.env.GITHUB_OUTPUT) throw new Error('output unavailable');
    await fetchAndStorePinnedSnapshot(process.env.MAD22_SOURCE_READ_TOKEN, process.env.GITHUB_OUTPUT);
    process.stdout.write('pinned_source_verified=true\n');
  } catch {
    process.stderr.write('pinned_source_verified=false\n');
    process.exitCode = 1;
  }
}
