import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workerName = 'mad-30-preview';
const expectedRepository = 'EnTonyMad/MAD-Community-Core-v3';
const expectedBranch = 'fix/home-explicit-scope-and-private-refresh';
const expectedBaseBranch = 'main';
const expectedPr = 113;
const isolatedDatabaseId = '50d2ebda-2d58-4552-96c6-2dd7442fca1d';
const isolatedAuthVars = Object.freeze({
  MAD_ISOLATED_WEB_ENABLED: 'true',
  MAD_PUBLIC_ORIGIN: 'https://mad-30-preview.mad-3-0-preview.workers.dev',
  MAD_STEAM_START_PATH: '/auth/steam/start',
  MAD_STEAM_CALLBACK_PATH: '/auth/steam/callback',
  MAD_STEAM_SUCCESS_PATH: '/',
  MAD_SESSION_COOKIE_NAME: '__Host-mad_session',
});
const buildShaPattern = /^[0-9a-f]{40}$/i;

function previewRouteClass(value) {
  let pathname;
  try { pathname = value instanceof URL ? value.pathname : new URL(value, 'https://preview.invalid').pathname; }
  catch { return 'other-route'; }
  if (pathname === '/') return 'root';
  if (pathname === '/robots.txt') return 'robots';
  if (pathname === '/manifest.json') return 'manifest';
  if (pathname.startsWith('/apple-touch-icon.png')) return 'apple-icon';
  if (pathname === '/api/preview/status') return 'preview-status';
  if (pathname === '/api/roster') return 'roster';
  if (/^\/api\/roster\/profiles\/[^/]+$/.test(pathname)) return 'roster-profile';
  if (/^\/api\/roster\/avatars\/[^/]+$/.test(pathname)) return 'roster-avatar';
  if (pathname === '/api/matches') return 'matches-list';
  if (pathname === '/api/matches/summary') return 'matches-summary';
  if (/^\/api\/matches\/profiles\/[^/]+$/.test(pathname)) return 'matches-profile';
  if (/^\/api\/matches\/[^/]+$/.test(pathname)) return 'match-card';
  if (pathname.startsWith('/api/community-life/')) return 'community-api';
  if (pathname.startsWith('/api/admin/')) return 'admin-api';
  return 'other-route';
}

function hasExactAuthBindings(bindings) {
  const variables = bindings.filter(binding => binding?.type === 'plain_text' && binding?.name !== 'MAD_PREVIEW_BUILD_SHA');
  return variables.length === Object.keys(isolatedAuthVars).length
    && Object.entries(isolatedAuthVars).every(([name, value]) => variables.filter(binding =>
      binding?.name === name && binding?.text === value).length === 1);
}

export function assertExistingWorker(workerAbsent) {
  if (typeof workerAbsent !== 'boolean') throw new Error('Preview Worker existence could not be established.');
  if (workerAbsent) throw new Error('The existing mad-30-preview Worker is absent; bootstrap creation is disabled.');
}

export function assertPreviewBindings(version) {
  const bindings = version?.resources?.bindings;
  const assetsOnly = Array.isArray(bindings) && bindings.length === 1
    && bindings[0]?.type === 'assets' && bindings[0]?.name === 'ASSETS';
  const approvedD1 = Array.isArray(bindings) && bindings.length === 2
    && bindings.some(binding => binding?.type === 'assets' && binding?.name === 'ASSETS')
    && bindings.some(binding => binding?.type === 'd1' && binding?.name === 'DB' && binding?.id === isolatedDatabaseId);
  const authEnabled = Array.isArray(bindings) && bindings.length === 8
    && bindings.filter(binding => binding?.type === 'assets' && binding?.name === 'ASSETS').length === 1
    && bindings.filter(binding => binding?.type === 'd1' && binding?.name === 'DB' && binding?.id === isolatedDatabaseId).length === 1
    && hasExactAuthBindings(bindings);
  const shaStampedAuthEnabled = Array.isArray(bindings) && bindings.length === 9
    && bindings.filter(binding => binding?.type === 'assets' && binding?.name === 'ASSETS').length === 1
    && bindings.filter(binding => binding?.type === 'd1' && binding?.name === 'DB' && binding?.id === isolatedDatabaseId).length === 1
    && hasExactAuthBindings(bindings)
    && bindings.filter(binding => binding?.type === 'plain_text' && binding?.name === 'MAD_PREVIEW_BUILD_SHA').length === 1
    && bindings.find(binding => binding?.type === 'plain_text' && binding?.name === 'MAD_PREVIEW_BUILD_SHA')?.text
      && buildShaPattern.test(bindings.find(binding => binding?.type === 'plain_text' && binding?.name === 'MAD_PREVIEW_BUILD_SHA').text);
  if (!assetsOnly && !approvedD1 && !authEnabled && !shaStampedAuthEnabled) {
    throw new Error('The Preview version has an unapproved binding set; deployment stopped.');
  }
  return shaStampedAuthEnabled ? 'isolated-auth-sha-stamped' : authEnabled ? 'isolated-auth' : assetsOnly ? 'assets' : 'isolated-d1';
}

export function assertCandidatePreviewBindings(version, expectedSha) {
  const bindings = version?.resources?.bindings;
  if (!buildShaPattern.test(expectedSha ?? '') || !Array.isArray(bindings) || bindings.length !== 9) {
    throw new Error('The Preview candidate must expose exactly ASSETS, the approved isolated D1 binding, six approved auth variables, and the exact build SHA variable.');
  }
  const assets = bindings.filter(binding => binding?.type === 'assets' && binding?.name === 'ASSETS');
  const database = bindings.filter(binding => binding?.type === 'd1' && binding?.name === 'DB' && binding?.id === isolatedDatabaseId);
  const buildSha = bindings.filter(binding => binding?.type === 'plain_text' && binding?.name === 'MAD_PREVIEW_BUILD_SHA');
  if (assets.length !== 1 || database.length !== 1 || !hasExactAuthBindings(bindings)
    || buildSha.length !== 1 || buildSha[0].text !== expectedSha) {
    throw new Error('The Preview candidate D1 binding is missing, mismatched, or accompanied by an unapproved binding.');
  }
}

export function assertPreviewConfig(configText) {
  const assets = [...configText.matchAll(/^binding\s*=\s*["']ASSETS["']\s*$/gm)];
  const dbBlocks = [...configText.matchAll(/^\[\[d1_databases\]\]\s*\n((?:^(?!\[).*(?:\n|$))*)/gm)];
  if (assets.length !== 1 || dbBlocks.length !== 1) throw new Error('Preview config must define exactly ASSETS and the approved isolated D1 binding.');
  const block = dbBlocks[0][1];
  if (!/^binding\s*=\s*["']DB["']\s*$/m.test(block)
    || !/^database_name\s*=\s*["']mad-30-data-isolated["']\s*$/m.test(block)
    || !new RegExp(`^database_id\\s*=\\s*["']${isolatedDatabaseId}["']\\s*$`, 'm').test(block)) {
    throw new Error('Preview config does not target the exact approved isolated D1 binding.');
  }
  const varsSections = [...configText.matchAll(/^\[vars\]\s*\n((?:^(?!\[).*(?:\n|$))*)/gm)];
  if (varsSections.length !== 1) throw new Error('Preview config must define exactly the approved isolated auth variables.');
  const actualVars = new Map();
  for (const line of varsSections[0][1].split(/\r?\n/).map(value => value.trim()).filter(Boolean)) {
    const match = /^([A-Z0-9_]+)\s*=\s*"([^"\r\n]*)"$/.exec(line);
    if (!match || actualVars.has(match[1])) throw new Error('Preview config contains an unsupported isolated auth variable.');
    actualVars.set(match[1], match[2]);
  }
  if (actualVars.size !== Object.keys(isolatedAuthVars).length
    || Object.entries(isolatedAuthVars).some(([name, value]) => actualVars.get(name) !== value)) {
    throw new Error('Preview config does not pin the exact approved isolated auth variables.');
  }
}

export function classifyStableVersion(version) {
  return assertPreviewBindings(version);
}

export function requiresStableSteamBootstrap(bindingClass) {
  return bindingClass === 'isolated-auth' || bindingClass === 'isolated-auth-sha-stamped';
}

export function isApprovedSteamStartHref(href) {
  if (href === isolatedAuthVars.MAD_STEAM_START_PATH) return true;
  if (typeof href !== 'string' || !href.startsWith('https://')) return false;
  try {
    const url = new URL(href);
    const origin = new URL(isolatedAuthVars.MAD_PUBLIC_ORIGIN);
    return url.href === href && url.origin === origin.origin && url.pathname === isolatedAuthVars.MAD_STEAM_START_PATH
      && !url.username && !url.password && !url.search && !url.hash;
  } catch {
    return false;
  }
}

function assertStablePreviewUrl(baseUrl) {
  let url;
  try { url = new URL(baseUrl); } catch { throw new Error('The stable mad-30-preview HTTPS host is invalid.'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.pathname !== '/' || url.search || url.hash
    || !new RegExp(`^${workerName}\\.[a-z0-9-]+\\.workers\\.dev$`, 'i').test(url.hostname)) {
    throw new Error('Bootstrap smoke requires the stable mad-30-preview HTTPS host.');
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

export function assertPreviewLabel(body, { requireFoundation = false } = {}) {
  if (!/(?:public|публичный)\s+preview/i.test(body) || (requireFoundation && !body.includes('v0.1 Preview'))) {
    throw new Error('Preview shell label does not match the expected version stage.');
  }
}

export function classifyPreviewStatusSmoke(status, body, { allowLegacySynthetic = false } = {}) {
  if (allowLegacySynthetic && status === 200 && body?.status === 'ok' && body?.preview === 'mad-30-preview' && body?.data === 'synthetic-only'
    && Object.keys(body).length === 3) return 'legacy-synthetic-baseline';
  if (body?.preview === 'mad-30-preview' && Object.keys(body).every(key => ['preview', 'status'].includes(key))
    && ((status === 200 && body.status === 'ready') || (status === 503 && body.status === 'unavailable'))) return 'isolated-d1';
  throw new Error('Preview D1 status did not match the minimal ready/unavailable contract.');
}

export function parseVersionsList(output) {
  let versions;
  try { versions = JSON.parse(output); } catch { throw new Error('Wrangler versions list did not return valid JSON.'); }
  if (!Array.isArray(versions) || versions.some(version => typeof version?.id !== 'string')) {
    throw new Error('Wrangler versions list did not return the documented version array.');
  }
  return versions;
}

const validVersionId = value => typeof value === 'string'
  && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

export async function waitForUploadedCandidate({ candidateId, listVersions, sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)), now = Date.now, timeoutMs = 12_000, intervalMs = 750 }) {
  if (!validVersionId(candidateId) || typeof listVersions !== 'function' || typeof sleep !== 'function' || typeof now !== 'function'
    || !Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 20_000
    || !Number.isFinite(intervalMs) || intervalMs <= 0 || intervalMs > timeoutMs) {
    throw new Error('Uploaded candidate confirmation has invalid ID or wait bounds.');
  }
  const deadline = now() + timeoutMs;
  while (true) {
    const remaining = deadline - now();
    if (remaining <= 0) throw new Error('Uploaded candidate did not appear in Wrangler versions list before the bounded deadline.');
    let versions;
    try { versions = await listVersions(); }
    catch { throw new Error('Wrangler versions listing failed while confirming the uploaded candidate.'); }
    if (!Array.isArray(versions) || versions.some(version => typeof version?.id !== 'string')) {
      throw new Error('Wrangler versions list was invalid while confirming the uploaded candidate.');
    }
    if (now() > deadline) throw new Error('Uploaded candidate did not appear in Wrangler versions list before the bounded deadline.');
    if (versions.some(version => version.id === candidateId)) return;
    const pause = Math.min(intervalMs, deadline - now());
    if (pause <= 0) throw new Error('Uploaded candidate did not appear in Wrangler versions list before the bounded deadline.');
    await sleep(pause);
  }
}

export function parseVersionUploadOutput(output) {
  let records;
  try { records = output.trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line)); }
  catch { throw new Error('Wrangler structured upload output was not valid JSON Lines.'); }
  const uploaded = records.findLast(record => record?.type === 'version-upload');
  if (!uploaded || !validVersionId(uploaded.version_id) || typeof uploaded.preview_url !== 'string') {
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

const buildDatePattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const validPreviewIdentity = value => typeof value?.buildSha === 'string' && /^[0-9a-f]{40}$/i.test(value.buildSha)
  && typeof value?.buildDate === 'string' && buildDatePattern.test(value.buildDate);
const samePreviewIdentity = (actual, expected) => validPreviewIdentity(actual) && validPreviewIdentity(expected)
  && actual.buildSha === expected.buildSha && actual.buildDate === expected.buildDate;
export function stableSmokeMode(identity, candidate, previous) {
  if (identity?.versionId === candidate?.versionId && samePreviewIdentity(identity, candidate)) {
    return Object.freeze({ stage: 'promoted stable', requireSteamSignIn: true, requireBuildShaHeader: true });
  }
  if (identity?.versionId === previous?.versionId && samePreviewIdentity(identity, previous)) {
    return Object.freeze({
      stage: 'rollback stable', requireSteamSignIn: requiresStableSteamBootstrap(previous?.bindingClass), requireBuildShaHeader: false,
      allowLegacyPredecessorBootstrap: requiresStableSteamBootstrap(previous?.bindingClass), allowLegacyManifest: true, allowLegacyInstallAssets: true,
    });
  }
  throw new Error('Stable smoke identity was neither the exact candidate nor recorded rollback version.');
}
const safeIdentity = identity => ({
  sha: typeof identity?.buildSha === 'string' && /^[0-9a-f]{40}$/i.test(identity.buildSha) ? identity.buildSha : 'unavailable',
  date: typeof identity?.buildDate === 'string' && buildDatePattern.test(identity.buildDate) ? identity.buildDate : 'unavailable',
});
const safeHeader = (headers, name) => {
  const value = headers?.get?.(name);
  return value && /^[A-Za-z0-9._:/ -]{1,120}$/.test(value) ? value : 'unavailable';
};

export class StablePreviewIdentityError extends Error {
  constructor({ stage, expected, actual, status, headers, reason = 'build identity mismatch' }) {
    const expectedLabel = safeIdentity(expected);
    const actualLabel = safeIdentity(actual);
    const safeDiagnostic = `${stage}: ${reason}; expected sha=${expectedLabel.sha} date=${expectedLabel.date}; received status=${Number.isInteger(status) ? status : 'unavailable'} sha=${actualLabel.sha} date=${actualLabel.date}; cf-ray=${safeHeader(headers, 'cf-ray')}; cf-cache-status=${safeHeader(headers, 'cf-cache-status')}`;
    super(`Preview HTML does not show the exact build SHA and UTC build date; ${safeDiagnostic}`);
    this.name = 'StablePreviewIdentityError';
    this.safeDiagnostic = safeDiagnostic;
    this.reason = reason;
    this.expectedIdentity = validPreviewIdentity(expected) ? { ...expected } : null;
    this.actualIdentity = validPreviewIdentity(actual) ? { ...actual } : null;
  }
}

function parsePreviewBuildIdentity(body) {
  const match = /Build SHA\s*<code>([0-9a-f]{40})<\/code>\s*·\s*<time>([^<]*)<\/time>\s*UTC/i.exec(body);
  if (!match || !buildDatePattern.test(match[2])) return null;
  return { buildSha: match[1], buildDate: match[2] };
}

export function assertPreviewRootIdentity(rootResponse, expectedIdentity, stage = 'Preview') {
  const buildIdentity = parsePreviewBuildIdentity(rootResponse?.body);
  if (!buildIdentity) {
    throw new StablePreviewIdentityError({ stage, expected: expectedIdentity, actual: null, status: rootResponse?.status, headers: rootResponse?.headers, reason: 'ordinary / did not expose a valid SHA and UTC build date' });
  }
  if (expectedIdentity && !samePreviewIdentity(buildIdentity, expectedIdentity)) {
    throw new StablePreviewIdentityError({ stage, expected: expectedIdentity, actual: buildIdentity, status: rootResponse?.status, headers: rootResponse?.headers });
  }
  return buildIdentity;
}

export function isPublicCardShell(body) {
  return typeof body === 'string'
    && body.includes('data-mad-shell="public-card"')
    && body.includes('MAD Gaming Community')
    && body.includes('noindex,nofollow,noarchive')
    && !body.includes('/assets/main-')
    && !body.includes('public-preview-banner');
}

export function previewAppleIconPath(body, expectedBuildSha, { allowLegacyPaths = [], stage = 'Preview' } = {}) {
  if (!buildShaPattern.test(expectedBuildSha ?? '') || typeof body !== 'string' || !Array.isArray(allowLegacyPaths)) {
    throw new Error(`${stage}: Apple icon link check has invalid build identity or HTML.`);
  }
  const tags = [...body.matchAll(/<link\b[^>]*>/gi)].map(match => match[0]);
  const iconTags = tags.filter(tag => /\brel="apple-touch-icon"/i.test(tag));
  const hrefs = iconTags.flatMap(tag => [...tag.matchAll(/\bhref="([^"]*)"/gi)].map(match => match[1]));
  const expectedVersionedPath = `/apple-touch-icon.png?v=${expectedBuildSha}`;
  if (iconTags.length === 1 && hrefs.length === 1 && hrefs[0] === expectedVersionedPath) return hrefs[0];
  if (iconTags.length === 1 && hrefs.length === 1 && ['previous stable', 'rollback stable'].includes(stage)
    && allowLegacyPaths.includes(hrefs[0])) return hrefs[0];
  throw new Error(`${stage}: Apple icon link did not declare the exact same-origin release version.`);
}

export function previewManifestPath(body, expectedIdentity, { allowLegacyManifest = false, stage = 'Preview' } = {}) {
  if (!validPreviewIdentity(expectedIdentity) || typeof body !== 'string') {
    throw new Error(`${stage}: manifest link check has invalid build identity or HTML.`);
  }
  const tags = [...body.matchAll(/<link\b[^>]*>/gi)].map(match => match[0]);
  const manifestTags = tags.filter(tag => /\brel="manifest"/i.test(tag));
  const hrefs = manifestTags.flatMap(tag => [...tag.matchAll(/\bhref="([^"]*)"/gi)].map(match => match[1]));
  const expectedVersionedPath = `/manifest.json?v=${expectedIdentity.buildSha}`;
  if (manifestTags.length === 1 && hrefs.length === 1 && hrefs[0] === expectedVersionedPath) return hrefs[0];
  if (manifestTags.length === 1 && hrefs.length === 1 && allowLegacyManifest
    && ['previous stable', 'rollback stable'].includes(stage) && hrefs[0] === '/manifest.json') return hrefs[0];
  throw new Error(`${stage}: manifest link did not declare the exact same-origin release version.`);
}

export function assertPublicCardShellContract(body, status, expectedIdentity, {
  requireSteamBootstrap = false, allowLegacyPredecessorBootstrap = false, allowLegacyManifest = false,
  allowLegacyInstallAssets = false, stage = 'Preview',
} = {}) {
  const actual = parsePreviewBuildIdentity(body);
  if (status !== 200 || !isPublicCardShell(body) || !body.includes('noindex,nofollow,noarchive')
    || !body.includes('name="apple-mobile-web-app-capable" content="yes"')
    || !body.includes('name="apple-mobile-web-app-title" content="MAD"')
    || !samePreviewIdentity(actual, expectedIdentity)) {
    throw new Error('Isolated-auth public-card shell did not match the exact HTTP, isolation, shell, and build identity contract.');
  }
  previewAppleIconPath(body, expectedIdentity.buildSha, {
    allowLegacyPaths: allowLegacyInstallAssets ? ['/apple-touch-icon.png?v=mad-pwa-2'] : [], stage,
  });
  previewManifestPath(body, expectedIdentity, { allowLegacyManifest, stage });
  if (requireSteamBootstrap) {
    const bootstrap = /<script id="mad-runtime-bootstrap" type="application\/json">([^<]*)<\/script>/i.exec(body);
    let config;
    try { config = JSON.parse(bootstrap?.[1] ?? ''); } catch { config = null; }
    const configKeys = config && typeof config === 'object' && !Array.isArray(config) ? Object.keys(config).sort() : [];
    const exactCurrentBootstrap = configKeys.length === 3 && configKeys.join(',') === 'publicOrigin,steamLogoutPath,steamStartPath'
      && config.publicOrigin === isolatedAuthVars.MAD_PUBLIC_ORIGIN;
    const exactLegacyPredecessorBootstrap = allowLegacyPredecessorBootstrap
      && ['previous stable', 'rollback stable'].includes(stage)
      && configKeys.length === 2 && configKeys.join(',') === 'steamLogoutPath,steamStartPath'
      && !Object.hasOwn(config, 'publicOrigin');
    if (!config || (!exactCurrentBootstrap && !exactLegacyPredecessorBootstrap)
      || config.steamStartPath !== isolatedAuthVars.MAD_STEAM_START_PATH
      || config.steamLogoutPath !== '/auth/steam/logout'
      || !/<a\b[^>]*id="mad-steam-signin"[^>]*hidden/i.test(body)) {
      throw new Error(`${stage}: Stable public-card shell did not contain the exact trusted Steam sign-in bootstrap.`);
    }
  }
  return actual;
}

export function assertAnonymousProfileConcealment(status, headers, body) {
  let payload = null;
  try { payload = JSON.parse(body); } catch { /* malformed response fails the exact contract below */ }
  const exactNotFound = payload && typeof payload === 'object' && !Array.isArray(payload)
    && Object.keys(payload).length === 1 && payload.error === 'not_found';
  if (status !== 404 || !/no-store/i.test(headers?.get?.('cache-control') ?? '') || !exactNotFound) {
    throw new Error(`Anonymous matches-profile concealment probe failed for /api/matches/profiles/preview-profile-disabled?period=all (HTTP ${Number.isInteger(status) ? status : 'unavailable'}); expected exact 404 not_found with no-store.`);
  }
  return true;
}

export function assertCandidateAnonymousProfileConcealment(status, headers, body) {
  if ([401, 403, 503].includes(status)) {
    return assertAnonymousApiClosed(status, headers, 'matches-profile', 'Candidate anonymous profile');
  }
  return assertAnonymousProfileConcealment(status, headers, body);
}

export function assertAnonymousApiClosed(status, headers, routeClass, stage = 'Isolated-auth public-card API') {
  const allowedRouteClasses = new Set([
    'preview-status', 'roster', 'roster-profile', 'roster-avatar', 'matches-list', 'matches-summary',
    'matches-profile', 'match-card', 'community-api', 'admin-api', 'other-route',
  ]);
  if (!allowedRouteClasses.has(routeClass)) throw new Error('Preview protected API status check has an invalid route class.');
  if (![401, 403, 503].includes(status) || !/no-store/i.test(headers?.get?.('cache-control') ?? '')) {
    throw new Error(`${stage} route was not closed anonymously (${routeClass}; HTTP ${Number.isInteger(status) ? status : 'unavailable'}); no-store=${/no-store/i.test(headers?.get?.('cache-control') ?? '') ? 'present' : 'missing'}.`);
  }
  return true;
}

function safePreviewError(error) {
  if (error instanceof StablePreviewIdentityError) return error.safeDiagnostic;
  if (error instanceof RollbackProfilePropagationError) return stableSmokeFailureClass(error);
  if (error instanceof PreviewResponseBuildShaError) return error.safeDiagnostic;
  if (error?.safeDiagnostic && typeof error.safeDiagnostic === 'string') return error.safeDiagnostic;
  return stableSmokeFailureClass(error);
}

export async function waitForStableVersion({ expected, previous, probe, sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)), now = Date.now, timeoutMs = 40_000, intervalMs = 1_500, consecutiveResponses = 3, deadlineAt }) {
  if (!validPreviewIdentity(expected)
    || !validPreviewIdentity(previous)
    || typeof probe !== 'function' || typeof sleep !== 'function' || typeof now !== 'function'
    || !Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 45_000
    || !Number.isFinite(intervalMs) || intervalMs <= 0
    || !Number.isInteger(consecutiveResponses) || consecutiveResponses < 2 || consecutiveResponses > 5
    || (deadlineAt !== undefined && (!Number.isFinite(deadlineAt) || deadlineAt <= now() || deadlineAt - now() > MAX_STABLE_CONVERGENCE_MS))) {
    throw new Error('Stable Preview propagation check has invalid expected identities or bounds.');
  }

  const deadline = deadlineAt ?? now() + timeoutMs;
  let consecutiveExpected = 0;
  let lastIdentity = null;
  while (true) {
    const remainingMs = deadline - now();
    if (remainingMs <= 0) throw new StablePreviewIdentityError({ stage: 'stable propagation', expected, actual: lastIdentity ?? previous, reason: 'bounded wait expired before consecutive confirmation' });
    const current = await probe(Math.min(5_000, remainingMs));
    lastIdentity = current;
    if (now() >= deadline) throw new StablePreviewIdentityError({ stage: 'stable propagation', expected, actual: current, reason: 'bounded wait expired before consecutive confirmation' });
    if (samePreviewIdentity(current, expected)) {
      consecutiveExpected += 1;
      if (consecutiveExpected >= consecutiveResponses) return { buildSha: current.buildSha, buildDate: current.buildDate };
    } else if (samePreviewIdentity(current, previous)) {
      // A known predecessor interrupts the sequence; the next candidate response starts over.
      consecutiveExpected = 0;
    } else {
      throw new StablePreviewIdentityError({ stage: 'stable propagation', expected, actual: current, reason: 'response was neither the expected build nor its verified predecessor' });
    }
    const untilDeadline = deadline - now();
    if (untilDeadline <= 0) throw new StablePreviewIdentityError({ stage: 'stable propagation', expected, actual: current, reason: 'bounded wait expired before consecutive confirmation' });
    await sleep(Math.min(intervalMs, untilDeadline));
  }
}

export function stableSmokeFailureClass(error) {
  const message = error instanceof Error ? error.message : '';
  if (message.startsWith('Preview response build SHA did not match')) return 'per-route build SHA proof';
  if (message.startsWith('Candidate anonymous profile route was not closed')) return 'candidate profile access gate';
  if (message.startsWith('rollback stable public roster profile returned HTTP 404 after exact root')) return 'rollback public-profile propagation';
  if (message.includes('Stable public-card shell did not contain')) return 'trusted Steam bootstrap';
  if (message.startsWith('Promoted stable Preview did not serve')) return 'stable public-card access gate';
  if (message.startsWith('Isolated-auth public-card API route was not closed anonymously')) return 'anonymous protected API access gate';
  if (message.startsWith('Anonymous matches-profile concealment probe failed for /api/matches/profiles/preview-profile-disabled?period=all')) return 'anonymous profile concealment';
  if (message.startsWith('Candidate anonymous matches-profile probe failed for /api/matches/profiles/preview-profile-disabled?period=all')) return 'candidate profile access gate';
  if (message.startsWith('Isolated-auth public-card shell did not match')) return 'public-card shell or exact build identity';
  if (message.startsWith('Stable smoke identity was neither')) return 'stable smoke identity selection';
  if (message.startsWith('Preview HTML label or robots meta')) return 'Preview HTML crawler metadata';
  if (message.startsWith('Preview HTML does not show')) return 'exact build SHA/date';
  if (message.startsWith('Preview X-Robots-Tag')) return 'stable crawler response header';
  if (message.startsWith('robots.txt')) return 'robots.txt directive';
  if (message.startsWith('Preview root is missing')) return 'Preview install metadata';
  if (message.startsWith('Preview Apple touch icon')) return 'Preview install icon';
  if (message.startsWith('Preview web manifest')) return 'Preview web manifest';
  if (message.startsWith('Preview D1 status')) return 'Preview readiness probe';
  if (message.startsWith('Legacy stable baseline')) return 'legacy rollback projection';
  if (message.startsWith('Public roster')) return 'public roster projection';
  if (message.startsWith('Public matches summary')) return 'public summary projection';
  if (message.startsWith('Public matches')) return 'public match projection';
  if (message.startsWith('Unavailable data route')) return 'required read endpoint';
  if (message.startsWith('Candidate Preview unexpectedly activated')) return 'candidate origin separation';
  if (message.startsWith('Candidate Preview rendered an active Steam sign-in link')) return 'candidate origin separation';
  if (message.startsWith('Stable Preview did not activate the exact stable-origin Steam sign-in link')) return 'stable Steam sign-in bootstrap';
  if (message.startsWith('No-store is missing')) return 'API cache-control';
  if (message.startsWith('Public API returned')) return 'synthetic guest API projection';
  if (message.startsWith('Match card projection')) return 'match-card projection';
  if (message.startsWith('Headless Chromium did not render the expected isolated public-card shell and sign-in state')) return 'rendered Steam sign-in bootstrap';
  if (message.startsWith('Headless Chromium')) return 'Chromium browser rendering';
  if (message.startsWith('A headless Chromium')) return 'Chromium availability';
  return 'unclassified smoke assertion';
}

const MAX_STABLE_CONVERGENCE_MS = 180_000;
const MAX_STABLE_SMOKE_ATTEMPTS = 12;

export async function promoteAfterSmoke({ candidate, previous, smokeCandidate, verifyFreshHead, promote, smokeStable, rollback, waitForStable, now = Date.now, stableWaitMs = MAX_STABLE_CONVERGENCE_MS }) {
  await smokeCandidate(candidate);
  await verifyFreshHead();
  if (typeof now !== 'function' || !Number.isFinite(stableWaitMs) || stableWaitMs <= 0 || stableWaitMs > MAX_STABLE_CONVERGENCE_MS) {
    throw new Error('Stable Preview propagation check has invalid shared wait bounds.');
  }
  const converge = async (expected, opposite, isRollback = false) => {
    const deadlineAt = now() + stableWaitMs;
    let lastError;
    let retriedProfileTransition = false;
    for (let attempt = 0; attempt < MAX_STABLE_SMOKE_ATTEMPTS && now() < deadlineAt; attempt += 1) {
      // The root must reconverge on every attempt. Never reset this deadline.
      await waitForStable?.({ expected, previous: opposite, deadlineAt });
      if (now() >= deadlineAt) break;
      try {
        await smokeStable(expected, { deadlineAt });
      } catch (error) {
        const exactOpposite = error instanceof StablePreviewIdentityError
          && samePreviewIdentity(error.expectedIdentity, expected)
          && samePreviewIdentity(error.actualIdentity, opposite)
          && (error.reason === 'build identity mismatch'
            || error.reason.endsWith(' response carried the exact known predecessor build marker')
            || error.reason === 'ordinary / rendered an identity other than the exact expected SHA/date');
        const exactRollbackProfileTransition = isRollback && !retriedProfileTransition
          && error instanceof RollbackProfilePropagationError && samePreviewIdentity(error.actualIdentity, expected);
        if (!waitForStable || (!exactOpposite && !exactRollbackProfileTransition)) throw error;
        if (exactRollbackProfileTransition) retriedProfileTransition = true;
        lastError = error;
        continue;
      }
      if (now() < deadlineAt) return;
      break;
    }
    throw lastError ?? new StablePreviewIdentityError({
      stage: 'stable propagation', expected, actual: expected, reason: 'bounded wait expired before consecutive confirmation',
    });
  };
  let failedStage = 'Cloudflare promotion or stable-version propagation';
  try {
    await promote(candidate.versionId);
    try {
      await converge(candidate, previous);
    } catch (error) {
      failedStage = `post-promotion stable verification (${safePreviewError(error)})`;
      throw error;
    }
  } catch (promotionError) {
    try {
      await rollback(previous.versionId);
      await converge(previous, candidate, true);
    } catch (rollbackError) {
      throw new Error(`Candidate ${failedStage} failed; rollback to the recorded previous version could not be verified (${safePreviewError(rollbackError)}).`);
    }
    throw new Error(`Candidate ${failedStage} failed; the recorded previous version was restored and its smoke passed.`);
  }
}

function requireValue(value, message) {
  if (!value) throw new Error(message);
  return value;
}

function runWrangler(args, env) {
  try {
    const binary = env.MAD_PREVIEW_WRANGLER_BIN;
    return execFileSync(binary || 'npx', binary ? args : ['wrangler', ...args], {
      cwd: root, encoding: 'utf8', env, timeout: 120_000, maxBuffer: 8 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    const detail = classifyWranglerFailure(error);
    throw new Error(`Wrangler ${args.slice(0, 2).join(' ')} failed; exit=${detail.exitCode}; category=${detail.category}; http=${detail.httpStatus ?? 'none'}; code=${detail.code ?? 'none'}.`);
  }
}

const SAFE_WRANGLER_CODES = new Set(['10000', '10001', '10006', '10007', '10013', '10021', '10036', '10042', '10043', '10044', '10045', '10046', '10047', '10048']);
export function classifyWranglerFailure(error) {
  const stderr = String(error?.stderr ?? '');
  const stdout = String(error?.stdout ?? '');
  const raw = `${stderr}\n${stdout}`.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '');
  const httpStatus = /\bHTTP(?: status)?[: ]+(\d{3})\b/i.exec(raw)?.[1]
    ?? /\bstatus(?: code)?[: =]+(\d{3})\b/i.exec(raw)?.[1]
    ?? null;
  const candidateCode = /\bcode[: =]+(\d{5})\b/i.exec(raw)?.[1]
    ?? /\[code:\s*(\d{5})\]/i.exec(raw)?.[1]
    ?? /["']code["']\s*:\s*["']?(\d{5})/i.exec(raw)?.[1]
    ?? null;
  const code = candidateCode && SAFE_WRANGLER_CODES.has(candidateCode) ? candidateCode : null;
  let category = 'unknown';
  if (httpStatus === '401' || httpStatus === '403' || code === '10000') category = 'authorization';
  else if (httpStatus === '429') category = 'rate-limited';
  else if (httpStatus && Number(httpStatus) >= 500) category = 'service-error';
  else if (/Could not resolve|Build failed|esbuild/i.test(raw)) category = 'build';
  else if (/assets?[^\n]*(?:missing|invalid|not found)|(?:missing|invalid|not found)[^\n]*assets?/i.test(raw)) category = 'assets';
  else if (/invalid config|configuration error|wrangler\.toml/i.test(raw)) category = 'config';
  else if (/network|fetch failed|ECONN|ETIMEDOUT/i.test(raw)) category = 'network';
  else if (code) category = 'wrangler-api-error';
  const errno = new Set(['EACCES', 'EADDRINUSE', 'ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ENOENT', 'ENOTFOUND', 'ETIMEDOUT']).has(error?.code)
    ? error.code : null;
  return Object.freeze({
    category,
    httpStatus: httpStatus && Number(httpStatus) >= 100 && Number(httpStatus) <= 599 ? httpStatus : null,
    code,
    errno,
    stderrPresent: stderr.length > 0,
    stdoutPresent: stdout.length > 0,
    exitCode: Number.isInteger(error?.status) ? error.status : 'unknown',
  });
}

function readJsonOutput(output, label) {
  try { return JSON.parse(output); } catch { throw new Error(`${label} did not return valid JSON.`); }
}

export function assertCurrentPullRequest({ expectedSha, checkedOutSha, repository, event, current }) {
  if (repository !== expectedRepository || checkedOutSha !== expectedSha
    || event?.pull_request?.number !== expectedPr || event.pull_request.draft !== true || event.pull_request.head.ref !== expectedBranch
    || event.pull_request.head.repo?.full_name !== repository || event.pull_request.base.ref !== expectedBaseBranch
    || event.pull_request.head.sha !== expectedSha || current?.state !== 'open' || current?.draft !== true
    || current.base?.ref !== expectedBaseBranch || current.head?.ref !== expectedBranch || current.head?.sha !== expectedSha
    || current.head?.repo?.full_name !== repository) {
    throw new Error(`PR #${expectedPr} is stale, not the exact open same-repository draft head, or changed; deployment stopped.`);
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

const STABLE_REVALIDATION_HEADERS = Object.freeze([
  'Cache-Control: no-cache, no-store',
  'Pragma: no-cache',
]);

export function stablePreviewIdentity(baseUrl, timeoutMs, expected, previous) {
  const response = request(`${baseUrl}/`, null, STABLE_REVALIDATION_HEADERS, timeoutMs, 'stable propagation');
  const rawResponseSha = response.headers.get('x-mad-preview-build-sha');
  const responseSha = rawResponseSha === null ? null : rawResponseSha.trim();
  const knownSha = responseSha === null || responseSha === expected.buildSha || responseSha === previous.buildSha;
  if (!knownSha) {
    throw new StablePreviewIdentityError({ stage: 'stable propagation', expected, actual: null, status: response.status, headers: response.headers, reason: 'root response carried an unknown per-response build SHA' });
  }
  if (response.status !== 200) {
    const actual = parsePreviewBuildIdentity(response.body);
    throw new StablePreviewIdentityError({ stage: 'stable propagation', expected, actual, status: response.status, headers: response.headers, reason: 'canonical / returned an unexpected HTTP status' });
  }
  const actual = parsePreviewBuildIdentity(response.body);
  const guestShell = /public preview/i.test(response.body);
  const publicCardShell = isPublicCardShell(response.body);
  if ((!guestShell && !publicCardShell) || !response.body.includes('noindex,nofollow,noarchive') || !actual) {
    throw new StablePreviewIdentityError({ stage: 'stable propagation', expected, actual, status: response.status, headers: response.headers, reason: 'canonical / failed guest-preview or public-card identity and isolation checks' });
  }
  const isExpected = samePreviewIdentity(actual, expected);
  const isPrevious = samePreviewIdentity(actual, previous);
  if (!isExpected && !isPrevious) {
    throw new StablePreviewIdentityError({ stage: 'stable propagation', expected, actual, status: response.status, headers: response.headers, reason: 'canonical / returned an unknown SHA/date' });
  }
  if (isExpected && (responseSha === expected.buildSha
    || (responseSha === null && expected.responseBuildSha === null))) return actual;
  if (isPrevious && (responseSha === previous.buildSha
    || (responseSha === null && previous.responseBuildSha === null))) return previous;
  throw new StablePreviewIdentityError({ stage: 'stable propagation', expected, actual, status: response.status, headers: response.headers, reason: 'canonical / response marker did not match its exact HTML SHA/date identity' });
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

function classifyHttpErrorBody(body) {
  if (/(?:error\s*code\s*:?\s*1101|error\s+1101\b)/i.test(body)) return 'cloudflare-worker-exception-1101';
  if (/(?:error\s*code\s*:?\s*1102|error\s+1102\b)/i.test(body)) return 'cloudflare-worker-limit-1102';
  if (/worker threw exception/i.test(body)) return 'cloudflare-worker-exception';
  if (/internal server error/i.test(body)) return 'generic-internal-server-error';
  return 'unclassified-http-error';
}

export function previewSmokeFailureMessage({ url, expectedStatus, status, headers, body, stage }) {
  return `${stage} ${previewRouteClass(url)} HTTP smoke expected ${expectedStatus} and received ${status}; `
    + `cf-ray=${safeHeader(headers, 'cf-ray')}; cf-cache-status=${safeHeader(headers, 'cf-cache-status')}; `
    + `response-class=${classifyHttpErrorBody(body)}`;
}

class PreviewSmokeError extends Error {
  constructor(safeDiagnostic, { status, url } = {}) {
    super(safeDiagnostic);
    this.safeDiagnostic = safeDiagnostic;
    this.status = Number.isInteger(status) ? status : null;
    this.url = typeof url === 'string' ? url : null;
  }
}

export class RollbackProfilePropagationError extends PreviewSmokeError {
  constructor(identity) {
    const label = safeIdentity(identity);
    super(`rollback stable public roster profile returned HTTP 404 after exact root sha=${label.sha} date=${label.date}.`);
    this.actualIdentity = validPreviewIdentity(identity) ? { ...identity } : null;
  }
}

class PreviewResponseBuildShaError extends PreviewSmokeError {
  constructor({ expectedIdentity, receivedSha, routeClass, stage, status }) {
    const expected = safeIdentity(expectedIdentity);
    const received = typeof receivedSha === 'string' && buildShaPattern.test(receivedSha) ? receivedSha : 'missing-or-invalid';
    super(`Preview response build SHA did not match for ${stage} ${routeClass} (HTTP ${Number.isInteger(status) ? status : 'unavailable'}); expected sha=${expected.sha} date=${expected.date}; received sha=${received}.`);
    this.name = 'PreviewResponseBuildShaError';
  }
}

export function assertPreviewResponseBuildSha(headers, expectedIdentity, routeClass, {
  required = true, predecessorIdentity = null, stage = 'Preview', status = null,
} = {}) {
  const allowedRouteClasses = new Set([
    'root', 'apple-icon', 'manifest', 'robots', 'preview-status', 'roster', 'roster-profile',
    'roster-avatar', 'matches-list', 'matches-summary', 'matches-profile', 'match-card',
    'community-api', 'admin-api', 'other-route',
  ]);
  if (!validPreviewIdentity(expectedIdentity) || !allowedRouteClasses.has(routeClass)
    || typeof required !== 'boolean') throw new Error('Preview response build identity check has invalid inputs.');
  const rawReceivedSha = headers?.get?.('x-mad-preview-build-sha');
  const receivedSha = rawReceivedSha === null || rawReceivedSha === undefined ? null : rawReceivedSha.trim();
  if (receivedSha === expectedIdentity.buildSha) return true;
  const knownPredecessorHeader = validPreviewIdentity(predecessorIdentity)
    && receivedSha === predecessorIdentity.buildSha;
  const knownHeaderlessPredecessor = receivedSha === null && stage === 'promoted stable'
    && validPreviewIdentity(predecessorIdentity) && predecessorIdentity.responseBuildSha === null;
  if ((knownPredecessorHeader || knownHeaderlessPredecessor)
    && ['promoted stable', 'rollback stable'].includes(stage)) {
    throw new StablePreviewIdentityError({
      stage, expected: expectedIdentity, actual: predecessorIdentity, status,
      headers, reason: `${routeClass} response carried the exact known predecessor build marker`,
    });
  }
  if (receivedSha === null && !required) return true;
  throw new PreviewResponseBuildShaError({ expectedIdentity, receivedSha, routeClass, stage, status });
}

class PreviewTransportError extends PreviewSmokeError {
  constructor({ url, stage, status, error }) {
    const result = Number.isInteger(status) ? `curl exit ${status}` : 'curl did not complete';
    const timedOut = error?.code === 'ETIMEDOUT';
    super(`${stage} ${previewRouteClass(url)} HTTP smoke transport failed; ${result}${timedOut ? ' (timeout)' : ''}.`);
    // DNS, connection, timeout, empty reply, send and receive errors can be transient.
    this.retryable = timedOut || [6, 7, 28, 52, 55, 56].includes(status);
  }
}

function request(url, expectedStatus = 200, extraHeaders = [], timeoutMs = 20_000, stage = 'Preview') {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'mad-preview-smoke-'));
  const bodyPath = path.join(directory, 'body');
  const headersPath = path.join(directory, 'headers');
  const timeoutSeconds = Math.max(1, Math.ceil(timeoutMs / 1_000));
  try {
    const result = spawnSync('curl', [
      '--silent', '--show-error', '--max-time', String(timeoutSeconds), '--connect-timeout', String(Math.min(10, timeoutSeconds)),
      '--output', bodyPath, '--dump-header', headersPath, '--write-out', '%{http_code}',
      ...extraHeaders.flatMap(header => ['--header', header]), url,
    ], { encoding: 'utf8', timeout: timeoutMs + 1_000, stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: process.env.PATH, HOME: os.tmpdir() } });
    if (result.error || result.status !== 0) {
      throw new PreviewTransportError({ url, stage, status: result.status, error: result.error });
    }
    const code = Number(result.stdout.trim());
    const bodyBytes = readFileSync(bodyPath);
    const body = bodyBytes.toString('utf8');
    const blocks = readFileSync(headersPath, 'utf8').trim().split(/\r?\n\r?\n/);
    const headers = new Headers(blocks.at(-1)?.split(/\r?\n/).slice(1).reduce((result, line) => {
      const colon = line.indexOf(':');
      if (colon > 0) result.push([line.slice(0, colon).trim(), line.slice(colon + 1).trim()]);
      return result;
    }, []));
    if (expectedStatus !== null && code !== expectedStatus) {
      throw new PreviewSmokeError(previewSmokeFailureMessage({ url, expectedStatus, status: code, headers, body, stage }), { status: code, url });
    }
    return { body, bodyBytes, headers, status: code };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

export function requestPreviewRoot(baseUrl, stage, retryTransport = false, expectedStatus = 200, extraHeaders = [], timeoutMs = 20_000) {
  const getRoot = () => request(`${baseUrl}/`, expectedStatus, extraHeaders, timeoutMs, stage);
  try {
    return getRoot();
  } catch (error) {
    if (!retryTransport || !(error instanceof PreviewTransportError) || !error.retryable) throw error;
    console.warn(`${error.safeDiagnostic} Retrying once.`);
    return getRoot();
  }
}

function runChromium(baseUrl, expectedIdentity = null, stage = 'Preview Chromium', legacyBaseline = false, publicCard = false, requireSteamSignIn = false, timeoutMs = 30_000) {
  const candidates = ['google-chrome', 'chromium', 'chromium-browser'];
  const binary = candidates.find(candidate => spawnSync('sh', ['-c', `command -v ${candidate}`], { encoding: 'utf8' }).status === 0);
  if (!binary) throw new Error('A headless Chromium executable is required for Preview smoke.');
  const profile = mkdtempSync(path.join(os.tmpdir(), 'mad-preview-chromium-'));
  try {
    const result = spawnSync(binary, [
      '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
      '--disable-background-networking', '--disable-sync', '--no-first-run', '--no-default-browser-check',
      `--user-data-dir=${path.join(profile, 'profile')}`, '--timeout=20000', '--virtual-time-budget=5000', '--dump-dom', `${baseUrl}/#matches`,
    ], { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, env: { PATH: process.env.PATH, HOME: profile, XDG_CONFIG_HOME: profile } });
    const dom = result.stdout ?? '';
    if (publicCard) {
      if (result.error || result.status !== 0 || !dom.includes('MAD Gaming Community') || !dom.includes('Play together.')
        || dom.includes('Архив матчей')) {
        throw new Error('Headless Chromium did not render the expected isolated public-card shell.');
      }
    } else {
      try { assertPreviewLabel(dom, { requireFoundation: !legacyBaseline }); }
      catch { throw new Error('Headless Chromium did not render the expected Preview shell label.'); }
      if (result.error || result.status !== 0 || !dom.includes('ПУБЛИЧНЫЙ PREVIEW') || !dom.includes('Архив матчей')
        || (legacyBaseline && !dom.includes('Synthetic MAD'))) {
        throw new Error('Headless Chromium did not render the expected Preview shell and archive entry point.');
      }
    }
    if (expectedIdentity) {
      const actual = parsePreviewBuildIdentity(dom);
      if (!samePreviewIdentity(actual, expectedIdentity)) {
        throw new StablePreviewIdentityError({ stage, expected: expectedIdentity, actual, status: result.status === 0 ? 200 : null, reason: 'ordinary / rendered an identity other than the exact expected SHA/date' });
      }
      if (publicCard && (!dom.includes(expectedIdentity.buildSha) || !dom.includes(expectedIdentity.buildDate))) {
        throw new StablePreviewIdentityError({ stage, expected: expectedIdentity, actual, status: result.status === 0 ? 200 : null, reason: 'public-card did not render the exact build SHA/date' });
      }
    }
    if (publicCard) {
      const anchor = /<a\b(?=[^>]*\bid="mad-steam-signin")[^>]*>/i.exec(dom)?.[0] ?? '';
      const href = /\bhref="([^"]*)"/i.exec(anchor)?.[1] ?? '';
      const hidden = /\shidden(?:\s|=|>)/i.test(anchor);
      const activeTrustedLink = !hidden && isApprovedSteamStartHref(href);
      if (requireSteamSignIn ? !activeTrustedLink : activeTrustedLink || (!hidden && href !== '')) {
        throw new Error(requireSteamSignIn
          ? 'Stable Preview did not activate the exact stable-origin Steam sign-in link.'
          : 'Candidate Preview rendered an active Steam sign-in link outside the configured stable origin.');
      }
    }
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
}

function smoke(baseUrl, expectedIdentity = null, {
  candidateStableUrl, stage = 'Preview', retryRootTransport = false, requireSteamSignIn = false,
  requireBuildShaHeader = false, predecessorIdentity = null, allowLegacyPredecessorBootstrap = false,
  allowLegacyManifest = false, allowLegacyInstallAssets = false, deadlineAt = null,
} = {}) {
  const remainingTimeout = maximum => {
    const remaining = deadlineAt === null ? maximum : Math.min(maximum, deadlineAt - Date.now());
    if (remaining <= 0) throw new Error('Stable Preview smoke exhausted its shared convergence deadline.');
    return remaining;
  };
  const revalidateCanonical = ['previous stable', 'promoted stable', 'rollback stable'].includes(stage);
  const requestHeaders = revalidateCanonical ? STABLE_REVALIDATION_HEADERS : [];
  let rootResponse;
  try {
    rootResponse = requestPreviewRoot(baseUrl, stage, retryRootTransport, null, requestHeaders, remainingTimeout(20_000));
  } catch (error) {
    if (error?.safeDiagnostic) {
      const expectedLabel = safeIdentity(expectedIdentity);
      throw new PreviewSmokeError(`${stage} ordinary / expected sha=${expectedLabel.sha} date=${expectedLabel.date}; ${error.safeDiagnostic}`);
    }
    throw error;
  }
  if (expectedIdentity) {
    assertPreviewResponseBuildSha(rootResponse.headers, expectedIdentity, 'root', {
      required: requireBuildShaHeader || Boolean(expectedIdentity.responseBuildSha),
      predecessorIdentity, stage, status: rootResponse.status,
    });
  }
  if (rootResponse.status !== 200) {
    throw new PreviewSmokeError(previewSmokeFailureMessage({
      url: `${baseUrl}/`, expectedStatus: 200, status: rootResponse.status, headers: rootResponse.headers, body: rootResponse.body, stage,
    }), { status: rootResponse.status, url: `${baseUrl}/` });
  }
  const buildIdentity = assertPreviewRootIdentity(rootResponse, expectedIdentity, stage);
  if (!expectedIdentity) {
    assertPreviewResponseBuildSha(rootResponse.headers, buildIdentity, 'root', {
      required: false, predecessorIdentity, stage, status: rootResponse.status,
    });
  }
  const verifiedIdentity = {
    ...buildIdentity,
    responseBuildSha: (() => {
      const value = rootResponse.headers.get('x-mad-preview-build-sha');
      return value === null ? null : value.trim();
    })(),
  };
  const checkResponse = (route, response, expectedStatus = null) => {
    assertPreviewResponseBuildSha(response.headers, verifiedIdentity, previewRouteClass(route), {
      required: requireBuildShaHeader || Boolean(verifiedIdentity.responseBuildSha),
      predecessorIdentity, stage, status: response.status,
    });
    if (expectedStatus !== null && response.status !== expectedStatus) {
      throw new PreviewSmokeError(previewSmokeFailureMessage({
        url: `${baseUrl}${route}`, expectedStatus, status: response.status, headers: response.headers, body: response.body, stage,
      }), { status: response.status, url: `${baseUrl}${route}` });
    }
    return response;
  };
  const fetchRoute = (route, expectedStatus = 200, extraHeaders = []) => checkResponse(
    route, request(`${baseUrl}${route}`, null, [...requestHeaders, ...extraHeaders], remainingTimeout(20_000), stage), expectedStatus,
  );
  const get = route => fetchRoute(route, 200);
  const publicCard = isPublicCardShell(rootResponse.body);
  if (requireSteamSignIn && !publicCard) throw new Error('Promoted stable Preview did not serve the isolated public-card shell.');
  if (!publicCard) {
    try { assertPreviewLabel(rootResponse.body, { requireFoundation: !!expectedIdentity }); }
    catch {
      throw new StablePreviewIdentityError({ stage, expected: expectedIdentity, actual: parsePreviewBuildIdentity(rootResponse.body), status: rootResponse.status, headers: rootResponse.headers, reason: 'ordinary / guest Preview label was invalid' });
    }
  }
  if (!rootResponse.body.includes('noindex,nofollow,noarchive')) {
    throw new StablePreviewIdentityError({ stage, expected: expectedIdentity, actual: parsePreviewBuildIdentity(rootResponse.body), status: rootResponse.status, headers: rootResponse.headers, reason: 'ordinary / guest or crawler isolation marker was invalid' });
  }
  // The rollback baseline is the already deployed version, not the candidate.
  // Permit the previous approved icon version only there; candidate and promoted
  // checks still require the exact new icon and PNG bytes.
  const allowLegacyInstallLink = ['previous stable', 'rollback stable'].includes(stage);
  const iconRoute = previewAppleIconPath(rootResponse.body, buildIdentity.buildSha, {
    allowLegacyPaths: allowLegacyInstallLink
      ? (publicCard ? ['/apple-touch-icon.png?v=mad-pwa-2'] : ['/apple-touch-icon.png?v=mad-pwa-2', '/apple-touch-icon.png?v=mad-pwa-1', '/apple-touch-icon.png'])
      : [],
    stage,
  });
  if (!iconRoute || !rootResponse.body.includes(`href="${iconRoute}"`)
    || !rootResponse.body.includes('name="apple-mobile-web-app-title" content="MAD"')
    || !rootResponse.body.includes('name="apple-mobile-web-app-capable" content="yes"')) {
    throw new Error('Preview root is missing the canonical MAD Apple install metadata.');
  }
  const manifestRoute = previewManifestPath(rootResponse.body, buildIdentity, {
    allowLegacyManifest: stage === 'previous stable' || stage === 'rollback stable', stage,
  });
  if (publicCard) assertPublicCardShellContract(rootResponse.body, rootResponse.status, expectedIdentity ?? buildIdentity, {
    requireSteamBootstrap: requireSteamSignIn, allowLegacyPredecessorBootstrap, allowLegacyManifest, allowLegacyInstallAssets, stage,
  });
  assertPreviewRobotsHeader(baseUrl, rootResponse.headers, { candidateStableUrl });

  const appleIcon = get(iconRoute);
  assertAppleTouchIconResponse(appleIcon.status, appleIcon.headers, appleIcon.bodyBytes,
    expectedIdentity ? readFileSync(path.join(root, 'apps/web/public/apple-touch-icon.png')) : null);
  const manifestResponse = get(manifestRoute);
  let manifest;
  try { manifest = JSON.parse(manifestResponse.body); } catch { throw new Error('Preview web manifest was not valid JSON.'); }
  if (manifest.name !== 'MAD' || manifest.short_name !== 'MAD' || manifest.display !== 'standalone'
    || !Array.isArray(manifest.icons) || !manifest.icons.some(icon => icon.sizes === '192x192')
    || !manifest.icons.some(icon => icon.sizes === '512x512')) {
    throw new Error('Preview web manifest identity or install icon sizes are invalid.');
  }

  const robots = get('/robots.txt');
  if (!robots.body.includes('Disallow: /')) throw new Error('robots.txt does not disallow crawling.');

  const statusResponse = fetchRoute('/api/preview/status', null);
  if (!/no-store/i.test(statusResponse.headers.get('cache-control') ?? '')) throw new Error('No-store is missing from /api/preview/status.');
  if (![200, 503].includes(statusResponse.status)) throw new Error('Preview D1 status returned an unexpected HTTP status.');
  let d1Status;
  try { d1Status = JSON.parse(statusResponse.body); } catch { throw new Error('Preview D1 status was not valid JSON.'); }
  const statusMode = classifyPreviewStatusSmoke(statusResponse.status, d1Status, { allowLegacySynthetic: !expectedIdentity });
  if (statusMode === 'legacy-synthetic-baseline') {
    const matches = JSON.parse(get('/api/matches?limit=2').body);
    if (!Array.isArray(matches.items) || matches.items.length !== 2
      || matches.items.some(item => !String(item.cardRef).startsWith('preview-match-') || 'participants' in item)
      || matches.items.some(item => !item.teams?.sides?.every(team => team.name.startsWith('Synthetic ')))) {
      throw new Error('Legacy stable baseline returned an unexpected synthetic compatibility projection.');
    }
    const card = JSON.parse(get(`/api/matches/${encodeURIComponent(matches.items[0].cardRef)}`).body);
    if (card.projectionContext !== matches.projectionContext || 'participants' in card) throw new Error('Legacy stable baseline match card is inconsistent.');
    fetchRoute('/api/roster', 404, ['X-Mad-Role: Admin']);
    fetchRoute('/api/matches/profiles/preview-profile-disabled?period=all', 404, ['X-Mad-Role: Admin']);
  } else if (!publicCard) {
    const publicRoster = rootResponse.body.includes('data-roster="public"');
    if (publicRoster) {
      const response = get('/api/roster');
      const roster = JSON.parse(response.body);
      if (!/no-store/i.test(response.headers.get('cache-control') ?? '') || !Array.isArray(roster.items)
        || roster.items.length === 0 || roster.items.some(item => !item.nickname || !item.role ||
          !/^preview-[0-9a-f]{64}$/.test(item.profileRef) || Object.keys(item).some(key => !['profileRef','nickname','role'].includes(key)))) {
        throw new Error('Public roster projection unavailable or invalid.');
      }
      const profilePath = '/api/roster/profiles/' + roster.items[0].profileRef + '?period=all';
      let profileResponse;
      try {
        profileResponse = get(profilePath);
      } catch (error) {
        if (stage === 'rollback stable' && error instanceof PreviewSmokeError
          && error.status === 404 && error.url === `${baseUrl}${profilePath}`) {
          throw new RollbackProfilePropagationError(buildIdentity);
        }
        throw error;
      }
      const profile = JSON.parse(profileResponse.body);
      if (profile.nickname !== roster.items[0].nickname || profile.role !== roster.items[0].role) throw new Error('Public roster profile mismatch.');
    }
    const matchesProbe = fetchRoute('/api/matches?limit=2', null);
    if (!/no-store/i.test(matchesProbe.headers.get('cache-control') ?? '')) throw new Error('No-store is missing from /api/matches?limit=2.');
    if (matchesProbe.status === 200) {
      const matches = JSON.parse(matchesProbe.body);
      if (!Array.isArray(matches.items) || matches.items.length === 0
        || matches.items.some(item => !/^preview-match-[0-9a-f]{64}$/.test(String(item.cardRef)) || 'participants' in item)) {
        throw new Error('Public matches projection returned an unexpected payload.');
      }
      const cardResponse = get(`/api/matches/${encodeURIComponent(matches.items[0].cardRef)}`);
      if (!/no-store/i.test(cardResponse.headers.get('cache-control') ?? '')) throw new Error('No-store is missing from match card projection.');
      const card = JSON.parse(cardResponse.body);
      if (card.projectionContext !== matches.projectionContext || typeof card.revision !== 'string') {
        throw new Error('Match card projection is inconsistent with the match list.');
      }
      const summaryResponse = get('/api/matches/summary?period=all');
      if (!/no-store/i.test(summaryResponse.headers.get('cache-control') ?? '')) throw new Error('No-store is missing from /api/matches/summary.');
      const summary = JSON.parse(summaryResponse.body);
      if (summary.coverage !== 'unknown' || !Number.isSafeInteger(summary.eligibleMatches)
        || summary.eligibleMatches !== summary.knownOutcomeMatches + summary.unknownOutcomeMatches) {
        throw new Error('Public matches summary projection returned an unexpected payload.');
      }
    } else if (!expectedIdentity && matchesProbe.status === 503 && /unavailable/i.test(matchesProbe.body)) {
      // Allow the immediate pre-matches predecessor baseline (7804ec34) during promotion smoke.
    } else {
      throw new Error(`Public API returned an unexpected status (${matchesProbe.status}) for /api/matches?limit=2.`);
    }
    for (const route of ['/api/community-life/home', ...(!publicRoster ? ['/api/roster'] : []), '/api/matches/profiles/preview-profile-disabled?period=all']) {
      const response = fetchRoute(route, 503);
      if (!/no-store/i.test(response.headers.get('cache-control') ?? '')) throw new Error(`No-store is missing from ${route}.`);
      if (!/unavailable/i.test(response.body)) throw new Error(`Unavailable data route returned an unexpected body for ${route}.`);
    }
  }
  if (publicCard) {
    for (const route of ['/api/matches?limit=2', '/api/roster', '/api/community-life/home', '/api/community-life/chronicle', '/api/admin/overview']) {
      const response = fetchRoute(route, null);
      assertAnonymousApiClosed(response.status, response.headers, previewRouteClass(route));
    }
    const profileRoute = '/api/matches/profiles/preview-profile-disabled?period=all';
    const profileResponse = fetchRoute(profileRoute, null);
    if (requireSteamSignIn) {
      assertAnonymousProfileConcealment(profileResponse.status, profileResponse.headers, profileResponse.body);
    } else {
      // This exact opaque profile probe permits either explicit denial or concealed not_found.
      // fetchRoute has already required the exact candidate build SHA for this response.
      assertCandidateAnonymousProfileConcealment(profileResponse.status, profileResponse.headers, profileResponse.body);
    }
  }
  runChromium(baseUrl, buildIdentity, `${stage} Chromium`, statusMode === 'legacy-synthetic-baseline', publicCard, requireSteamSignIn, remainingTimeout(30_000));
  return verifiedIdentity;
}

export function assertAppleTouchIconResponse(status, headers, bytes, expectedBytes = null) {
  if (status !== 200 || !/^image\/png(?:\s*;|\s*$)/i.test(headers.get('content-type') ?? '')) {
    throw new Error('Preview Apple touch icon did not return HTTP 200 image/png.');
  }
  if (!Buffer.isBuffer(bytes) || bytes.length < 24 || bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a'
    || bytes.toString('ascii', 12, 16) !== 'IHDR' || bytes.readUInt32BE(16) !== 180 || bytes.readUInt32BE(20) !== 180) {
    throw new Error('Preview Apple touch icon is not a valid 180x180 PNG.');
  }
  if (expectedBytes && (!Buffer.isBuffer(expectedBytes) || !bytes.equals(expectedBytes))) {
    throw new Error('Preview Apple touch icon does not match the approved original PNG.');
  }
}

async function verifyPullRequest(expectedSha, githubToken, event) {
  const repo = requireValue(process.env.GITHUB_REPOSITORY, 'GITHUB_REPOSITORY is unavailable.');
  const checkedOutSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  const url = `https://api.github.com/repos/${repo}/pulls/${expectedPr}`;
  let response;
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      response = await fetch(url, {
        headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${githubToken}`, 'x-github-api-version': '2022-11-28' },
      });
      break;
    } catch (error) {
      lastError = error;
      if (attempt < 3) await new Promise(resolve => setTimeout(resolve, attempt * 1000));
    }
  }
  if (!response) throw lastError ?? new Error(`Could not verify the current PR #${expectedPr} head before deployment.`);
  if (!response.ok) throw new Error(`Could not verify the current PR #${expectedPr} head before deployment.`);
  const current = await response.json();
  assertCurrentPullRequest({ expectedSha, checkedOutSha, repository: repo, event, current });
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
  assertPreviewConfig(readFileSync(path.join(root, 'wrangler.preview.toml'), 'utf8'));

  // Remove credentials from child tools unless that tool needs the corresponding one.
  delete process.env.CLOUDFLARE_API_TOKEN;
  delete process.env.CLOUDFLARE_ACCOUNT_ID;
  delete process.env.GITHUB_TOKEN;
  const verifyFreshHead = () => verifyPullRequest(expectedSha, githubToken, event);
  await verifyFreshHead();
  const candidateBuildDate = requireValue(process.env.MAD_PREVIEW_BUILD_DATE, 'Expected PR build date is missing.');
  if (!buildDatePattern.test(candidateBuildDate)) throw new Error('Expected PR build date is invalid.');

  const baseEnv = { ...process.env, NO_COLOR: '1', WRANGLER_SEND_METRICS: 'false' };
  const cloudflareEnv = { ...baseEnv, CLOUDFLARE_API_TOKEN: cloudflareToken, CLOUDFLARE_ACCOUNT_ID: cloudflareAccount };
  const workerAbsent = await workerIsAbsent(cloudflareAccount, cloudflareToken);
  assertExistingWorker(workerAbsent);
  const previousVersionId = latestStableVersion(cloudflareEnv);
  if (!previousVersionId) throw new Error('The existing Preview Worker has no healthy stable version; deployment stopped.');
  const existingStableVersion = versionView(previousVersionId, cloudflareEnv);
  const previousBindingClass = classifyStableVersion(existingStableVersion);
  const previous = { versionId: previousVersionId, buildSha: null, bindingClass: previousBindingClass };

  const outputPath = path.join(os.tmpdir(), `mad-preview-version-${process.pid}-${Date.now()}.json`);
  let uploaded;
  try {
    const uploadEnv = { ...cloudflareEnv, WRANGLER_OUTPUT_FILE_PATH: outputPath };
    if (!buildShaPattern.test(expectedSha)) throw new Error('Expected PR head SHA is invalid for the Preview release marker.');
    runWrangler(['versions', 'upload', '--config', 'wrangler.preview.toml', '--var', `MAD_PREVIEW_BUILD_SHA:${expectedSha}`, '--strict', '--message', `Package G public Preview ${expectedSha}`], uploadEnv);
    uploaded = parseVersionUploadOutput(readFileSync(outputPath, 'utf8'));
  } finally {
    rmSync(outputPath, { force: true });
  }
  await waitForUploadedCandidate({
    candidateId: uploaded.version_id,
    listVersions: () => parseVersionsList(runWrangler(['versions', 'list', '--config', 'wrangler.preview.toml', '--name', workerName, '--json'], cloudflareEnv)),
  });
  assertCandidatePreviewBindings(versionView(uploaded.version_id, cloudflareEnv), expectedSha);
  const stableUrl = stableUrlFromVersionUrl(uploaded.preview_url);
  const previousSmoke = smoke(stableUrl, null, {
    stage: 'previous stable', retryRootTransport: true,
    requireSteamSignIn: requiresStableSteamBootstrap(previousBindingClass),
    allowLegacyPredecessorBootstrap: requiresStableSteamBootstrap(previousBindingClass), allowLegacyManifest: true, allowLegacyInstallAssets: true,
  });
  if (!validPreviewIdentity(previousSmoke)) throw new Error('The previous stable Preview does not identify its exact build SHA/date; promotion stopped.');
  Object.assign(previous, previousSmoke);
  const candidate = { versionId: uploaded.version_id, buildSha: expectedSha, buildDate: candidateBuildDate, responseBuildSha: expectedSha };
  const probeStable = (timeoutMs, expected, verifiedPrevious) => stablePreviewIdentity(stableUrl, timeoutMs, expected, verifiedPrevious);
  await promoteAfterSmoke({
    candidate,
    previous,
    smokeCandidate: async () => smoke(uploaded.preview_url, candidate, {
      candidateStableUrl: stableUrl, stage: 'uploaded candidate', retryRootTransport: true, requireBuildShaHeader: true,
      predecessorIdentity: previous,
    }),
    verifyFreshHead,
    promote: async versionId => {
      runWrangler(['versions', 'deploy', `${versionId}@100%`, '--config', 'wrangler.preview.toml', '--name', workerName, '--yes', '--message', `Promote Package G Preview ${expectedSha}`], cloudflareEnv);
    },
    waitForStable: async ({ expected, previous: verifiedPrevious, deadlineAt }) => waitForStableVersion({
      expected, previous: verifiedPrevious, deadlineAt, probe: (timeoutMs) => probeStable(timeoutMs, expected, verifiedPrevious),
    }),
    smokeStable: async (identity, { deadlineAt }) => {
      const mode = stableSmokeMode(identity, candidate, previous);
      return smoke(stableUrl, identity, {
        ...mode, deadlineAt,
        requireBuildShaHeader: mode.requireBuildShaHeader,
        predecessorIdentity: mode.stage === 'promoted stable' ? previous : candidate,
      });
    },
    rollback: async versionId => {
      runWrangler(['versions', 'deploy', `${versionId}@100%`, '--config', 'wrangler.preview.toml', '--name', workerName, '--yes', '--message', `Rollback mad-30-preview to previous version ${versionId}`], cloudflareEnv);
    },
  });
  console.log(`Public Preview stable URL ${stableUrl} passed candidate and stable curl/Chromium smoke on ${expectedSha}.`);
}

if (process.argv[1] && import.meta.url === new URL(`file://${path.resolve(process.argv[1])}`).href) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : 'Preview deployment failed.');
    process.exitCode = 1;
  });
}
