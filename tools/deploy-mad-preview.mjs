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

export async function promoteAfterSmoke({ candidateVersion, previousVersion, smokeCandidate, promote, smokeStable, rollback }) {
  await smokeCandidate();
  await promote(candidateVersion);
  try {
    await smokeStable();
  } catch {
    await rollback(previousVersion);
    await smokeStable();
    throw new Error('Post-promotion smoke failed; the prior version was restored and its smoke check passed.');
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

function assertPreviewBindings(version) {
  const bindings = version?.resources?.bindings;
  if (!Array.isArray(bindings) || bindings.some(binding => binding?.type !== 'assets' || binding?.name !== 'ASSETS')) {
    throw new Error('The existing Preview Worker version is not isolated to the ASSETS binding; deployment stopped.');
  }
}

function selectStableVersion(deployments) {
  if (!Array.isArray(deployments)) throw new Error('Preview Worker deployment history is unavailable.');
  const latest = [...deployments].sort((a, b) => String(b.created_on).localeCompare(String(a.created_on)))[0];
  const active = latest?.versions?.filter(version => version.percentage > 0) ?? [];
  if (active.length !== 1 || active[0]?.percentage !== 100 || typeof active[0]?.version_id !== 'string') {
    throw new Error('No single 100% stable Preview version exists; deployment stopped without creating a Worker.');
  }
  return active[0].version_id;
}

function stableUrlFromVersionUrl(versionUrl) {
  const url = new URL(versionUrl);
  const marker = `-${workerName}.`;
  const index = url.hostname.indexOf(marker);
  if (url.protocol !== 'https:' || index <= 0 || !url.hostname.endsWith('.workers.dev')) {
    throw new Error('Cloudflare did not return the expected public mad-30-preview Version URL.');
  }
  url.hostname = `${workerName}${url.hostname.slice(index + marker.length - 1)}`;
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
    return { body, headers };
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

function smoke(baseUrl, expectedSha = null) {
  const rootResponse = request(`${baseUrl}/`);
  if (!/public preview/i.test(rootResponse.body) || !rootResponse.body.includes('noindex,nofollow,noarchive')) throw new Error('Preview HTML label or robots meta is missing.');
  if (expectedSha && (!rootResponse.body.includes(expectedSha) || !/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z/.test(rootResponse.body))) throw new Error('Preview HTML does not show the exact build SHA and UTC build date.');
  if (!/noindex,\s*nofollow,\s*noarchive/i.test(rootResponse.headers.get('x-robots-tag') ?? '')) throw new Error('X-Robots-Tag is missing.');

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
}

async function verifyPullRequest(expectedSha, githubToken, event) {
  const repo = requireValue(process.env.GITHUB_REPOSITORY, 'GITHUB_REPOSITORY is unavailable.');
  if (repo !== expectedRepository || event?.pull_request?.number !== expectedPr
    || event.pull_request.head.ref !== expectedBranch || event.pull_request.head.repo?.full_name !== repo
    || event.pull_request.base.ref !== 'main' || event.pull_request.head.sha !== expectedSha) {
    throw new Error('Deployment is allowed only for same-repository PR #39 on the exact approved branch and SHA.');
  }
  const checkedOutSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  if (checkedOutSha !== expectedSha) throw new Error('Checked out source SHA does not match the PR event head SHA.');
  const response = await fetch(`https://api.github.com/repos/${repo}/pulls/${expectedPr}`, {
    headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${githubToken}`, 'x-github-api-version': '2022-11-28' },
  });
  if (!response.ok) throw new Error('Could not verify the current PR #39 head before deployment.');
  const current = await response.json();
  if (current.state !== 'open' || current.head?.ref !== expectedBranch || current.head?.sha !== expectedSha || current.head?.repo?.full_name !== repo) {
    throw new Error('PR #39 advanced or changed while CI was running; stale source SHA will not deploy.');
  }
}

async function main() {
  const expectedSha = requireValue(process.env.MAD_PREVIEW_EXPECTED_SHA, 'Expected PR head SHA is missing.');
  const freeConfirmed = process.env.MAD_30_PREVIEW_FREE_CONFIRMED;
  if (freeConfirmed !== 'true') throw new Error('Cloudflare Free resource is not confirmed; deployment skipped.');
  const cloudflareToken = requireValue(process.env.CLOUDFLARE_API_TOKEN, 'Deployment environment has no Cloudflare token.');
  const cloudflareAccount = requireValue(process.env.CLOUDFLARE_ACCOUNT_ID, 'Deployment environment has no Cloudflare account binding.');
  const githubToken = requireValue(process.env.GITHUB_TOKEN, 'Read-only GitHub token is unavailable.');
  const eventPath = requireValue(process.env.GITHUB_EVENT_PATH, 'GitHub event file is unavailable.');
  const event = JSON.parse(readFileSync(eventPath, 'utf8'));

  // Remove credentials from child tools unless that tool needs the corresponding one.
  delete process.env.CLOUDFLARE_API_TOKEN;
  delete process.env.CLOUDFLARE_ACCOUNT_ID;
  delete process.env.GITHUB_TOKEN;
  await verifyPullRequest(expectedSha, githubToken, event);

  const baseEnv = { ...process.env, NO_COLOR: '1', WRANGLER_SEND_METRICS: 'false' };
  const deployments = readJsonOutput(runWrangler(['deployments', 'list', '--config', 'wrangler.preview.toml', '--name', workerName, '--json'], {
    ...baseEnv, CLOUDFLARE_API_TOKEN: cloudflareToken, CLOUDFLARE_ACCOUNT_ID: cloudflareAccount,
  }), 'Preview deployment history');
  const previousVersion = selectStableVersion(deployments);
  const listedVersions = readJsonOutput(runWrangler(['versions', 'list', '--config', 'wrangler.preview.toml', '--name', workerName, '--json'], {
    ...baseEnv, CLOUDFLARE_API_TOKEN: cloudflareToken, CLOUDFLARE_ACCOUNT_ID: cloudflareAccount,
  }), 'Preview versions');
  const healthyVersion = listedVersions.find(version => version.id === previousVersion);
  assertPreviewBindings(healthyVersion);

  const outputPath = path.join(os.tmpdir(), `mad-preview-version-${process.pid}-${Date.now()}.json`);
  let uploaded;
  try {
    const uploadEnv = { ...baseEnv, CLOUDFLARE_API_TOKEN: cloudflareToken, CLOUDFLARE_ACCOUNT_ID: cloudflareAccount, WRANGLER_OUTPUT_FILE_PATH: outputPath };
    runWrangler(['versions', 'upload', '--config', 'wrangler.preview.toml', '--strict', '--message', `Package G public Preview ${expectedSha}`], uploadEnv);
    uploaded = readJsonOutput(readFileSync(outputPath, 'utf8'), 'Version upload');
  } finally {
    rmSync(outputPath, { force: true });
  }
  if (uploaded?.type !== 'version-upload' || typeof uploaded.version_id !== 'string' || typeof uploaded.preview_url !== 'string') {
    throw new Error('Cloudflare did not return a candidate Version URL; stable target remains unchanged.');
  }

  const candidateVersions = readJsonOutput(runWrangler(['versions', 'list', '--config', 'wrangler.preview.toml', '--name', workerName, '--json'], {
    ...baseEnv, CLOUDFLARE_API_TOKEN: cloudflareToken, CLOUDFLARE_ACCOUNT_ID: cloudflareAccount,
  }), 'Uploaded Preview version');
  assertPreviewBindings(candidateVersions.find(version => version.id === uploaded.version_id));
  const stableUrl = stableUrlFromVersionUrl(uploaded.preview_url);
  smoke(stableUrl);
  await promoteAfterSmoke({
    candidateVersion: uploaded.version_id,
    previousVersion,
    smokeCandidate: async () => smoke(uploaded.preview_url, expectedSha),
    promote: async versionId => runWrangler(['versions', 'deploy', `${versionId}@100%`, '--config', 'wrangler.preview.toml', '--name', workerName, '--yes', '--message', `Promote Package G Preview ${expectedSha}`], {
      ...baseEnv, CLOUDFLARE_API_TOKEN: cloudflareToken, CLOUDFLARE_ACCOUNT_ID: cloudflareAccount,
    }),
    smokeStable: async () => smoke(stableUrl, expectedSha),
    rollback: async versionId => runWrangler(['versions', 'deploy', `${versionId}@100%`, '--config', 'wrangler.preview.toml', '--name', workerName, '--yes', '--message', `Rollback mad-30-preview to prior healthy version ${versionId}`], {
      ...baseEnv, CLOUDFLARE_API_TOKEN: cloudflareToken, CLOUDFLARE_ACCOUNT_ID: cloudflareAccount,
    }),
  });
  console.log(`Public Preview candidate ${uploaded.version_id} passed candidate and stable curl/Chromium smoke on ${expectedSha}.`);
}

if (process.argv[1] && import.meta.url === new URL(`file://${path.resolve(process.argv[1])}`).href) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : 'Preview deployment failed.');
    process.exitCode = 1;
  });
}
