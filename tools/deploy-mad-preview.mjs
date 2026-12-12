import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workerName = 'mad-30-preview';
const expectedRepository = 'EnTonyMad/MAD-Community-Core-v3';
const expectedBranch = 'feat/mad-03-3-connected-matches';
const expectedPr = 39;

export function shouldBootstrapWorker(workerAbsent, bootstrapEnabled) {
  if (typeof workerAbsent !== 'boolean') throw new Error('Preview Worker existence could not be established.');
  if (workerAbsent && bootstrapEnabled !== true) throw new Error('Preview Worker is absent; explicit bootstrap is required.');
  return workerAbsent;
}

export function assertPreviewBindings(version) {
  const bindings = version?.resources?.bindings;
  if (!Array.isArray(bindings) || bindings.length !== 1 || bindings[0]?.type !== 'assets' || bindings[0]?.name !== 'ASSETS') {
    throw new Error('The Preview version is not isolated to exactly the ASSETS binding; deployment stopped.');
  }
}

export function assertBootstrapBindings(version) {
  const bindings = version?.resources?.bindings;
  if (!Array.isArray(bindings) || bindings.length !== 0) {
    throw new Error('The bootstrap placeholder has unexpected bindings; deployment stopped.');
  }
}

export function classifyStableVersion(version) {
  const bindings = version?.resources?.bindings;
  if (!Array.isArray(bindings)) throw new Error('The existing stable Preview version bindings could not be inspected.');
  if (bindings.length === 0) return 'bootstrap';
  assertPreviewBindings(version);
  return 'assets';
}

function assertStablePreviewUrl(baseUrl) {
  let url;
  try { url = new URL(baseUrl); } catch { throw new Error('The stable mad-30-preview HTTPS host is invalid.'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.pathname !== '/' || url.search || url.hash
    || !new RegExp(`^${workerName}\\.[a-z0-9-]+\\.workers\\.dev$`, 'i').test(url.hostname)) {
    throw new Error('Bootstrap smoke requires the stable mad-30-preview HTTPS host.');
  }
}

export function assertBootstrapSmoke(baseUrl, response) {
  assertStablePreviewUrl(baseUrl);
  const headers = response?.headers;
  if (response?.status !== 503 || response.body !== 'MAD Preview bootstrap placeholder; not ready'
    || headers?.get('x-mad-preview-state') !== 'bootstrap-placeholder'
    || !/^text\/plain(?:;|$)/i.test(headers?.get('content-type') ?? '')
    || headers?.get('x-content-type-options') !== 'nosniff'
    || !/noindex,\s*nofollow,\s*noarchive/i.test(headers?.get('x-robots-tag') ?? '')
    || !/private/i.test(headers?.get('cache-control') ?? '')
    || !/no-store/i.test(headers?.get('cache-control') ?? '')
    || headers?.has('location')) {
    throw new Error('Stable bootstrap smoke did not return the expected bootstrap marker, headers, and body.');
  }
}

export function assertCandidatePreviewUrl(candidateUrl, stableUrl) {
  assertStablePreviewUrl(stableUrl);
  let candidate;
  try { candidate = new URL(candidateUrl); } catch { throw new Error('Cloudflare candidate Preview URL is invalid.'); }
  const deploymentPrefix = candidate.hostname.split(`-${workerName}.`)[0];
  if (candidate.protocol !== 'https:' || candidate.username || candidate.password || candidate.port
    || candidate.pathname !== '/' || candidate.search || candidate.hash
    || !/^[a-f0-9]{8,}$/i.test(deploymentPrefix ?? '')
    || stableUrlFromVersionUrl(candidateUrl) !== new URL(stableUrl).origin) {
    throw new Error('Cloudflare candidate Preview URL is not a version URL for the exact stable mad-30-preview host.');
  }
}

export function assertPreviewRobotsHeader(baseUrl, headers, { candidateStableUrl } = {}) {
  const value = headers?.get('x-robots-tag') ?? '';
  if (candidateStableUrl !== undefined) {
    assertCandidatePreviewUrl(baseUrl, candidateStableUrl);
    if (!/^noindex$/i.test(value.trim())) {
      throw new Error('Cloudflare candidate Preview must return X-Robots-Tag: noindex.');
    }
    return;
  }
  if (!/noindex,\s*nofollow,\s*noarchive/i.test(value)) {
    throw new Error('Preview X-Robots-Tag must include noindex, nofollow, and noarchive.');
  }
}

export function parseVersionsList(output) {
  let versions;
  try { versions = JSON.parse(output); } catch { throw new Error('Wrangler versions list did not return valid JSON.'); }
  if (!Array.isArray(versions) || versions.some(version => typeof version?.id !== 'string')) {
    throw new Error('Wrangler versions list did not return the documented version array.');
  }
  return versions;
}

export function parseVersionUploadOutput(output) {
  let records;
  try { records = output.trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line)); }
  catch { throw new Error('Wrangler structured upload output was not valid JSON Lines.'); }
  const uploaded = records.findLast(record => record?.type === 'version-upload');
  if (!uploaded || typeof uploaded.version_id !== 'string' || typeof uploaded.preview_url !== 'string') {
    throw new Error('Wrangler did not return a candidate version ID and preview URL.');
  }
  return uploaded;
}

export function parseVersionView(output, expectedId) {
  let version;
  try { version = JSON.parse(output); } catch { throw new Error('Wrangler versions view did not return valid JSON.'); }
  if (version?.id !== expectedId || !Array.isArray(version?.resources?.bindings)) {
    throw new Error('Wrangler versions view did not return the requested version and its bindings.');
  }
  return version;
}

export function selectStableVersion(deployments) {
  if (!Array.isArray(deployments)) throw new Error('Preview Worker deployment history is unavailable.');
  if (deployments.length === 0) return null;
  if (deployments.some(deployment => !Number.isFinite(Date.parse(deployment?.created_on)) || !Array.isArray(deployment?.versions))) {
    throw new Error('Preview Worker deployment history has an unsupported shape.');
  }
  const latest = [...deployments].sort((a, b) => String(b.created_on).localeCompare(String(a.created_on)))[0];
  const active = latest?.versions?.filter(version => version.percentage > 0) ?? [];
  if (active.length !== 1 || active[0]?.percentage !== 100 || typeof active[0]?.version_id !== 'string') {
    throw new Error('No single 100% stable Preview version exists; deployment stopped.');
  }
  return active[0].version_id;
}

export function parseWorkerPresence(status, body) {
  if (status === 404) {
    if (body?.success === false && Array.isArray(body.errors)
      && body.errors.some(error => [10007, 10090].includes(error.code))) return true;
    throw new Error('Cloudflare returned an unrecognized 404 for the Preview Worker; deployment stopped.');
  }
  if (status !== 200 || body?.success !== true || !body.result || typeof body.result !== 'object') {
    throw new Error('Cloudflare Worker existence check failed; deployment stopped.');
  }
  return false;
}

export async function promoteAfterSmoke({ candidate, previous, smokeCandidate, verifyFreshHead, promote, smokeStable, rollback }) {
  await smokeCandidate(candidate);
  await verifyFreshHead();
  try {
    await promote(candidate.versionId);
    await smokeStable(candidate);
  } catch {
    try {
      await rollback(previous.versionId);
      await smokeStable(previous);
    } catch {
      throw new Error('Promotion failed and rollback could not be verified; inspect mad-30-preview before retrying.');
    }
    throw new Error('Candidate promotion failed; the recorded previous version was restored and its smoke passed.');
  }
}

function requireValue(value, message) {
  if (!value) throw new Error(message);
  return value;
}

function runWrangler(args, env) {
  try {
    return execFileSync('npx', ['wrangler', ...args], {
      cwd: root, encoding: 'utf8', env, timeout: 120_000, maxBuffer: 8 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    throw new Error(`Wrangler ${args.slice(0, 2).join(' ')} failed; command output is suppressed to protect environment values.`);
  }
}

function readJsonOutput(output, label) {
  try { return JSON.parse(output); } catch { throw new Error(`${label} did not return valid JSON.`); }
}

export function assertCurrentPullRequest({ expectedSha, checkedOutSha, repository, event, current }) {
  if (repository !== expectedRepository || checkedOutSha !== expectedSha
    || event?.pull_request?.number !== expectedPr || event.pull_request.head.ref !== expectedBranch
    || event.pull_request.head.repo?.full_name !== repository || event.pull_request.base.ref !== 'main'
    || event.pull_request.head.sha !== expectedSha || current?.state !== 'open'
    || current.head?.ref !== expectedBranch || current.head?.sha !== expectedSha
    || current.head?.repo?.full_name !== repository) {
    throw new Error('PR #39 is stale or changed; the exact approved same-repository SHA is required.');
  }
}

async function workerIsAbsent(accountId, token) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/workers/services/${encodeURIComponent(workerName)}`;
  let response;
  try {
    response = await fetch(url, { headers: { authorization: `Bearer ${token}`, accept: 'application/json' } });
  } catch {
    throw new Error('Could not verify whether the isolated Preview Worker exists; deployment stopped.');
  }
  let body;
  try { body = await response.json(); } catch { throw new Error('Cloudflare Worker existence check returned invalid JSON.'); }
  return parseWorkerPresence(response.status, body);
}

function versionView(versionId, env) {
  const output = runWrangler(['versions', 'view', versionId, '--config', 'wrangler.preview.toml', '--name', workerName, '--json'], env);
  return parseVersionView(output, versionId);
}

function latestStableVersion(env) {
  const deployments = readJsonOutput(runWrangler(['deployments', 'list', '--config', 'wrangler.preview.toml', '--name', workerName, '--json'], env), 'Preview deployment history');
  return selectStableVersion(deployments);
}

function smokeBootstrap(baseUrl) {
  const response = request(`${baseUrl}/`, 503);
  assertBootstrapSmoke(baseUrl, response);
}

export function stableUrlFromVersionUrl(versionUrl) {
  const url = new URL(versionUrl);
  const marker = `-${workerName}.`;
  const index = url.hostname.indexOf(marker);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || index <= 0
    || !url.hostname.endsWith('.workers.dev') || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Cloudflare did not return the expected public mad-30-preview Version URL.');
  }
  url.hostname = `${workerName}${url.hostname.slice(index + marker.length - 1)}`;
  assertStablePreviewUrl(url.origin);
  return url.origin;
}

function request(url, expectedStatus = 200, extraHeaders = []) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'mad-preview-smoke-'));
  const bodyPath = path.join(directory, 'body');
  const headersPath = path.join(directory, 'headers');
  try {
    const status = execFileSync('curl', [
      '--silent', '--show-error', '--max-time', '20', '--connect-timeout', '10',
      '--output', bodyPath, '--dump-header', headersPath, '--write-out', '%{http_code}',
      ...extraHeaders.flatMap(header => ['--header', header]), url,
    ], { encoding: 'utf8', timeout: 25_000, stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: process.env.PATH, HOME: os.tmpdir() } });
    const code = Number(status.trim());
    const body = readFileSync(bodyPath, 'utf8');
    const blocks = readFileSync(headersPath, 'utf8').trim().split(/\r?\n\r?\n/);
    const headers = new Headers(blocks.at(-1)?.split(/\r?\n/).slice(1).reduce((result, line) => {
      const colon = line.indexOf(':');
      if (colon > 0) result.push([line.slice(0, colon).trim(), line.slice(colon + 1).trim()]);
      return result;
    }, []));
    if (code !== expectedStatus) throw new Error(`HTTP smoke expected ${expectedStatus} and received ${code} for ${new URL(url).pathname}.`);
    return { body, headers, status: code };
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('HTTP smoke')) throw error;
    throw new Error(`curl smoke failed for ${new URL(url).pathname}.`);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function runChromium(baseUrl) {
  const candidates = ['google-chrome', 'chromium', 'chromium-browser'];
  const binary = candidates.find(candidate => spawnSync('sh', ['-c', `command -v ${candidate}`], { encoding: 'utf8' }).status === 0);
  if (!binary) throw new Error('A headless Chromium executable is required for Preview smoke.');
  const profile = mkdtempSync(path.join(os.tmpdir(), 'mad-preview-chromium-'));
  try {
    const result = spawnSync(binary, [
      '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
      '--disable-background-networking', '--disable-sync', '--no-first-run', '--no-default-browser-check',
      `--user-data-dir=${path.join(profile, 'profile')}`, '--timeout=20000', '--virtual-time-budget=5000', '--dump-dom', `${baseUrl}/#matches`,
    ], { encoding: 'utf8', timeout: 30_000, maxBuffer: 8 * 1024 * 1024, env: { PATH: process.env.PATH, HOME: profile, XDG_CONFIG_HOME: profile } });
    const dom = result.stdout ?? '';
    if (result.error || result.status !== 0 || !dom.includes('ПУБЛИЧНЫЙ PREVIEW') || !dom.includes('Архив матчей') || !dom.includes('Synthetic MAD')) {
      throw new Error('Headless Chromium did not render the public Preview and synthetic match list.');
    }
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
}

function smoke(baseUrl, expectedSha = null, { candidateStableUrl } = {}) {
  const rootResponse = request(`${baseUrl}/`);
  if (!/public preview/i.test(rootResponse.body) || !rootResponse.body.includes('noindex,nofollow,noarchive')) throw new Error('Preview HTML label or robots meta is missing.');
  const buildSha = /Build SHA\s*<code>([0-9a-f]{40})<\/code>/i.exec(rootResponse.body)?.[1] ?? null;
  const hasBuildDate = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z/.test(rootResponse.body);
  if (expectedSha && (buildSha !== expectedSha || !hasBuildDate)) throw new Error('Preview HTML does not show the exact build SHA and UTC build date.');
  assertPreviewRobotsHeader(baseUrl, rootResponse.headers, { candidateStableUrl });

  const robots = request(`${baseUrl}/robots.txt`);
  if (!robots.body.includes('Disallow: /')) throw new Error('robots.txt does not disallow crawling.');

  for (const route of ['/api/preview/status', '/api/matches?limit=2', '/api/community-life/home']) {
    const response = request(`${baseUrl}${route}`);
    if (!/no-store/i.test(response.headers.get('cache-control') ?? '')) throw new Error(`No-store is missing from ${route}.`);
  }
  const matches = JSON.parse(request(`${baseUrl}/api/matches?limit=2`).body);
  if (!Array.isArray(matches.items) || matches.items.length !== 2
    || matches.items.some(item => !String(item.cardRef).startsWith('preview-match-') || 'participants' in item)
    || matches.items.some(item => !item.teams?.sides?.every(team => team.name.startsWith('Synthetic ')))) {
    throw new Error('Public API returned an unexpected projection or non-synthetic data.');
  }
  const card = JSON.parse(request(`${baseUrl}/api/matches/${encodeURIComponent(matches.items[0].cardRef)}`).body);
  if (card.projectionContext !== matches.projectionContext || 'participants' in card) throw new Error('Match card projection is inconsistent or includes participant fields.');
  request(`${baseUrl}/api/roster`, 404, ['X-Mad-Role: Admin']);
  request(`${baseUrl}/api/matches/profiles/preview-profile-disabled?period=all`, 404, ['X-Mad-Role: Admin']);
  runChromium(baseUrl);
  return { buildSha };
}

async function verifyPullRequest(expectedSha, githubToken, event) {
  const repo = requireValue(process.env.GITHUB_REPOSITORY, 'GITHUB_REPOSITORY is unavailable.');
  const checkedOutSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  const response = await fetch(`https://api.github.com/repos/${repo}/pulls/${expectedPr}`, {
    headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${githubToken}`, 'x-github-api-version': '2022-11-28' },
  });
  if (!response.ok) throw new Error('Could not verify the current PR #39 head before deployment.');
  const current = await response.json();
  assertCurrentPullRequest({ expectedSha, checkedOutSha, repository: repo, event, current });
}

async function main() {
  const expectedSha = requireValue(process.env.MAD_PREVIEW_EXPECTED_SHA, 'Expected PR head SHA is missing.');
  const freeConfirmed = process.env.MAD_30_PREVIEW_FREE_CONFIRMED;
  if (freeConfirmed !== 'true') throw new Error('Cloudflare Free resource is not confirmed; deployment skipped.');
  const cloudflareToken = requireValue(process.env.CLOUDFLARE_API_TOKEN, 'Deployment environment has no Cloudflare token.');
  const cloudflareAccount = requireValue(process.env.CLOUDFLARE_ACCOUNT_ID, 'Deployment environment has no Cloudflare account binding.');
  const bootstrapEnabled = process.env.MAD_PREVIEW_BOOTSTRAP === 'true';
  const githubToken = requireValue(process.env.GITHUB_TOKEN, 'Read-only GitHub token is unavailable.');
  const eventPath = requireValue(process.env.GITHUB_EVENT_PATH, 'GitHub event file is unavailable.');
  const event = JSON.parse(readFileSync(eventPath, 'utf8'));

  // Remove credentials from child tools unless that tool needs the corresponding one.
  delete process.env.CLOUDFLARE_API_TOKEN;
  delete process.env.CLOUDFLARE_ACCOUNT_ID;
  delete process.env.GITHUB_TOKEN;
  const verifyFreshHead = () => verifyPullRequest(expectedSha, githubToken, event);
  await verifyFreshHead();

  const baseEnv = { ...process.env, NO_COLOR: '1', WRANGLER_SEND_METRICS: 'false' };
  const cloudflareEnv = { ...baseEnv, CLOUDFLARE_API_TOKEN: cloudflareToken, CLOUDFLARE_ACCOUNT_ID: cloudflareAccount };
  const workerAbsent = await workerIsAbsent(cloudflareAccount, cloudflareToken);
  const bootstrap = shouldBootstrapWorker(workerAbsent, bootstrapEnabled);
  let previous;
  if (bootstrap) {
    await verifyFreshHead();
    if (!await workerIsAbsent(cloudflareAccount, cloudflareToken)) throw new Error('Preview Worker appeared during bootstrap; no existing Worker was overwritten.');
    runWrangler(['deploy', '--config', 'wrangler.preview-bootstrap.toml', '--strict', '--message', 'Safe mad-30-preview bootstrap placeholder'], cloudflareEnv);
    if (await workerIsAbsent(cloudflareAccount, cloudflareToken)) throw new Error('Wrangler did not create the isolated bootstrap placeholder.');
    const placeholderVersionId = latestStableVersion(cloudflareEnv);
    if (!placeholderVersionId) throw new Error('Bootstrap placeholder has no stable version; candidate upload stopped.');
    assertBootstrapBindings(versionView(placeholderVersionId, cloudflareEnv));
    previous = { versionId: placeholderVersionId, buildSha: null, bootstrap: true };
  } else {
    const previousVersionId = latestStableVersion(cloudflareEnv);
    if (!previousVersionId) throw new Error('The existing Preview Worker has no healthy stable version; bootstrap is only for a missing Worker.');
    const existingStableVersion = versionView(previousVersionId, cloudflareEnv);
    const existingStableKind = classifyStableVersion(existingStableVersion);
    previous = { versionId: previousVersionId, buildSha: null, bootstrap: existingStableKind === 'bootstrap' };
  }

  const outputPath = path.join(os.tmpdir(), `mad-preview-version-${process.pid}-${Date.now()}.json`);
  let uploaded;
  try {
    const uploadEnv = { ...cloudflareEnv, WRANGLER_OUTPUT_FILE_PATH: outputPath };
    runWrangler(['versions', 'upload', '--config', 'wrangler.preview.toml', '--strict', '--message', `Package G public Preview ${expectedSha}`], uploadEnv);
    uploaded = parseVersionUploadOutput(readFileSync(outputPath, 'utf8'));
  } finally {
    rmSync(outputPath, { force: true });
  }
  const candidateVersions = parseVersionsList(runWrangler(['versions', 'list', '--config', 'wrangler.preview.toml', '--name', workerName, '--json'], cloudflareEnv));
  if (!candidateVersions.some(version => version.id === uploaded.version_id)) throw new Error('Uploaded candidate is missing from Wrangler versions list.');
  assertPreviewBindings(versionView(uploaded.version_id, cloudflareEnv));
  const stableUrl = stableUrlFromVersionUrl(uploaded.preview_url);
  if (previous.bootstrap) smokeBootstrap(stableUrl);
  else {
    const previousSmoke = smoke(stableUrl);
    if (!previousSmoke.buildSha) throw new Error('The previous stable Preview does not identify its build SHA; promotion stopped.');
    previous.buildSha = previousSmoke.buildSha;
  }
  const candidate = { versionId: uploaded.version_id, buildSha: expectedSha, bootstrap: false };
  await promoteAfterSmoke({
    candidate,
    previous,
    smokeCandidate: async () => smoke(uploaded.preview_url, candidate.buildSha, { candidateStableUrl: stableUrl }),
    verifyFreshHead,
    promote: async versionId => runWrangler(['versions', 'deploy', `${versionId}@100%`, '--config', 'wrangler.preview.toml', '--name', workerName, '--yes', '--message', `Promote Package G Preview ${expectedSha}`], cloudflareEnv),
    smokeStable: async identity => identity.bootstrap ? smokeBootstrap(stableUrl) : smoke(stableUrl, identity.buildSha),
    rollback: async versionId => runWrangler(['versions', 'deploy', `${versionId}@100%`, '--config', 'wrangler.preview.toml', '--name', workerName, '--yes', '--message', `Rollback mad-30-preview to previous version ${versionId}`], cloudflareEnv),
  });
  console.log(`Public Preview stable URL ${stableUrl} passed candidate and stable curl/Chromium smoke on ${expectedSha}.`);
}

if (process.argv[1] && import.meta.url === new URL(`file://${path.resolve(process.argv[1])}`).href) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : 'Preview deployment failed.');
    process.exitCode = 1;
  });
}
