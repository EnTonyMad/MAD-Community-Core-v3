import { mkdtemp, rm, writeFile, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OPERATOR_PIN, verifyPinnedSourceBytes } from './historical-archive-owner-guard.mjs';

export async function fetchAndStorePinnedSnapshot(token, outputFile, fetchImpl = fetch, pin = OPERATOR_PIN) {
  if (typeof token !== 'string' || token.length === 0) throw Object.assign(new Error('source read unavailable'), { safeReason: 'missing_token' });
  if (typeof outputFile !== 'string' || outputFile.length === 0) throw Object.assign(new Error('output unavailable'), { safeReason: 'missing_output' });
  const encodedPath = pin.sourcePath.split('/').map(encodeURIComponent).join('/');
  const url = `https://api.github.com/repos/${pin.sourceRepository}/contents/${encodedPath}?ref=${pin.sourceCommit}`;
  let response;
  try {
    response = await fetchImpl(url, {
      headers: {
        accept: 'application/vnd.github.raw+json',
        authorization: `Bearer ${token}`,
        'x-github-api-version': '2022-11-28',
      },
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
    });
  } catch (error) {
    const safeReason = error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 'timeout' : 'network_error';
    throw Object.assign(new Error('source read unavailable'), { safeReason });
  }
  if (!response.ok) {
    const status = Number.isInteger(response.status) && response.status >= 100 && response.status <= 599
      ? `http_${response.status}`
      : 'http_error';
    throw Object.assign(new Error('source read unavailable'), { safeReason: status });
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!(await verifyPinnedSourceBytes(bytes, pin))) {
    throw Object.assign(new Error('source bytes mismatch'), { safeReason: 'bytes_mismatch' });
  }

  const directory = await mkdtemp(join(process.env.RUNNER_TEMP || tmpdir(), 'mad22-pinned-source-'));
  const filePath = join(directory, 'snapshot.json');
  try {
    await appendFile(outputFile, `snapshot_path=${filePath}\n`);
    await writeFile(filePath, bytes, { flag: 'wx', mode: 0o600 });
    return filePath;
  } catch {
    await rm(directory, { recursive: true, force: true });
    throw Object.assign(new Error('source temp write failed'), { safeReason: 'temp_write_failed' });
  }
}

if (process.argv[1] && new URL(import.meta.url).pathname === process.argv[1]) {
  try {
    if (!process.env.GITHUB_OUTPUT) throw Object.assign(new Error('output unavailable'), { safeReason: 'missing_output' });
    await fetchAndStorePinnedSnapshot(process.env.MAD22_SOURCE_READ_TOKEN, process.env.GITHUB_OUTPUT);
    process.stdout.write('pinned_source_verified=true\n');
  } catch (error) {
    const raw = typeof error?.safeReason === 'string' ? error.safeReason : '';
    const safeReason = /^(missing_token|missing_output|timeout|network_error|http_error|http_[1-5][0-9]{2}|bytes_mismatch|temp_write_failed)$/.test(raw)
      ? raw
      : 'unknown';
    process.stderr.write(`pinned_source_verified=false reason=${safeReason}\n`);
    process.exitCode = 1;
  }
}
